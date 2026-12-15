// Entregas com hora marcada (lib/entregasAgendadas.js)
const test = require('node:test')
const assert = require('node:assert')
const { agendar, cancelar, vencidos, fecharTravados, executar } = require('../entregasAgendadas')
const { entregarGuia } = require('../entregaGuia')

// Banco em memória: só o que a lib usa do supabase-js
function banco(tabelas) {
  let seq = 0
  const from = (nome) => {
    const filtros = []
    let patch = null, novo = null, limite = Infinity
    const q = {
      select: () => q, order: () => q,
      limit: (n) => { limite = n; return q },
      update: (p) => { patch = p; return q },
      insert: (l) => { novo = { id: `n${++seq}`, situacao: 'agendada', ...l }; return q },
      eq: (c, v) => { filtros.push((l) => l[c] === v); return q },
      in: (c, v) => { filtros.push((l) => v.includes(l[c])); return q },
      lte: (c, v) => { filtros.push((l) => l[c] <= v); return q },
      lt: (c, v) => { filtros.push((l) => l[c] < v); return q },
      gt: (c, v) => { filtros.push((l) => l[c] > v); return q },
      maybeSingle: async () => ({ data: rodar()[0] || null, error: null }),
      then: (ok, erro) => Promise.resolve({ data: rodar(), error: null }).then(ok, erro),
    }
    const rodar = () => {
      if (novo) { tabelas[nome].push(novo); return [novo] }
      const achados = tabelas[nome].filter((l) => filtros.every((f) => f(l))).slice(0, limite)
      if (patch) achados.forEach((l) => Object.assign(l, patch))
      return achados.map((l) => ({ ...l }))
    }
    return q
  }
  return { from, tabelas }
}
const brt = (dia, h, min = 0) => new Date(Date.UTC(2026, 11, dia, h + 3, min))
const novoBanco = (agendadas = []) => banco({
  clientes: [{ id: 'c1', nome: 'Alfa', telefone: '11988887777' }, { id: 'c2', nome: 'Beta', telefone: '' }],
  documentos: [{ id: 'd1', cliente_id: 'c1', storage_path: 'x.pdf', entregue_em: null }, { id: 'd2', cliente_id: 'c2', storage_path: 'y.pdf' }],
  entregas_agendadas: agendadas,
})
const guia = (x = {}) => ({ id: 'a1', tipo: 'guia', cliente_id: 'c1', documento_id: 'd1', situacao: 'agendada', criado_em: brt(14, 10).toISOString(), executar_em: brt(15, 8).toISOString(), ...x })
const deps = (status = 200) => {
  const envios = []
  const corpo = status === 200 ? { destino: '5511988887777', guias: [], documentos: [] } : { error: 'WhatsApp fora' }
  return { envios, entregarGuia: async (_, p) => { envios.push(p); return { status, corpo } },
    entregarPainel: async (_, p) => { if (!p.simular) envios.push(p); return { status, corpo } } }
}

test('agendar: grava em Brasília e, repetindo, troca o horário', async () => {
  const db = novoBanco()
  const a = await agendar(db, { tipo: 'guia', documentoId: 'd1', quando: '2026-12-15T08:00' }, { agora: brt(14, 10) })
  assert.equal(a.executar_em, '2026-12-15T11:00:00.000Z')
  assert.equal(a.cliente_id, 'c1')
  await agendar(db, { tipo: 'guia', documentoId: 'd1', quando: '2026-12-16T09:00' }, { agora: brt(14, 10) })
  assert.equal(db.tabelas.entregas_agendadas.length, 1)
  assert.equal(db.tabelas.entregas_agendadas[0].executar_em, '2026-12-16T12:00:00.000Z')
})

test('agendar recusa passado, empresa sem WhatsApp e silêncio sem confirmação', async () => {
  const db = novoBanco(); const op = { agora: brt(14, 10) }
  await assert.rejects(agendar(db, { tipo: 'guia', documentoId: 'd1', quando: '2026-12-14T09:00' }, op), /já passou/)
  await assert.rejects(agendar(db, { tipo: 'guia', documentoId: 'd2', quando: '2026-12-15T08:00' }, op), /sem WhatsApp/)
  const noite = { tipo: 'painel', clienteId: 'c1', quando: '2026-12-15T22:00' }
  await assert.rejects(agendar(db, noite, op), (e) => e.extra.silencio === true)
  assert.equal((await agendar(db, { ...noite, forcar: true }, op)).tipo, 'painel')
})

test('envia só na hora e uma vez, mesmo com duas rodadas juntas', async () => {
  const db = novoBanco([guia()]); const d = deps()
  await executar(db, { agora: () => brt(15, 7, 59), deps: d })
  assert.equal(d.envios.length, 0)
  await Promise.all([executar(db, { agora: () => brt(15, 8), deps: d }), executar(db, { agora: () => brt(15, 8), deps: d })])
  assert.equal(d.envios.length, 1)
  assert.equal(db.tabelas.entregas_agendadas[0].situacao, 'enviada')
})

test('já entregue antes da hora: cancela em vez de repetir', async () => {
  const db = novoBanco([guia()]); const d = deps()
  db.tabelas.documentos[0].entregue_em = brt(14, 15).toISOString()
  await executar(db, { agora: () => brt(15, 8), deps: d })
  assert.equal(d.envios.length, 0)
  assert.equal(db.tabelas.entregas_agendadas[0].situacao, 'cancelada')
})

test('falha fica registrada; cancelada não sai; travada vira erro', async () => {
  const db = novoBanco([guia(), guia({ id: 'a2' }), guia({ id: 'a3', situacao: 'processando', executado_em: brt(15, 7).toISOString() })])
  const d = deps(502)
  await cancelar(db, 'a2')
  await fecharTravados(db, brt(15, 8))
  await executar(db, { agora: () => brt(15, 8), deps: d })
  assert.deepEqual(db.tabelas.entregas_agendadas.map((a) => a.situacao), ['erro', 'cancelada', 'erro'])
  assert.match(db.tabelas.entregas_agendadas[0].mensagem, /WhatsApp fora/)
  assert.equal(d.envios.length, 1)
})

test('silêncio: atrasada espera as 7h; marcada de propósito para a noite sai', async () => {
  const db = novoBanco([guia({ executar_em: brt(15, 18, 58).toISOString() }), guia({ id: 'a2', executar_em: brt(15, 20).toISOString() })])
  assert.deepEqual((await vencidos(db, brt(15, 20, 5))).map((a) => a.id), ['a2'])
  assert.equal((await vencidos(db, brt(16, 7))).length, 2)
})

test('trava: guia ligada à obrigação de outra empresa não é enviada', async () => {
  const db = banco({ documentos: [{ id: 'd1', cliente_id: 'c1', storage_path: 'x', clientes: { nome: 'Alfa', telefone: '11988887777' }, obrigacoes: { cliente_id: 'c2' } }] })
  const r = await entregarGuia(db, { documentoId: 'd1' })
  assert.equal(r.status, 409)
  assert.match(r.corpo.error, /é de outra/)
})

test('empresa excluída depois de agendar: não envia e cancela', async () => {
  const db = novoBanco([guia()])
  db.tabelas.clientes[0].ativo = false
  const d = deps()
  const r = await executar(db, { agora: () => brt(15, 9), deps: d })
  assert.deepStrictEqual([r.canceladas, d.envios.length, db.tabelas.entregas_agendadas[0].situacao], [1, 0, 'cancelada'])
  assert.match(db.tabelas.entregas_agendadas[0].mensagem, /excluída/)
})
