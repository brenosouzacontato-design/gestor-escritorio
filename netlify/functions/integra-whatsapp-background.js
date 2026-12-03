// netlify/functions/integra-whatsapp-background.js
//
// Recálculo de DAS/DARF pedido no grupo ANALISTA JR do WhatsApp (assistente guiado,
// lib/assistenteGuias.js → whatsapp-webhook.js → gerarGuiaIntegra). Gera a guia no Integra
// Contador do SERPRO pelo mesmo caminho da tela (lib/serpro/emissao.js: fica em integra_guias,
// com o PDF no bucket "documentos"), manda o PDF no grupo e, se pedido, cria o documento do cliente
// (como o botão "Enviar para Documentos do cliente" da tela).
//
// Background Function (sufixo -background): o SERPRO pode demorar, e o webhook precisa responder
// logo. Corpo: { pedido, remoteJid, remetente }. Só a própria aplicação chama (cabeçalho
// x-segredo-interno, lib/autenticacao.js).

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio } = require('./lib/autenticacao')
const { enviarMensagem, enviarDocumento } = require('./lib/whatsapp')
const em = require('./lib/serpro/emissao')

const brl = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—')

function legenda(pedido, guia) {
  const linhas = [
    `✅ *${pedido.tipo === 'das' ? 'DAS' : 'DARF'} recalculado*`,
    `🏢 ${pedido.empresa_nome}`,
    pedido.tipo === 'das' ? `📅 Competência ${guia.referencia}` : `🔢 ${guia.referencia}`,
  ]
  if (guia.principal != null) linhas.push(`Principal ${brl(guia.principal)} · Multa ${brl(guia.multa)} · Juros ${brl(guia.juros)}`)
  linhas.push(`💰 *Total ${brl(guia.total)}*`, `⏰ Pagar até ${dataBR(guia.validade || guia.vencimento)}`)
  if (guia.ambiente !== 'producao') linhas.push('_Demonstração do SERPRO: dados simulados._')
  return linhas.join('\n')
}

exports.handler = async (event) => {
  if (await exigirEscritorio(event, 'integra-whatsapp-background', { sempre: true })) return

  let pedido, remoteJid, remetente
  try {
    ({ pedido, remoteJid, remetente } = JSON.parse(event.body || '{}'))
  } catch {
    console.error('integra-whatsapp-background: corpo inválido')
    return
  }
  if (!pedido || !remoteJid || !['das', 'darf'].includes(pedido.tipo)) return

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const criadoPor = `WhatsApp${remetente ? ` (${String(remetente).slice(0, 60)})` : ''}`

  let r
  try {
    r = pedido.tipo === 'das'
      ? await em.emitirDas(sb, { cliente_id: pedido.cliente_id, periodo: pedido.periodo, data_consolidacao: pedido.data_consolidacao, criadoPor })
      : await em.emitirDarf(sb, { cliente_id: pedido.cliente_id, form: pedido.form, criadoPor })
  } catch (e) {
    console.error('integra-whatsapp-background:', e.message)
    await enviarMensagem(remoteJid, `❌ Não consegui gerar ${pedido.tipo === 'das' ? 'o DAS' : 'o DARF'} de ${pedido.empresa_nome}: ${e.message}\nMande *oi* para tentar de novo.`)
    return
  }

  const { guia, pdf, cliente } = r
  console.log('integra-whatsapp-background:', JSON.stringify({ guia: guia.id, tipo: guia.tipo, total: guia.total }))
  const envio = await enviarDocumento(remoteJid, {
    media: Buffer.from(pdf).toString('base64'), fileName: em.nomeArquivo(guia, cliente), caption: legenda(pedido, guia),
  })
  if (!envio?.sucesso) {
    await enviarMensagem(remoteJid, `${legenda(pedido, guia)}\n\n⚠️ Não consegui mandar o PDF aqui (${envio?.erro || 'WhatsApp'}). Ele está no gestor: Documentos → Integra Contador → Histórico.`)
  }

  if (pedido.documentos) {
    try {
      await em.enviarParaDocumentos(sb, guia.id)
      await enviarMensagem(remoteJid, `📂 Guia de ${pedido.empresa_nome} enviada para *Documentos do cliente*.`)
    } catch (e) {
      await enviarMensagem(remoteJid, `⚠️ A guia foi gerada, mas não foi para Documentos do cliente: ${e.message}`)
    }
  }
}
