// Leiaute da DPS: 1.01 (NT 004/007) e 1.02 (NT 009). Endereço, `versao` e campos mudam juntos, e a DPS
// assinada é validada contra o XSD oficial de cada versão.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const { carregarGabarito, montarDps } = require('../dps')
const { versaoLeiaute, aplicarSimplesNacional, RELEASE_4 } = require('../leiaute')
const { criarCliente, versaoDaDps, descomprimir, URLS, ErroRede } = require('../sefin')
const { assinar, verificar } = require('../assinatura')
const { serializar, lerElemento, filho } = require('../xml')
const { lerPfx } = require('../certificado')
const { errosXsd } = require('./xsd.cjs')

const G = path.join(__dirname, 'golden')
const casos = JSON.parse(fs.readFileSync(path.join(G, 'casos.json'), 'utf8'))
const gabaritoXml = fs.readFileSync(path.join(G, 'gabarito_dps.xml'), 'utf8')
const cert = lerPfx(fs.readFileSync(path.join(G, 'teste.pfx')), casos.senha_pfx)
const p = casos.prestador
const IBSCBS = { cNBS: '123012300', cIndOp: '030101', CST: '200', cClassTrib: '200029' }

function gerar({ ambiente = 'producao', versao, servicoPadrao = {}, gabarito = gabaritoXml, ...resto } = {}) {
  return assinar(montarDps({
    gabarito: carregarGabarito(gabarito), ambiente, serie: '900', nDps: 5, ...(versao ? { versao } : {}),
    empresa: {
      cnpj: p.cnpj, codigoMunicipio: p.codigo_municipio_ibge, regraCompetencia: p.regra_competencia,
      servicoPadrao: { ...p.servico_padrao, regApIBSCBSSN: '1', cAtvSN: '7', ...IBSCBS, ...servicoPadrao },
    },
    cpfTomador: '52998224725', nomeTomador: 'Paciente de Teste', descricao: 'Consulta', valor: '10.00',
    dataAtendimento: '2026-12-10', agora: new Date('2026-12-11T09:30:00-03:00'), ...resto,
  }), cert)
}

const tags = (no) => no.children.map((c) => c.tag)
const versaoDe = (dps) => dps.attrs.find(([k]) => k === 'versao')[1]
const valida = async (dps, versao) => assert.deepEqual(await errosXsd(serializar(dps), versao), [])

// Roda `fn` com a variável da produção no valor dado
async function comProducao(valor, fn) {
  const antes = process.env.NFSE_LEIAUTE_PRODUCAO
  if (valor === undefined) delete process.env.NFSE_LEIAUTE_PRODUCAO
  else process.env.NFSE_LEIAUTE_PRODUCAO = valor
  try { return await fn() } finally {
    if (antes === undefined) delete process.env.NFSE_LEIAUTE_PRODUCAO
    else process.env.NFSE_LEIAUTE_PRODUCAO = antes
  }
}

test('uma só variável: produção 1.01 por padrão; homologação sempre 1.02; valor errado é recusado', () => {
  assert.equal(versaoLeiaute('producao', {}), '1.01')
  assert.equal(versaoLeiaute('producao', { NFSE_LEIAUTE_PRODUCAO: '' }), '1.01')
  assert.equal(versaoLeiaute('producao', { NFSE_LEIAUTE_PRODUCAO: '1.01' }), '1.01')
  assert.equal(versaoLeiaute('producao', { NFSE_LEIAUTE_PRODUCAO: ' 1.02 ' }), '1.02')
  assert.equal(versaoLeiaute('homologacao', {}), '1.02')
  assert.throws(() => versaoLeiaute('producao', { NFSE_LEIAUTE_PRODUCAO: '1.2' }), /NFSE_LEIAUTE_PRODUCAO inválida/)
  assert.throws(() => versaoLeiaute('outro', {}), /Ambiente desconhecido/)
  // as variáveis antigas, que mudavam só os campos, não valem mais
  assert.equal(versaoLeiaute('producao', { NFSE_NT009_PRODUCAO_A_PARTIR: '2026-01-01' }), '1.01')
})

test('produção: endereço, versao e campos mudam juntos com a variável', async () => {
  for (const [valor, versao, endereco] of [
    [undefined, '1.01', 'https://sefin.nfse.gov.br/SefinNacional'],
    ['1.02', '1.02', 'https://sefin.nfse.gov.br/v2'],
  ]) {
    await comProducao(valor, async () => {
      const dps = gerar()
      assert.equal(versaoDe(dps), versao)
      assert.equal(Boolean(filho(dps, 'infDPS/finNFSe')), versao === '1.02')
      const chamadas = []
      const cliente = criarCliente({ ambiente: 'producao', transporte: async (metodo, caminho, corpo, base) => {
        chamadas.push(`${metodo} ${base}${caminho}`)
        assert.equal(descomprimir(corpo.dpsXmlGZipB64).toString('utf8'), serializar(dps))
        return { status: 201, dados: {}, texto: '' }
      } })
      await cliente.emitir(serializar(dps))
      assert.deepEqual(chamadas, [`POST ${endereco}/nfse`])
      await valida(dps, versao)
    })
  }
})

test('o validador recusa de fato: DPS de uma versão não passa no XSD da outra', async () => {
  assert.notDeepEqual(await errosXsd(serializar(gerar({ versao: '1.01' })), '1.02'), [])
  assert.notDeepEqual(await errosXsd(serializar(gerar({ versao: '1.02' })), '1.01'), [])
})

test('1.02: campos da NT 009 na ordem do XSD, sem os campos do Simples do Release 4', async () => {
  const dps = gerar({ versao: '1.02' })
  const inf = filho(dps, 'infDPS')
  assert.deepEqual(tags(inf), ['tpAmb', 'dhEmi', 'verAplic', 'serie', 'nDPS', 'dCompet', 'tpEmit', 'finNFSe', 'cLocEmi',
    'prest', 'toma', 'indDest', 'serv', 'valores', 'IBSCBS'])
  assert.equal(filho(inf, 'finNFSe').text, '0')
  assert.equal(filho(inf, 'indDest').text, '0')
  assert.deepEqual(tags(filho(inf, 'serv/cServ')), ['cTribNac', 'cNBS', 'xDescServ'])
  assert.deepEqual(tags(filho(inf, 'IBSCBS')), ['cIndOp', 'valores'])
  assert.deepEqual(filho(inf, 'IBSCBS/valores/trib').children.map((c) => [c.tag, c.text]), [['CST', '200'], ['cClassTrib', '200029']])
  assert.equal(RELEASE_4, false)
  assert.equal(filho(inf, 'prest/regTrib/regApIBSCBSSN'), null)
  verificar(dps)
  verificar(lerElemento(serializar(dps), 'DPS'))
  await valida(dps, '1.02')
})

test('1.02: tomador PJ com endereço e substituição passam no XSD', async () => {
  const enderecoTomador = { cMun: '3106200', CEP: '30100000', xLgr: 'Rua Tal', nro: '150', xCpl: 'Sala 3', xBairro: 'Centro' }
  const chaves = { 1.01: '31546062247619250000178000000000001326100000000001', 1.02: '31546062247619250000178000000000001326120090012AB1' }
  const substituicao = { codigo: '99', motivo: 'Correção da descrição do serviço' }
  for (const versao of ['1.01', '1.02']) {
    await valida(gerar({ versao, cpfTomador: '11222333000181', enderecoTomador, substituicao: { ...substituicao, chave: chaves[versao] } }), versao)
  }
})

test('1.02: IBS/CBS não configurado é erro ao montar; CST sem tributação dispensa e omite cIndOp', async () => {
  assert.throws(() => gerar({ versao: '1.02', servicoPadrao: { CST: '' } }), /CST/)
  assert.throws(() => gerar({ versao: '1.02', servicoPadrao: { cClassTrib: '' } }), /cClassTrib/)
  assert.throws(() => gerar({ versao: '1.02', servicoPadrao: { cIndOp: '' } }), /cIndOp/)
  assert.doesNotThrow(() => gerar({ versao: '1.01', servicoPadrao: { CST: '', cClassTrib: '', cIndOp: '' } }))
  const isenta = gerar({ versao: '1.02', servicoPadrao: { CST: '410', cClassTrib: '410999' } })
  assert.deepEqual(tags(filho(isenta, 'infDPS/IBSCBS')), ['valores'])
  await valida(isenta, '1.02')
})

test('gabarito do portal já em 1.02 serve para as duas versões', async () => {
  const gabarito = gabaritoXml.replace('versao="1.01"', 'versao="1.02"')
    .replace('<cLocEmi>', '<finNFSe>0</finNFSe><cLocEmi>')
    .replace('</toma>', '</toma><indDest>1</indDest><dest><CPF>52998224725</CPF><xNome>Outra Pessoa</xNome></dest>')
    .replace('<xDescServ>', '<cNBS>123012300</cNBS><cIntContrib>ABC</cIntContrib><xDescServ>')
    .replace('</vServPrest>', '</vServPrest><vAjusteBC><pAjusteBCISSQN>10.00</pAjusteBCISSQN></vAjusteBC>')
    .replace('</valores></infDPS>', '</valores><IBSCBS><cIndOp>030101</cIndOp><valores><trib><CST>200</CST><cClassTrib>200029</cClassTrib></trib></valores></IBSCBS></infDPS>')
  const nova = gerar({ versao: '1.02', gabarito })
  assert.equal(filho(nova, 'infDPS/dest'), null) // destinatário do gabarito não vai para a nota nova
  assert.equal(filho(nova, 'infDPS/indDest').text, '0')
  await valida(nova, '1.02')

  const antiga = gerar({ versao: '1.01', gabarito })
  assert.equal(versaoDe(antiga), '1.01')
  assert.deepEqual(tags(filho(antiga, 'infDPS/serv/cServ')), ['cTribNac', 'xDescServ', 'cNBS', 'cIntContrib'])
  assert.equal(filho(antiga, 'infDPS/valores/vDedRed/pDR').text, '10.00')
  assert.equal(filho(antiga, 'infDPS/IBSCBS/valores/trib/gIBSCBS/cClassTrib').text, '200029')
  await valida(antiga, '1.01')
})

// Caso L.C. Consultoria (14/12/2026): gabarito com cIndOp 050103, que saiu da tabela da Sefin (E1000)
test('1.01: códigos de IBS/CBS da tela valem sobre os do gabarito', async () => {
  const grupo = '<IBSCBS><finNFSe>0</finNFSe><indFinal>0</indFinal><cIndOp>050103</cIndOp><indDest>0</indDest><valores><trib><gIBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib></gIBSCBS></trib></valores></IBSCBS>'
  const gabarito = gabaritoXml
    .replace('</xDescServ>', '</xDescServ><cNBS>125051000</cNBS><cIntContrib>ABC</cIntContrib>')
    .replace('</valores></infDPS>', `</valores>${grupo}</infDPS>`)
  const codigos = (dps) => ['IBSCBS/cIndOp', 'IBSCBS/valores/trib/gIBSCBS/CST', 'IBSCBS/valores/trib/gIBSCBS/cClassTrib', 'serv/cServ/cNBS']
    .map((c) => filho(dps, `infDPS/${c}`).text)

  const nova = gerar({ versao: '1.01', gabarito, servicoPadrao: { cNBS: '114012900', cIndOp: '100301', CST: '000', cClassTrib: '000001' } })
  assert.deepEqual(codigos(nova), ['100301', '000', '000001', '114012900'])
  assert.deepEqual(tags(filho(nova, 'infDPS/serv/cServ')), ['cTribNac', 'xDescServ', 'cNBS', 'cIntContrib'])
  await valida(nova, '1.01')

  // outra classificação também vale, e a configuração incompleta não mistura as fontes
  assert.deepEqual(codigos(gerar({ versao: '1.01', gabarito })), ['030101', '200', '200029', '123012300'])
  assert.deepEqual(codigos(gerar({ versao: '1.01', gabarito, servicoPadrao: { cIndOp: '' } })), ['050103', '000', '000001', '125051000'])
  // gabarito sem o grupo: continua sem ele
  assert.equal(filho(gerar({ versao: '1.01' }), 'infDPS/IBSCBS'), null)
})

test('gabarito 1.01 com NBS, dedução e IBSCBS antigos vira 1.02 válida', async () => {
  const gabarito = gabaritoXml
    .replace('</xDescServ>', '</xDescServ><cNBS>123012300</cNBS><cIntContrib>ABC</cIntContrib>')
    .replace('</vServPrest>', '</vServPrest><vDedRed><vDR>5.00</vDR></vDedRed>')
    .replace('</valores></infDPS>', '</valores><IBSCBS><finNFSe>0</finNFSe><cIndOp>030101</cIndOp><indDest>0</indDest><valores><trib><gIBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib></gIBSCBS></trib></valores></IBSCBS></infDPS>')
  await valida(gerar({ versao: '1.01', gabarito }), '1.01')
  const nova = gerar({ versao: '1.02', gabarito })
  assert.equal(filho(nova, 'infDPS/valores/vAjusteBC/vAjusteBCISSQN').text, '5.00')
  await valida(nova, '1.02')
})

test('o que não dá para converter sem inventar dado vira erro claro', () => {
  const comExt = gabaritoXml.replace('</cServ>', '</cServ><comExt><mdPrestacao>1</mdPrestacao></comExt>')
  assert.throws(() => gerar({ versao: '1.02', gabarito: comExt }), /comércio exterior.*1\.02/)
  const docs = gabaritoXml.replace('</vServPrest>', '</vServPrest><vDedRed><documentos/></vDedRed>')
  assert.throws(() => gerar({ versao: '1.02', gabarito: docs }), /vDedRed.*1\.02/)
})

test('nota assinada na 1.01 e reenviada depois de ligar a 1.02 sai pelo endereço da 1.01', async () => {
  const xml = serializar(gerar({ versao: '1.01' }))
  assert.equal(versaoDaDps(xml), '1.01')
  await comProducao('1.02', async () => {
    const bases = []
    const cliente = criarCliente({ ambiente: 'producao', transporte: async (m, c, corpo, base) => { bases.push(base); return { status: 201, dados: {}, texto: '' } } })
    await cliente.emitir(xml)
    assert.deepEqual(bases, [URLS.producao['1.01']])
  })
})

test('consulta com a 1.02 ligada olha os dois endereços; "não existe" só com os dois respondendo', async () => {
  const E2404 = { status: 404, dados: { erro: { codigo: 'E2404' } }, texto: '' }
  const achou = { status: 200, dados: { chaveAcesso: 'X' }, texto: '' }
  const v1 = URLS.producao['1.01']
  const v2 = URLS.producao['1.02']
  const consultar = async (respostas) => {
    const bases = []
    const cliente = criarCliente({ ambiente: 'producao', transporte: async (m, c, corpo, base) => {
      bases.push(base)
      if (respostas[base] === 'rede') throw new ErroRede('ETIMEDOUT')
      return respostas[base]
    } })
    return { r: await cliente.consultarDps('DPS1'), bases }
  }
  await comProducao('1.02', async () => {
    assert.deepEqual(await consultar({ [v2]: achou }), { r: achou, bases: [v2] })
    assert.deepEqual(await consultar({ [v2]: E2404, [v1]: achou }), { r: achou, bases: [v2, v1] })
    assert.equal((await consultar({ [v2]: E2404, [v1]: E2404 })).r, E2404)
    const fora = { status: 503, dados: {}, texto: '' }
    assert.equal((await consultar({ [v2]: E2404, [v1]: fora })).r, fora)
    await assert.rejects(consultar({ [v2]: E2404, [v1]: 'rede' }), ErroRede)
  })
  await comProducao(undefined, async () => assert.deepEqual(await consultar({ [v1]: E2404 }), { r: E2404, bases: [v1] }))
})

test('Release 4 (ainda desligado): campos do Simples só para optante ME/EPP ou pendente', () => {
  const inf = filho(carregarGabarito(gabaritoXml), 'infDPS')
  assert.throws(() => aplicarSimplesNacional(inf, { cAtvSN: '7' }), /regApIBSCBSSN/)
  assert.throws(() => aplicarSimplesNacional(inf, { regApIBSCBSSN: '1', cAtvSN: '99' }), /cAtvSN/)
  aplicarSimplesNacional(inf, { regApIBSCBSSN: '1', cAtvSN: '7' })
  assert.deepEqual(tags(filho(inf, 'prest/regTrib')), ['opSimpNac', 'regApTribSN', 'regApIBSCBSSN', 'regEspTrib'])
  assert.deepEqual(tags(filho(inf, 'serv/cServ')), ['cTribNac', 'cAtvSN', 'xDescServ'])
  const naoOptante = filho(carregarGabarito(gabaritoXml.replace('<opSimpNac>3<', '<opSimpNac>1<')), 'infDPS')
  aplicarSimplesNacional(naoOptante, {})
  assert.equal(filho(naoOptante, 'prest/regTrib/regApIBSCBSSN'), null)
})
