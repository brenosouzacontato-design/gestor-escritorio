// Funções puras do worker (testadas em __tests__/lib.test.mjs).
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const AQUI = dirname(fileURLToPath(import.meta.url))
export const MODELOS = join(AQUI, 'modelos')

export const EXTENSOES_ENTREGA = ['pdf', 'xlsx', 'xls', 'csv', 'zip', 'txt']
export const STATUS_RESULTADO = ['ok', 'login', 'aprovacao', 'erro']

const MIMES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain', zip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
}
export const mimeDe = (nome) => MIMES[(/\.([a-z0-9]+)$/i.exec(nome) || [])[1]?.toLowerCase()] || 'application/octet-stream'

export const digitos = (v) => String(v || '').replace(/\D/g, '')

export function fmtCnpj(v) {
  const d = digitos(v)
  return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d
}

// Troca {nome} pelos valores; nome desconhecido é erro (melhor parar do que
// mandar o Claude procurar "{empresa}" literal no OneFlow).
export function preencher(texto, vars) {
  return texto.replace(/\{([a-z_]+)\}/g, (_, nome) => {
    if (!(nome in vars)) throw new Error(`Variável desconhecida no modelo: {${nome}}`)
    return String(vars[nome] ?? '')
  })
}

export function carregarModelo(tipo, pasta = MODELOS) {
  if (!/^[a-z_]+$/.test(tipo)) throw new Error(`Tipo de tarefa inválido: ${tipo}`)
  const arq = join(pasta, `${tipo}.md`)
  if (!existsSync(arq)) throw new Error(`Sem modelo para o tipo "${tipo}" (crie modelos/${tipo}.md)`)
  return readFileSync(arq, 'utf8')
}

export function montarPrompt(tarefa, { pastaTarefa, urlOneflow, pasta = MODELOS }) {
  const cli = tarefa.clientes || {}
  if (digitos(cli.cnpj).length !== 14) throw new Error('Empresa sem CNPJ no cadastro do gestor.')
  const vars = {
    empresa: cli.nome || '',
    cnpj: digitos(cli.cnpj),
    cnpj_fmt: fmtCnpj(cli.cnpj),
    competencia: tarefa.competencia || '',
    competencia_txt: tarefa.competencia || 'não informada (use a do pedido, se houver)',
    url_oneflow: urlOneflow,
    titulo: tarefa.titulo || '',
    pedido: tarefa.instrucao || '',
  }
  const livre = tarefa.tipo === 'livre'
  const tarefaTxt = preencher(carregarModelo(tarefa.tipo, pasta), vars)
  const ob = tarefa.obrigacoes
  const extras = []
  // na livre a instrução já é o próprio pedido (está no modelo)
  if (tarefa.instrucao && !livre) extras.push(`Detalhes do escritório para esta tarefa:\n${tarefa.instrucao}`)
  if (ob) extras.push(`Obrigação ligada no gestor: ${ob.titulo || ob.tipo || ''} (${ob.competencia || ''}).`)
  const regraAprovacao = livre && !tarefa.aprovado_em
    ? [
        '- Se o pedido só consulta, confere ou baixa documentos: faça e termine com status "ok", sem gravar nada.',
        '- Se o pedido exige GRAVAR algo no sistema (calcular, salvar, fechar, reabrir, excluir, transmitir, enviar): preencha tudo e confira, mas PARE ANTES do clique que confirma/grava. Tire um print da tela de conferência (ferramenta de screenshot do navegador), ponha o nome do arquivo do print em "arquivos", descreva no "resumo" exatamente o que será gravado (nomes, datas, valores) e termine com status "aprovacao". Não clique em confirmar.',
      ].join('\n')
    : tarefa.exige_aprovacao && !tarefa.aprovado_em
    ? '- ESTA TAREFA GRAVA NO SISTEMA: preencha tudo, confira, e PARE ANTES do clique que confirma/grava/calcula. Tire um print da tela de conferência, descreva no "resumo" exatamente o que será gravado (nomes, datas, valores) e termine com status "aprovacao". Não clique em confirmar.'
    : tarefa.exige_aprovacao
      ? `- Esta tarefa foi APROVADA por ${tarefa.aprovado_por || 'o escritório'}: refaça o caminho, confira que os dados batem com o resumo aprovado e conclua a gravação. Se algo estiver diferente do aprovado, não grave: termine com status "erro".`
      : '- Não confirme, salve, calcule, feche, exclua nem transmita nada que a tarefa não peça.'
  return preencher(readFileSync(join(pasta, '_regras.md'), 'utf8'), {
    tarefa: tarefaTxt,
    instrucao: extras.join('\n\n'),
    regra_aprovacao: regraAprovacao,
    pasta_navegador: join(pastaTarefa, 'navegador'),
    arquivo_resultado: join(pastaTarefa, 'resultado.json'),
  })
}

// Lê o resultado.json que o Claude gravou. Nunca lança: resultado ruim vira erro.
export function lerResultado(texto) {
  let r
  try {
    const limpo = String(texto || '').replace(/^﻿/, '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
    r = JSON.parse(limpo)
  } catch {
    return { status: 'erro', mensagem: 'O Claude não gravou um resultado.json válido.', resumo: '', arquivos: [] }
  }
  const status = STATUS_RESULTADO.includes(r.status) ? r.status : 'erro'
  return {
    status,
    resumo: String(r.resumo || '').slice(0, 4000),
    mensagem: String(r.mensagem || (status === 'erro' ? 'O Claude terminou sem dizer o motivo.' : '')).slice(0, 500),
    arquivos: Array.isArray(r.arquivos) ? r.arquivos.map((a) => basename(String(a))).filter(Boolean) : [],
  }
}

// Saída de `claude -p --output-format json`: um objeto com result, session_id, total_cost_usd...
export function lerSaidaClaude(stdout) {
  const linhas = String(stdout || '').trim().split(/\r?\n/).reverse()
  for (const l of linhas) {
    try {
      const o = JSON.parse(l)
      if (o && typeof o === 'object' && ('session_id' in o || o.type === 'result')) {
        return {
          sessao: o.session_id || null, custo: o.total_cost_usd ?? null, erro: !!o.is_error, texto: o.result || '',
          // uso da assinatura: tempo de trabalho e passos (idas e vindas com o navegador)
          segundos: Number.isFinite(o.duration_ms) ? Math.round(o.duration_ms / 1000) : null,
          passos: Number.isFinite(o.num_turns) ? o.num_turns : null,
        }
      }
    } catch { /* linha que não é JSON */ }
  }
  return { sessao: null, custo: null, erro: true, texto: String(stdout || '').slice(-500), segundos: null, passos: null }
}

function listarRecursivo(pasta) {
  if (!existsSync(pasta)) return []
  const saida = []
  for (const nome of readdirSync(pasta)) {
    const p = join(pasta, nome)
    const st = statSync(p)
    if (st.isDirectory()) saida.push(...listarRecursivo(p))
    else saida.push(p)
  }
  return saida
}

export const EXTENSOES_CONFERENCIA = ['png', 'jpg', 'jpeg', 'pdf']
const extDe = (p) => (/\.([a-z0-9]+)$/i.exec(p) || [])[1]?.toLowerCase()

// Arquivos a entregar: os que o Claude listou (procurados em toda a pasta da
// tarefa); se ele não listou nenhum, todos os documentos baixados.
export function arquivosDaEntrega(pastaTarefa, nomes, extensoes = EXTENSOES_ENTREGA) {
  const todos = listarRecursivo(pastaTarefa).filter((p) => basename(p) !== 'resultado.json' && extensoes.includes(extDe(p)))
  if (!nomes.length) return { arquivos: todos, faltando: [] }
  const achados = []
  const faltando = []
  for (const n of nomes) {
    const p = todos.find((x) => basename(x) === n)
    if (p) achados.push(p)
    else faltando.push(n)
  }
  return { arquivos: [...new Set(achados)], faltando }
}

// Entrega no fim de uma tarefa com status "ok". Tarefa livre que grava algo
// (fechar folha, calcular) costuma terminar só com o print da tela de
// confirmação: o print listado vale como comprovante, não como falta.
export function entregaFinal(pastaTarefa, nomes, { livre = false } = {}) {
  const docs = arquivosDaEntrega(pastaTarefa, nomes)
  if (!livre || !nomes.length) return docs
  const prints = arquivosDaEntrega(pastaTarefa, nomes, EXTENSOES_CONFERENCIA)
  const arquivos = [...new Set([...docs.arquivos, ...prints.arquivos])]
  const faltando = nomes.filter((n) => !arquivos.some((a) => basename(a) === n))
  return { arquivos, faltando }
}

// Argumentos do `claude -p`. O prompt vai pelo stdin.
export function argsClaude({ mcpConfig, maxTurnos, sessao, pastaTarefa }) {
  const a = [
    '-p', '--output-format', 'json',
    '--strict-mcp-config', '--mcp-config', mcpConfig,
    '--allowedTools', 'mcp__playwright', 'Write', 'Read', 'Glob',
    '--disallowedTools', 'Bash', 'WebFetch', 'WebSearch', 'Edit',
    '--max-turns', String(maxTurnos),
    '--add-dir', pastaTarefa,
  ]
  if (sessao) a.push('--resume', sessao)
  return a
}

export function configMcp({ perfil, pastaNavegador, extras = [], windows = process.platform === 'win32' }) {
  const npx = ['npx', '-y', '@playwright/mcp@latest', '--user-data-dir', perfil, '--output-dir', pastaNavegador, ...extras]
  // no Windows o npx é um .cmd: o Claude Code precisa chamar via cmd /c
  const [command, ...args] = windows ? ['cmd', '/c', ...npx] : npx
  return { mcpServers: { playwright: { command, args } } }
}

// cmd.exe: aspas em volta de quem tem espaço ou caractere especial
export function aspasWindows(arg) {
  const s = String(arg)
  return /[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function lerEnv(texto) {
  const env = {}
  for (const linha of String(texto || '').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linha)
    if (m && !linha.trim().startsWith('#')) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return env
}
