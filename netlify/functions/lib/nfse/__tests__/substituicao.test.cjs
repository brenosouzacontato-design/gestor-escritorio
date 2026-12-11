// Substituição de NFS-e autorizada: substituta com <subst> na DPS, sem travar na duplicidade com a
// original, e a original passa a "substituida" quando a substituta é autorizada. Sefin simulada.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const { RepositorioMemoria } = require('../repositorio')
const { criarLote, substituirNota, totais, NotaNaoEditavel } = require('../lotes')
const { criarEmissor, EmissaoBloqueada } = require('../emissor')
const { criarCliente, comprimir, descomprimir } = require('../sefin')
const { lerPfx } = require('../certificado')
const { verificar } = require('../assinatura')
const { lerElemento, filho } = require('../xml')
const { montarDps, carregarGabarito, aplicarSubstituicao } = require('../dps')

const G = path.join(__dirname, 'golden')
const cert = lerPfx(fs.readFileSync(path.join(G, 'teste.pfx')), 'teste')
const GABARITO = fs.readFileSync(path.join(G, 'gabarito_dps.xml'), 'utf8')
const HOJE = '2026-10-15'
const CHAVE_1 = '31546062247619250000178000000000001326100000000001'
const CHAVE_2 = '31546062247619250000178000000000001426100000000002'

const EMPRESA = {
  cliente_id: 'cli-1', ambiente: 'homologacao', serie_dps: '900', codigo_municipio: '3154606', cnpj: '47619250000178',
  regra_competencia: 'mes_do_atendimento', servico_padrao: { cTribNac: '041201', tribISSQN: '1', tpRetISSQN: '1', regApIBSCBSSN: '1', cAtvSN: '7', cNBS: '123012300', cIndOp: '030101', CST: '200', cClassTrib: '200028' },
  campos_obrigatorios: ['nome', 'cpf', 'data', 'valor', 'descricao'], gabarito_xml: GABARITO,
}

function sefinFalsa() {
  const s = { enviados: [], chaves: [CHAVE_1, CHAVE_2], n: 13 }
  s.transporte = async (metodo, caminho, corpo) => {
    if (metodo === 'POST' && caminho === '/nfse') {
      s.enviados.push(descomprimir(corpo.dpsXmlGZipB64).toString('utf8'))
      const chave = s.chaves.shift()
      const numero = String(s.n++)
      const xml = `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"><nNFSe>${numero}</nNFSe></infNFSe></NFSe>`
      return { status: 201, dados: { chaveAcesso: chave, nfseXmlGZipB64: comprimir(xml) }, texto: '' }
    }
    return { status: 404, dados: { erro: { codigo: 'E2404', descricao: 'x' } }, texto: '' }
  }
  return s
}

async function ambiente() {
  const repo = new RepositorioMemoria({ empresas: [EMPRESA] })
  const sefin = sefinFalsa()
  const cliente = criarCliente({ tls: null, ambiente: 'homologacao', transporte: sefin.transporte })
  const emissor = criarEmissor({ repo, empresa: EMPRESA, certificado: cert, cliente, usuario: 'teste@x' })
  const lote = await criarLote(repo, {
    empresa: EMPRESA, origem: 'colado', hoje: HOJE, registros: [
      { nome: 'Empresa Tomadora', cpf: '45426119000169', data: '2026-04-07', valor: '1000.00', descricao: 'Consulta referente a 07/04/2026.', avisos: [] },
    ],
  })
  const [a] = await repo.listarNotasLote(lote)
  return { repo, sefin, emissor, a: a.id, lote }
}

test('DPS da substituta leva <subst> antes de <prest>, assinada', () => {
  const dps = montarDps({
    gabarito: carregarGabarito(GABARITO), ambiente: 'homologacao', serie: '900', nDps: 5,
    empresa: { cnpj: EMPRESA.cnpj, codigoMunicipio: EMPRESA.codigo_municipio, regraCompetencia: 'mes_do_atendimento', servicoPadrao: EMPRESA.servico_padrao },
    cpfTomador: '45426119000169', nomeTomador: 'X', descricao: 'Consulta referente a abril de 2026.', valor: '1000.00',
    dataAtendimento: '2026-04-07', agora: new Date('2026-10-15T12:00:00Z'),
    substituicao: { chave: CHAVE_1, codigo: '99', motivo: 'Correção da descrição do serviço.' },
  })
  const inf = filho(dps, 'infDPS')
  const tags = inf.children.map((c) => c.tag)
  assert.equal(tags.indexOf('subst') + 1, tags.indexOf('prest'))
  assert.ok(tags.indexOf('cLocEmi') < tags.indexOf('subst'))
  assert.deepEqual(filho(inf, 'subst').children.map((c) => [c.tag, c.text]),
    [['chSubstda', CHAVE_1], ['cMotivo', '99'], ['xMotivo', 'Correção da descrição do serviço.']])
})

test('substituição: chave e motivo conferidos', () => {
  const inf = filho(carregarGabarito(GABARITO), 'infDPS')
  assert.throws(() => aplicarSubstituicao(inf, { chave: '123', motivo: 'Correção da descrição do serviço.' }), /50 caracteres/)
  assert.throws(() => aplicarSubstituicao(inf, { chave: CHAVE_1, codigo: '99', motivo: 'curto' }), /15 caracteres/)
  assert.throws(() => aplicarSubstituicao(inf, { chave: CHAVE_1, codigo: '07', motivo: 'Correção da descrição do serviço.' }), /Motivo/)
  aplicarSubstituicao(inf, null)
  assert.equal(filho(inf, 'subst'), null)
})

test('fluxo: substituta emitida com <subst>, original vira substituída, totais sem dobrar', async () => {
  const { repo, sefin, emissor, a, lote } = await ambiente()
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  assert.doesNotMatch(sefin.enviados[0], /<subst>/)

  const nova = await substituirNota(repo, EMPRESA, a, { campos: { descricao: 'Consulta referente a abril de 2026.' } }, HOJE)
  const n = await repo.obterNota(nova)
  assert.equal(n.estado, 'validada') // não trava como "Já emitida" contra a original
  assert.deepEqual(n.erros, [])
  assert.equal(n.descricao, 'Consulta referente a abril de 2026.')
  assert.equal(n.subst_chave, CHAVE_1)
  await assert.rejects(substituirNota(repo, EMPRESA, a, {}, HOJE), NotaNaoEditavel) // uma substituta por vez

  const r = await emissor.emitir(nova)
  assert.deepEqual([r.estado, r.numero_nfse], ['autorizada', '14'])
  assert.match(sefin.enviados[1], new RegExp(`<subst><chSubstda>${CHAVE_1}</chSubstda><cMotivo>99</cMotivo><xMotivo>[^<]{15,}</xMotivo></subst><prest>`))
  verificar(lerElemento(sefin.enviados[1], 'DPS'))

  const original = await repo.obterNota(a)
  assert.equal(original.estado, 'substituida')
  assert.match(original.mensagem_sefin, /Substituída pela NFS-e nº 14/)
  await assert.rejects(emissor.emitir(a), EmissaoBloqueada)
  assert.deepEqual(totais(await repo.listarNotasLote(lote)), { servico: '1000.00', emitido: '1000.00', faltando: '0.00' })
})

test('só nota autorizada pode ser substituída', async () => {
  const { repo, a } = await ambiente()
  await assert.rejects(substituirNota(repo, EMPRESA, a, {}, HOJE), NotaNaoEditavel)
})
