// netlify/functions/painel-aviso-enviar.js
//
// Aviso no WhatsApp do cliente com o link curto do painel, quando o
// escritório pede: ao concluir a edição do painel, pelo botão "Notificar
// cliente" do painel ou na pergunta que aparece ao anexar uma guia nova.
// (Antes saía sozinho a cada guia anexada — guias-aviso-cron, desligado.)
//
//   POST { clienteId, simular?, forcar? }
//     simular: só monta a prévia (mensagem, destino, guias) e não envia
//     forcar:  envia mesmo no horário de silêncio (19h–7h)
//   → { ok, enviada, destino, guias: [{id, titulo}], generica, mensagem, silencio } | { error }
//     generica: havia guia paga ou de competência anterior pendente de entrega,
//     então a mensagem não lista guias (só avisa que o painel foi atualizado)
//
// Deu certo: as guias e documentos da mensagem, e o resto que está no painel
// ainda sem entrega (holerite, declaração, guia paga — avisoPainel.js →
// outrosNoPainel), ficam entregues (entrega_canal 'painel') —
// a Central de Entregas mostra "entregue" e, quando o cliente abre/baixa pelo
// painel, "aberta". Falhou: grava entrega_erro nelas.
// Exige login do escritório.

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio } = require('./lib/autenticacao')
const { entregarPainel } = require('./lib/entregaPainel')

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Método não permitido, use POST.' })
  const negado = await exigirEscritorio(event, 'painel-aviso-enviar', { sempre: true })
  if (negado) return negado

  let clienteId, simular, forcar
  try {
    const body = JSON.parse(event.body || '{}')
    clienteId = body.clienteId
    simular = !!body.simular
    forcar = !!body.forcar
  } catch {
    return resposta(400, { error: 'Body inválido.' })
  }
  if (!UUID.test(clienteId || '')) return resposta(400, { error: 'Empresa inválida.' })

  const r = await entregarPainel(supabase, { clienteId, simular, forcar })
  return resposta(r.status, r.corpo)
}

function resposta(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}
