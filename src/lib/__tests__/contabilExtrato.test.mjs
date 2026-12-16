import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  montarItensExtrato, encontrarRegraAplicavel, extrairPadraoClassificacao, identificarBanco,
  acharContaBanco, proximoCodigoBanco, periodoDoExtrato, transacaoValida, corrigirTipoPelaDescricao,
} from '../contabilExtrato.js'

const contas = [
  { id: 'grupo', codigo: '1.1.01.003', nome: 'Bancos Conta Movimento', aceita_lancamento: false },
  { id: 'nu', codigo: '1.1.01.003.001', nome: 'Nubank', aceita_lancamento: true },
  { id: 'ifood', codigo: '1.1.01.003.002', nome: 'Ifood', aceita_lancamento: true },
  { id: 'pend', codigo: '1.1.01.001.002', nome: 'Valores a Identificar', aceita_lancamento: true },
]

test('lançamento: entrada debita o banco, saída credita; sem conta vai pra pendente', () => {
  const itens = montarItensExtrato([
    { data: '2026-09-01', descricao: 'Pix recebido - 99 FOOD', valor: 10, tipo: 'entrada', conta_id: 'rec' },
    { data: '2026-09-01', descricao: 'Pix enviado - Fulano', valor: 5, tipo: 'saida', conta_id: '' },
  ], { contaBancoId: 'nu', contaPendenteId: 'pend' })
  assert.deepEqual(itens[0].partidas, [{ conta_id: 'nu', tipo: 'debito', valor: 10 }, { conta_id: 'rec', tipo: 'credito', valor: 10 }])
  assert.equal(itens[0].conciliado, true)
  assert.deepEqual(itens[1].partidas, [{ conta_id: 'pend', tipo: 'debito', valor: 5 }, { conta_id: 'nu', tipo: 'credito', valor: 5 }])
  assert.equal(itens[1].conciliado, false)
  assert.equal(itens[1].origem, 'importacao_extrato')
})

test('referência do extrato igual à da tela, com #2 pra transação repetida', () => {
  const t = { data: '2026-09-02', descricao: 'Pix enviado - X ', valor: 160, tipo: 'saida' }
  const [a, b] = montarItensExtrato([t, t], { contaBancoId: 'nu', contaPendenteId: 'pend' })
  assert.equal(a.extratoReferencia, 'nu|2026-09-02|saida|160.00|Pix enviado - X')
  assert.equal(b.extratoReferencia, 'nu|2026-09-02|saida|160.00|Pix enviado - X#2')
  assert.throws(() => montarItensExtrato([t], { contaBancoId: 'nu' }), /Valores a Identificar/)
})

test('regra mais específica vence', () => {
  const regras = [{ padrao: '99 FOOD', conta_id: 'a' }, { padrao: '99 FOOD LTDA', conta_id: 'b' }]
  assert.equal(encontrarRegraAplicavel('Depósito recebido - 99 FOOD LTDA * Débito', regras).conta_id, 'b')
  assert.equal(encontrarRegraAplicavel('Pix - outro', regras), null)
  assert.equal(extrairPadraoClassificacao('Pix enviado - Fulano - Banco'), 'FULANO - BANCO')
})

test('conta do banco: acha pelo nome, cria no próximo código', () => {
  assert.equal(acharContaBanco(contas, identificarBanco('NU PAGAMENTOS S.A.'))?.id, 'nu')
  assert.equal(acharContaBanco(contas, identificarBanco('Itaú Unibanco')), null)
  assert.deepEqual(identificarBanco('Banco Itaú'), { chave: 'itau', nome: 'Itaú' })
  assert.equal(acharContaBanco([contas[0], contas[1], contas[3]], null)?.id, 'nu') // uma conta só no grupo
  assert.equal(acharContaBanco(contas, null), null)
  assert.equal(proximoCodigoBanco(contas), '1.1.01.003.003')
  assert.equal(proximoCodigoBanco([]), '1.1.01.003.001')
})

test('período cheio dos meses do extrato', () => {
  assert.deepEqual(periodoDoExtrato([{ data: '2026-09-15' }, { data: '2026-09-02' }]), { dataInicio: '2026-09-01', dataFim: '2026-09-30' })
  assert.deepEqual(periodoDoExtrato([{ data: '2026-01-31' }, { data: '2026-02-03' }]), { dataInicio: '2026-01-01', dataFim: '2026-02-28' })
  assert.equal(periodoDoExtrato([]), null)
})

test('transação válida e direção pela descrição', () => {
  assert.equal(transacaoValida({ data: '2026-09-01', valor: 1, tipo: 'entrada' }), true)
  assert.equal(transacaoValida({ data: '01/09/2026', valor: 1, tipo: 'entrada' }), false)
  assert.equal(transacaoValida({ data: '2026-09-01', valor: 0, tipo: 'entrada' }), false)
  assert.equal(corrigirTipoPelaDescricao({ descricao: 'Pix recebido - X', tipo: 'saida' }).tipo, 'entrada')
})

test('importação não duplica transação já gravada com espaço diferente no identificador', async () => {
  const { inserirLancamentosEmLote, normalizarReferencia } = await import('../contabilExtrato.js')
  assert.equal(normalizarReferencia('b|2026-10-30|saida|14.90|00019 238931544'), normalizarReferencia('b|2026-10-30|saida|14.90|00019238931544'))
  const gravados = []
  // client mínimo: o select de chaves já gravadas devolve a do extrato lido pela tela
  const consulta = (resultado) => {
    const q = { then: (ok) => Promise.resolve(resultado()).then(ok) }
    for (const m of ['select', 'eq', 'not', 'gte', 'lte', 'order', 'range', 'insert']) q[m] = () => q
    return q
  }
  const supabase = {
    from: (tabela) => tabela === 'partidas_contabeis' ? consulta(() => ({ error: null })) : {
      select: () => consulta(() => ({ data: [{ extrato_referencia: 'b|2026-10-30|saida|14.90|00019 238931544' }], error: null })),
      upsert: (linhas) => consulta(() => { gravados.push(...linhas); return { data: linhas.map((l, i) => ({ ...l, id: `n${i}` })), error: null } }),
    },
  }
  const itens = montarItensExtrato([
    { data: '2026-10-30', descricao: 'Pix enviado - DISTRIBUIDORA MENEZES', valor: 14.9, tipo: 'saida', identificador: '00019238931544' },
    { data: '2026-10-31', descricao: 'Pix enviado - CASA DE FRIOS', valor: 20, tipo: 'saida', identificador: '123' },
  ], { contaBancoId: 'b', contaPendenteId: 'pend' })
  const r = await inserirLancamentosEmLote(supabase, 'emp', itens)
  assert.deepEqual(r, { criados: 1, pulados: 1 })
  assert.deepEqual(gravados.map((l) => l.historico), ['Pix enviado - CASA DE FRIOS'])
})

test('extrato importado dá baixa na obrigação Extrato Bancário do mês', async () => {
  const { baixarObrigacaoExtrato, competenciasDosItens } = await import('../contabilExtrato.js')
  assert.deepEqual(competenciasDosItens([{ data: '2026-11-03' }, { data: '2026-11-30' }, { data: '2026-12-01' }]).sort(), ['11/2026', '12/2026'])
  const chamadas = []
  const obrigacoes = [
    { id: 'ext', titulo: 'Extrato Bancário', tipo: 'Extrato Bancário', competencia: '11/2026', status: 'pendente' },
    { id: 'pgdas', titulo: 'PGDAS', tipo: 'PGDAS', competencia: '11/2026', status: 'pendente' },
  ]
  const q = (tabela, resultado) => {
    const b = { then: (ok, rej) => Promise.resolve(resultado).then(ok, rej) }
    for (const m of ['select', 'eq', 'in', 'not', 'neq']) b[m] = (...a) => { chamadas.push([tabela, m, ...a]); return b }
    b.update = (patch) => { chamadas.push([tabela, 'update', patch]); return b }
    b.insert = (linhas) => { chamadas.push([tabela, 'insert', linhas]); return b }
    return b
  }
  const supabase = { from: (t) => q(t, t === 'obrigacoes' ? { data: obrigacoes, error: null } : { error: null }) }
  const r = await baixarObrigacaoExtrato(supabase, 'emp', [{ data: '2026-11-03' }])
  assert.deepEqual(r, ['11/2026'])
  const upd = chamadas.find((c) => c[0] === 'obrigacoes' && c[1] === 'update')
  assert.equal(upd[2].status, 'concluido')
  assert.deepEqual(chamadas.find((c) => c[0] === 'obrigacoes' && c[1] === 'in' && Array.isArray(c[3]) && c[3][0] === 'ext')?.[3], ['ext'])
  // sem itens com data: nada
  assert.deepEqual(await baixarObrigacaoExtrato(supabase, 'emp', []), [])
})
