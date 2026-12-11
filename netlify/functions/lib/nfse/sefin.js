// netlify/functions/lib/nfse/sefin.js
//
// Cliente da API Sefin Nacional com TLS mútuo (certificado A1 da empresa).
//   POST /nfse         envia a DPS assinada (gzip + base64) e recebe a NFS-e
//   GET  /dps/{id}     descobre se uma DPS já gerou NFS-e (devolve a chave de acesso)
//   GET  /nfse/{chave} baixa o XML da NFS-e
//
// Respostas observadas na prática (produção restrita e produção, out/2026):
//   201 { chaveAcesso, idDps, nfseXmlGZipB64, alertas? }
//   200 { chaveAcesso }                                  (GET /dps)
//   404 { erro: { codigo: "E2404", descricao } }         (DPS sem NFS-e)
//   4xx { erros: [{ Codigo, Descricao, Complemento }] }  (rejeição)

const https = require('https')
const zlib = require('zlib')

const { V101, V102, versaoLeiaute } = require('./leiaute')

// Endereço por ambiente e versão do leiaute. Em produção cada endereço só aceita a sua versão.
const RESTRITA = 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional'
const URLS = {
  homologacao: { [V101]: RESTRITA, [V102]: RESTRITA },
  producao: { [V101]: 'https://sefin.nfse.gov.br/SefinNacional', [V102]: 'https://sefin.nfse.gov.br/v2' },
}

// Versão declarada na DPS assinada (<DPS versao="...">)
const versaoDaDps = (xml) => ((/<DPS\b[^>]*\bversao="([^"]+)"/.exec(String(xml)) || [])[1] === V102 ? V102 : V101)

class ErroRede extends Error {} // timeout ou falha de conexão: não dá para saber se a Sefin recebeu

const comprimir = (xml) => zlib.gzipSync(Buffer.isBuffer(xml) ? xml : Buffer.from(xml, 'utf8')).toString('base64')
const descomprimir = (b64) => zlib.gunzipSync(Buffer.from(b64, 'base64'))

// tls: { key, cert } em PEM (de certificado.lerPfx). `transporte` só nos testes: (método, caminho, corpo, base).
//
// O envio vai para o endereço da versão que está NO XML assinado, não para o da configuração: uma nota
// assinada na 1.01 e reenviada depois de ligar a 1.02 continua saindo pelo endereço da 1.01.
// Com a 1.02 ligada em produção, as consultas olham os dois endereços (a DPS pode ter saído pelo outro):
// "não existe" só vale quando os dois responderem; sem resposta de um deles, a consulta falha como rede.
function criarCliente({ tls, ambiente, timeoutMs = 20000, transporte = null }) {
  if (!URLS[ambiente]) throw new Error(`Ambiente desconhecido: ${ambiente}`)
  const versao = versaoLeiaute(ambiente)
  const bases = [...new Set(versao === V102 ? [URLS[ambiente][V102], URLS[ambiente][V101]] : [URLS[ambiente][V101]])]
  const agent = transporte ? null : new https.Agent({ key: tls.key, cert: tls.cert, keepAlive: true })

  function chamar(base, metodo, caminho, corpo) {
    if (transporte) return transporte(metodo, caminho, corpo, base)
    return new Promise((resolve, reject) => {
      const dados = corpo ? Buffer.from(JSON.stringify(corpo), 'utf8') : null
      const req = https.request(`${base}${caminho}`, {
        method: metodo,
        agent,
        headers: {
          Accept: 'application/json',
          ...(dados ? { 'Content-Type': 'application/json', 'Content-Length': dados.length } : {}),
        },
      }, (res) => {
        const partes = []
        res.on('data', (p) => partes.push(p))
        res.on('end', () => {
          const texto = Buffer.concat(partes).toString('utf8')
          let json = {}
          try { json = texto ? JSON.parse(texto) : {} } catch { json = {} }
          resolve({ status: res.statusCode, dados: json && typeof json === 'object' ? json : {}, texto })
        })
        res.on('error', (e) => reject(new ErroRede(`${e.code || e.name}: ${e.message}`)))
      })
      req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })))
      req.on('error', (e) => reject(new ErroRede(`${e.code || e.name}: ${e.message}`)))
      if (dados) req.write(dados)
      req.end()
    })
  }

  // Primeira resposta positiva entre os endereços; nenhuma: a primeira que não seja um simples 404
  async function consultar(caminho) {
    const respostas = []
    for (const base of bases) {
      const r = await chamar(base, 'GET', caminho)
      if (ok(r)) return r
      respostas.push(r)
    }
    return respostas.find((r) => r.status !== 404) || respostas[0]
  }

  return {
    ambiente,
    versao,
    emitir: (xmlAssinado) => chamar(URLS[ambiente][versaoDaDps(xmlAssinado)], 'POST', '/nfse', { dpsXmlGZipB64: comprimir(xmlAssinado) }),
    consultarDps: (id) => consultar(`/dps/${id}`),
    consultarNfse: (chave) => consultar(`/nfse/${chave}`),
  }
}

const ok = (r) => r.status >= 200 && r.status < 300

module.exports = { URLS, versaoDaDps, ErroRede, criarCliente, comprimir, descomprimir, ok }
