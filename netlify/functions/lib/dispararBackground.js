// netlify/functions/lib/dispararBackground.js
//
// Chama uma background function do próprio site. O Netlify responde 202 na hora
// e ela roda sozinha (até 15 min).

async function dispararBackground(nome, corpo) {
  const base = (process.env.URL || '').replace(/\/+$/, '')
  if (!base) throw new Error('endereço do site desconhecido (variável URL do Netlify).')
  const { cabecalhoInterno } = require('./autenticacao') // aqui: ao carregar, ela já cria o cliente do Supabase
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

module.exports = { dispararBackground }
