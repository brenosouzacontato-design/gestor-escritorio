// netlify/functions/lib/entregasAgendadas.js
//
// Entregas com hora marcada (tabela entregas_agendadas,
// supabase-schema-entregas-agendadas.sql): uma guia em PDF ou o aviso do painel.
// Horário vindo da tela (AAAA-MM-DDTHH:mm) é hora de Brasília.

const { horarioDeSilencio, numeroWhatsapp } = require('./whatsapp')
const { quando, quandoBR } = require('./nfse/agendamentos')
const { entregarGuia } = require('./entregaGuia')
const { entregarPainel } = require('./entregaPainel')
const { empresaExcluida } = require('./empresaExcluida')

const MAX_DIAS_FRENTE = 180
// "processando" há mais que isso: o envio caiu no meio (pode ou não ter saído)
const TRAVADO_MS = 10 * 60 * 1000

class ErroEntrega extends Error {
  constructor(mensagem, extra = {}) {
    super(mensagem)
    this.extra = extra
  }
}
const semTabela = (e) => !!e && (['42P01', 'PGRST205'].includes(e.code) || /entregas_agendadas.*(does not exist|schema cache)/i.test(e.message || ''))
const falhar = (error) => {
  if (!error) return
  if (semTabela(error)) throw new ErroEntrega('Para agendar entregas, falta rodar supabase-schema-entregas-agendadas.sql no SQL Editor do Supabase.')
  throw new Error(error.message)
}

// p: { tipo: 'guia' | 'painel', documentoId?, clienteId?, quando, forcar? }
// Já havendo um agendamento em aberto para a mesma guia/painel, troca o horário.
async function agendar(db, p, { criadoPor = null, agora = new Date() } = {}) {
  const em = quando(p.quando)
  if (!em) throw new ErroEntrega('Informe o dia e a hora da entrega.')
  if (em <= agora) throw new ErroEntrega('Esse horário já passou.')
  if (em - agora > MAX_DIAS_FRENTE * 86400000) throw new ErroEntrega(`Agende para no máximo ${MAX_DIAS_FRENTE} dias à frente.`)
  if (horarioDeSilencio(em) && !p.forcar) {
    throw new ErroEntrega(`${quandoBR(em)} cai no horário de silêncio.`, { silencio: true })
  }

  let clienteId = p.clienteId
  if (p.tipo === 'guia') {
    const { data: doc, error } = await db.from('documentos').select('id, cliente_id, storage_path').eq('id', p.documentoId).maybeSingle()
    falhar(error)
    if (!doc?.storage_path) throw new ErroEntrega('Guia não encontrada.')
    if (!doc.cliente_id) throw new ErroEntrega('A guia não está ligada a uma empresa.')
    clienteId = doc.cliente_id
  }
  const { data: cliente, error: errCliente } = await db.from('clientes').select('*').eq('id', clienteId).maybeSingle()
  falhar(errCliente)
  if (!cliente) throw new ErroEntrega('Empresa não encontrada.')
  if (p.tipo === 'painel' && cliente.painel_ativo === false) throw new ErroEntrega(`${cliente.nome}: o painel está desligado (aba Empresas da Central).`)
  if (!numeroWhatsapp(cliente.whatsapp_entrega || cliente.telefone)) {
    throw new ErroEntrega(`${cliente.nome}: sem WhatsApp de entrega. Cadastre o número na aba Empresas da Central.`)
  }

  let aberto = db.from('entregas_agendadas').update({ executar_em: em.toISOString(), criado_por: criadoPor, criado_em: agora.toISOString() })
    .eq('situacao', 'agendada').eq('tipo', p.tipo)
  aberto = p.tipo === 'guia' ? aberto.eq('documento_id', p.documentoId) : aberto.eq('cliente_id', clienteId)
  const { data: trocado, error: errTroca } = await aberto.select('*')
  falhar(errTroca)
  if (trocado?.length) return trocado[0]

  const { data, error } = await db.from('entregas_agendadas').insert({
    tipo: p.tipo, cliente_id: clienteId, documento_id: p.tipo === 'guia' ? p.documentoId : null,
    executar_em: em.toISOString(), criado_por: criadoPor, criado_em: agora.toISOString(),
  }).select('*')
  falhar(error)
  return data[0]
}

// Cancela o que ainda não saiu (ou dispensa o aviso de um que falhou).
async function cancelar(db, id) {
  const { data, error } = await db.from('entregas_agendadas').update({ situacao: 'cancelada' })
    .eq('id', id).in('situacao', ['agendada', 'erro']).select('id')
  falhar(error)
  if (!data?.length) throw new ErroEntrega('Essa entrega já saiu ou já foi cancelada.')
}

// Agendamentos cuja hora chegou. No silêncio só sai o que foi marcado de
// propósito para dentro dele; o atrasado de antes espera o fim do silêncio.
async function vencidos(db, agora = new Date()) {
  const { data, error } = await db.from('entregas_agendadas').select('*')
    .eq('situacao', 'agendada').lte('executar_em', agora.toISOString()).order('executar_em').limit(200)
  falhar(error)
  const silencio = horarioDeSilencio(agora)
  return (data || []).filter((a) => !silencio || horarioDeSilencio(new Date(a.executar_em)))
}

async function fecharTravados(db, agora = new Date()) {
  const { error } = await db.from('entregas_agendadas')
    .update({ situacao: 'erro', mensagem: 'O envio foi interrompido: confira no WhatsApp se chegou antes de mandar de novo.' })
    .eq('situacao', 'processando').lt('executado_em', new Date(agora.getTime() - TRAVADO_MS).toISOString())
  falhar(error)
}

// Entregue por outro caminho depois de agendar → texto do motivo; senão null.
async function jaEntregue(db, a, deps) {
  if (a.tipo === 'guia') {
    const { data, error } = await db.from('documentos').select('entregue_em').eq('id', a.documento_id).maybeSingle()
    falhar(error)
    return data?.entregue_em && new Date(data.entregue_em) > new Date(a.criado_em) ? 'A guia já tinha sido entregue antes da hora marcada.' : null
  }
  const previa = await deps.entregarPainel(db, { clienteId: a.cliente_id, simular: true })
  if (previa.status !== 200 || previa.corpo.guias.length || previa.corpo.documentos.length) return null
  const { data, error } = await db.from('documentos').select('id').eq('cliente_id', a.cliente_id).gt('aviso_painel_em', a.criado_em).limit(1)
  falhar(error)
  return data?.length ? 'O painel já tinha sido enviado antes da hora marcada.' : null
}

// Envia os vencidos, um de cada vez. Cada um é "pego" (agendada → processando)
// antes do envio: duas rodadas ao mesmo tempo não mandam a mesma entrega.
async function executar(db, { agora = () => new Date(), orcamentoMs = 12 * 60 * 1000, deps = { entregarGuia, entregarPainel } } = {}) {
  const inicio = Date.now()
  const r = { enviadas: 0, erros: 0, canceladas: 0 }
  for (const a of await vencidos(db, agora())) {
    if (Date.now() - inicio > orcamentoMs) break
    const { data: pego, error } = await db.from('entregas_agendadas')
      .update({ situacao: 'processando', executado_em: agora().toISOString() })
      .eq('id', a.id).eq('situacao', 'agendada').eq('executar_em', a.executar_em).select('id')
    falhar(error)
    if (!pego?.length) continue

    let fim
    try {
      const excluida = await empresaExcluida(db, a.cliente_id)
      const motivo = excluida ? `${excluida} foi excluída do gestor.` : await jaEntregue(db, a, deps)
      if (motivo) fim = { situacao: 'cancelada', mensagem: motivo }
      else {
        const envio = a.tipo === 'guia'
          ? await deps.entregarGuia(db, { documentoId: a.documento_id })
          : await deps.entregarPainel(db, { clienteId: a.cliente_id, forcar: true })
        fim = envio.status === 200 ? { situacao: 'enviada', mensagem: `Enviada para ${envio.corpo.destino}` }
          : { situacao: 'erro', mensagem: String(envio.corpo.error || 'falha no envio').slice(0, 500) }
      }
    } catch (e) {
      fim = { situacao: 'erro', mensagem: String(e.message).slice(0, 500) }
    }
    const { error: errFim } = await db.from('entregas_agendadas').update(fim).eq('id', a.id)
    if (errFim) console.error('entregas agendadas: não gravei o resultado:', a.id, errFim.message)
    r[{ enviada: 'enviadas', erro: 'erros', cancelada: 'canceladas' }[fim.situacao]]++
  }
  return r
}

module.exports = { agendar, cancelar, vencidos, fecharTravados, executar, semTabela, ErroEntrega }
