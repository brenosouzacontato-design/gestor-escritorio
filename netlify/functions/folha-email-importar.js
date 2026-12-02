// netlify/functions/folha-email-importar.js
//
// Recebe as guias e os recibos que o OneFlow manda por e-mail (já baixados
// por quem chama — ex.: a tarefa agendada do Claude) e leva para o Gestor.
// A regra de importação fica em lib/folhaEmail.js (a mesma usada pelo botão
// "Guias do e-mail" do Fechamento, folha-email-buscar.js).
//
// POST {
//   emailId: string,                // id da mensagem no Gmail (rastreio)
//   arquivos: [{ nome, mime, base64 }]
// }
// → { resultados: [{ arquivo, status, cliente, obrigacao, motivo }] }
//   status: 'baixado' | 'anexado_sem_baixa' | 'ja_importado' | 'sem_cliente' | 'sem_obrigacao' | 'ignorado' | 'erro'
//
// Autenticação: cabeçalho x-folha-token = FOLHA_EMAIL_TOKEN (variável de
// ambiente no Netlify), ou chamada interna / escritório logado.
// Variáveis de ambiente: SUPABASE_URL, SUPABASE_SERVICE_KEY, FOLHA_EMAIL_TOKEN

const crypto = require('crypto')
const { createClient } = require('@supabase/supabase-js')
const { usuarioEscritorio, chamadaInterna } = require('./lib/autenticacao')
const { importarArquivos } = require('./lib/folhaEmail')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Use POST.' })

  const token = event.headers['x-folha-token'] || event.headers['X-Folha-Token']
  const tokenOk = process.env.FOLHA_EMAIL_TOKEN && token &&
    token.length === process.env.FOLHA_EMAIL_TOKEN.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(process.env.FOLHA_EMAIL_TOKEN))
  if (!tokenOk && !chamadaInterna(event) && !(await usuarioEscritorio(event))) {
    return resposta(401, { error: 'Acesso não autorizado.' })
  }

  let body
  try { body = JSON.parse(event.body) } catch { return resposta(400, { error: 'JSON inválido.' }) }
  const arquivos = Array.isArray(body.arquivos) ? body.arquivos : []
  if (!arquivos.length) return resposta(400, { error: 'Nenhum arquivo enviado.' })

  const resultados = await importarArquivos(supabase, { emailId: body.emailId, arquivos })
  return resposta(200, { resultados })
}

function resposta(statusCode, corpo) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) }
}
