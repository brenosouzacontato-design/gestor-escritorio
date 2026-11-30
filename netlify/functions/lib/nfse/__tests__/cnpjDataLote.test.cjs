// Tomador com CNPJ em todos os caminhos de importação e data das notas escolhida antes de gerar o lote.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { importarTextoWhatsapp, importarLinhas } = require('../importador')
const { montarPessoas, sugerirNotas, lerExtrato } = require('../extrato')
const { lerPlanilhaTomadores } = require('../tomadores')
const { aplicarDataEmissao } = require('../lotes')
const { documentoValido, hojeBrasilia } = require('../validador')
const { criarSupabaseFalso } = require('./supabaseFalso.cjs')
const funcao = require('../../../nfse')

const CNPJ = '11222333000181'
const CNPJ_ZERO = '00000000000191'
const CPF = '52998224725'
const CLIENTE = '11111111-1111-4111-8111-111111111111'

test('mensagem do WhatsApp com CNPJ', () => {
  const msg = (t) => importarTextoWhatsapp(`[10:03, 13/10/2026] Fulana: ${t}\n10/10/2026\nValor: 900,00`)[0]
  for (const t of ['Padaria & Cia Ltda\n11.222.333/0001-81', 'Padaria & Cia Ltda\nCNPJ: 11.222.333/0001-81',
    'Padaria & Cia Ltda 11.222.333/0001-81', 'Razão Social: Padaria & Cia Ltda\nCPF/CNPJ: 11222333000181']) {
    const r = msg(t)
    assert.equal(r.nome, 'Padaria & Cia Ltda', t)
    assert.equal(r.cpf, CNPJ, t)
    assert.deepEqual(r.avisos, [], t)
  }
  assert.equal(msg('Nome: Ana Lima\n529.982.247-25').cpf, CPF)
})

test('planilha com CNPJ: coluna única, colunas separadas e zeros comidos pelo Excel', () => {
  assert.equal(importarLinhas([['Nome', 'CPF/CNPJ'], ['Empresa X', '11.222.333/0001-81']])[0].cpf, CNPJ)
  for (const cab of [['Nome', 'CPF', 'CNPJ'], ['Nome', 'CNPJ', 'CPF']]) {
    const linhas = importarLinhas([cab, ['Empresa X', ...(cab[1] === 'CPF' ? ['', CNPJ] : [CNPJ, ''])], ['Ana Lima', ...(cab[1] === 'CPF' ? [CPF, ''] : ['', CPF])]])
    assert.deepEqual(linhas.map((r) => r.cpf), [CNPJ, CPF])
  }
  const [t] = lerPlanilhaTomadores([['Nome', 'CNPJ'], ['Empresa X', '11.222.333/0001-81']])
  assert.equal(t.cpf, CNPJ)
  assert.deepEqual(t.avisos, [])
})

test('quem já teve nota com CNPJ é sugerido no extrato', () => {
  const pessoas = montarPessoas({ notasNacionais: [{ tomador_doc: '11.222.333/0001-81', tomador_nome: 'Padaria Boa Ltda', valor: 100, competencia: '2026-08-01' }] })
  const [s] = sugerirNotas(lerExtrato('01/10/2026 PIX TRANSF PADARIA 01/10 300,00'), pessoas)
  assert.equal(s.sugerido?.cpf, CNPJ)
})

test('a validação da tela (documento.js) é igual à do servidor', async () => {
  const codigo = fs.readFileSync(path.join(__dirname, '../../../../../src/pages/nfse/documento.js'), 'utf8')
  const { docValido } = await import(`data:text/javascript;base64,${Buffer.from(codigo).toString('base64')}`)
  const casos = [CPF, CNPJ, CNPJ_ZERO, '11222333000180', '52998224724', '11111111111', '00000000000000', '', '123']
  for (let i = 0; i < 3000; i++) {
    const n = i % 2 ? 14 : 11
    casos.push(String((BigInt(i) * 7919777333331n) % 10n ** BigInt(n)).padStart(n, '0'))
  }
  for (const c of casos) assert.equal(docValido(c), documentoValido(c), c)
})

test('data de emissão: única, individual, futura e inexistente', () => {
  const regs = [{ data: '2026-10-05' }, { data: null }]
  assert.deepEqual(aplicarDataEmissao(regs, '2026-10-31', {}, '2026-11-01'),
    [{ data: '2026-10-05', competencia: '2026-10-31' }, { data: '2026-10-31', competencia: '2026-10-31' }])
  assert.deepEqual(aplicarDataEmissao(regs, 'individual', { regra_competencia: 'mes_da_emissao' })[0].competencia, '2026-10-05')
  assert.equal(aplicarDataEmissao(regs, 'individual', { regra_competencia: 'mes_do_atendimento' }), regs)
  assert.equal(aplicarDataEmissao(regs, undefined, {}), regs)
  assert.throws(() => aplicarDataEmissao(regs, '2026-11-02', {}, '2026-11-01'), /futura/)
  assert.throws(() => aplicarDataEmissao(regs, '2026-02-30', {}, '2026-11-01'), /inválida/)
})

test('function: lote do extrato com CNPJ e data única; PIX iguais em dias diferentes não viram duplicados', async () => {
  const supa = criarSupabaseFalso({ usuarios: { tok: { id: 'u1', email: 'a@b.com' } }, tabelas: { clientes: [{ id: CLIENTE, nome: 'Clínica', cnpj: '47.619.250/0001-78' }] } })
  funcao._deps.supabase = () => supa
  const chamar = async (corpo) => {
    const r = await funcao.handler({ httpMethod: 'POST', headers: { authorization: 'Bearer tok' }, body: JSON.stringify({ cliente_id: CLIENTE, ...corpo }) })
    return { status: r.statusCode, ...JSON.parse(r.body) }
  }
  await chamar({ acao: 'salvar_empresa', gabarito_xml: fs.readFileSync(path.join(__dirname, 'golden', 'gabarito_dps.xml'), 'utf8'),
    descricao_padrao: 'Sessão', campos_obrigatorios: ['nome', 'cpf', 'data', 'valor', 'descricao'] })
  const item = (data) => ({ nome: 'Padaria Boa Ltda', cpf: CNPJ, data, valor: '300.00', nome_extrato: 'PADARIA', salvar_cadastro: true })
  const itens = [item('2026-10-05'), item('2026-10-12')]
  const futura = new Date(Date.parse(hojeBrasilia()) + 2 * 864e5).toISOString().slice(0, 10)
  assert.equal((await chamar({ acao: 'extrato_criar_lote', itens, data_emissao: futura })).status, 400)
  assert.equal(supa.db.nfse_lotes.length + supa.db.nfse_tomadores.length, 0) // recusou antes de gravar

  const unica = '2026-10-31' <= hojeBrasilia() ? '2026-10-31' : hojeBrasilia()
  const r = await chamar({ acao: 'extrato_criar_lote', itens, data_emissao: unica })
  assert.equal(r.status, 200)
  assert.equal(r.salvos, 1)
  assert.equal(supa.db.nfse_tomadores[0].cpf, CNPJ)
  const notas = supa.db.nfse_notas
  assert.deepEqual(notas.map((n) => n.competencia), [unica, unica])
  assert.deepEqual(notas.map((n) => n.data), ['2026-10-05', '2026-10-12'])
  if ('2026-10-12' <= hojeBrasilia()) assert.deepEqual(notas.map((n) => [n.estado, n.erros]), [['validada', []], ['validada', []]])
})
