// Visão por período da tela de emissão (src/pages/nfse/periodo.js)
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const codigo = fs.readFileSync(path.join(__dirname, '../../../../../src/pages/nfse/periodo.js'), 'utf8')
const carregar = () => import(`data:text/javascript;base64,${Buffer.from(codigo).toString('base64')}`)

test('intervalos, inclusive virada de ano e fevereiro bissexto', async () => {
  const { intervalo, noPeriodo } = await carregar()
  assert.deepEqual(intervalo('tres', '2026-11-30'), { de: '2026-09-01', ate: '2026-11-30' })
  assert.deepEqual(intervalo('tres', '2027-01-15'), { de: '2026-11-01', ate: '2027-01-31' })
  assert.deepEqual(intervalo('anterior', '2027-01-31'), { de: '2026-12-01', ate: '2026-12-31' })
  assert.deepEqual(intervalo('mes', '2028-02-10'), { de: '2028-02-01', ate: '2028-02-29' })
  assert.ok(noPeriodo('1999-01-01', intervalo('tudo', '2026-11-30')))
  assert.ok(noPeriodo('2026-10-31', { de: '2026-10-01', ate: '2026-10-31' }))
  assert.ok(!noPeriodo('2026-11-01', { de: '2026-10-01', ate: '2026-10-31' }))
})

test('data da nota: sem data não some', async () => {
  const { dataDaNota } = await carregar()
  const n = { data: '2026-10-07', competencia: '2026-11-30', criado_em: '2026-12-01T10:00:00Z' }
  assert.equal(dataDaNota(n, 'atendimento'), '2026-10-07')
  assert.equal(dataDaNota(n, 'competencia'), '2026-11-30')
  assert.equal(dataDaNota({ ...n, competencia: null }, 'competencia', 'mes_do_atendimento'), '2026-10-07')
  assert.equal(dataDaNota({ ...n, competencia: null }, 'competencia', 'mes_da_emissao'), '2026-12-01')
  assert.equal(dataDaNota({ criado_em: n.criado_em }, 'atendimento'), '2026-12-01')
})

test('busca por nome, documento, número e valor', async () => {
  const { buscaNota, buscaPix, limparNomeResposta, pixSemNota } = await carregar()
  const n = { nome: 'Feedback Serviços Ltda', cpf: '11222333000181', numero_nfse: '57', valor: '2200.00', descricao: 'Sessão' }
  for (const t of ['', 'feedback', 'servicos', '11.222.333/0001-81', '57', '2200', '2.200', '2.200,00', 'R$ 2.200,00', 'sessao']) assert.ok(buscaNota(n, t), t)
  for (const t of ['outra', '58', '2.201,00', '22']) assert.ok(!buscaNota(n, t), t)
  const pix = { descricao: 'PIX TRANSF FEEDBAC07/10', nomeExtrato: 'FEEDBAC', valor: 2200, situacao: 'sem_cadastro' }
  assert.ok(buscaPix(pix, 'Feedback'))
  assert.ok(!buscaPix(pix, 'Padaria'))
  assert.ok(buscaPix({ ...pix, nomeExtrato: 'X', pedido: { resposta: { nome: 'Clínica Boa', cpf: '11222333000181' } } }, 'clinica'))
  assert.equal(limparNomeResposta('Razão Social: Empresa X LTDA'), 'Empresa X LTDA')
  assert.equal(limparNomeResposta('Nomeado Silva'), 'Nomeado Silva')
  assert.ok(pixSemNota(pix) && !pixSemNota({ ...pix, situacao: 'ja_tem_nota' }) && !pixSemNota({ ...pix, tratado: {} }))
})
