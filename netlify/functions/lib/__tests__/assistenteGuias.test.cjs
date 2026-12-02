// Recálculo de guias no assistente do grupo ANALISTA JR (lib/assistenteGuias.js, pelo
// lib/assistenteWhatsapp.js): menu 7 (DAS) e 8 (DARF) até o pedido para o Integra Contador.
const test = require('node:test')
const assert = require('node:assert/strict')
const a = require('../assistenteWhatsapp')
const g = require('../assistenteGuias')

const clientes = [
  { id: 'c1', nome: 'Padaria Pão Bom', cnpj: '11.222.333/0001-81', regime: 'Simples Nacional' },
  { id: 'c2', nome: 'Padaria Central', cnpj: '22333444000155', regime: 'Simples Nacional' },
  { id: 'c3', nome: 'Construtora Alfa', cnpj: '33444555000166', regime: 'Lucro Presumido' },
  { id: 'c4', nome: 'Monica MEI', cnpj: '44555666000177', regime: 'MEI' },
  { id: 'c5', nome: 'Sem CNPJ', cnpj: '', regime: 'Simples Nacional' },
]
const ctx = { empresas: [], cadastros: {}, clientes, hoje: '2026-12-01', hora: '10:00' } // terça

function conversar(...msgs) {
  let estado = null
  let r
  for (const m of msgs) { r = a.passo(estado, m, ctx); estado = r.estado }
  return r
}

test('menu mostra as opções 7 e 8', () => {
  const r = conversar('oi')
  assert.match(r.mensagens[0], /\*7\* · 🧮 Recalcular DAS do Simples/)
  assert.match(r.mensagens[0], /\*8\* · 🧮 Recalcular DARF/)
})

test('DAS: só Simples com CNPJ; empresa → competência → pagamento → prévia → gerar', () => {
  let r = conversar('oi', '7')
  assert.equal(r.estado.etapa, 'g_empresa')
  assert.match(r.mensagens[0], /Padaria Central/)
  assert.doesNotMatch(r.mensagens[0], /Construtora|Monica|Sem CNPJ/)
  r = conversar('oi', '7', 'padaria')
  assert.match(r.mensagens[0], /Qual delas/)
  r = conversar('oi', '7', 'padaria', '2')
  assert.equal(r.estado.cliente_id, 'c1') // ordem alfabética: Central, Pão Bom
  assert.match(r.mensagens[0], /\*1\* · 11\/2026/)
  r = conversar('oi', '7', 'pão bom', '1')
  assert.equal(r.estado.periodo, '11/2026')
  assert.equal(r.estado.etapa, 'g_pagamento')
  r = conversar('oi', '7', 'pão bom', '08/2026', '1')
  assert.equal(r.estado.etapa, 'g_confirmar')
  assert.match(r.mensagens[0], /Competência: 08\/2026/)
  assert.match(r.mensagens[0], /Pagamento em: 01\/12\/2026/)
  r = conversar('oi', '7', 'pão bom', '08/2026', '1', '2')
  assert.equal(r.estado, null)
  assert.deepEqual(r.acao, { tipo: 'guia', pedido: {
    tipo: 'das', cliente_id: 'c1', empresa_nome: 'Padaria Pão Bom', documentos: true, periodo: '08/2026', data_consolidacao: '2026-12-01',
  } })
})

test('DAS: recusa competência do mês corrente, data passada e fim de semana', () => {
  assert.match(conversar('oi', '7', 'central', '12/2026').mensagens[0], /mês já encerrado/)
  assert.match(conversar('oi', '7', 'central', '1', '30/11').mensagens[0], /não pode ser passada/)
  assert.match(conversar('oi', '7', 'central', '1', '05/12').mensagens[0], /fim de semana/)
  assert.equal(conversar('oi', '7', 'central', '1', '04/12').estado.pagamento, '2026-12-04')
})

test('DARF: todas as empresas com CNPJ; código → período → valor → vencimento → pagamento', () => {
  let r = conversar('oi', '8')
  assert.match(r.mensagens[0], /Construtora Alfa/)
  r = conversar('oi', '8', 'alfa', '2089')
  assert.equal(r.estado.codigo, '2089-01')
  r = conversar('oi', '8', 'alfa', '2089', '3T/2026')
  assert.equal(r.estado.tipo_pa, 'TR')
  assert.equal(r.estado.periodo, '03/2026')
  r = conversar('oi', '8', 'alfa', '2089', '3T/2026', '1.250,00', '31/10/2026', '1')
  assert.equal(r.estado.etapa, 'g_confirmar')
  assert.match(r.mensagens[0], /Principal: R\$\s1\.250,00/)
  r = conversar('oi', '8', 'alfa', '2089', '3T/2026', '1.250,00', '31/10/2026', '1', '1')
  assert.equal(r.acao.tipo, 'guia')
  assert.deepEqual(r.acao.pedido.form, {
    codigo_receita: '2089-01', tipo_pa: 'TR', periodo: '03/2026', valor: '1250.00', vencimento: '2026-10-31', data_consolidacao: '2026-12-01',
  })
  assert.equal(r.acao.pedido.documentos, false)
})

test('voltar, sair e "não" na prévia', () => {
  assert.equal(conversar('oi', '7', 'central', 'voltar').estado.etapa, 'menu')
  assert.equal(conversar('oi', '8', 'sair').estado, null)
  const r = conversar('oi', '7', 'central', '1', '1', 'não')
  assert.equal(r.estado, null)
  assert.equal(r.acao, undefined)
})

test('precisa: o webhook só carrega as empresas quando o passo usa', () => {
  assert.equal(a.precisa(null, 'oi'), null)
  assert.equal(a.precisa({ etapa: 'menu' }, '7'), 'clientes')
  assert.equal(a.precisa({ etapa: 'menu' }, '1'), 'nfse')
  assert.equal(a.precisa({ etapa: 'menu' }, '3'), null)
  assert.equal(a.precisa({ etapa: 'g_periodo', fluxo: 'das' }, '1'), 'clientes')
})

test('leitores de período, código e data', () => {
  assert.deepEqual(g.lerPeriodoDarf('1º tri 2026'), { tipo_pa: 'TR', periodo: '01/2026', rotulo: '1º trimestre de 2026' })
  assert.equal(g.lerPeriodoDarf('2025').tipo_pa, 'AN')
  assert.equal(g.lerPeriodoDarf('8/26').periodo, '08/2026')
  assert.equal(g.lerCodigo('2172 01'), '2172-01')
  assert.equal(g.lerCodigo('21'), null)
  assert.equal(g.lerData('15/12', '2026-12-01'), '2026-12-15')
  assert.equal(g.lerData('15/12', '2026-12-01', { passado: true }), '2025-12-15')
  assert.equal(g.lerData('31/02/2026', '2026-12-01'), null)
  assert.equal(g.mesAnterior('2026-01-10'), '12/2025')
})

test('muitas empresas: sempre a lista numerada de todas; o número vale para ela', () => {
  const muitas = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, nome: `Empresa ${String(i + 1).padStart(2, '0')}`, cnpj: `${String(10000000000000 + i)}`, regime: 'Simples Nacional' }))
  const c = { ...ctx, clientes: muitas }
  let r = a.passo(a.passo(null, 'oi', c).estado, '7', c)
  assert.match(r.mensagens[0], /\*40\* · Empresa 40/)
  r = a.passo(r.estado, '33', c)
  assert.equal(r.estado.cliente_id, 'm32')
})
