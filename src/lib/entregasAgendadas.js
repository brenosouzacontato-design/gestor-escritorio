// entregasAgendadas.js — entregas com hora marcada (tela)
// Tabela entregas_agendadas (supabase-schema-entregas-agendadas.sql). Gravar e
// cancelar: netlify/functions/entregas-agendar.js; enviar: entregas-agendadas-cron.js.
import { supabase, cabecalhosFunctions } from './supabase'
import { travarEntrega } from './travaEmpresa'

async function chamar(corpo) {
  const resp = await fetch('/.netlify/functions/entregas-agendar', {
    method: 'POST', headers: await cabecalhosFunctions(), body: JSON.stringify(corpo),
  })
  const r = await resp.json().catch(() => ({}))
  if (!resp.ok) {
    const e = new Error(r.error || `Falha ao agendar (${resp.status}).`)
    e.silencio = !!r.silencio
    throw e
  }
  return r
}

// alvo: { tipo: 'guia', documentoId } | { tipo: 'painel', clienteId, documentoIds }
// (documentoIds: o que o aviso vai listar). Todos passam pela trava de empresa.
export async function agendarEntrega({ documentoIds = [], ...alvo }, quando, { forcar = false } = {}) {
  for (const id of alvo.tipo === 'guia' ? [alvo.documentoId] : documentoIds) await travarEntrega(id)
  return (await chamar({ acao: 'agendar', ...alvo, quando, forcar })).agendamento
}

export const cancelarEntregaAgendada = (id) => chamar({ acao: 'cancelar', id })

// Em aberto, mais os que falharam nos últimos 7 dias. Banco sem a tabela: nenhum.
export async function listarEntregasAgendadas({ clienteId = null } = {}) {
  const desde = new Date(Date.now() - 7 * 86400000).toISOString()
  let q = supabase.from('entregas_agendadas').select('*')
    .or(`situacao.in.(agendada,processando),and(situacao.eq.erro,executado_em.gte.${desde})`)
  if (clienteId) q = q.eq('cliente_id', clienteId)
  const { data, error } = await q.order('criado_em', { ascending: false })
  return error ? [] : data || []
}

const FUSO = 'America/Sao_Paulo'
export const fmtAgendada = (iso) => new Date(iso)
  .toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ' às ')

// Sugestão do campo: amanhã às 8h (Brasília), no formato do datetime-local
export function horarioSugerido(agora = new Date()) {
  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(agora.getTime() + 86400000))
  return `${dia}T08:00`
}
export const agoraBrasilia = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 16)
