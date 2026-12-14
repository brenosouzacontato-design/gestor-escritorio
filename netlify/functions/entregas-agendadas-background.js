// netlify/functions/entregas-agendadas-background.js
//
// Envia as entregas agendadas cuja hora chegou (lib/entregasAgendadas.js).
// Só a própria aplicação chama (entregas-agendadas-cron.js, x-segredo-interno).

const { createClient } = require('@supabase/supabase-js')
const { chamadaInterna } = require('./lib/autenticacao')
const { executar } = require('./lib/entregasAgendadas')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)

exports.handler = async (event) => {
  if (!chamadaInterna(event)) return { statusCode: 401, body: '' }
  try {
    console.log('entregas-agendadas:', JSON.stringify(await executar(supabase)))
  } catch (e) {
    console.error('entregas-agendadas-background:', e.message)
  }
  return { statusCode: 200, body: '' }
}
