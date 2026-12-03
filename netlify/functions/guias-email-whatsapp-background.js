// netlify/functions/guias-email-whatsapp-background.js
//
// "Buscar guias do e-mail (OneFlow)" pedido no grupo ANALISTA JR do WhatsApp
// (lib/assistenteWhatsapp.js → whatsapp-webhook.js). Faz o mesmo que o botão
// do Fechamento (lib/guiasEmail.js) e manda o resumo no grupo.
//
// Background Function (sufixo -background): pode levar alguns minutos quando há
// muitos e-mails. Corpo: { remoteJid }. Só a própria aplicação chama
// (cabeçalho x-segredo-interno, lib/autenticacao.js).

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio } = require('./lib/autenticacao')
const { enviarMensagem } = require('./lib/whatsapp')
const { rodada } = require('./lib/guiasEmail')
const { resumoWhatsapp } = require('./lib/folhaEmail')

const LIMITE_MS = 12 * 60 * 1000 // background roda até 15 min

exports.handler = async (event) => {
  if (await exigirEscritorio(event, 'guias-email-whatsapp-background', { sempre: true })) return

  let remoteJid
  try {
    ({ remoteJid } = JSON.parse(event.body || '{}'))
  } catch {
    console.error('guias-email-whatsapp-background: corpo inválido')
    return
  }
  if (!remoteJid) return

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const inicio = Date.now()
  const itens = []
  try {
    for (;;) {
      const r = await rodada(sb, { pular: itens.map((i) => i.threadId), orcamentoMs: 60000 })
      itens.push(...r.itens)
      if (!r.restantes || !r.itens.length || Date.now() - inicio > LIMITE_MS) break
    }
  } catch (e) {
    console.error('guias-email-whatsapp-background:', e.message)
    const motivo = e.codigo === 'gmail_nao_configurado' ? 'o Gmail não está configurado no gestor (GMAIL_REFRESH_TOKEN).' : e.message
    const parcial = itens.length ? `\n\n${resumoWhatsapp(itens)}` : ''
    await enviarMensagem(remoteJid, `❌ Não consegui ler o Gmail: ${motivo}${parcial}`)
    return
  }
  await enviarMensagem(remoteJid, resumoWhatsapp(itens))
}
