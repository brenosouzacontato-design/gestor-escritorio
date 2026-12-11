// Notas recorrentes semanais (ex.: ponto de coleta que emite toda semana para a Shopee): tomador com
// CNPJ, semanas de segunda a domingo, o valor digitado na hora e a nota emitida em seguida.
// CNPJs fictícios.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

process.env.NFSE_CERT_KEY = process.env.NFSE_CERT_KEY || crypto.randomBytes(32).toString('base64')
delete process.env.NFSE_EMAILS_PERMITIDOS

const funcao = require('../../../nfse')
const { criarSupabaseFalso } = require('./supabaseFalso.cjs')
const { criarCliente, comprimir } = require('../sefin')
const { cnpjValido, validar, hojeBrasilia } = require('../validador')
const { semanasFechadas, segundaDa, somarDias, descricaoDa, mesesAte, validarModelo, primeiroDoMes } = require('../recorrentes')
const { montarDps, carregarGabarito } = require('../dps')
const { serializar } = require('../xml')

const G = path.join(__dirname, 'golden')
const CLIENTE = '11111111-1111-4111-8111-111111111111'

// CNPJ válido a partir de 12 dígitos
function cnpj(base) {
  let c = String(base)
  for (const pesos of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const resto = c.split('').reduce((s, d, i) => s + Number(d) * pesos[i], 0) % 11
    c += resto < 2 ? 0 : 11 - resto
  }
  return c
}
const MARKET = cnpj('112223330001')
const MARKET_ERRADO = MARKET.slice(0, 13) + ((Number(MARKET[13]) + 1) % 10)

test('CNPJ do tomador: validação e tag CNPJ na DPS', () => {
  assert.ok(cnpjValido(MARKET))
  assert.ok(!cnpjValido(MARKET_ERRADO))
  assert.ok(!cnpjValido('11111111111111'))
  const base = { nome: 'Market Ltda', data: '2026-10-04', valor: '10.00', descricao: 'x', camposObrigatorios: ['nome', 'cpf'], hoje: '2026-11-03' }
  assert.equal(validar({ ...base, cpf: MARKET }).status, 'pronto')
  assert.deepEqual(validar({ ...base, cpf: MARKET_ERRADO }).erros, ['CNPJ com dígito verificador errado'])

  const gabarito = carregarGabarito(fs.readFileSync(path.join(G, 'gabarito_dps.xml'), 'utf8'))
  const empresa = { cnpj: '47619250000178', codigoMunicipio: '3154606', regraCompetencia: 'mes_do_atendimento', servicoPadrao: {} }
  const dps = montarDps({ gabarito, empresa, ambiente: 'homologacao', serie: '900', nDps: 1, cpfTomador: MARKET, nomeTomador: 'Market Ltda',
    descricao: 'Coleta', valor: '10.00', dataAtendimento: '2026-09-04', agora: new Date('2026-09-10T12:00:00Z'), versao: '1.01' })
  assert.match(serializar(dps), new RegExp(`<toma><CNPJ>${MARKET}</CNPJ><xNome>Market Ltda</xNome></toma>`))
})

test('semanas: segunda a domingo, só as encerradas, desde o início', () => {
  // terça 03/11/2026 → última semana fechada: 26/10 a 01/11
  assert.deepEqual(semanasFechadas('2026-10-14', '2026-11-03'), [
    { inicio: '2026-10-12', fim: '2026-10-18' }, { inicio: '2026-10-19', fim: '2026-10-25' }, { inicio: '2026-10-26', fim: '2026-11-01' }])
  // na segunda, a semana que acabou ontem já entra; a corrente não
  assert.equal(semanasFechadas('2026-10-26', '2026-11-02').length, 1)
  assert.equal(semanasFechadas('2026-11-02', '2026-11-08').length, 0)
  assert.equal(descricaoDa({ descricao: 'Coleta de {inicio} a {fim}' }, { inicio: '2026-10-26', fim: '2026-11-01' }), 'Coleta de 26/10/2026 a 01/11/2026')
})

// Busca de CEP/CNPJ do endereço do tomador: falsa, nada sai da máquina
globalThis.fetch = async (url) => {
  if (String(url).includes('viacep.com.br/ws/30000000/')) {
    return { ok: true, json: async () => ({ cep: '30000-000', logradouro: '', bairro: '', localidade: 'Belo Horizonte', uf: 'MG', ibge: '3106200' }) }
  }
  return { ok: false, json: async () => ({}) }
}

function montar() {
  const supa = criarSupabaseFalso({
    usuarios: { tok: { id: 'u1', email: 'dono@escritorio.com' } },
    tabelas: { clientes: [{ id: CLIENTE, nome: 'Lanchonete Teste', cnpj: '47.619.250/0001-78' }] },
  })
  const enviados = []
  let numero = 20
  funcao._deps.supabase = () => supa
  funcao._deps.criarCliente = ({ ambiente }) => criarCliente({
    tls: null, ambiente, transporte: async (metodo, caminho, corpo) => {
      if (metodo !== 'POST') return { status: 404, dados: { erro: { codigo: 'E2404' } }, texto: '' }
      enviados.push(corpo)
      numero += 1
      const chave = `3154606224761925000017800000000000${String(numero).padStart(16, '0')}`
      return { status: 201, dados: { chaveAcesso: chave, nfseXmlGZipB64: comprimir(`<NFSe><infNFSe><nNFSe>${numero}</nNFSe></infNFSe></NFSe>`) }, texto: '' }
    },
  })
  const chamar = async (corpo) => {
    const r = await funcao.handler({ httpMethod: 'POST', headers: { authorization: 'Bearer tok' }, body: JSON.stringify({ cliente_id: CLIENTE, ...corpo }) })
    return { status: r.statusCode, ...JSON.parse(r.body) }
  }
  return { supa, chamar, enviados }
}

test('function: modelo semanal com CNPJ, emite a semana com o valor digitado, pula semana, não repete', async () => {
  const { supa, chamar, enviados } = montar()
  const gabarito = fs.readFileSync(path.join(G, 'gabarito_dps.xml'), 'utf8')
  const simples = { regApIBSCBSSN: '1', cAtvSN: '7', cNBS: '123012300', cIndOp: '030101', CST: '200', cClassTrib: '200028' }
  assert.equal((await chamar({ acao: 'salvar_empresa', gabarito_xml: gabarito, servico_padrao: simples })).status, 200)
  const pfx = fs.readFileSync(path.join(G, 'teste.pfx')).toString('base64')
  assert.equal((await chamar({ acao: 'salvar_certificado', pfx_base64: pfx, senha: 'teste' })).status, 200)

  // validação do modelo
  assert.equal((await chamar({ acao: 'recorrente_salvar', recorrente: { nome: 'Market', cpf: MARKET_ERRADO } })).status, 400)
  assert.equal((await chamar({ acao: 'recorrente_salvar', recorrente: { cpf: MARKET } })).status, 400)

  const hoje = hojeBrasilia()
  const tresSemanas = somarDias(segundaDa(hoje), -21)
  const s = await chamar({ acao: 'recorrente_salvar', recorrente: {
    nome: 'Market Ltda', cpf: MARKET, endereco: 'Av. Teste, 100 - Centro', cep: '30000-000', descricao: 'Ponto de coleta de {inicio} a {fim}', inicio: somarDias(tresSemanas, 2) } })
  assert.equal(s.status, 200)
  assert.equal(supa.db.nfse_recorrentes[0].inicio, tresSemanas) // ajusta para a segunda-feira

  let lista = await chamar({ acao: 'recorrentes_listar' })
  assert.equal(lista.status, 200)
  const [modelo] = lista.recorrentes
  assert.deepEqual(modelo.semanas.map((x) => x.situacao), ['a_emitir', 'a_emitir', 'a_emitir', 'a_emitir'])
  const [s1, s2, s3, s4] = modelo.semanas
  // a semana em andamento já aparece, com a data de hoje
  assert.deepEqual([s4.inicio, s4.emAndamento, s4.data, s1.emAndamento, s1.data], [segundaDa(hoje), true, hoje, false, s1.fim])

  // ambiente divergente, sem valor, semana futura ou data fora da semana / no futuro: nada sai
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s1.inicio, valor: '100,00', ambiente: 'producao' })).status, 409)
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s1.inicio, valor: '', ambiente: 'homologacao' })).status, 400)
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: somarDias(segundaDa(hoje), 7), valor: '10', ambiente: 'homologacao' })).status, 400)
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s1.inicio, valor: '10', data: s2.inicio, ambiente: 'homologacao' })).status, 400)
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s4.inicio, valor: '10', data: somarDias(hoje, 1), ambiente: 'homologacao' })).status, 400)
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s4.inicio, valor: '10', cpf: MARKET_ERRADO, ambiente: 'homologacao' })).status, 400)
  assert.equal(enviados.length, 0)

  const e1 = await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s1.inicio, valor: '1.234,56', ambiente: 'homologacao' })
  assert.equal(e1.status, 200, JSON.stringify(e1))
  assert.equal(e1.resultado.estado, 'autorizada')
  assert.equal(e1.nota.cpf, MARKET)
  assert.equal(e1.nota.data, s1.fim)
  assert.equal(Number(e1.nota.valor), 1234.56)
  assert.equal(e1.nota.descricao, `Ponto de coleta de ${s1.inicio.split('-').reverse().join('/')} a ${s1.fim.split('-').reverse().join('/')}`)
  assert.equal(e1.nota.recorrente_id, modelo.id)
  assert.equal(supa.db.nfse_lotes.find((l) => l.id === e1.nota.lote_id).origem, 'recorrente')
  assert.match(e1.nota.xml_enviado, new RegExp(`<CNPJ>${MARKET}</CNPJ>`))
  // endereço do tomador vai na DPS (E0234): município pelo CEP, logradouro/número/bairro do texto
  assert.match(e1.nota.xml_enviado, /<end><endNac><cMun>3106200<\/cMun><CEP>30000000<\/CEP><\/endNac><xLgr>Av. Teste<\/xLgr><nro>100<\/nro><xBairro>Centro<\/xBairro><\/end>/)

  // entrega no WhatsApp da empresa: homologação não vai; produção manda PDF + XML
  assert.equal((await chamar({ acao: 'enviar_whatsapp', nota_id: e1.nota.id })).status, 409)
  const linha = supa.db.nfse_notas.find((n) => n.id === e1.nota.id)
  linha.ambiente = 'producao'
  linha.xml_retorno = fs.readFileSync(path.join(__dirname, 'fixtures', 'nfse_homologacao.xml'), 'utf8')
  const mandados = []
  funcao._deps.enviarDocumento = async (destino, doc) => { mandados.push([destino, doc.fileName, doc.mimetype]); return { sucesso: true } }
  assert.equal((await chamar({ acao: 'enviar_whatsapp', nota_id: e1.nota.id })).status, 422) // empresa sem WhatsApp
  supa.db.clientes[0].whatsapp_entrega = '(31) 99999-8888'
  const w = await chamar({ acao: 'enviar_whatsapp', nota_id: e1.nota.id })
  assert.equal(w.status, 200, JSON.stringify(w))
  assert.deepEqual(mandados.map(([d, , m]) => [d, m]), [[w.destino, 'application/pdf'], [w.destino, 'application/xml']])
  assert.match(mandados[0][1], /^NFS-e \d+ Market Ltda\.pdf$/)
  linha.ambiente = 'homologacao'

  // a mesma semana não sai de novo
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s1.inicio, valor: '50', ambiente: 'homologacao' })).status, 409)

  // mesmo valor em outra semana: é outra nota, sai sem pedir confirmação
  const e2 = await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s2.inicio, valor: '1234,56', ambiente: 'homologacao' })
  assert.equal(e2.status, 200, JSON.stringify(e2))
  assert.equal(e2.resultado.estado, 'autorizada')

  // semana sem serviço
  assert.equal((await chamar({ acao: 'recorrente_pular', id: modelo.id, semana: s3.inicio })).status, 200)
  lista = await chamar({ acao: 'recorrentes_listar' })
  assert.deepEqual(lista.recorrentes[0].semanas.map((x) => [x.situacao, x.nota?.valor ?? null]), [['emitida', 1234.56], ['emitida', 1234.56], ['pulada', null], ['a_emitir', null]])
  await chamar({ acao: 'recorrente_pular', id: modelo.id, semana: s3.inicio, desfazer: true })
  assert.equal((await chamar({ acao: 'recorrentes_listar' })).recorrentes[0].semanas[2].situacao, 'a_emitir')
  assert.equal(enviados.length, 2)

  // tela Hoje: as semanas que faltam (inclusive a atual), com a empresa e o ambiente
  const h = await chamar({ acao: 'recorrentes_hoje' })
  assert.deepEqual(h.semanas.map((x) => [x.empresa, x.ambiente, x.modelo.nome, x.inicio, x.emAndamento]),
    [['Lanchonete Teste', 'homologacao', 'Market Ltda', s3.inicio, false], ['Lanchonete Teste', 'homologacao', 'Market Ltda', s4.inicio, true]])
  assert.equal(h.semanas[1].modelo.endereco, 'Av. Teste, 100 - Centro')
  const e3 = await chamar({ acao: 'recorrente_emitir', cliente_id: h.semanas[0].cliente_id, id: h.semanas[0].modelo.id, semana: s3.inicio, valor: '80', ambiente: h.semanas[0].ambiente })
  assert.equal(e3.resultado.estado, 'autorizada')
  // semana atual com ajustes só desta nota: tomador, descrição e data (dentro da semana, até hoje)
  const e4 = await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s4.inicio, valor: '75,50', ambiente: 'homologacao',
    nome: '  Market   Filial ', descricao: 'Coleta extra', data: s4.inicio })
  assert.equal(e4.status, 200, JSON.stringify(e4))
  assert.deepEqual([e4.nota.nome, e4.nota.descricao, e4.nota.data, e4.nota.cpf], ['Market Filial', 'Coleta extra', s4.inicio, MARKET])
  assert.equal(supa.db.nfse_recorrentes[0].nome, 'Market Ltda') // o modelo não muda
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: s4.inicio, valor: '1', ambiente: 'homologacao' })).status, 409)
  assert.deepEqual((await chamar({ acao: 'recorrentes_hoje' })).semanas, [])

  // nota avulsa do modelo: segunda nota na semana que já tem nota, fora da conta das semanas
  assert.equal((await chamar({ acao: 'recorrente_emitir', avulsa: true, id: modelo.id, valor: '10', data: somarDias(hoje, 1), ambiente: 'homologacao' })).status, 400)
  assert.equal((await chamar({ acao: 'recorrente_emitir', avulsa: true, id: modelo.id, valor: '', ambiente: 'homologacao' })).status, 400)
  const av = await chamar({ acao: 'recorrente_emitir', avulsa: true, id: modelo.id, valor: '33,00', data: s2.inicio, ambiente: 'homologacao' })
  assert.equal(av.status, 200, JSON.stringify(av))
  assert.equal(av.resultado.estado, 'autorizada')
  assert.deepEqual([av.nota.nome, av.nota.data, Number(av.nota.valor), av.nota.recorrente_id || null], ['Market Ltda', s2.inicio, 33, null])
  assert.equal(av.nota.descricao, `Ponto de coleta de ${s2.inicio.split('-').reverse().join('/')} a ${s2.fim.split('-').reverse().join('/')}`)
  assert.match(supa.db.nfse_lotes.find((l) => l.id === av.nota.lote_id).descricao, /nota avulsa/)
  // a mesma nota de novo (CPF + data + valor) é bloqueada
  const repetida = await chamar({ acao: 'recorrente_emitir', avulsa: true, id: modelo.id, valor: '33,00', data: s2.inicio, ambiente: 'homologacao' })
  assert.notEqual(repetida.resultado?.estado, 'autorizada')
  // as semanas continuam iguais (a avulsa não é a nota da semana)
  assert.deepEqual((await chamar({ acao: 'recorrentes_listar' })).recorrentes[0].semanas.map((x) => [x.situacao, x.nota?.valor ?? null]),
    [['emitida', 1234.56], ['emitida', 1234.56], ['emitida', 80], ['emitida', 75.5]])

  // nota cancelada no portal: copiar, editar e emitir de novo
  assert.equal((await chamar({ acao: 'marcar_cancelada', nota_id: e4.nota.id, motivo: 'valor errado' })).status, 200)
  assert.equal((await chamar({ acao: 'recorrentes_listar' })).recorrentes[0].semanas[3].situacao, 'a_emitir')
  const copia = await chamar({ acao: 'copiar', nota_id: e4.nota.id })
  assert.equal(copia.status, 200, JSON.stringify(copia))
  assert.equal((await chamar({ acao: 'copiar', nota_id: e4.nota.id })).status, 409) // só uma cópia
  const nova = supa.db.nfse_notas.find((n) => n.id === copia.nota_id)
  assert.deepEqual([nova.estado, nova.nome, nova.descricao, nova.recorrente_id, nova.lote_id], ['validada', 'Market Filial', 'Coleta extra', modelo.id, e4.nota.lote_id])
  assert.match(nova.avisos[0], /cancelada/)
  assert.equal((await chamar({ acao: 'editar', nota_id: nova.id, campos: { valor: '70,00' } })).status, 200)
  const re = await chamar({ acao: 'emitir', nota_id: nova.id, ambiente: 'homologacao' })
  assert.equal(re.resultado.estado, 'autorizada', JSON.stringify(re))
  assert.equal(Number(re.nota.valor), 70)
  assert.deepEqual((await chamar({ acao: 'recorrentes_listar' })).recorrentes[0].semanas[3].nota.valor, 70)

  // modelo inexistente (ou de outra empresa) não é encontrado
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: '99999999-9999-4999-8999-999999999999', semana: s3.inicio, valor: '1', ambiente: 'homologacao' })).status, 404)
})

test('meses: do dia 1º ao último dia, desde o início, o atual em andamento', () => {
  assert.deepEqual(mesesAte('2026-09-15', '2026-11-19'), [
    { inicio: '2026-09-01', fim: '2026-09-30' }, { inicio: '2026-10-01', fim: '2026-10-31' }, { inicio: '2026-11-01', fim: '2026-11-30' }])
  assert.deepEqual(mesesAte('2027-01-31', '2027-03-01'), [
    { inicio: '2027-01-01', fim: '2027-01-31' }, { inicio: '2027-02-01', fim: '2027-02-28' }, { inicio: '2027-03-01', fim: '2027-03-31' }])
  assert.deepEqual(mesesAte('2026-12-10', '2027-01-05').map((m) => m.inicio), ['2026-12-01', '2027-01-01'])
  assert.equal(mesesAte('2020-01-01', '2026-11-19').length, 12) // no máximo 12 meses
  assert.equal(descricaoDa({ descricao: 'Contrato - medição {mes} ({inicio} a {fim})' }, { inicio: '2026-10-01', fim: '2026-10-31' }),
    'Contrato - medição 10/2026 (01/10/2026 a 31/10/2026)')
  // modelo: início vira o dia 1º; sem início, o mês anterior; periodicidade desconhecida é recusada
  const base = { nome: 'Tomador', cpf: MARKET }
  assert.equal(validarModelo({ ...base, periodicidade: 'mensal', inicio: '2026-10-22' }, '2026-11-19').campos.inicio, '2026-10-01')
  assert.deepEqual(Object.values((({ inicio, periodicidade }) => ({ inicio, periodicidade }))(validarModelo({ ...base, periodicidade: 'mensal' }, '2026-01-10').campos)), ['2025-12-01', 'mensal'])
  assert.equal(validarModelo(base, '2026-11-19').campos.periodicidade, 'semanal')
  assert.ok(validarModelo({ ...base, periodicidade: 'anual' }, '2026-11-19').erro)
})

test('function: modelo mensal emite uma nota por mês, com data no mês e até hoje', async () => {
  const { supa, chamar, enviados } = montar()
  const gabarito = fs.readFileSync(path.join(G, 'gabarito_dps.xml'), 'utf8')
  const simples = { regApIBSCBSSN: '1', cAtvSN: '7', cNBS: '123012300', cIndOp: '030101', CST: '200', cClassTrib: '200028' }
  assert.equal((await chamar({ acao: 'salvar_empresa', gabarito_xml: gabarito, servico_padrao: simples })).status, 200)
  const pfx = fs.readFileSync(path.join(G, 'teste.pfx')).toString('base64')
  assert.equal((await chamar({ acao: 'salvar_certificado', pfx_base64: pfx, senha: 'teste' })).status, 200)

  const hoje = hojeBrasilia()
  const mesAtual = primeiroDoMes(hoje)
  const mesPassado = primeiroDoMes(somarDias(mesAtual, -1))
  const s = await chamar({ acao: 'recorrente_salvar', recorrente: {
    nome: 'Market Ltda', cpf: MARKET, endereco: 'Av. Teste, 100 - Centro', cep: '30000-000', periodicidade: 'mensal',
    descricao: 'Gerenciamento de projetos - medição {mes}', valor: '28.366,80', inicio: somarDias(mesPassado, 9) } })
  assert.equal(s.status, 200, JSON.stringify(s))
  assert.deepEqual([supa.db.nfse_recorrentes[0].inicio, supa.db.nfse_recorrentes[0].periodicidade], [mesPassado, 'mensal'])

  const [modelo] = (await chamar({ acao: 'recorrentes_listar' })).recorrentes
  assert.equal(modelo.periodicidade, 'mensal')
  const [m1, m2] = modelo.semanas
  assert.deepEqual(modelo.semanas.map((x) => [x.inicio, x.situacao, x.emAndamento]), [[mesPassado, 'a_emitir', false], [mesAtual, 'a_emitir', true]])
  assert.equal(m1.data, m1.fim) // mês fechado: último dia
  assert.equal(m2.data, hoje) // mês em andamento: hoje

  // mês fora do modelo, data de outro mês ou futura: nada sai
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: primeiroDoMes(somarDias(m2.fim, 1)), valor: '10', ambiente: 'homologacao' })).status, 400)
  const fora = await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: m1.inicio, valor: '10', data: m2.inicio, ambiente: 'homologacao' })
  assert.equal(fora.status, 400)
  assert.match(fora.erro || fora.mensagem || JSON.stringify(fora), /dia do mês/)
  assert.equal((await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: m2.inicio, valor: '10', data: somarDias(hoje, 1), ambiente: 'homologacao' })).status, 400)
  assert.equal(enviados.length, 0)

  // qualquer dia do mês serve de data (ex.: 22, como no contrato faturado na medição)
  const dia22 = `${m1.inicio.slice(0, 8)}22`
  const e1 = await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: m1.inicio, valor: '28.366,80', data: dia22, ambiente: 'homologacao' })
  assert.equal(e1.status, 200, JSON.stringify(e1))
  assert.equal(e1.resultado.estado, 'autorizada')
  assert.deepEqual([e1.nota.data, Number(e1.nota.valor), e1.nota.cpf], [dia22, 28366.8, MARKET])
  assert.equal(e1.nota.descricao, `Gerenciamento de projetos - medição ${m1.inicio.slice(5, 7)}/${m1.inicio.slice(0, 4)}`)
  assert.match(supa.db.nfse_lotes.find((l) => l.id === e1.nota.lote_id).descricao, new RegExp(`mês ${m1.inicio.slice(5, 7)}/${m1.inicio.slice(0, 4)}`))
  assert.match(e1.nota.xml_enviado, new RegExp(`<dCompet>${dia22}</dCompet>`))

  // o mesmo mês não sai de novo
  const repetida = await chamar({ acao: 'recorrente_emitir', id: modelo.id, semana: m1.inicio, valor: '50', ambiente: 'homologacao' })
  assert.equal(repetida.status, 409)
  assert.match(JSON.stringify(repetida), /Este mês já tem nota/)

  // mês sem serviço e tela Hoje
  assert.equal((await chamar({ acao: 'recorrente_pular', id: modelo.id, semana: m2.inicio })).status, 200)
  assert.deepEqual((await chamar({ acao: 'recorrentes_listar' })).recorrentes[0].semanas.map((x) => x.situacao), ['emitida', 'pulada'])
  await chamar({ acao: 'recorrente_pular', id: modelo.id, semana: m2.inicio, desfazer: true })
  const h = await chamar({ acao: 'recorrentes_hoje' })
  assert.deepEqual(h.semanas.map((x) => [x.inicio, x.fim, x.modelo.periodicidade]), [[m2.inicio, m2.fim, 'mensal']])
  assert.equal(enviados.length, 1)
})
