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

// ─── Régua única do fechamento ───────────────────────────────────────────────
import { estadoObrigacao, resumoEmpresa, ultimaMudanca, diasUteisDoMes, concluidasRecentes, textoPrazo } from '../andamentoFechamento.js'

test('estado da obrigação junta status e guias', () => {
  const o = (status, vencimento = '2026-12-20') => ({ id: 1, status, vencimento })
  assert.equal(estadoObrigacao(o('nao_aplica'), [], hoje).estado, 'na')
  assert.equal(estadoObrigacao(o('pendente'), [], hoje).estado, 'pendente')
  assert.equal(estadoObrigacao(o('pendente', '2026-12-05'), [], hoje).estado, 'vencida')
  assert.equal(estadoObrigacao(o('vencido'), [], hoje).estado, 'vencida')
  assert.equal(estadoObrigacao(o('concluido'), [], hoje).estado, 'concluida')
  assert.equal(estadoObrigacao(o('concluido'), [{}], hoje).estado, 'pronta')
  assert.equal(estadoObrigacao(o('concluido'), [{ entrega_erro: 'x' }], hoje).estado, 'falhou')
  assert.equal(estadoObrigacao(o('concluido'), [{ entregue_em: 'x' }, { aberto_em: 'x' }], hoje).estado, 'enviada')
  assert.equal(estadoObrigacao(o('concluido'), [{ aberto_em: 'x' }], hoje).estado, 'vista')
})

test('etapa da empresa anda pela régua', () => {
  const ob = (id, status) => ({ id, titulo: 'O' + id, status, vencimento: '2026-12-20' })
  const r = (obrigacoes, guias = [], marcadoEntregue = false) => resumoEmpresa({ obrigacoes, guias, marcadoEntregue, hoje })
  assert.equal(r([]).etapa, null)
  assert.equal(r([ob(1, 'pendente'), ob(2, 'nao_aplica')]).etapa, 'a_fazer')
  assert.equal(r([ob(1, 'pendente'), ob(2, 'concluido')]).etapa, 'producao')
  assert.equal(r([ob(1, 'concluido')], [{ obrigacao_id: 1 }]).etapa, 'pronto')
  assert.equal(r([ob(1, 'concluido'), ob(2, 'concluido')], [{ obrigacao_id: 1, entregue_em: 'x' }]).etapa, 'entregue')
  assert.equal(r([ob(1, 'concluido'), ob(2, 'concluido')], [{ obrigacao_id: 1, aberto_em: 'x' }]).etapa, 'visto')
  assert.equal(r([ob(1, 'concluido')]).etapa, 'entregue') // sem guia: nada a enviar
  const manual = r([ob(1, 'pendente')], [], true)
  assert.deepEqual([manual.etapa, manual.manual], ['a_fazer', true]) // a marcação não esconde o que falta
})

test('o que falta: vencida, falha, breve, enviar e prazo nessa ordem', () => {
  const res = resumoEmpresa({ hoje, obrigacoes: [
    { id: 1, titulo: 'Balancete', status: 'pendente', vencimento: '2026-12-31' },
    { id: 2, titulo: 'DAS', status: 'concluido', vencimento: '2026-12-20' },
    { id: 3, titulo: 'ISS', status: 'pendente', vencimento: '2026-12-08' },
    { id: 4, titulo: 'FGTS', status: 'concluido', vencimento: '2026-12-20' },
    { id: 5, titulo: 'DCTFWeb', status: 'pendente', vencimento: '2026-12-01' },
  ], guias: [{ obrigacao_id: 2 }, { obrigacao_id: 4, entrega_erro: 'sem WhatsApp' }] })
  assert.deepEqual(res.faltam.map((f) => f.texto), [
    'DCTFWeb · venceu 01/12', 'FGTS · envio falhou', 'ISS · vence amanhã', 'DAS · pronta, enviar', 'Balancete · vence 31/12',
  ])
  assert.deepEqual([res.vencidas, res.falhas, res.breve, res.prontas, res.total], [1, 1, 1, 2, 5])
  assert.equal(res.celulas.DAS.estado, 'pronta')
})

test('textoPrazo', () => {
  assert.equal(textoPrazo(0, '2026-12-07'), 'vence hoje')
  assert.equal(textoPrazo(null, null), '')
})

test('última mudança pega o mais recente', () => {
  const u = ultimaMudanca({
    obrigacoes: [{ titulo: 'DAS', status: 'concluido', updated_at: '2026-12-06T10:00:00Z' }, { titulo: 'ISS', status: 'pendente', updated_at: '2026-12-07T10:00:00Z' }],
    guias: [{ titulo: 'FGTS', entregue_em: '2026-12-06T12:00:00Z' }],
  })
  assert.equal(u.texto, 'FGTS enviada')
  assert.equal(ultimaMudanca({}), null)
})

test('dias úteis e concluídas recentes', () => {
  assert.deepEqual(diasUteisDoMes(hoje), [5, 23]) // dezembro/2026, até seg 07
  const r = concluidasRecentes([
    { status: 'concluido', updated_at: new Date(2026, 11, 7, 9).toISOString() },
    { status: 'concluido', updated_at: new Date(2026, 11, 3, 9).toISOString() },
    { status: 'concluido', updated_at: new Date(2026, 10, 20).toISOString() },
    { status: 'pendente', updated_at: new Date(2026, 11, 7, 9).toISOString() },
  ], hoje)
  assert.deepEqual(r, { hoje: 1, semana: 2 })
})

test('entrega pelo painel: ocultos não seguram, visto conta como vista e o canal aparece', () => {
  const hoje = new Date('2026-12-16T12:00:00')
  const ob = { status: 'concluido', vencimento: '2026-12-20' }
  // guia entregue pelo painel + declaração oculta nunca enviada → enviada, via painel
  let r = estadoObrigacao(ob, [
    { entregue_em: '2026-12-10T10:00:00Z', entrega_canal: 'painel' },
    { painel_exibicao: 'oculto' },
  ], hoje)
  assert.equal(r.estado, 'enviada')
  assert.equal(r.viaPainel, true)
  assert.equal(r.entregueEm, '2026-12-10T10:00:00Z')
  // só oculto → nada a enviar
  assert.equal(estadoObrigacao(ob, [{ painel_exibicao: 'oculto' }], hoje).estado, 'concluida')
  // cliente abriu o painel depois da entrega → vista
  r = estadoObrigacao(ob, [{ entregue_em: '2026-12-10T10:00:00Z', entrega_canal: 'painel', visto_em: '2026-12-11T09:00:00Z' }], hoje)
  assert.equal(r.estado, 'vista')
  assert.equal(r.vistaEm, '2026-12-11T09:00:00Z')
  // WhatsApp não é via painel
  assert.equal(estadoObrigacao(ob, [{ entregue_em: 'x', entrega_canal: 'whatsapp' }], hoje).viaPainel, false)
  // falta entregar e contagens ignoram o oculto
  assert.deepEqual(faltaEntregarEmpresa([{ id: 'd', painel_exibicao: 'oculto' }], hoje), [])
  assert.deepEqual(contagensFechamento({ guias: [{ painel_exibicao: 'oculto' }, { entregue_em: 'x' }] }).docsEntregues, [1, 1])
  // última mudança diz que foi pelo painel
  assert.match(ultimaMudanca({ guias: [{ titulo: 'PGDAS', entregue_em: '2026-12-10T10:00:00Z', entrega_canal: 'painel' }] }).texto, /entregue pelo painel/)
})
