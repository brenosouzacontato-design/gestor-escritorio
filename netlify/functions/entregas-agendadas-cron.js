// netlify/functions/entregas-agendadas-cron.js
//
// Scheduled Function (netlify.toml, a cada 5 minutos): havendo entrega agendada
// cuja hora chegou, chama entregas-agendadas-background, que envia (uma função
// agendada só tem 30 s, pouco para várias guias).

const { createClient } = require('@supabase/supabase-js')
const { cabecalhoInterno } = require('./lib/autenticacao')
const { vencidos, fecharTravados, ErroEntrega } = require('./lib/entregasAgendadas')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)

exports.handler = async () => {
  try {
    await fecharTravados(supabase)
    const lista = await vencidos(supabase)
    if (!lista.length) return { statusCode: 200, body: 'nada a enviar' }
    const base = (process.env.URL || '').replace(/\/+$/, '')
    if (!base) throw new Error('endereço do site desconhecido (variável URL do Netlify).')
    const resp = await fetch(`${base}/.netlify/functions/entregas-agendadas-background`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...cabecalhoInterno() }, body: '{}',
      signal: AbortSignal.timeout(10000),
    })
    if (!resp.ok) throw new Error(`o envio não começou (${resp.status}).`)
    return { statusCode: 200, body: JSON.stringify({ vencidos: lista.length }) }
  } catch (e) {
    // banco ainda sem a tabela: fica parado até rodar o SQL
    if (e instanceof ErroEntrega) return { statusCode: 200, body: e.message }
    console.error('entregas-agendadas-cron:', e.message)
    return { statusCode: 500, body: e.message }
  }
}
