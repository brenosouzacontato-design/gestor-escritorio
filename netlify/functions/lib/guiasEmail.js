// netlify/functions/lib/guiasEmail.js
//
// Uma rodada de leitura do Gmail do escritório atrás das guias do OneFlow
// (noreply@omie.com.br): importa os PDFs com a regra de lib/folhaEmail.js e põe
// o marcador "Gestor/Importado" na conversa. O e-mail "Guia do Simples
// Nacional" entra igual: a guia do DAS dá baixa no PGDAS e a declaração vai
// para o painel do cliente (declaracao-simples-email-background.js, porque a
// IA lendo o PDF não cabe nos ~7 s desta rodada). Usado pelo botão do Fechamento
// (folha-email-buscar.js) e pelo Analista Jr do WhatsApp
// (guias-email-whatsapp-background.js).

const gmail = require('./gmail')
const { importarArquivos, semReenvios, religarPendentes, declaracoesParaPainel, IGNORAR } = require('./folhaEmail')
const { cabecalhoInterno } = require('./autenticacao')

const MARCADOR = 'Gestor/Importado'
const BUSCA = `from:noreply@omie.com.br has:attachment -label:"${MARCADOR}" newer_than:45d`

const RELIGADOS = 'religados' // "threadId" do item da passada de religar (vai em `pular` nas rodadas seguintes)

const ehPdf = (a) => /pdf/i.test(a.mime) || /\.pdf$/i.test(a.nome)

async function processarThread(supabase, threadId) {
  const mensagens = await gmail.lerThread(threadId)
  const resultados = []

  const comuns = mensagens
    .map((x) => ({ ...x, anexos: x.anexos.filter((a) => ehPdf(a) && !IGNORAR.test(a.nome)) }))
    .filter((x) => x.anexos.length)

  for (const m of semReenvios(comuns)) {
    const arquivos = await Promise.all(m.anexos.map(async (a) => ({
      nome: a.nome, mime: 'application/pdf', base64: await gmail.baixarAnexo(m.id, a.attachmentId),
    })))
    resultados.push(...await importarArquivos(supabase, { emailId: m.id, arquivos }))
  }

  // Marca a conversa quando nada deu erro e nenhum arquivo ficou sem tipo
  // conhecido. Pendências de cadastro
  // (sem_cliente / sem_obrigacao) também marcam: o arquivo ficou registrado e
  // aparece no resumo pra alguém resolver.
  const travar = resultados.some((r) => r.status === 'erro' ||
    (r.status === 'ignorado' && /não reconhecido/.test(r.motivo || '')))
  return { assunto: mensagens[0]?.assunto || '', marcar: !travar && resultados.length > 0, resultados }
}

// Processa as conversas ainda sem marcador, fora as de `pular`, até passar de
// `orcamentoMs`. → { itens: [{ threadId, assunto, marcado, resultados }], restantes }
async function rodada(supabase, { pular = [], orcamentoMs = 7000 } = {}) {
  const inicio = Date.now()
  const vistas = new Set(pular.map(String))
  const itens = []
  // Na primeira rodada, antes do Gmail: PDFs já importados que esperavam a obrigação.
  if (!vistas.has(RELIGADOS)) {
    const religados = await religarPendentes(supabase)
    itens.push({ threadId: RELIGADOS, assunto: 'PDFs que aguardavam a obrigação', marcado: false, resultados: religados })
  }
  const threads = (await gmail.buscarThreads(BUSCA, 50)).filter((id) => !vistas.has(id))
  if (!threads.length) return { itens, restantes: 0 }

  const labelId = await gmail.idMarcador(MARCADOR)
  const comeco = itens.length
  for (const threadId of threads) {
    if (itens.length > comeco && Date.now() - inicio > orcamentoMs) break
    try {
      const t = await processarThread(supabase, threadId)
      if (t.marcar) await gmail.marcarThread(threadId, labelId)
      itens.push({ threadId, assunto: t.assunto, marcado: t.marcar, resultados: t.resultados })
    } catch (e) {
      itens.push({ threadId, assunto: '', marcado: false, resultados: [{ arquivo: '', status: 'erro', motivo: e.message || String(e) }] })
    }
  }
  await mandarDeclaracoesParaPainel(itens)
  // Só as que nem foram abertas contam como "restantes" desta rodada.
  return { itens, restantes: threads.length - (itens.length - comeco) }
}

// Declarações do Simples importadas nesta rodada → background que as lê e
// grava no painel. Se não der para disparar, avisa no resultado do arquivo
// (dá para subir a declaração à mão em Fechamento › Declaração do Simples).
async function mandarDeclaracoesParaPainel(itens) {
  const resultados = itens.flatMap((i) => i.resultados || [])
  const declaracoes = declaracoesParaPainel(resultados)
  if (!declaracoes.length) return
  const ids = new Set(declaracoes.flatMap((d) => d.documentoIds))
  const marcar = (painel) => resultados.filter((r) => ids.has(r.documentoId)).forEach((r) => { r.painel = painel })
  try {
    await dispararBackground('declaracao-simples-email-background', { declaracoes })
    marcar('carregando')
  } catch (e) {
    console.error('guiasEmail: declaração do Simples não foi para o painel:', e.message)
    marcar('falhou')
  }
}

// O Netlify responde 202 na hora e a background roda sozinha (até 15 min).
async function dispararBackground(nome, corpo) {
  const base = (process.env.URL || '').replace(/\/+$/, '')
  if (!base) throw new Error('endereço do site desconhecido (variável URL do Netlify).')
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 5000)
  try {
    const resp = await fetch(`${base}/.netlify/functions/${nome}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...cabecalhoInterno() },
      body: JSON.stringify(corpo),
      signal: ctrl.signal,
    })
    if (!resp.ok) throw new Error(`a leitura da declaração não começou (${resp.status}).`)
  } finally {
    clearTimeout(t)
  }
}

module.exports = { MARCADOR, BUSCA, processarThread, rodada }
