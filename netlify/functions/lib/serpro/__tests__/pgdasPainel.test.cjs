// Declaração do Simples transmitida pelo gestor → painel do cliente
const { test } = require('node:test')
const assert = require('node:assert')
const { levarAoPainel, lerNoPainel } = require('../pgdasPainel')

function banco(declaracoes, painel = []) {
  const t = { simples_declaracoes: declaracoes, dados_gerenciais_simples: painel, clientes: [] }
  const from = (nome) => {
    const f = []
    const achar = () => t[nome].filter((l) => f.every((x) => x(l)))
    const q = {
      select: () => q, eq: (c, v) => { f.push((l) => l[c] === v); return q },
      maybeSingle: async () => ({ data: achar()[0] || null, error: null }),
      upsert: (novo) => {
        const ja = t[nome].find((l) => l.cliente_id === novo.cliente_id && l.competencia === novo.competencia)
        if (ja) Object.assign(ja, novo); else t[nome].push({ ...novo })
        return q
      },
      then: (ok, erro) => Promise.resolve({ data: achar(), error: null }).then(ok, erro),
    }
    return q
  }
  return { t, from, storage: { from: () => ({ download: async () => ({ data: new Blob(['%PDF']), error: null }) }) } }
}
const decl = (x = {}) => ({ id: 'd1', cliente_id: 'c', pa: 202611, status: 'transmitida', ambiente: 'producao', faturamento: '10000.00', total: '600.00', numero_declaracao: '11222333202611001', arquivos: { declaracao: 'integra/pgdas/d1/declaracao.pdf' }, ...x })

test('transmitida: faturamento, DAS e PDF entram na hora e a leitura é acionada', async () => {
  const sb = banco([decl()]); const disparos = []
  assert.strictEqual(await levarAoPainel(sb, decl(), { disparar: async (...a) => disparos.push(a) }), 'carregando')
  const [l] = sb.t.dados_gerenciais_simples
  assert.deepStrictEqual([l.competencia, l.faturamento_periodo, l.valor_das, l.storage_path], ['11/2026', 10000, 600, 'integra/pgdas/d1/declaracao.pdf'])
  assert.deepStrictEqual(disparos, [['declaracao-simples-email-background', { pgdas: ['d1'] }]])
})

test('buscada na Receita (sem valores): não apaga o que já estava no painel', async () => {
  const sb = banco([decl()], [{ cliente_id: 'c', competencia: '11/2026', faturamento_periodo: 5, rbt12: 9 }])
  await levarAoPainel(sb, decl({ faturamento: null, total: null }), { disparar: async () => {} })
  assert.deepStrictEqual([sb.t.dados_gerenciais_simples[0].faturamento_periodo, sb.t.dados_gerenciais_simples[0].rbt12], [5, 9])
})

test('demonstração, sem PDF e declaração já retificada não mexem no painel', async () => {
  const nova = decl({ id: 'd2', numero_declaracao: '11222333202611002' })
  const sb = banco([decl(), nova]); const disparar = async () => { throw new Error('não devia') }
  for (const d of [decl({ ambiente: 'trial' }), decl({ arquivos: {} }), decl()]) assert.strictEqual(await levarAoPainel(sb, d, { disparar }), null)
  assert.strictEqual(sb.t.dados_gerenciais_simples.length, 0)
})

test('falha no painel não vira erro da transmissão', async () => {
  const sb = banco([decl()])
  assert.strictEqual(await levarAoPainel(sb, decl(), { disparar: async () => { throw new Error('fora do ar') } }), 'parcial')
  assert.strictEqual(await levarAoPainel({ from: () => { throw new Error('banco fora') } }, decl()), 'falhou')
})

test('leitura do PDF: período, faturamento e DAS ficam os da Receita; RBT12 vem da IA', async () => {
  const sb = banco([decl()]); const original = global.fetch
  const lido = { competencia: '01/2020', faturamentoPeriodo: 1, rbt12: 120000, aliquotaEfetiva: 6, valorDas: 2, anexo: 'III', receitaPorTipo: [], historicoReceita: [], observacao: '' }
  global.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(lido) }] }), { status: 200 })
  try { await lerNoPainel(sb, 'd1', { apiKey: 'teste' }) } finally { global.fetch = original }
  const [l] = sb.t.dados_gerenciais_simples
  assert.deepStrictEqual([l.cliente_id, l.competencia, l.faturamento_periodo, l.valor_das, l.rbt12, l.aliquota_efetiva], ['c', '11/2026', 10000, 600, 120000, 6])
})
