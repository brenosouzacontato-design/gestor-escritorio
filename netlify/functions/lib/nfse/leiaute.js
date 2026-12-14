// netlify/functions/lib/nfse/leiaute.js
//
// Versão do leiaute da DPS: endereço da Sefin, atributo `versao` e campos mudam sempre juntos.
//   1.01 (NT 004 + NT 007)  https://sefin.nfse.gov.br/SefinNacional
//   1.02 (NT 009)           https://sefin.nfse.gov.br/v2   (desde 08/12/2026, só aceita 1.02)
// Fontes (conferidas em 11/12/2026): página "APIs - Prod. Restrita e Produção", notícia "Releases 1, 2 e
// 3 em produção" e NFSe-ESQUEMAS_XSD-v1.02 (20261208), todas em gov.br/nfse. Links em docs/nfse-emissao.md.
//
// Uma só variável liga a produção: NFSE_LEIAUTE_PRODUCAO=1.02 (sem ela, ou com 1.01, fica como sempre foi).
// A produção restrita tem um endereço só e publica apenas os esquemas 1.02, então lá é sempre 1.02.
//
// O gabarito da empresa pode ser de qualquer versão (o portal passou a gerar 1.02 em 08/12/2026, e os
// gabaritos antigos são 1.01): ajustarLeiaute converte para a versão pedida, nos dois sentidos. O que não
// dá para converter sem inventar dado vira erro antes de gastar número da série.

const { filho, novo } = require('./xml')

const V101 = '1.01'
const V102 = '1.02'

function versaoLeiaute(ambiente, env = process.env) {
  if (ambiente === 'homologacao') return V102
  if (ambiente !== 'producao') throw new Error(`Ambiente desconhecido: ${ambiente}`)
  const v = String(env.NFSE_LEIAUTE_PRODUCAO || '').trim() || V101
  if (v !== V101 && v !== V102) throw new Error(`NFSE_LEIAUTE_PRODUCAO inválida: "${v}" (use 1.01 ou 1.02)`)
  return v
}

// Campos do Simples Nacional (regApIBSCBSSN e cAtvSN) são do Release 4 da NT 009, previsto para 24/12/2026:
// o XSD 1.02 de 08/12/2026 NÃO os tem e recusa a DPS com eles. Trocar para true só depois de conferir o XSD
// novo do portal (e atualizar os esquemas em __tests__/fixtures/xsd-1.02).
const RELEASE_4 = false

// Códigos de atividade do Simples Nacional aceitos no campo cAtvSN (NT 009, item 2.4)
const CODIGOS_ATIVIDADE_SN = ['7', '8', '9', '10', '11', '12', '13', '14', '90']
const FORMATOS_IBSCBS = { cIndOp: /^\d{6}$/, CST: /^\d{3}$/, cClassTrib: /^\d{6}$/, cNBS: /^\d{9}$/ }
// CST sem tributação de IBS/CBS no documento (isenção, imunidade/não incidência, tributação em documento
// específico): cIndOp não pode ser informado (NT 009, item 2.16; E0859)
const CST_SEM_TRIBUTACAO = ['400', '410', '820']

// Insere `elemento` em `pai` antes do primeiro filho cuja tag esteja em `antesDe` (ou no fim).
function inserirAntes(pai, elemento, antesDe) {
  const i = pai.children.findIndex((c) => antesDe.includes(c.tag))
  if (i < 0) pai.children.push(elemento)
  else pai.children.splice(i, 0, elemento)
}

const remover = (pai, tags) => { if (pai) pai.children = pai.children.filter((c) => !tags.includes(c.tag)) }
const texto = (no, caminho) => ((no && filho(no, caminho)) || { text: '' }).text.trim()

// Põe os filhos na ordem dada; tag fora da lista fica no fim (e o esquema da Sefin a acusa)
function ordenar(pai, ordem) {
  const pos = (c) => { const i = ordem.indexOf(c.tag); return i < 0 ? ordem.length : i }
  pai.children = pai.children.map((c, i) => [c, i]).sort((a, b) => pos(a[0]) - pos(b[0]) || a[1] - b[1]).map(([c]) => c)
}

const naoConverte = (grupo, versao) => new Error(
  `O gabarito da empresa tem ${grupo}, que mudou no leiaute ${versao}. Importe como gabarito uma NFS-e emitida na versão ${versao}.`)

// Dedução/redução da base (vDedRed, 1.01) ↔ ajuste da base (vAjusteBC, 1.02): percentual e valor só mudam
// de nome; lista de documentos e ajuste de comércio exterior têm estrutura diferente.
function converterAjusteBc(inf, de, para, nomes, versao) {
  const grupo = filho(inf, `valores/${de}`)
  if (!grupo) return
  if (!grupo.children.length || grupo.children.some((c) => !(c.tag in nomes))) throw naoConverte(`o grupo ${de}`, versao)
  grupo.tag = para
  for (const c of grupo.children) c.tag = nomes[c.tag]
}

// ---------- 1.02 (NT 009) ----------

// NFS-e regular (finNFSe = 0) com o destinatário igual ao tomador (indDest = 0). IBS/CBS vem da configuração
// da empresa (servicoPadrao).
function aplicar102(inf, servicoPadrao, versaoGabarito) {
  if (versaoGabarito !== V102 && filho(inf, 'serv/comExt')) throw naoConverte('o grupo de comércio exterior (comExt)', V102)
  converterAjusteBc(inf, 'vDedRed', 'vAjusteBC', { pDR: 'pAjusteBCISSQN', vDR: 'vAjusteBCISSQN' }, V102)

  remover(inf, ['finNFSe', 'indDest', 'dest'])
  inserirAntes(inf, novo('finNFSe', '0'), ['chNFSeRej', 'cLocEmi'])
  inserirAntes(inf, novo('indDest', '0'), ['interm', 'serv'])

  const cServ = filho(inf, 'serv/cServ')
  const regTrib = filho(inf, 'prest/regTrib')
  if (!cServ || !regTrib) throw new Error('Gabarito sem prest/regTrib ou serv/cServ')
  aplicarIbsCbs(inf, servicoPadrao)
  remover(regTrib, ['regApIBSCBSSN'])
  remover(cServ, ['cAtvSN'])
  if (RELEASE_4) aplicarSimplesNacional(inf, servicoPadrao)
  ordenar(cServ, ['cTribNac', 'cTribMun', 'cNBS', 'cAtvSN', 'cIntContrib', 'xDescServ'])
}

// Grupo IBSCBS: indicador da operação e CST/cClassTrib. Alíquotas e valores quem calcula é a Sefin. O NBS do
// serviço (cNBS, em serv/cServ) vai junto. O IBSCBS do gabarito, se houver, é substituído.
function aplicarIbsCbs(inf, servicoPadrao = {}) {
  const v = (campo) => String(servicoPadrao[campo] || '').replace(/\D/g, '')
  const comIndOp = !CST_SEM_TRIBUTACAO.includes(v('CST'))
  for (const campo of ['CST', 'cClassTrib', ...(comIndOp ? ['cIndOp'] : [])]) {
    if (!FORMATOS_IBSCBS[campo].test(v(campo))) {
      throw new Error(`Configure ${campo} de IBS/CBS da empresa (obrigatório para competência a partir de 10/2026)`)
    }
  }
  if (FORMATOS_IBSCBS.cNBS.test(v('cNBS'))) {
    const cServ = filho(inf, 'serv/cServ')
    remover(cServ, ['cNBS'])
    cServ.children.push(novo('cNBS', v('cNBS')))
  }
  const trib = novo('trib')
  trib.children = [novo('CST', v('CST')), novo('cClassTrib', v('cClassTrib'))]
  const valores = novo('valores')
  valores.children = [trib]
  const ibscbs = novo('IBSCBS')
  ibscbs.children = [...(comIndOp ? [novo('cIndOp', v('cIndOp'))] : []), valores]
  remover(inf, ['IBSCBS'])
  inf.children.push(ibscbs)
}

// Release 4 (ver RELEASE_4): obrigatórios para optante ME/EPP ou com opção pendente (opSimpNac 3 ou 4)
function aplicarSimplesNacional(inf, servicoPadrao = {}) {
  const regTrib = filho(inf, 'prest/regTrib')
  if (!['3', '4'].includes(texto(regTrib, 'opSimpNac'))) return
  const regime = String(servicoPadrao.regApIBSCBSSN || '')
  const atividade = String(servicoPadrao.cAtvSN || '')
  if (!['1', '2', '3'].includes(regime)) {
    throw new Error('Configure o regime de apuração do IBS/CBS no Simples Nacional (regApIBSCBSSN) da empresa')
  }
  if (!CODIGOS_ATIVIDADE_SN.includes(atividade)) {
    throw new Error('Configure o código de atividade do Simples Nacional (cAtvSN) da empresa')
  }
  inserirAntes(regTrib, novo('regApIBSCBSSN', regime), ['regEspTrib'])
  inserirAntes(filho(inf, 'serv/cServ'), novo('cAtvSN', atividade), ['cIntContrib', 'xDescServ'])
}

// ---------- 1.01, a partir de gabarito 1.02 ----------

function voltarPara101(inf) {
  if (filho(inf, 'serv/comExt')) throw naoConverte('o grupo de comércio exterior (comExt)', V101)
  converterAjusteBc(inf, 'vAjusteBC', 'vDedRed', { pAjusteBCISSQN: 'pDR', vAjusteBCISSQN: 'vDR' }, V101)
  remover(inf, ['finNFSe', 'indDest', 'dest'])
  remover(filho(inf, 'prest/regTrib'), ['regApIBSCBSSN'])
  remover(filho(inf, 'serv/atvEvento'), ['cMun'])
  const cServ = filho(inf, 'serv/cServ')
  if (cServ) {
    remover(cServ, ['cAtvSN'])
    ordenar(cServ, ['cTribNac', 'cTribMun', 'xDescServ', 'cNBS', 'cIntContrib'])
  }

  // IBSCBS na 1.01: finNFSe e indDest dentro do grupo, CST/cClassTrib dentro de gIBSCBS, cIndOp obrigatório
  const antigo = filho(inf, 'IBSCBS')
  if (!antigo) return
  const [cIndOp, cst, classe] = ['cIndOp', 'valores/trib/CST', 'valores/trib/cClassTrib'].map((c) => texto(antigo, c))
  remover(inf, ['IBSCBS'])
  if (!cIndOp || !cst || !classe) return
  const g = novo('gIBSCBS')
  g.children = [novo('CST', cst), novo('cClassTrib', classe)]
  const trib = novo('trib')
  trib.children = [g]
  const valores = novo('valores')
  valores.children = [trib]
  const ibscbs = novo('IBSCBS')
  ibscbs.children = [novo('finNFSe', '0'), novo('cIndOp', cIndOp), novo('indDest', '0'), valores]
  inf.children.push(ibscbs)
}

// Códigos de IBS/CBS da configuração da empresa no lugar dos que vieram no gabarito (1.01). Os do gabarito
// envelhecem: a Sefin tira indicadores da tabela e recusa a nota com E1000 (caso 050103, 14/12/2026).
// Só troca o conjunto completo (cIndOp, CST e cClassTrib), para não misturar as duas fontes, e só se o
// gabarito já tiver o grupo: sem IBSCBS no gabarito, a DPS 1.01 continua sem ele.
function codigosDaConfiguracao101(inf, servicoPadrao = {}) {
  const v = (campo) => String(servicoPadrao[campo] || '').replace(/\D/g, '')
  const cIndOp = filho(inf, 'IBSCBS/cIndOp')
  const g = filho(inf, 'IBSCBS/valores/trib/gIBSCBS')
  if (!cIndOp || !g || ['cIndOp', 'CST', 'cClassTrib'].some((c) => !FORMATOS_IBSCBS[c].test(v(c)))) return
  cIndOp.text = v('cIndOp')
  // Outra classificação: os complementos do gabarito (crédito presumido, diferimento...) não valem mais
  if (texto(g, 'CST') !== v('CST') || texto(g, 'cClassTrib') !== v('cClassTrib')) {
    g.children = [novo('CST', v('CST')), novo('cClassTrib', v('cClassTrib'))]
  }
  const cServ = filho(inf, 'serv/cServ')
  if (cServ && FORMATOS_IBSCBS.cNBS.test(v('cNBS'))) {
    remover(cServ, ['cNBS'])
    inserirAntes(cServ, novo('cNBS', v('cNBS')), ['cIntContrib'])
  }
}

// Deixa a DPS (cópia do gabarito) na versão pedida: atributo `versao` e campos. Para 1.01, do gabarito que
// já é dessa época (1.00 ou 1.01) só mudam os códigos de IBS/CBS configurados na empresa.
function ajustarLeiaute(dps, versao, servicoPadrao = {}) {
  const atributo = dps.attrs.find(([k]) => k === 'versao')
  const versaoGabarito = atributo ? atributo[1] : V101
  const inf = filho(dps, 'infDPS')
  if (versao === V102) aplicar102(inf, servicoPadrao, versaoGabarito)
  else {
    if (versaoGabarito === V102) voltarPara101(inf)
    codigosDaConfiguracao101(inf, servicoPadrao)
    if (versaoGabarito !== V102) return
  }
  if (atributo) atributo[1] = versao
  else dps.attrs.push(['versao', versao])
}

module.exports = {
  V101, V102, RELEASE_4, versaoLeiaute, ajustarLeiaute, aplicarSimplesNacional, inserirAntes, remover,
  CODIGOS_ATIVIDADE_SN, FORMATOS_IBSCBS,
}
