// Valida uma DPS contra o XSD oficial da NFS-e Nacional (gov.br/nfse, "Documentação Atual"), com o xmllint
// de verdade (libxml2 em WebAssembly). Esquemas em fixtures/xsd-1.01 (09/02/2026) e xsd-1.02 (08/12/2026),
// copiados sem alteração do pacote oficial.
//
// O padrão da série na 1.01 vem com ^ e $, que em XSD são caracteres literais (a Sefin, em .NET, aceita como
// âncoras; o libxml2 recusaria qualquer série): tirados só na memória. A 1.02 já corrigiu isso.
const fs = require('fs')
const path = require('path')
const { validateXML } = require('xmllint-wasm')

// Devolve a lista de erros do esquema (vazia: válida)
async function errosXsd(xml, versao) {
  const pasta = path.join(__dirname, 'fixtures', `xsd-${versao}`)
  const ler = (nome) => ({ fileName: nome, contents: fs.readFileSync(path.join(pasta, nome), 'utf8').replace(/(<xs:pattern value=")\^(.*?)\$("\/>)/g, '$1$2$3') })
  const r = await validateXML({
    xml: [{ fileName: 'dps.xml', contents: xml }],
    schema: [ler(`DPS_v${versao}.xsd`)],
    preload: [`tiposComplexos_v${versao}.xsd`, `tiposSimples_v${versao}.xsd`, 'xmldsig-core-schema.xsd'].map(ler),
  })
  return r.valid ? [] : r.errors.map((e) => e.message || e.rawMessage)
}

module.exports = { errosXsd }
