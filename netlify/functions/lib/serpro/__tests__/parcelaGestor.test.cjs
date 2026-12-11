const { test } = require('node:test')
const assert = require('node:assert')
const { vencimentoDaParcela, competenciasDaParcela, obrigacaoCombina, escolherObrigacao, ligarParcelaAoGestor } = require('../parcelaGestor')

test('vencimento: último dia útil do mês da parcela', () => {
  assert.strictEqual(vencimentoDaParcela('12/2026'), '2026-12-31') // quinta
  assert.strictEqual(vencimentoDaParcela('01/2027'), '2027-01-29') // 31 é domingo → sexta 29
  assert.strictEqual(vencimentoDaParcela('xx'), null)
})

test('competências: mês anterior (fechamento) e depois o próprio mês', () => {
  assert.deepStrictEqual(competenciasDaParcela('12/2026'), ['11/2026', '12/2026'])
  assert.deepStrictEqual(competenciasDaParcela('01/2027'), ['12/2026', '01/2027'])
})

test('obrigação certa: Simples ≠ Simplificado RFB, MEI só para MEI', () => {
  assert.ok(obrigacaoCombina('PARCSN', { titulo: 'PARCELAMENTO SIMPLES' }))
  assert.ok(!obrigacaoCombina('PARCSN', { titulo: 'PARCELAMENTO SIMPLIFICADO RFB' }))
  assert.ok(!obrigacaoCombina('PARCSN', { titulo: 'PARCELAMENTO MEI' }))
  assert.ok(obrigacaoCombina('PARCMEI', { tipo: 'PARCELAMENTO MEI' }))
  assert.ok(!obrigacaoCombina('PARCSN', { titulo: '2º parcela 13 salario' }))
})

// caso real da A.T.O.S: parcela 12/2026, obrigação PARCELAMENTO SIMPLES 11/2026 em aberto
const obrigacoesAtos = [
  { id: 'simples-11', titulo: 'PARCELAMENTO SIMPLES', tipo: 'PARCELAMENTO SIMPLES', competencia: '11/2026' },
  { id: '13-12', titulo: '2º parcela 13 salario', tipo: '2º parcela 13 salario', competencia: '12/2026' },
]

test('escolhe a obrigação do fechamento; ambígua não liga', () => {
  assert.strictEqual(escolherObrigacao('PARCSN', '12/2026', obrigacoesAtos), 'simples-11')
  assert.strictEqual(escolherObrigacao('PARCSN', '12/2026', [...obrigacoesAtos, { ...obrigacoesAtos[0], id: 'dup' }]), null)
  assert.strictEqual(escolherObrigacao('PARCSN', '12/2026', [{ ...obrigacoesAtos[0], competencia: '12/2026' }]), obrigacoesAtos[0].id)
})

// Supabase de mentira: guarda o que foi gravado
function sbFalso({ parcelamentos = [], obrigacoes = [] } = {}) {
  const gravado = { insert: [], update: [] }
  const consulta = (tabela) => {
    const filtros = []
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (c, v) => { filtros.push((r) => r[c] === v); return q },
      in: (c, vs) => { filtros.push((r) => vs.includes(r[c])); return q },
      insert: (row) => { gravado.insert.push({ tabela, row }); q._ret = { ...row, id: `${tabela}-novo` }; return q },
      update: (patch) => { gravado.update.push({ tabela, patch }); q._ret = { ...parcelamentos[0], ...patch }; return q },
      single: async () => ({ data: q._ret, error: null }),
      then: (ok) => ok({ data: (tabela === 'parcelamentos' ? parcelamentos : obrigacoes).filter((r) => filtros.every((f) => f(r))), error: null }),
    }
    return q
  }
  return { from: consulta, gravado }
}

const guia = { sistema: 'PARCSN', referencia: '12/2026', total: '1287.68' }
const cliente = { id: 'c1', nome: 'A.T.O.S', cnpj: '61.247.876/0001-21' }

test('parcelamento novo: cadastra, cria tarefa e liga à obrigação', async () => {
  const sb = sbFalso({ obrigacoes: obrigacoesAtos.map((o) => ({ ...o, cliente_id: 'c1', status: 'pendente' })) })
  const r = await ligarParcelaAoGestor(sb, guia, cliente)
  assert.deepStrictEqual(r.avisos, [])
  assert.strictEqual(r.tarefaCriada, true)
  assert.deepStrictEqual(r.campos, { vencimento_guia: '2026-12-31', obrigacao_id: 'simples-11', parcelamento_id: 'parcelamentos-novo' })
  const parc = sb.gravado.insert.find((i) => i.tabela === 'parcelamentos').row
  assert.strictEqual(parc.origem, 'PARCSN')
  assert.strictEqual(parc.documento_devedor, '61247876000121')
  assert.strictEqual(parc.valor_parcela, 1287.68)
  assert.ok(sb.gravado.insert.some((i) => i.tabela === 'tarefas'))
})

test('parcelamento já cadastrado: só atualiza, sem tarefa nova', async () => {
  const sb = sbFalso({ parcelamentos: [{ id: 'p1', origem: 'PARCSN', documento_devedor: '61247876000121', cliente_id: 'c1', status: 'ativo', ultima_guia_vencimento: '2026-11-30' }] })
  const r = await ligarParcelaAoGestor(sb, guia, cliente)
  assert.strictEqual(r.tarefaCriada, false)
  assert.strictEqual(r.parcelamentoId, 'p1')
  assert.strictEqual(sb.gravado.update[0].patch.ultima_guia_vencimento, '2026-12-31')
  assert.ok(!sb.gravado.insert.some((i) => i.tabela === 'tarefas'))
  assert.deepStrictEqual(r.avisos, ['nenhuma obrigação de parcelamento em aberto para ligar a guia'])
})
