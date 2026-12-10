const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { lerImpressao, camposDaImpressao } = require('../meiImpressao')
const { extrairCampos, desenharDanfse } = require('../danfse/danfse')

// Nota de MEI real do Emissor Nacional, com prestador trocado por dados fictícios: a mesma nota
// como "versão para impressão" (sem captcha) e como XML autorizado.
const FIX = path.join(__dirname, 'fixtures')
const HTML = fs.readFileSync(path.join(FIX, 'mei_impressao.html'), 'utf8')
const XML = fs.readFileSync(path.join(FIX, 'mei_nfse.xml'), 'utf8')
const IBGE = { 'Ribeirão das Neves/MG': '3154606' }
const buscarIbge = async (nome, uf) => IBGE[`${nome}/${uf}`] || null

test('lê painéis e campos da versão para impressão', () => {
  const s = lerImpressao(HTML)
  assert.strictEqual(s['Identificação da NFS-e']['Chave de acesso'], '31241042211222333000181000000000000526114018684686')
  assert.strictEqual(s.Tomador['Nome/Razão Social'], 'MMS ARMAZENAGEM E LOGISTICA S/A')
  assert.strictEqual(s['Tributação Municipal']['Valor do Serviço'], '466,67')
  assert.strictEqual(s.Emitente['Inscrição Municipal'], '')
})

test('campos da página batem com os do XML autorizado', async () => {
  const doXml = await extrairCampos(XML, { buscarMunicipio: async () => null })
  const daPagina = await camposDaImpressao(HTML, { competencia: '2026-11-09', buscarIbge })
  assert.deepStrictEqual(daPagina, doXml)
})

test('sem resposta do IBGE, o código do tomador fica com traço', async () => {
  const c = await camposDaImpressao(HTML, { competencia: '2026-11-09', buscarIbge: async () => null })
  assert.strictEqual(c.tomador.ibgeCep, '- / 33.822-722')
  assert.strictEqual(c.prestador.ibgeCep, '3124104 / 32.800-000')
})

test('página que não é de nota é recusada', async () => {
  await assert.rejects(() => camposDaImpressao('<html><body>Sessão expirada</body></html>'), /chave de acesso/)
})

test('gera o PDF do DANFSe', async () => {
  const pdf = await desenharDanfse(await camposDaImpressao(HTML, { competencia: '2026-11-09', buscarIbge }))
  assert.strictEqual(pdf.subarray(0, 5).toString(), '%PDF-')
})

test('chave nova com letras no fim (12/2026) monta a nota com o número certo', async () => {
  const nova = '311860122695370060001070000000000005261270000IAUI3'
  const html = HTML.split('31241042211222333000181000000000000526114018684686').join(nova)
  const campos = await camposDaImpressao(html, { competencia: '2026-12-10', buscarIbge })
  assert.strictEqual(campos.chave, nova)
  assert.strictEqual(campos.identificacao.numero, '5')
})

test('layout de 12/2026 (painéis renomeados) monta o DANFSe completo', async () => {
  const html = fs.readFileSync(path.join(FIX, 'mei_impressao_2026_12.html'), 'utf8')
  const c = await camposDaImpressao(html, { competencia: '2026-12-10', buscarIbge: async () => null })
  assert.strictEqual(c.chave, '311860122422112220001810000000000005261270000ABCD3')
  assert.strictEqual(c.identificacao.numero, '5')
  assert.strictEqual(c.identificacao.nDPS, '5')
  assert.strictEqual(c.identificacao.situacao, 'NFS-e MEI')
  assert.strictEqual(c.prestador.doc, '42.211.222/0001-81')
  assert.strictEqual(c.tomador.doc, '11.222.333/0001-81')
  assert.strictEqual(c.tomador.nome, 'TOMADOR EXEMPLO LTDA')
  assert.strictEqual(c.servico.codigo, '07.02.02')
  assert.strictEqual(c.issqn.incidencia, 'Belo Horizonte / MG / BR')
  assert.strictEqual(c.totais.servico, 'R$ 1.800,00')
  const pdf = await desenharDanfse(c)
  assert.ok(pdf.length > 10000)
})
