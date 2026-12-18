// netlify/functions/lib/entregaPainel.js
//
// Aviso com o link do painel no WhatsApp do cliente (prévia e envio). Usado na
// hora (painel-aviso-enviar.js, que explica o contrato) e no horário marcado
// (entregasAgendadas.js). Devolve { status, corpo } (status HTTP).

const { enviarMensagem, numeroWhatsapp, horarioDeSilencio } = require('./whatsapp')
const { linkCurtoPainel } = require('./linkCurtoPainel')
const { guiasNovas, documentosNovos, outrosNoPainel, tituloDocumento, mensagemAviso, tituloGuia, nomeCurto } = require('./avisoPainel')

const resposta = (status, corpo) => ({ status, corpo })

async function entregarPainel(supabase, { clienteId, simular = false, forcar = false }) {
  try {
    const { data: cliente, error } = await supabase.from('clientes').select('*').eq('id', clienteId).maybeSingle()
    if (error) throw error
    if (!cliente) return resposta(404, { error: 'Empresa não encontrada.' })
    if (cliente.painel_ativo === false) return resposta(400, { error: `${nomeCurto(cliente.nome)}: o painel está desligado (aba Empresas da Central).` })

    const destino = numeroWhatsapp(cliente.whatsapp_entrega || cliente.telefone)
    const { guias, generica } = await guiasNovas(supabase, clienteId)
    const documentos = await documentosNovos(supabase, clienteId)
    const silencio = horarioDeSilencio()
    const previa = {
      destino, silencio, generica,
      documentos: documentos.map((d) => ({ id: d.id, titulo: tituloDocumento(d) })),
      guias: guias.map((g) => ({ id: g.id, titulo: tituloGuia(g), vencimento: g.vencimento_guia || g.obrigacoes?.vencimento || null, valor: g.valor_guia })),
    }
    if (simular) {
      // o link curto é criado no envio; na prévia vai um marcador
      return resposta(200, { ok: true, enviada: false, ...previa, mensagem: mensagemAviso(cliente, guias, '(link do painel)', { generica, documentos }) })
    }
    if (!destino) return resposta(400, { error: `${nomeCurto(cliente.nome)}: sem WhatsApp de entrega. Cadastre o número na aba Empresas da Central.` })
    if (silencio && !forcar) return resposta(409, { error: 'Horário de silêncio (19h às 7h): confirme para enviar mesmo assim.', silencio: true })

    const link = await linkCurtoPainel(supabase, cliente)
    const mensagem = mensagemAviso(cliente, guias, link, { generica, documentos })
    const envio = await enviarMensagem(destino, mensagem)
    const agora = new Date().toISOString()
    const entregues = [...guias, ...documentos]
    // o resto do que está no painel e não estava entregue (holerite, declaração,
    // guia paga...) também fica entregue — só quando a mensagem saiu
    if (envio.sucesso) {
      for (const d of await outrosNoPainel(supabase, clienteId)) {
        if (!entregues.some((x) => x.id === d.id)) entregues.push(d)
      }
    }
    if (entregues.length) {
      const patch = envio.sucesso
        ? { aviso_painel_em: agora, entregue_em: agora, entrega_canal: 'painel', entrega_destino: destino, entrega_erro: null }
        : { aviso_painel_em: agora, entrega_erro: `${agora.slice(0, 10)}: ${envio.erro}`.slice(0, 300) }
      const { error: errMarca } = await supabase.from('documentos').update(patch).in('id', entregues.map((g) => g.id))
      if (errMarca) throw errMarca
    }
    if (!envio.sucesso) return resposta(502, { error: envio.erro })
    return resposta(200, { ok: true, enviada: true, ...previa, mensagem })
  } catch (e) {
    console.error('painel-aviso-enviar:', e.message)
    return resposta(500, { error: e.message })
  }
}

// Painel enviado por fora do aviso automático (link do painel de grupo
// mandado pelo WhatsApp do escritório — CompartilharGrupoModal.jsx): tudo o
// que está no painel da empresa e ainda não constava como entregue (guias,
// holerites, declarações, documentos avulsos — avisoPainel.js → outrosNoPainel)
// fica entregue pelo painel agora. Devolve quantos documentos marcou.
async function marcarPainelEntregue(supabase, clienteId, { destino = null } = {}) {
  const docs = await outrosNoPainel(supabase, clienteId)
  if (!docs.length) return 0
  const agora = new Date().toISOString()
  const { error } = await supabase.from('documentos')
    .update({ aviso_painel_em: agora, entregue_em: agora, entrega_canal: 'painel', entrega_destino: destino, entrega_erro: null })
    .in('id', docs.map((d) => d.id)).is('entregue_em', null)
  if (error) throw error
  return docs.length
}

module.exports = { entregarPainel, marcarPainelEntregue }
