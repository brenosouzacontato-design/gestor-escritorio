// netlify/functions/relatorio-fechamento-enviar.js
//
// Manda o PDF do relatório de pendências do Fechamento (gerado no navegador —
// src/lib/relatorioFechamento.js) para o WhatsApp da equipe: um grupo
// (…@g.us) ou um número, pela instância da Evolution do escritório.
//
//   POST { destino, pdfBase64, nomeArquivo, legenda }
//   → { ok: true, destino } | { error }
// Exige login do escritório.

const { exigirEscritorio } = require('./lib/autenticacao')
const { enviarDocumento, numeroWhatsapp } = require('./lib/whatsapp')

const LIMITE_BYTES = 4 * 1024 * 1024 // o corpo da function vai até ~6 MB

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Método não permitido, use POST.' })
  const negado = await exigirEscritorio(event, 'relatorio-fechamento-enviar', { sempre: true })
  if (negado) return negado

  let body
  try { body = JSON.parse(event.body || '{}') } catch { return resposta(400, { error: 'Body inválido.' }) }
  const destino = numeroWhatsapp(body.destino)
  if (!destino) return resposta(400, { error: 'WhatsApp de destino inválido: escolha um grupo ou digite o número com DDD.' })
  const pdf = String(body.pdfBase64 || '').replace(/^data:[^,]*,/, '')
  if (!/^[A-Za-z0-9+/=]+$/.test(pdf) || pdf.length < 100) return resposta(400, { error: 'PDF inválido.' })
  if (pdf.length * 0.75 > LIMITE_BYTES) return resposta(413, { error: 'PDF grande demais para enviar pelo WhatsApp (escolha uma carteira).' })

  const envio = await enviarDocumento(destino, {
    media: pdf,
    fileName: String(body.nomeArquivo || 'Pendencias fechamento.pdf').slice(0, 120),
    caption: String(body.legenda || '').slice(0, 1000),
  })
  if (!envio.sucesso) return resposta(502, { error: envio.erro })
  return resposta(200, { ok: true, destino })
}

function resposta(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}
