// Importação das guias do OneFlow por e-mail (lib/folhaEmail.js, lib/gmail.js
// usados pelo folha-email-buscar.js).
const test = require('node:test')
const assert = require('node:assert/strict')
const f = require('../folhaEmail')
const { anexosDaMensagem } = require('../gmail')

const { semReenvios } = f

test('lerNome tira CNPJ e competência do nome do OneFlow', () => {
  assert.deepEqual(f.lerNome('folha_de_pagamento_mensal_11-2026_11-2026_49096629000176.pdf'), { cnpj: '49096629000176', competencia: '11/2026' })
  assert.deepEqual(f.lerNome('dctf_web_-_guia_de_recolhimento_11-2026_60544208000101.pdf'), { cnpj: '60544208000101', competencia: '11/2026' })
  assert.deepEqual(f.lerNome('folha_de_13o_salario_-_primeira_parcela_11-2026_11-2026_32153600000186.pdf'), { cnpj: '32153600000186', competencia: '11/2026' })
})

test('regras: guia dá baixa, recibo/líquidos só anexam, empréstimo é ignorado', () => {
  const regra = (n) => f.REGRAS.find((r) => r.re.test(n))
  assert.equal(regra('dctf_web_-_guia_de_recolhimento_11-2026_1.pdf').baixa, true)
  assert.equal(regra('guia_do_fgts_mensal_11-2026_1.pdf').rotulo, 'FGTS')
  assert.equal(regra('relatorio_do_fgts_mensal_11-2026_1.pdf').rotulo, 'FGTS')
  assert.equal(regra('recibo_mensal_de_10-2026_10-2026_1.pdf').baixa, false)
  assert.equal(regra('liquidos_a_pagar_10-2026_1.pdf').baixa, false)
  assert.ok(f.IGNORAR.test('emprestimos_-_credito_do_trabalhador_de_10-2026_1.pdf'))
  assert.equal(regra('PGDAS - Guia de Recolhimento.pdf'), undefined)
})

test('Simples: reconhece o e-mail e lê competência do assunto e CNPJ do detalhamento', () => {
  assert.ok(f.ehEmailSimples('Guia do Simples Nacional de 10/2026'))
  assert.ok(!f.ehEmailSimples('Folha mensal de 10/2026'))
  assert.deepEqual(
    f.lerSimples('Guia do Simples Nacional de 10/2026', ['PGDAS - Declaracao.pdf', 'detalhamento_do_calculo_do_simples_nacional_da_competencia_10_202655446558000197.pdf']),
    { cnpj: '55446558000197', competencia: '10/2026' },
  )
})

test('Simples: PGDAS concluído = ok; aberto = atenção', async () => {
  const fake = (statusPgdas) => ({
    from: (tabela) => ({
      select: () => tabela === 'clientes'
        ? Promise.resolve({ data: [{ id: 'g', nome: 'GERALDO', cnpj: '55.446.558/0001-97' }] })
        : { eq: () => ({ eq: () => Promise.resolve({ data: [{ id: 'o', titulo: 'PGDAS', status: statusPgdas }] }) }) },
    }),
  })
  const args = { assunto: 'Guia do Simples Nacional de 10/2026', nomes: ['x_10_202655446558000197.pdf'] }
  assert.equal((await f.conferirSimples(fake('concluido'), args)).status, 'simples_ok')
  assert.equal((await f.conferirSimples(fake('pendente'), args)).status, 'atencao')
})

test('anexosDaMensagem percorre partes aninhadas', () => {
  const msg = { payload: { parts: [
    { mimeType: 'text/html', body: {} },
    { mimeType: 'multipart/mixed', parts: [{ filename: 'a.pdf', mimeType: 'application/pdf', body: { attachmentId: 'A1', size: 10 } }] },
    { filename: 'b.pdf', mimeType: 'application/pdf', body: { attachmentId: 'B1', size: 20 } },
  ] } }
  assert.deepEqual(anexosDaMensagem(msg).map((a) => a.attachmentId), ['A1', 'B1'])
})

test('semReenvios mantém só a mensagem mais recente com os mesmos arquivos', () => {
  const m = (id, data, nomes) => ({ id, data, anexos: nomes.map((nome) => ({ nome })) })
  const r = semReenvios([m('1', 1, ['a.pdf', 'b.pdf']), m('2', 2, ['c.pdf']), m('3', 3, ['b.pdf', 'a.pdf'])])
  assert.deepEqual(r.map((x) => x.id), ['2', '3'])
})

test('resumoWhatsapp: agrupa por status e empresa, sem os ignorados', () => {
  const txt = f.resumoWhatsapp([
    { threadId: 'a', resultados: [
      { arquivo: 'dctf_web_-_guia_de_recolhimento_11-2026_1.pdf', status: 'baixado', cliente: 'Loja X', obrigacao: 'DCTFWeb 11/2026' },
      { arquivo: 'recibo_mensal_de_11-2026_1.pdf', status: 'anexado_sem_baixa', cliente: 'Loja X' },
      { arquivo: 'outro.pdf', status: 'ignorado', motivo: 'relatório auxiliar' },
    ] },
    { threadId: 'b', resultados: [{ arquivo: 'guia_do_fgts_mensal_11-2026_9.pdf', status: 'sem_cliente', motivo: 'CNPJ 9 não cadastrado no Gestor' }] },
  ])
  assert.match(txt, /2 e-mails lidos/)
  assert.match(txt, /Baixa dada\* \(1\)\n• Loja X — DCTFWeb 11\/2026/)
  assert.match(txt, /Só anexado\* \(1\)\n• Loja X — recibo mensal de/)
  assert.match(txt, /Precisa de atenção\* \(1\)\n• \(empresa não identificada\) — guia do fgts mensal: CNPJ 9 não cadastrado/)
  assert.doesNotMatch(txt, /outro/)
})

test('resumoWhatsapp: sem nada novo', () => {
  assert.match(f.resumoWhatsapp([]), /Nenhum e-mail novo/)
})

// Supabase de mentira: guarda os filtros e devolve as linhas pedidas por tabela.
function sbFalso({ documentos, obrigacoes }) {
  const updates = []
  const from = (tabela) => {
    const q = { tabela, filtros: {}, upd: null }
    const api = {
      select: () => api,
      ilike: () => api,
      eq: (c, v) => { q.filtros[c] = v; return api },
      in: (c, v) => { q.filtros[c] = v; return api },
      update: (v) => { q.upd = v; return api },
      then: (ok, ko) => {
        if (q.upd) { updates.push({ tabela, ...q }); return Promise.resolve({ error: null }).then(ok, ko) }
        const linhas = tabela === 'documentos' ? documentos
          : obrigacoes.filter((o) => o.cliente_id === q.filtros.cliente_id && o.competencia === q.filtros.competencia)
        return Promise.resolve({ data: linhas, error: null }).then(ok, ko)
      },
    }
    return api
  }
  return { from, updates }
}

test('religarPendentes: PDF que chegou antes da obrigação é ligado e dá baixa', async () => {
  const sb = sbFalso({
    documentos: [
      { id: 'd1', cliente_id: 'c1', nome_arquivo: 'folha_de_pagamento_mensal_11-2026_11-2026_60544208000101.pdf', clientes: { nome: 'ZAP' } },
      { id: 'd2', cliente_id: 'c2', nome_arquivo: 'folha_de_pagamento_mensal_11-2026_11-2026_1.pdf', clientes: { nome: 'Sem obrigação' } },
    ],
    obrigacoes: [{ id: 'o1', cliente_id: 'c1', competencia: '11/2026', titulo: 'Folha', status: 'pendente' }],
  })
  const r = await f.religarPendentes(sb)
  assert.deepEqual(r.map((x) => [x.cliente, x.status, x.obrigacao]), [['ZAP', 'baixado', 'Folha 11/2026']])
  assert.deepEqual(sb.updates.map((u) => [u.tabela, u.upd.status || u.upd.obrigacao_id]), [['documentos', 'confirmado'], ['obrigacoes', 'concluido']])
  assert.match(f.resumoWhatsapp([{ threadId: 'religados', resultados: r }]), /0 e-mails lidos[\s\S]*Baixa dada\* \(1\)\n• ZAP — Folha 11\/2026/)
})

test('13º vai para a obrigação do 13º, não para a Folha do mês', () => {
  const regra = (n) => f.REGRAS.find((r) => r.re.test(n))
  const folha13 = regra('folha_de_13o_salario_-_primeira_parcela_11-2026_11-2026_60544208000101.pdf')
  assert.equal(folha13.rotulo, 'Folha do 13º')
  assert.ok(folha13.obrigacao.test('1º Parcela 13º  Salário'))
  assert.ok(!folha13.obrigacao.test('Folha'))
  assert.equal(regra('recibo_de_13o_salario_-_primeira_parcela_de_11-2026_1.pdf').baixa, false)
  assert.equal(regra('folha_de_pagamento_mensal_11-2026_11-2026_1.pdf').rotulo, 'Folha de pagamento')
})
