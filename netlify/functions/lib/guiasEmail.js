// netlify/functions/lib/guiasEmail.js
//
// Uma rodada de leitura do Gmail do escritório atrás das guias do OneFlow
// (noreply@omie.com.br): importa os PDFs com a regra de lib/folhaEmail.js e põe
// o marcador "Gestor/Importado" na conversa. Usado pelo botão do Fechamento
// (folha-email-buscar.js) e pelo Analista Jr do WhatsApp
// (guias-email-whatsapp-background.js).

const gmail = require('./gmail')
const { importarArquivos, ehEmailSimples, conferirSimples, semReenvios, religarPendentes, IGNORAR } = require('./folhaEmail')

const MARCADOR = 'Gestor/Importado'
const BUSCA = `from:noreply@omie.com.br has:attachment -label:"${MARCADOR}" newer_than:45d`

const RELIGADOS = 'religados' // "threadId" do item da passada de religar (vai em `pular` nas rodadas seguintes)

const ehPdf = (a) => /pdf/i.test(a.mime) || /\.pdf$/i.test(a.nome)

async function processarThread(supabase, threadId) {
  const mensagens = await gmail.lerThread(threadId)
  const resultados = []

  for (const m of mensagens.filter((x) => ehEmailSimples(x.assunto))) {
    const r = await conferirSimples(supabase, { assunto: m.assunto, nomes: m.anexos.map((a) => a.nome), nomeEmpresa: m.remetenteNome })
    resultados.push({ arquivo: m.assunto, ...r })
  }

  const comuns = mensagens
    .filter((x) => !ehEmailSimples(x.assunto))
    .map((x) => ({ ...x, anexos: x.anexos.filter((a) => ehPdf(a) && !IGNORAR.test(a.nome)) }))
    .filter((x) => x.anexos.length)

  for (const m of semReenvios(comuns)) {
    const arquivos = await Promise.all(m.anexos.map(async (a) => ({
      nome: a.nome, mime: 'application/pdf', base64: await gmail.baixarAnexo(m.id, a.attachmentId),
    })))
    resultados.push(...await importarArquivos(supabase, { emailId: m.id, arquivos }))
  }

  // Marca a conversa quando nada deu erro, nenhum arquivo ficou sem tipo
  // conhecido e as guias do Simples já estão em dia. Pendências de cadastro
  // (sem_cliente / sem_obrigacao) também marcam: o arquivo ficou registrado e
  // aparece no resumo pra alguém resolver.
  const travar = resultados.some((r) => r.status === 'erro' || r.status === 'atencao' ||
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
  // Só as que nem foram abertas contam como "restantes" desta rodada.
  return { itens, restantes: threads.length - (itens.length - comeco) }
}

module.exports = { MARCADOR, BUSCA, processarThread, rodada }
