// integraApi.js
// Chamada à function do Integra Contador (SERPRO) — usada pela tela Integra
// Contador e pela aba Parcelamentos da empresa. Servidor:
// netlify/functions/integra-contador.js. Cada consulta/emissão é cobrada pelo
// SERPRO por requisição.
import { cabecalhosFunctions } from '../../lib/supabase'

export async function chamarIntegra(acao, dados = {}) {
  const r = await fetch('/.netlify/functions/integra-contador', {
    method: 'POST', headers: await cabecalhosFunctions(), body: JSON.stringify({ acao, ...dados }),
  })
  const corpo = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(corpo.erro || corpo.error || `Erro ${r.status}`)
  return corpo
}
