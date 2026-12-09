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

const NOMES_TIPO = { relatorio_folha: 'RELATÓRIO DA FOLHA', livre: 'TAREFA DO CLAUDE' }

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
// Print de tela (png/jpg) é comprovante do Claude: fica só na tarefa, não vai
// para os documentos da empresa nem para o envio ao cliente.
const ehPrint = (a) => /^image\//.test(String((a && a.mime) || ''))

function linhasDocumentos(tarefa, arquivos, agora) {
  return arquivos.filter((a) => !ehPrint(a)).map((a) => ({
    cliente_id: tarefa.cliente_id,
    obrigacao_id: tarefa.obrigacao_id || null,
    nome_arquivo: a.nome,
    storage_path: a.path,
    tipo_mime: a.mime,
    tamanho_bytes: a.tamanho,
    // tarefa livre: o título dela ("Férias do João") é o nome do documento na empresa e no envio ao cliente
    tipo_documento_sugerido: (tarefa.tipo === 'livre' && tarefa.titulo ? String(tarefa.titulo).slice(0, 120) : NOMES_TIPO[tarefa.tipo]) || null,
    status: 'confirmado',
    confirmado_em: agora,
  }))
}

// ── agendamento (horário de Brasília, UTC-3 fixo desde 2019) ──────────────
const FUSO_MS = 3 * 3600e3
const HORA = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/

// Próxima execução de uma agenda mensal ("todo dia D às HH:MM"), estritamente
// depois de `depoisDe` (Date). Devolve ISO em UTC.
function proximaExecucao(dia, hora, depoisDe = new Date()) {
  const d = Number(dia)
  const m = HORA.exec(String(hora || ''))
  if (!Number.isInteger(d) || d < 1 || d > 28 || !m) return null
  const local = new Date(depoisDe.getTime() - FUSO_MS)  // "relógio de Brasília" nos campos UTC
  let ano = local.getUTCFullYear()
  let mes = local.getUTCMonth()
  for (let i = 0; i < 2; i++) {
    const quando = Date.UTC(ano, mes, d, Number(m[1]), Number(m[2])) + FUSO_MS
    if (quando > depoisDe.getTime()) return new Date(quando).toISOString()
    mes += 1
    if (mes > 11) { mes = 0; ano += 1 }
  }
  return null
}

// Competência (MM/AAAA) das tarefas criadas por uma agenda que rodou em `quando`.
function competenciaDaAgenda(ref, quando) {
  if (ref === 'nenhuma') return null
  const local = new Date(new Date(quando).getTime() - FUSO_MS)
  let ano = local.getUTCFullYear()
  let mes = local.getUTCMonth() + 1
  if (ref !== 'atual') { mes -= 1; if (!mes) { mes = 12; ano -= 1 } }
  return `${String(mes).padStart(2, '0')}/${ano}`
}

// Uso da assinatura de uma tarefa, guardado em tarefas_robo.parametros.uso.
// Soma as rodadas (a aprovação retoma a tarefa e gasta de novo).
function somarUso(parametros, uso) {
  const base = parametros && typeof parametros === 'object' && !Array.isArray(parametros) ? parametros : {}
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0)
  const seg = n(uso && uso.segundos)
  const passos = n(uso && uso.passos)
  if (!seg && !passos) return base
  const antes = base.uso || {}
  return { ...base, uso: { segundos: n(antes.segundos) + seg, passos: n(antes.passos) + passos, rodadas: n(antes.rodadas) + 1 } }
}

module.exports = {
  somarUso,
  PASTA, MIMES, STATUS_DO_WORKER, MAX_ARQUIVOS,
  tokenConfere, nomeSeguro, caminhoArquivo, validarArquivos, linhasDocumentos, extensao,
  proximaExecucao, competenciaDaAgenda,
}
