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
const { rodada } = require('./lib/guiasEmail')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)

const ORCAMENTO_MS = 7000

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Use POST.' })
  if (!chamadaInterna(event) && !(await usuarioEscritorio(event))) {
    return resposta(401, { error: 'Acesso não autorizado. Entre de novo no sistema e tente outra vez.' })
  }

  let body = {}
  try { body = JSON.parse(event.body || '{}') } catch { /* corpo vazio */ }
  const pular = new Set(Array.isArray(body.pular) ? body.pular.map(String) : [])

  try {
    const { itens, restantes } = await rodada(supabase, { pular: [...pular], orcamentoMs: ORCAMENTO_MS })
    return resposta(200, { itens, processadas: itens.length, restantes })
  } catch (e) {
    const status = e.codigo === 'gmail_nao_configurado' ? 503 : 500
    return resposta(status, { error: e.message || String(e), codigo: e.codigo || null })
  }
}

function resposta(statusCode, corpo) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) }
}

