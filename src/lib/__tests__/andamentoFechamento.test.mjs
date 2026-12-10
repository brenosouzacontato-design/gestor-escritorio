import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diasAte, pendenciasEmpresa, faltaEntregarEmpresa, ordenarAndamento, tomPendencia, contagensFechamento, tarefaDaCompetencia } from '../andamentoFechamento.js'

const hoje = new Date(2026, 11, 7, 15, 30) // 07/12/2026, à tarde

test('diasAte conta dias inteiros a partir de hoje', () => {
  assert.equal(diasAte('2026-12-07', hoje), 0)
  assert.equal(diasAte('2026-12-10', hoje), 3)
  assert.equal(diasAte('2026-12-05', hoje), -2)
  assert.equal(diasAte(null, hoje), null)
  assert.equal(diasAte('lixo', hoje), null)
})

test('pendências: só pendente/vencido, em ordem de vencimento, sem data no fim', () => {
  const l = pendenciasEmpresa([
    { id: 1, titulo: 'Balancete', status: 'pendente', vencimento: '2026-12-31' },
    { id: 2, titulo: 'DAS', status: 'vencido', vencimento: '2026-12-05' },
    { id: 3, titulo: 'Folha', status: 'concluido', vencimento: '2026-12-01' },
    { id: 4, titulo: 'Extrato', status: 'pendente', vencimento: null, responsavel: 'Cliente' },
    { id: 5, titulo: 'ISS', status: 'pendente', vencimento: '2026-12-10' },
    { id: 6, titulo: 'N/A', status: 'nao_aplica', vencimento: '2026-12-02' },
  ], hoje)
  assert.deepEqual(l.map((p) => p.titulo), ['DAS', 'ISS', 'Balancete', 'Extrato'])
  assert.deepEqual(l.map((p) => p.tom), ['vencida', 'breve', 'prazo', 'cliente'])
})

test('tom: vencida pelo status mesmo com data futura', () => {
  assert.equal(tomPendencia({ dias: 10, vencida: true }), 'vencida')
  assert.equal(tomPendencia({ dias: 2, cliente: true }), 'breve')
})

test('falta entregar: ignora entregues/abertas, marca falha e ordena', () => {
  const l = faltaEntregarEmpresa([
    { id: 'a', titulo: 'FGTS', vencimento: '2026-12-20' },
    { id: 'b', titulo: 'DAS', vencimento: '2026-12-20', entregue_em: '2026-12-06' },
    { id: 'c', titulo: 'DCTFWeb', vencimento: '2026-12-15', entrega_erro: 'sem WhatsApp' },
    { id: 'd', titulo: 'ISS', aberto_em: '2026-12-06' },
    { id: 'e', obrigacoes: { titulo: 'Folha', vencimento: '2026-12-08' }, arquivo_rotulo: 'Recibo' },
  ], hoje)
  assert.deepEqual(l.map((g) => g.titulo), ['Folha · Recibo', 'DCTFWeb', 'FGTS'])
  assert.equal(l[1].falhou, true)
  assert.equal(l[0].dias, 1)
})

test('ordenação por próximo vencimento e por falta entregar', () => {
  const linha = (nome, pend, ent, pct = 50) => ({ nome, pct, pendencias: pend.map((dias) => ({ dias })), faltaEntregar: ent.map((dias) => ({ dias })) })
  const linhas = [linha('B', [5], []), linha('A', [], [2]), linha('C', [-1], [9], 10)]
  assert.deepEqual(ordenarAndamento(linhas, 'venc').map((l) => l.nome), ['C', 'B', 'A'])
  assert.deepEqual(ordenarAndamento(linhas, 'entregar').map((l) => l.nome), ['A', 'C', 'B'])
  assert.deepEqual(ordenarAndamento(linhas, 'pct').map((l) => l.nome), ['C', 'A', 'B'])
  assert.deepEqual(ordenarAndamento(linhas, 'nome').map((l) => l.nome), ['A', 'B', 'C'])
})

test('status geral vem primeiro: a entregar, aguardando cliente, entregue', () => {
  const linhas = [
    { nome: 'A', status: 'entregue', pct: 0, pendencias: [], faltaEntregar: [] },
    { nome: 'B', status: 'aguardando_cliente', pct: 0, pendencias: [], faltaEntregar: [] },
    { nome: 'C', status: 'a_entregar', pct: 0, pendencias: [], faltaEntregar: [] },
  ]
  assert.deepEqual(ordenarAndamento(linhas, 'nome').map((l) => l.nome), ['C', 'B', 'A'])
})

test('contagens da linha: atividades, obrigações, docs entregues e vistos', () => {
  const c = contagensFechamento({
    obrigacoes: [{ status: 'concluido' }, { status: 'nao_aplica' }, { status: 'pendente' }, { status: 'vencido' }],
    tarefas: [{ concluida: true }, { concluida: false }],
    guias: [{}, { entregue_em: 'x' }, { entregue_em: 'x', visto_em: 'y' }, { aberto_em: 'z' }, { entrega_erro: 'e' }],
  })
  assert.deepEqual(c, { atividades: [1, 2], obrigacoes: [2, 4], docsEntregues: [3, 5], docsVistos: [2, 5] })
})

test('tarefa da competência: marcada, aberta sem competência ou concluída no mês', () => {
  assert.equal(tarefaDaCompetencia({ competencia: '11/2026', concluida: true }, '11/2026'), true)
  assert.equal(tarefaDaCompetencia({ competencia: '10/2026', concluida: false }, '11/2026'), false)
  assert.equal(tarefaDaCompetencia({ concluida: false }, '11/2026'), true)
  assert.equal(tarefaDaCompetencia({ concluida: true, vencimento: '2026-11-20' }, '11/2026'), true)
  assert.equal(tarefaDaCompetencia({ concluida: true, vencimento: '2026-10-20' }, '11/2026'), false)
})
