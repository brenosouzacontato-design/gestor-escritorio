import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  pedidoDoParcelamento, pedidoDoIntegra, tarefasPorParcelamento, faltamNoOneflow, chaveIntegra,
} from '../parcelamentosOneflow.js'

const pgfn = {
  id: 'p1', cliente_id: 'c1', status: 'ativo', origem: 'PGFN', conta: '014305206',
  nome_devedor: 'NEURO LTDA', documento_devedor: '11222333000181',
  total_parcelas: 60, parcela_atual: 12, valor_parcela: 310.5, ultima_guia_vencimento: '2026-11-30',
}

test('instrução do parcelamento do gestor leva os dados, a marca e a parada antes de salvar', () => {
  const r = pedidoDoParcelamento(pgfn)
  assert.equal(r.chave, 'p1')
  assert.equal(r.titulo, 'Cadastrar parcelamento PGFN 014305206 no OneFlow')
  assert.match(r.instrucao, /\[parcelamento:p1\]/)
  assert.match(r.instrucao, /Número \/ conta: 014305206/)
  assert.match(r.instrucao, /11\.222\.333\/0001-81/)
  assert.match(r.instrucao, /Parcelas: 12 de 60/)
  assert.match(r.instrucao, /R\$\s?310,50/)
  assert.match(r.instrucao, /Vencimento da última guia: 30\/11\/2026/)
  assert.match(r.instrucao, /pare antes de salvar/)
  assert.doesNotMatch(r.instrucao, /Data de início|Observação|null|undefined/)
})

test('parcelamento achado no Integra usa chave da empresa + sistema', () => {
  const r = pedidoDoIntegra('c1', { sistema: 'PARCSN', nome: 'Parcelamento ordinário do Simples Nacional', parcelas: [{ parcela: '11/2026', valor: 200 }] })
  assert.equal(r.chave, chaveIntegra('c1', 'PARCSN'))
  assert.match(r.instrucao, /\[parcelamento:integra:c1:PARCSN\]/)
  assert.match(r.instrucao, /11\/2026 R\$\s?200,00/)
})

test('tarefas: erro e cancelada não contam; vale a mais recente', () => {
  const m = tarefasPorParcelamento([
    { instrucao: 'x [parcelamento:p1]', status: 'erro', criado_em: '2026-12-03' },
    { instrucao: 'x [parcelamento:p1]', status: 'ok', criado_em: '2026-12-01' },
    { instrucao: 'x [parcelamento:p2]', status: 'cancelada', criado_em: '2026-12-02' },
    { instrucao: 'sem marca', status: 'ok' },
  ])
  assert.deepEqual(Object.keys(m), ['p1'])
  assert.equal(m.p1.status, 'ok')
  const faltam = faltamNoOneflow([pgfn, { ...pgfn, id: 'p2' }, { ...pgfn, id: 'p3', status: 'quitado' }, { ...pgfn, id: 'p4', cliente_id: null }], m)
  assert.deepEqual(faltam.map((p) => p.id), ['p2'])
})
