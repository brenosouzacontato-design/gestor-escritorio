// netlify/functions/lib/entregaGuia.js
//
// Envio de UMA guia (linha de `documentos`) pelo WhatsApp do escritório, com a
// marca de entregue ou de falha. Usado na hora (entregas-enviar.js) e no horário
// marcado (entregasAgendadas.js). Devolve { status, corpo } (status HTTP).

const { enviarDocumento, numeroWhatsapp } = require('./whatsapp')
const { ehRecalculo, completarRecalculos, referenciaDe } = require('./dadosGuia')

const resposta = (status, corpo) => ({ status, corpo })

async function entregarGuia(supabase, { documentoId, destino: destinoPedido = null, incluirPrint = false }) {
  try {
    const { data: salvo, error } = await supabase.from('documentos')
      .select('*, clientes(id, nome, telefone, whatsapp_entrega), obrigacoes(cliente_id, titulo, tipo, competencia), parcelamentos(cliente_id, origem, descricao, nome_devedor, whatsapp_envio, conta, ultimo_print_path, ultimo_print_em)')
      .eq('id', documentoId).maybeSingle()
    if (error) throw error
    if (!salvo?.storage_path) return resposta(404, { error: 'Guia não encontrada.' })
    const [doc] = await completarRecalculos(supabase, [salvo])
    // parcelamento avulso (sem empresa): vai para o número informado ou o salvo no parcelamento
    if (!doc.clientes && !doc.parcelamentos) return resposta(400, { error: 'A guia não está ligada a uma empresa.' })

    // trava: guia de uma empresa ligada à obrigação ou ao parcelamento de outra não sai
    const dono = doc.obrigacoes?.cliente_id || doc.parcelamentos?.cliente_id
    if (doc.cliente_id && dono && dono !== doc.cliente_id) {
      return resposta(409, { error: `A guia está em ${doc.clientes?.nome || 'uma empresa'}, mas a obrigação ou o parcelamento é de outra. Corrija o anexo antes de entregar.` })
    }

    const destino = numeroWhatsapp(destinoPedido
      || (doc.clientes ? (doc.clientes.whatsapp_entrega || doc.clientes.telefone) : doc.parcelamentos.whatsapp_envio))
    if (!destino) {
      return resposta(400, { error: doc.clientes
        ? `${doc.clientes.nome}: sem WhatsApp de entrega. Cadastre o número na aba Empresas da Central.`
        : 'Informe o número de WhatsApp para enviar a guia do avulso.' })
    }

    const { data: assinado, error: errAssinar } = await supabase.storage.from('documentos')
      .createSignedUrl(doc.storage_path, 60 * 60)
    if (errAssinar) throw errAssinar

    const envio = await enviarDocumento(destino, {
      media: assinado.signedUrl,
      fileName: nomeArquivo(doc),
      caption: legenda(doc),
      mimetype: doc.tipo_mime || 'application/pdf',
    })

    const agora = new Date().toISOString()
    const marca = envio.sucesso
      ? { entregue_em: agora, entrega_canal: 'whatsapp', entrega_destino: destino, entrega_erro: null }
      : { entrega_erro: `${agora.slice(0, 10)}: ${envio.erro}`.slice(0, 300) }
    const { error: errMarca } = await supabase.from('documentos').update(marca).eq('id', documentoId)
    if (errMarca) throw errMarca

    if (!envio.sucesso) return resposta(502, { error: envio.erro })
    const print = incluirPrint ? await enviarPrint(supabase, doc, destino) : null
    return resposta(200, { ok: true, destino, print })
  } catch (e) {
    console.error('entregas-enviar:', e.message)
    return resposta(500, { error: e.message })
  }
}

function tituloGuia(doc) {
  if (doc.obrigacoes) return doc.obrigacoes.titulo || doc.obrigacoes.tipo || 'Guia'
  if (doc.parcelamentos) return `Parcelamento ${doc.parcelamentos.origem || ''}`.trim()
  return doc.tipo_documento_sugerido || 'Guia'
}

// relatório, recibo, aviso... feitos pelo Claude (tarefas-robo/) sem cara de guia: "documento"
const ehDocumento = (doc) => !doc.obrigacoes && !doc.parcelamentos && doc.valor_guia == null && !doc.vencimento_guia
  && String(doc.storage_path || '').startsWith('tarefas-robo/')

function legenda(doc) {
  const ref = referenciaDe(doc)
  if (ehDocumento(doc)) {
    return `Olá! Segue o documento *${doc.tipo_documento_sugerido || doc.nome_arquivo || 'Documento'}* de *${doc.clientes?.nome || ''}*.`
  }
  const linhas = [
    `Olá! Segue a guia *${tituloGuia(doc)}*${ref ? ` (${ehRecalculo(doc.obrigacoes) ? '' : 'competência '}${ref})` : ''} de *${doc.clientes?.nome || doc.parcelamentos?.nome_devedor || ''}*.`,
  ]
  if (doc.valor_guia != null) linhas.push(`💰 Valor: ${Number(doc.valor_guia).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`)
  if (doc.vencimento_guia) {
    const [a, m, d] = String(doc.vencimento_guia).slice(0, 10).split('-')
    linhas.push(`📅 Vencimento: ${d}/${m}/${a}`)
  }
  if (doc.pix_copia_cola) linhas.push(`\nPix copia e cola:\n${doc.pix_copia_cola}`)
  else if (doc.linha_digitavel) linhas.push(`\nCódigo de barras:\n${doc.linha_digitavel}`)
  return linhas.join('\n')
}

// Print da tabela de parcelas do parcelamento da guia. Devolve { ok } ou { ok: false, erro }.
async function enviarPrint(supabase, doc, destino) {
  const p = doc.parcelamentos
  if (!p?.ultimo_print_path) return { ok: false, erro: 'Este parcelamento ainda não tem print (use "Todas em aberto").' }
  const { data, error } = await supabase.storage.from('documentos').createSignedUrl(p.ultimo_print_path, 60 * 60)
  if (error) return { ok: false, erro: error.message }
  const quando = p.ultimo_print_em ? String(p.ultimo_print_em).slice(0, 10).split('-').reverse().join('/') : ''
  const r = await enviarDocumento(destino, {
    media: data.signedUrl,
    fileName: `Parcelas ${p.conta || ''}.png`.trim(),
    caption: `📋 Resumo das parcelas${p.conta ? ` — parcelamento ${p.conta}` : ''}${quando ? ` (consultado em ${quando})` : ''}`,
    mimetype: 'image/png',
  })
  return r.sucesso ? { ok: true } : { ok: false, erro: r.erro }
}

function nomeArquivo(doc) {
  const base = String(doc.nome_arquivo || 'guia.pdf')
  return /\.[a-z0-9]{2,4}$/i.test(base) ? base : `${base}.pdf`
}

module.exports = { entregarGuia, legenda }
