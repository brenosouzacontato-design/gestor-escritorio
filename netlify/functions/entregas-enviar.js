// netlify/functions/entregas-enviar.js
//
// Central de Entregas (src/pages/entregas): manda UMA guia anexada (linha de
// `documentos`) pelo WhatsApp do escritório pro cliente e marca como
// entregue. Uma guia por chamada — a tela manda as selecionadas uma de cada
// vez, assim nenhuma chamada passa do limite de tempo do Netlify.
//   POST { documentoId, destino?, incluirPrint? }  → { ok, destino, print? } | { error }
// `incluirPrint`: guia de parcelamento com print da tabela de parcelas (robô,
// "Todas em aberto") manda o print logo depois do PDF, para o mesmo número.
// `destino` (opcional) troca o número/grupo só desse envio; sem ele vale
// clientes.whatsapp_entrega e, se vazio, clientes.telefone. Guia de parcelamento
// avulso (sem empresa): destino ou parcelamentos.whatsapp_envio.
// Exige login do escritório. Colunas em supabase-schema-central-entregas.sql.

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio } = require('./lib/autenticacao')
const { entregarGuia } = require('./lib/entregaGuia')

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Método não permitido, use POST.' })
  const negado = await exigirEscritorio(event, 'entregas-enviar', { sempre: true })
  if (negado) return negado

  let documentoId, destinoPedido, incluirPrint
  try {
    const body = JSON.parse(event.body || '{}')
    documentoId = body.documentoId
    destinoPedido = body.destino ? String(body.destino).slice(0, 60) : null
    incluirPrint = !!body.incluirPrint
  } catch {
    return resposta(400, { error: 'Body inválido.' })
  }
  if (!UUID.test(documentoId || '')) return resposta(400, { error: 'Guia inválida.' })

  const r = await entregarGuia(supabase, { documentoId, destino: destinoPedido, incluirPrint })
  return resposta(r.status, r.corpo)
}

function resposta(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}
