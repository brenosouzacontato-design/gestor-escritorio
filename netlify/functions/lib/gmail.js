// netlify/functions/lib/gmail.js
//
// Leitura do Gmail do escritório (só fetch, sem SDK), autenticando como o
// próprio usuário via OAuth com refresh token — o mesmo esquema do
// lib/googleDrive.js, reaproveitando o OAuth Client.
//
// Variáveis de ambiente no Netlify:
//   GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET — mesmo OAuth Client do Drive
//   GMAIL_REFRESH_TOKEN — refresh token da conta do Gmail com o escopo
//     https://www.googleapis.com/auth/gmail.modify (ler e-mails e pôr marcador;
//     não envia nem apaga). Gerado uma vez no OAuth Playground.
//
// Usado por folha-email-buscar.js.

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API = 'https://gmail.googleapis.com/gmail/v1/users/me'

let cacheToken = null // { valor, expiraEm }

async function obterAccessToken() {
  if (cacheToken && cacheToken.expiraEm > Date.now() + 60_000) return cacheToken.valor
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN
  if (!clientId || !clientSecret || !refreshToken) {
    const e = new Error('Gmail não configurado: faltam GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GMAIL_REFRESH_TOKEN no Netlify.')
    e.codigo = 'gmail_nao_configurado'
    throw e
  }
  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  })
  if (!resp.ok) {
    const e = new Error(`Falha ao autenticar no Gmail (${resp.status}): ${await resp.text()}`)
    e.codigo = 'gmail_auth'
    throw e
  }
  const data = await resp.json()
  cacheToken = { valor: data.access_token, expiraEm: Date.now() + (data.expires_in || 3000) * 1000 }
  return cacheToken.valor
}

async function chamar(caminho, { method = 'GET', body } = {}) {
  const token = await obterAccessToken()
  const resp = await fetch(`${API}${caminho}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!resp.ok) throw new Error(`Gmail ${method} ${caminho.split('?')[0]} → ${resp.status}: ${(await resp.text()).slice(0, 300)}`)
  return resp.status === 204 ? null : resp.json()
}

// Ids das threads que casam com a busca (mesma sintaxe da caixa de busca do Gmail).
async function buscarThreads(q, max = 50) {
  const ids = []
  let pageToken = ''
  do {
    const params = new URLSearchParams({ q, maxResults: String(Math.min(max, 100)) })
    if (pageToken) params.set('pageToken', pageToken)
    const r = await chamar(`/threads?${params}`)
    for (const t of r.threads || []) ids.push(t.id)
    pageToken = r.nextPageToken || ''
  } while (pageToken && ids.length < max)
  return ids.slice(0, max)
}

const cabecalhoMsg = (msg, nome) =>
  ((msg.payload?.headers || []).find((h) => h.name.toLowerCase() === nome.toLowerCase()) || {}).value || ''

// Anexos (com attachmentId) de uma mensagem, percorrendo as partes aninhadas.
function anexosDaMensagem(msg) {
  const out = []
  const visitar = (parte) => {
    if (!parte) return
    if (parte.filename && parte.body?.attachmentId) {
      out.push({ nome: parte.filename, mime: parte.mimeType || 'application/octet-stream', attachmentId: parte.body.attachmentId, tamanho: parte.body.size || 0 })
    }
    for (const p of parte.parts || []) visitar(p)
  }
  visitar(msg.payload)
  return out
}

// Thread com as mensagens já resumidas: [{ id, data, assunto, remetenteNome, anexos }]
async function lerThread(threadId) {
  const t = await chamar(`/threads/${threadId}?format=full`)
  return (t.messages || []).map((m) => {
    const de = cabecalhoMsg(m, 'From')
    return {
      id: m.id,
      data: Number(m.internalDate || 0),
      assunto: cabecalhoMsg(m, 'Subject'),
      remetenteNome: (de.match(/^\s*"?([^"<]+?)"?\s*</) || [])[1] || '',
      anexos: anexosDaMensagem(m),
    }
  })
}

// Conteúdo do anexo em base64 padrão (o Gmail devolve base64url).
async function baixarAnexo(messageId, attachmentId) {
  const r = await chamar(`/messages/${messageId}/attachments/${attachmentId}`)
  return String(r.data || '').replace(/-/g, '+').replace(/_/g, '/')
}

// Id do marcador pelo nome (cria se não existir).
async function idMarcador(nome) {
  const r = await chamar('/labels')
  const achado = (r.labels || []).find((l) => l.name === nome)
  if (achado) return achado.id
  const novo = await chamar('/labels', { method: 'POST', body: { name: nome, labelListVisibility: 'labelShow', messageListVisibility: 'show' } })
  return novo.id
}

async function marcarThread(threadId, labelId) {
  await chamar(`/threads/${threadId}/modify`, { method: 'POST', body: { addLabelIds: [labelId] } })
}

module.exports = { obterAccessToken, buscarThreads, lerThread, baixarAnexo, idMarcador, marcarThread, anexosDaMensagem }
