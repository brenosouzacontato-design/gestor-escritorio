// netlify/functions/painel-grupo-entregue.js
//
// O escritório mandou o link do painel de GRUPO pelo WhatsApp (botão "Enviar
// no WhatsApp" do CompartilharGrupoModal.jsx, que abre o wa.me — a mensagem
// sai do WhatsApp do escritório, não pela Evolution). Sem isso o Fechamento e
// a Central de Entregas continuavam mostrando as guias das empresas do grupo
// como "a entregar". Aqui, para cada empresa, o que está no painel e ainda não
// constava como entregue fica entregue pelo painel (lib/entregaPainel.js →
// marcarPainelEntregue). Quando o cliente abre o link, painel-evento.js marca
// visto_em, como no painel de uma empresa só.
//
//   POST { clienteIds: [uuid, ...] }
//   → { ok, empresas: [{ clienteId, marcados } | { clienteId, erro }] }
// Exige login do escritório.

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio } = require('./lib/autenticacao')
const { marcarPainelEntregue } = require('./lib/entregaPainel')

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Método não permitido, use POST.' })
  const negado = await exigirEscritorio(event, 'painel-grupo-entregue', { sempre: true })
  if (negado) return negado

  let clienteIds
  try {
    clienteIds = JSON.parse(event.body || '{}').clienteIds
  } catch {
    return resposta(400, { error: 'Body inválido.' })
  }
  if (!Array.isArray(clienteIds) || clienteIds.length === 0 || clienteIds.length > 30 || !clienteIds.every((id) => UUID.test(id || ''))) {
    return resposta(400, { error: 'Empresas inválidas.' })
  }

  const empresas = []
  for (const clienteId of [...new Set(clienteIds)]) {
    try {
      empresas.push({ clienteId, marcados: await marcarPainelEntregue(supabase, clienteId, { destino: 'WhatsApp do escritório · painel de grupo' }) })
    } catch (e) {
      console.error('painel-grupo-entregue:', clienteId, e.message)
      empresas.push({ clienteId, erro: e.message })
    }
  }
  const falhou = empresas.every((e) => e.erro)
  return resposta(falhou ? 500 : 200, { ok: !falhou, empresas, ...(falhou ? { error: empresas[0].erro } : {}) })
}

function resposta(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}
