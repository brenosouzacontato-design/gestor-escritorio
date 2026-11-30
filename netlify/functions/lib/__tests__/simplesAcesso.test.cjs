const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')

process.env.SUPABASE_URL = 'http://teste.invalid'
process.env.SUPABASE_SERVICE_KEY = 'chave-de-teste'
process.env.NFSE_CERT_KEY = Buffer.alloc(32, 7).toString('base64')

const { cpfValido, codigoValido } = require('../simplesAcesso')
const aut = require('../autenticacao')
const auth = require('../nfse/auth')

const ID = '11111111-1111-4111-8111-111111111111'
const CPF = '52998224725' // fictício, com dígitos válidos
const CODIGO = '123456789012'

// banco e login de mentira, no lugar dos módulos que a function usa
let linha = null
let logado = true
aut.usuarioEscritorio = async () => (logado ? { id: 'u' } : null)
auth.supabaseServico = () => ({
  from: (tabela) => {
    let campos = null
    const q = {
      select: (c) => { campos = c; return q },
      eq: () => q,
      maybeSingle: async () => ({ data: tabela === 'clientes' ? { cnpj: '11.222.333/0001-81' } : linha }),
      upsert: async (l) => { linha = l; return { data: null } },
      update: (patch) => { if (linha) linha = { ...linha, ...patch }; return q },
      delete: () => { linha = null; return q },
      then: (r) => r({ data: linha ? [Object.fromEntries(Object.entries(linha).filter(([k]) => !campos || campos.split(',').includes(k)))] : [] }),
    }
    return q
  },
})
const { handler } = require(path.join('..', '..', 'simples-acesso.js'))
const chamar = async (corpo, headers = {}) => {
  const r = await handler({ httpMethod: 'POST', headers, body: JSON.stringify(corpo) })
  return { status: r.statusCode, corpo: JSON.parse(r.body), bruto: r.body }
}

test('valida CPF e código', () => {
  assert.ok(cpfValido('529.982.247-25'))
  assert.ok(!cpfValido('52998224724'))
  assert.ok(!cpfValido('11111111111'))
  assert.ok(codigoValido(CODIGO))
  assert.ok(!codigoValido('12345'))
})

test('salva cifrado e a listagem não devolve CPF nem código', async () => {
  assert.equal((await chamar({ acao: 'salvar', cliente_id: ID, cpf: CPF, codigo: CODIGO })).status, 200)
  assert.ok(!JSON.stringify(linha).includes(CPF) && !JSON.stringify(linha).includes(CODIGO))
  const r = await chamar({ acao: 'listar' })
  assert.equal(r.corpo.acessos[0].cpf_final, '25')
  assert.ok(!/cifrado/.test(r.bruto) && !r.bruto.includes(CODIGO))
})

test('a credencial só sai para o robô', async () => {
  assert.equal((await chamar({ acao: 'credencial', cliente_id: ID })).status, 403)
  const r = await chamar({ acao: 'credencial', cliente_id: ID }, aut.cabecalhoInterno())
  assert.deepEqual(r.corpo, { cpf: CPF, codigo: CODIGO })
  assert.equal((await chamar({ acao: 'excluir', cliente_id: ID }, aut.cabecalhoInterno())).status, 403)
  assert.equal((await chamar({ acao: 'credencial', cliente_id: ID }, { 'x-segredo-interno': 'x' })).status, 403)
})

test('sem login não entra', async () => {
  logado = false
  assert.equal((await chamar({ acao: 'listar' })).status, 401)
  assert.equal((await chamar({ acao: 'credencial', cliente_id: ID })).status, 401)
  logado = true
})

test('recusa dado errado e testa/exclui', async () => {
  assert.equal((await chamar({ acao: 'salvar', cliente_id: ID, cpf: '1', codigo: CODIGO })).status, 400)
  assert.equal((await chamar({ acao: 'salvar', cliente_id: ID, cpf: CPF, codigo: '1' })).status, 400)
  assert.equal((await chamar({ acao: 'testar', cliente_id: ID })).status, 200)
  assert.equal(linha.status, 'na_fila')
  await chamar({ acao: 'excluir', cliente_id: ID })
  assert.equal((await chamar({ acao: 'testar', cliente_id: ID })).status, 404)
})
