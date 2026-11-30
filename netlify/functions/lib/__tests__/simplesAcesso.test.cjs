const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')

process.env.SUPABASE_URL = 'http://teste.invalid'
process.env.SUPABASE_SERVICE_KEY = 'chave-de-teste'
process.env.NFSE_CERT_KEY = Buffer.alloc(32, 7).toString('base64')

const { cpfValido, cnpjValido, codigoValido } = require('../simplesAcesso')
const aut = require('../autenticacao')
const auth = require('../nfse/auth')

const CLIENTE = '11111111-1111-4111-8111-111111111111'
const ID = '22222222-2222-4222-8222-222222222222'
const CPF = '52998224725' // fictício, com dígitos válidos
const CODIGO = '123456789012'
const CNPJ_AVULSO = '11444777000161'

// banco e login de mentira, no lugar dos módulos que a function usa
let linha = null
let logado = true
aut.usuarioEscritorio = async () => (logado ? { id: 'u' } : null)
auth.supabaseServico = () => ({
  from: (tabela) => {
    const cliente = { nome: 'ALFA', cnpj: '11.222.333/0001-81' }
    let campos = null
    const q = {
      select: (c) => { campos = c; return q },
      eq: () => q,
      maybeSingle: async () => ({ data: tabela === 'clientes' ? cliente : linha }),
      insert: async (l) => { linha = { id: ID, ...l }; return { data: null } },
      update: (patch) => { if (linha) linha = { ...linha, ...patch }; return q },
      delete: () => { linha = null; return q },
      then: (r) => {
        if (tabela === 'clientes') return r({ data: [cliente] })
        return r({ data: linha ? [Object.fromEntries(Object.entries(linha).filter(([k]) => !campos || campos.split(',').includes(k)))] : [] })
      },
    }
    return q
  },
})
const { handler } = require(path.join('..', '..', 'simples-acesso.js'))
const chamar = async (corpo, headers = {}) => {
  const r = await handler({ httpMethod: 'POST', headers, body: JSON.stringify(corpo) })
  return { status: r.statusCode, corpo: JSON.parse(r.body), bruto: r.body }
}

test('valida CPF, CNPJ e código', () => {
  assert.ok(cpfValido('529.982.247-25'))
  assert.ok(!cpfValido('52998224724'))
  assert.ok(!cpfValido('11111111111'))
  assert.ok(cnpjValido('11.444.777/0001-61') && cnpjValido('11222333000181'))
  assert.ok(!cnpjValido('11444777000162') && !cnpjValido('00000000000000') && !cnpjValido(CPF))
  assert.ok(codigoValido(CODIGO))
  assert.ok(!codigoValido('12345'))
})

test('salva cifrado e a listagem não devolve CPF nem código', async () => {
  assert.equal((await chamar({ acao: 'salvar', cliente_id: CLIENTE, cpf: CPF, codigo: CODIGO })).status, 200)
  assert.equal(linha.cliente_id, CLIENTE)
  assert.ok(!JSON.stringify(linha).includes(CPF) && !JSON.stringify(linha).includes(CODIGO))
  const r = await chamar({ acao: 'listar' })
  assert.equal(r.corpo.acessos[0].cpf_final, '25')
  assert.ok(!/cifrado/.test(r.bruto) && !r.bruto.includes(CODIGO))
})

test('a credencial só sai para o robô', async () => {
  assert.equal((await chamar({ acao: 'credencial', id: ID })).status, 403)
  const r = await chamar({ acao: 'credencial', id: ID }, aut.cabecalhoInterno())
  assert.deepEqual(r.corpo, { cpf: CPF, codigo: CODIGO })
  assert.equal((await chamar({ acao: 'excluir', id: ID }, aut.cabecalhoInterno())).status, 403)
  assert.equal((await chamar({ acao: 'credencial', id: ID }, { 'x-segredo-interno': 'x' })).status, 403)
})

test('sem login não entra', async () => {
  logado = false
  assert.equal((await chamar({ acao: 'listar' })).status, 401)
  assert.equal((await chamar({ acao: 'credencial', id: ID })).status, 401)
  logado = true
})

test('avulso: salva com nome e CNPJ próprios e troca pelo id', async () => {
  linha = null
  const avulso = { acao: 'salvar', nome: 'AVULSO Y', cnpj: '11.444.777/0001-61', mei: true, cpf: CPF, codigo: CODIGO }
  assert.equal((await chamar(avulso)).status, 200)
  assert.equal(linha.cnpj, CNPJ_AVULSO)
  assert.ok(linha.mei && !linha.cliente_id && !JSON.stringify(linha).includes(CODIGO))
  linha.status = 'recusado'
  assert.equal((await chamar({ acao: 'salvar', id: ID, cpf: CPF, codigo: '999999999999' })).status, 200)
  assert.equal(linha.nome, 'AVULSO Y')
  assert.equal(linha.status, null)
  assert.equal((await chamar({ ...avulso, cnpj: CPF })).status, 400)
  assert.equal((await chamar({ ...avulso, nome: ' ' })).status, 400)
  const ja = await chamar({ ...avulso, cnpj: '11.222.333/0001-81' })
  assert.equal(ja.status, 409)
  assert.match(ja.corpo.erro, /ALFA/)
})

test('recusa dado errado e testa/exclui', async () => {
  assert.equal((await chamar({ acao: 'salvar', cliente_id: CLIENTE, cpf: '1', codigo: CODIGO })).status, 400)
  assert.equal((await chamar({ acao: 'salvar', cliente_id: CLIENTE, cpf: CPF, codigo: '1' })).status, 400)
  assert.equal((await chamar({ acao: 'testar', id: 'x' })).status, 400)
  assert.equal((await chamar({ acao: 'testar', id: ID })).status, 200)
  assert.equal(linha.status, 'na_fila')
  await chamar({ acao: 'excluir', id: ID })
  assert.equal((await chamar({ acao: 'testar', id: ID })).status, 404)
})
