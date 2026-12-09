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
})

// Anexos reais do e-mail "Guia do Simples Nacional de 11/2026" do OneFlow.
const SIMPLES = [
  'pgdas_-_guia_de_recolhimento_11-2026_49096629000176.pdf',
  'pgdas_-_declaracao_da_competencia_11-2026_49096629000176.pdf',
  'pgdas_-_extrato_da_competencia_11-2026_49096629000176.pdf',
  'pgdas_-_recibo_da_declaracao_11-2026_49096629000176.pdf',
  'detalhamento_do_calculo_do_simples_nacional_da_competencia_11_202649096629000176.pdf',
]

test('Simples: cada PDF do e-mail tem regra própria, ligada ao PGDAS; só a guia dá baixa', () => {
  const regra = (n) => f.REGRAS.find((r) => r.re.test(n))
  const [guia, decl, extrato, recibo, detalhe] = SIMPLES.map(regra)
  assert.equal(guia.rotulo, 'Guia do DAS (Simples Nacional)')
  assert.equal(guia.baixa, true)
  for (const r of [decl, extrato, recibo, detalhe]) assert.equal(r.baixa, false)
  assert.equal(recibo.rotulo, 'Recibo do PGDAS-D') // não cai na regra do recibo da folha
  assert.equal(decl.declaracao, 1)
  assert.equal(extrato.declaracao, 2)
  for (const r of [guia, decl, extrato, recibo, detalhe]) {
    assert.ok(r.obrigacao.test('PGDAS'))
    assert.ok(r.obrigacao.test('DAS - Simples Nacional'))
    assert.ok(r.excluir.test('Parcelamento Simples'))
    assert.ok(r.excluir.test('PGMEI DAS MEI'))
  }
  for (const n of SIMPLES) assert.deepEqual(f.lerNome(n), { cnpj: '49096629000176', competencia: '11/2026' })
})

test('MEI: a guia do DAS MEI vai para a obrigação do MEI e dá baixa, não para o PGDAS', () => {
  const regra = (n) => f.REGRAS.find((r) => r.re.test(n))
  for (const n of [
    'das_mei_-_guia_de_recolhimento_11-2026_49096629000176.pdf',
    'pgmei_-_guia_11-2026_49096629000176.pdf',
    'das_mei_simples_nacional_11-2026_49096629000176.pdf',
    'guia_mei_11-2026_49096629000176.pdf',
  ]) {
    const r = regra(n)
    assert.equal(r.rotulo, 'Guia do DAS MEI', n)
    assert.equal(r.baixa, true)
    assert.equal(f.exibicaoNoPainel(n), 'guia')
    assert.deepEqual(f.lerNome(n), { cnpj: '49096629000176', competencia: '11/2026' })
  }
  const mei = regra('das_mei_11-2026_1.pdf')
  assert.ok(mei.obrigacao.test('PGMEI'))
  assert.ok(mei.obrigacao.test('DAS MEI'))
  assert.ok(!mei.obrigacao.test('PGDAS'))
  assert.ok(mei.excluir.test('Parcelamento MEI'))
  // nada do resto vira MEI por engano
  for (const n of [...SIMPLES, 'folha_de_pagamento_mensal_11-2026_11-2026_1.pdf', 'recibo_mensal_de_10-2026_10-2026_1.pdf', 'liquidos_a_pagar_10-2026_1.pdf']) {
    assert.notEqual(regra(n).rotulo, 'Guia do DAS MEI', n)
  }
})

test('painel: só guia vai sozinha; o resto entra oculto', () => {
  assert.equal(f.exibicaoNoPainel(SIMPLES[0]), 'guia')
  assert.equal(f.exibicaoNoPainel('dctf_web_-_guia_de_recolhimento_11-2026_1.pdf'), 'guia')
  assert.equal(f.exibicaoNoPainel('guia_do_fgts_mensal_11-2026_1.pdf'), 'guia')
  for (const n of SIMPLES.slice(1)) assert.equal(f.exibicaoNoPainel(n), 'oculto')
  assert.equal(f.exibicaoNoPainel('folha_de_pagamento_mensal_11-2026_11-2026_1.pdf'), 'oculto')
  assert.equal(f.exibicaoNoPainel('recibo_mensal_de_10-2026_10-2026_1.pdf'), 'oculto')
})

test('declaracoesParaPainel: uma por empresa/competência, declaração antes do extrato', () => {
  const r = (arquivo, documentoId, declaracao, clienteId = 'c1') => ({ arquivo, documentoId, declaracao, clienteId })
  const grupos = f.declaracoesParaPainel([
    r(SIMPLES[2], 'ext', 2),
    r(SIMPLES[1], 'dec', 1),
    { arquivo: SIMPLES[0], documentoId: 'guia', clienteId: 'c1' },
    r('pgdas_-_declaracao_da_competencia_10-2026_1.pdf', 'out', 1),
    r(SIMPLES[1], null, 1), // já importado (sem documento novo)
  ])
  assert.deepEqual(grupos, [
    { clienteId: 'c1', documentoIds: ['dec', 'ext'] },
    { clienteId: 'c1', documentoIds: ['out'] },
  ])
})

test('importarArquivos: guia do Simples dá baixa no PGDAS (não no parcelamento) e devolve o documento', async () => {
  const atualizadas = []
  const inseridos = []
  const fake = {
    storage: { from: () => ({ upload: async () => ({}), remove: async () => ({}) }) },
    from: (tabela) => {
      if (tabela === 'clientes') return { select: async () => ({ data: [{ id: 'c1', nome: 'JULIO', cnpj: '49.096.629/0001-76' }] }) }
      if (tabela === 'obrigacoes') {
        return {
          select: () => ({ eq: () => ({ eq: async () => ({ data: [
            { id: 'pg', titulo: 'PGDAS', status: 'pendente' },
            { id: 'parc', titulo: 'Parcelamento Simples', status: 'pendente' },
          ] }) }) }),
          update: () => ({ in: async (_, ids) => { atualizadas.push(...ids); return {} } }),
        }
      }
      return { // documentos
        select: () => ({ eq: () => ({ eq: () => ({ limit: async () => ({ data: [] }) }) }) }),
        insert: (l) => { inseridos.push(l); return { select: () => ({ single: async () => ({ data: { id: `d${inseridos.length}` } }) }) } },
      }
    },
  }
  const res = await f.importarArquivos(fake, { emailId: 'm1', arquivos: SIMPLES.slice(0, 2).map((nome) => ({ nome, base64: 'AA==' })) })
  assert.deepEqual(atualizadas, ['pg'])
  assert.equal(res[0].status, 'baixado')
  assert.equal(res[1].status, 'anexado_sem_baixa')
  assert.equal(res[1].documentoId, 'd2')
  assert.equal(res[1].declaracao, 1)
  assert.deepEqual(inseridos.map((l) => [l.obrigacao_id, l.painel_exibicao]), [['pg', 'guia'], ['pg', 'oculto']])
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

// Supabase de mentira para importarArquivos: aceita qualquer cadeia de filtros.
function sbImportar({ clientes = [], obrigacoes = [] } = {}) {
  const inseridos = []
  const baixas = []
  const cadeia = (fim) => new Proxy({}, { get: (_, k) => (k === 'then' ? (ok, ko) => Promise.resolve(fim()).then(ok, ko) : () => cadeia(fim)) })
  return {
    inseridos, baixas,
    storage: { from: () => ({ upload: async () => ({}), remove: async () => ({}) }) },
    from: (tabela) => {
      if (tabela === 'clientes') return cadeia(() => ({ data: clientes }))
      if (tabela === 'obrigacoes') return {
        select: () => cadeia(() => ({ data: obrigacoes })),
        update: () => ({ in: async (_, ids) => { baixas.push(...ids); return {} } }),
      }
      return {
        select: () => cadeia(() => ({ data: [] })),
        insert: (l) => { inseridos.push(l); return { select: () => ({ single: async () => ({ data: { id: `d${inseridos.length}` } }) }) } },
      }
    },
  }
}

test('importarArquivos: CNPJ não cadastrado não se perde — fica em A revisar sem empresa', async () => {
  const sb = sbImportar()
  const [r] = await f.importarArquivos(sb, { emailId: 'm1', arquivos: [{ nome: 'folha_de_pagamento_mensal_11-2026_11-2026_11222333000181.pdf', base64: 'AA==' }] })
  assert.equal(r.status, 'sem_cliente')
  assert.match(r.motivo, /CNPJ 11222333000181 não cadastrado.*A revisar/)
  assert.equal(sb.inseridos.length, 1)
  assert.equal(sb.inseridos[0].cliente_id, null)
  assert.equal(sb.inseridos[0].status, 'sem_match')
  assert.match(sb.inseridos[0].observacao_ia, /OneFlow \(Gmail m1\)\. CNPJ .* Escolha a empresa e a obrigação/)
})

test('importarArquivos: relatório de tipo desconhecido fica em A revisar para vincular', async () => {
  const sb = sbImportar({
    clientes: [{ id: 'c1', nome: 'ZAP', cnpj: '60.544.208/0001-01' }],
    obrigacoes: [{ id: 'o1', titulo: 'Folha', status: 'pendente' }],
  })
  const [r] = await f.importarArquivos(sb, { emailId: 'm1', arquivos: [{ nome: 'relatorio_de_ferias_11-2026_60544208000101.pdf', base64: 'AA==' }] })
  assert.equal(r.status, 'sem_obrigacao')
  assert.equal(r.cliente, 'ZAP')
  assert.match(r.motivo, /tipo de arquivo não reconhecido/)
  assert.deepEqual([sb.inseridos[0].cliente_id, sb.inseridos[0].obrigacao_id, sb.inseridos[0].status], ['c1', null, 'sem_match'])
  assert.deepEqual(sb.baixas, [])
})

test('religarPendentes: PDF sem empresa passa a ser dela quando ela é cadastrada', async () => {
  const sb = sbFalso({
    documentos: [{ id: 'd1', cliente_id: null, nome_arquivo: 'folha_de_pagamento_mensal_11-2026_11-2026_60544208000101.pdf', clientes: null }],
    obrigacoes: [{ id: 'o1', cliente_id: 'c1', competencia: '11/2026', titulo: 'Folha', status: 'pendente' }],
  })
  const from = sb.from
  sb.from = (t) => (t === 'clientes'
    ? { select: async () => ({ data: [{ id: 'c1', nome: 'ZAP', cnpj: '60544208000101' }], error: null }) }
    : from(t))
  const r = await f.religarPendentes(sb)
  assert.deepEqual(r.map((x) => [x.cliente, x.status]), [['ZAP', 'baixado']])
  assert.deepEqual(sb.updates[0].upd.cliente_id, 'c1')
  assert.deepEqual(sb.updates[0].upd.obrigacao_id, 'o1')
})
