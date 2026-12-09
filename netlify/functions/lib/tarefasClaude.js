// netlify/functions/lib/tarefasClaude.js
//
// Regras puras do worker do Claude (netlify/functions/tarefas-claude-worker.js),
// separadas para testar sem Supabase. Ver docs/tarefas-claude.md.

const crypto = require('crypto')

const PASTA = 'tarefas-robo'
const MIMES = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  txt: 'text/plain',
  zip: 'application/zip',
}
const MAX_ARQUIVOS = 20
const MAX_BYTES = 50 * 1024 * 1024

// status que o worker pode pôr numa tarefa que está com ele
const STATUS_DO_WORKER = ['processando', 'aguardando_pessoa', 'aguardando_aprovacao', 'erro']

const NOMES_TIPO = { relatorio_folha: 'RELATÓRIO DA FOLHA' }

function tokenConfere(recebido, esperado) {
  const a = Buffer.from(String(recebido || ''))
  const b = Buffer.from(String(esperado || ''))
  return b.length >= 24 && a.length === b.length && crypto.timingSafeEqual(a, b)
}

function extensao(nome) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(String(nome || ''))
  return m ? m[1].toLowerCase() : ''
}

// Nome que vai para o storage: sem acento, sem barra, sem espaço repetido.
function nomeSeguro(nome) {
  const base = String(nome || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/\s/g, '_')
    .replace(/\.{2,}/g, '.')         // ".." nunca chega ao caminho (validarArquivos recusa)
    .replace(/^[._-]+/, '')
  const ext = extensao(base)
  if (!ext || !MIMES[ext]) return null
  const semExt = base.slice(0, -(ext.length + 1)).replace(/^\.+/, '').slice(0, 100) || 'arquivo'
  return `${semExt}.${ext}`
}

function caminhoArquivo(tarefaId, nome, n = 0) {
  const seguro = nomeSeguro(nome)
  if (!seguro) return null
  return `${PASTA}/${tarefaId}/${String(n).padStart(2, '0')}-${seguro}`
}

// Confere a lista que o worker devolve no 'concluir': só caminhos da própria
// tarefa, tipos conhecidos, tamanho razoável. Devolve { arquivos } ou { erro }.
function validarArquivos(tarefaId, lista) {
  if (lista == null) return { arquivos: [] }
  if (!Array.isArray(lista)) return { erro: 'arquivos deve ser uma lista' }
  if (lista.length > MAX_ARQUIVOS) return { erro: `Arquivos demais (máx. ${MAX_ARQUIVOS})` }
  const prefixo = `${PASTA}/${tarefaId}/`
  const vistos = new Set()
  const arquivos = []
  for (const a of lista) {
    const path = String((a && a.path) || '')
    if (!path.startsWith(prefixo) || path.includes('..') || path.slice(prefixo.length).includes('/')) {
      return { erro: `Caminho fora da tarefa: ${path}` }
    }
    if (vistos.has(path)) continue
    vistos.add(path)
    const ext = extensao(path)
    if (!MIMES[ext]) return { erro: `Tipo de arquivo não aceito: ${path}` }
    const tamanho = Number(a.tamanho) || null
    if (tamanho && tamanho > MAX_BYTES) return { erro: `Arquivo grande demais: ${path}` }
    const nome = String(a.nome || path.slice(prefixo.length).replace(/^\d{2}-/, '')).slice(0, 200)
    arquivos.push({ path, nome, mime: MIMES[ext], tamanho })
  }
  return { arquivos }
}

// Linhas para a tabela "documentos" (aparecem na pasta da empresa / obrigação).
function linhasDocumentos(tarefa, arquivos, agora) {
  return arquivos.map((a) => ({
    cliente_id: tarefa.cliente_id,
    obrigacao_id: tarefa.obrigacao_id || null,
    nome_arquivo: a.nome,
    storage_path: a.path,
    tipo_mime: a.mime,
    tamanho_bytes: a.tamanho,
    tipo_documento_sugerido: NOMES_TIPO[tarefa.tipo] || null,
    status: 'confirmado',
    confirmado_em: agora,
  }))
}

module.exports = {
  PASTA, MIMES, STATUS_DO_WORKER, MAX_ARQUIVOS,
  tokenConfere, nomeSeguro, caminhoArquivo, validarArquivos, linhasDocumentos, extensao,
}
