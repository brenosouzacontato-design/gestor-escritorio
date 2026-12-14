// netlify/functions/entregas-agendar.js
//
// Agenda ou cancela uma entrega (Central de Entregas e painel). Exige login.
//   POST { acao: 'agendar', tipo: 'guia', documentoId, quando, forcar? }
//   POST { acao: 'agendar', tipo: 'painel', clienteId, quando, forcar? }
//   POST { acao: 'cancelar', id }
//     quando: 'AAAA-MM-DDTHH:mm' (Brasília); forcar: aceita o horário de silêncio
//   → { ok, agendamento? } | { error, silencio? }

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio, usuarioEscritorio } = require('./lib/autenticacao')
const { agendar, cancelar, ErroEntrega } = require('./lib/entregasAgendadas')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Método não permitido, use POST.' })
  const negado = await exigirEscritorio(event, 'entregas-agendar', { sempre: true })
  if (negado) return negado

  let p
  try { p = JSON.parse(event.body || '{}') } catch { return resposta(400, { error: 'Body inválido.' }) }
  try {
    if (p.acao === 'cancelar') {
      if (!UUID.test(p.id || '')) return resposta(400, { error: 'Agendamento inválido.' })
      await cancelar(supabase, p.id)
      return resposta(200, { ok: true })
    }
    if (p.acao !== 'agendar' || !['guia', 'painel'].includes(p.tipo)) return resposta(400, { error: 'Ação inválida.' })
    if (!UUID.test((p.tipo === 'guia' ? p.documentoId : p.clienteId) || '')) return resposta(400, { error: 'Guia ou empresa inválida.' })
    const usuario = await usuarioEscritorio(event)
    return resposta(200, { ok: true, agendamento: await agendar(supabase, p, { criadoPor: usuario?.email || null }) })
  } catch (e) {
    if (e instanceof ErroEntrega) return resposta(e.extra.silencio ? 409 : 400, { error: e.message, ...e.extra })
    console.error('entregas-agendar:', e.message)
    return resposta(500, { error: e.message })
  }
}

function resposta(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}
