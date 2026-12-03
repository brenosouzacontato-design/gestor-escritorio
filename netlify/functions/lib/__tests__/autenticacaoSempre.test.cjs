// node --test netlify/functions/lib/__tests__/autenticacaoSempre.test.cjs
// exigirEscritorio com { sempre: true }: recusa sem login mesmo com EXIGIR_AUTENTICACAO desligada.
process.env.SUPABASE_URL ||= 'http://teste.invalid'
process.env.SUPABASE_SERVICE_KEY ||= 'chave-de-teste'
delete process.env.EXIGIR_AUTENTICACAO

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { exigirEscritorio, cabecalhoInterno } = require('../autenticacao')

const evento = (headers = {}) => ({ headers })

test('sem login e sem "sempre": passa (modo de transição)', async () => {
  assert.equal(await exigirEscritorio(evento(), 'x'), null)
})

test('sem login com "sempre": 401', async () => {
  const r = await exigirEscritorio(evento(), 'x', { sempre: true })
  assert.equal(r.statusCode, 401)
})

test('segredo interno continua passando com "sempre"', async () => {
  assert.equal(await exigirEscritorio(evento(cabecalhoInterno()), 'x', { sempre: true }), null)
})

test('headersExtras vão na resposta negada', async () => {
  const r = await exigirEscritorio(evento(), 'x', { sempre: true, headersExtras: { 'Access-Control-Allow-Origin': '*' } })
  assert.equal(r.headers['Access-Control-Allow-Origin'], '*')
})
