// netlify/functions/folha-email-buscar.js
//
// Botão "Guias do e-mail (OneFlow)" do Fechamento: o próprio Gestor lê o
// Gmail do escritório, pega os e-mails do OneFlow ainda não importados
// (Folha mensal, Folha de 13º, DCTF Web, Guia FGTS...), importa os PDFs com a
// mesma regra do folha-email-importar (lib/folhaEmail.js) e põe o marcador
// "Gestor/Importado" na conversa. Guia do Simples Nacional: só confere se o
// PGDAS da competência já está concluído (a baixa do PGDAS é pela Declaração).
//
// POST { pular?: [threadId] } → {
//   itens: [{ threadId, assunto, marcado, resultados: [{ arquivo, status, cliente, obrigacao, motivo }] }],
//   processadas, restantes
// }
// Trabalha por no máximo ~7 s (limite das functions síncronas); se sobrar
// e-mail, devolve `restantes > 0` e a tela chama de novo mandando em `pular`
// as conversas já vistas (as que ficaram sem marcador não entram em loop).
//
// Só o escritório logado (ou chamada interna). Não envia nem apaga e-mail.
// Variáveis: SUPABASE_URL, SUPABASE_SERVICE_KEY + as do lib/gmail.js.

const { createClient } = require('@supabase/supabase-js')
const { usuarioEscritorio, chamadaInterna } = require('./lib/autenticacao')
const gmail = require('./lib/gmail')
const { importarArquivos, ehEmailSimples, conferirSimples, semReenvios, IGNORAR } = require('./lib/folhaEmail')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)

const MARCADOR = 'Gestor/Importado'
const BUSCA = `from:noreply@omie.com.br has:attachment -label:"${MARCADOR}" newer_than:45d`
const ORCAMENTO_MS = 7000

const ehPdf = (a) => /pdf/i.test(a.mime) || /\.pdf$/i.test(a.nome)

async function processarThread(threadId) {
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

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Use POST.' })
  if (!chamadaInterna(event) && !(await usuarioEscritorio(event))) {
    return resposta(401, { error: 'Acesso não autorizado. Entre de novo no sistema e tente outra vez.' })
  }

  let body = {}
  try { body = JSON.parse(event.body || '{}') } catch { /* corpo vazio */ }
  const pular = new Set(Array.isArray(body.pular) ? body.pular.map(String) : [])

  const inicio = Date.now()
  try {
    const threads = (await gmail.buscarThreads(BUSCA, 50)).filter((id) => !pular.has(id))
    if (!threads.length) return resposta(200, { itens: [], processadas: 0, restantes: 0 })

    const labelId = await gmail.idMarcador(MARCADOR)
    const itens = []
    for (const threadId of threads) {
      if (itens.length && Date.now() - inicio > ORCAMENTO_MS) break
      try {
        const t = await processarThread(threadId)
        if (t.marcar) await gmail.marcarThread(threadId, labelId)
        itens.push({ threadId, assunto: t.assunto, marcado: t.marcar, resultados: t.resultados })
      } catch (e) {
        itens.push({ threadId, assunto: '', marcado: false, resultados: [{ arquivo: '', status: 'erro', motivo: e.message || String(e) }] })
      }
    }
    // Só as que nem foram abertas contam como "restantes" desta rodada.
    return resposta(200, { itens, processadas: itens.length, restantes: threads.length - itens.length })
  } catch (e) {
    const status = e.codigo === 'gmail_nao_configurado' ? 503 : 500
    return resposta(status, { error: e.message || String(e), codigo: e.codigo || null })
  }
}

function resposta(statusCode, corpo) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) }
}

