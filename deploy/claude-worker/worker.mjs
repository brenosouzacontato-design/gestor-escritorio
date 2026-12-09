#!/usr/bin/env node
// Worker do Claude no PC do escritório. Pega tarefas executor='claude' da fila
// do gestor, roda o Claude Code (claude -p) com um navegador próprio no OneFlow,
// sobe os arquivos e conclui a tarefa. Ver docs/tarefas-claude.md.
//
//   node worker.mjs rodar     fica olhando a fila (padrão)
//   node worker.mjs uma       processa no máximo uma tarefa e sai
//   node worker.mjs login     abre o navegador do worker no OneFlow para você entrar
//   node worker.mjs testar    confere .env, Claude Code e acesso ao gestor
import { spawn, execFile } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  montarPrompt, lerResultado, lerSaidaClaude, arquivosDaEntrega, entregaFinal, argsClaude, configMcp, aspasWindows, lerEnv, mimeDe,
  EXTENSOES_CONFERENCIA,
} from './lib.mjs'

const AQUI = dirname(fileURLToPath(import.meta.url))
const ARQ_ENV = join(AQUI, '.env')
const env = { ...(existsSync(ARQ_ENV) ? lerEnv(readFileSync(ARQ_ENV, 'utf8')) : {}), ...process.env }

const GESTOR_URL = (env.GESTOR_URL || '').replace(/\/$/, '')
const TOKEN = env.CLAUDE_WORKER_TOKEN || ''
const CLAUDE_BIN = env.CLAUDE_BIN || 'claude'
const URL_ONEFLOW = env.ONEFLOW_URL || 'https://app.omie.com.br/'
const DADOS = env.PASTA_DADOS || join(AQUI, 'dados')
const PERFIL = join(DADOS, 'perfil')
const INTERVALO_S = Number(env.INTERVALO_S || 60)
const MAX_TURNOS = Number(env.MAX_TURNOS || 80)
const LIMITE_MIN = Number(env.TEMPO_LIMITE_MIN || 20)
const MCP_EXTRAS = (env.PLAYWRIGHT_MCP_ARGS || '').split(/\s+/).filter(Boolean)
const WIN = process.platform === 'win32'

const log = (...a) => console.log(new Date().toLocaleString('pt-BR'), ...a)
const dormir = (s) => new Promise((r) => setTimeout(r, s * 1000))

// ------------------------------------------------------------------ gestor
async function gestor(acao, dados = {}) {
  const r = await fetch(`${GESTOR_URL}/.netlify/functions/tarefas-claude-worker`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-worker-token': TOKEN },
    body: JSON.stringify({ acao, ...dados }),
  })
  const corpo = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`gestor ${acao}: ${corpo.erro || r.status}`)
  return corpo
}

async function subir(tarefaId, caminho, n) {
  const nome = basename(caminho)
  const { path, url } = await gestor('upload', { id: tarefaId, nome, n })
  const conteudo = readFileSync(caminho)
  const r = await fetch(url, { method: 'PUT', body: conteudo, headers: { 'x-upsert': 'true', 'content-type': mimeDe(nome) } })
  if (!r.ok) throw new Error(`upload de ${nome}: ${r.status} ${(await r.text()).slice(0, 200)}`)
  return { path, nome, tamanho: conteudo.length }
}

// ------------------------------------------------------------------ claude
function matar(filho) {
  if (WIN) execFile('taskkill', ['/pid', String(filho.pid), '/T', '/F'], () => {})
  else filho.kill('SIGKILL')
}

function rodarClaude(prompt, { pastaTarefa, sessao }) {
  const mcp = join(pastaTarefa, 'mcp.json')
  writeFileSync(mcp, JSON.stringify(configMcp({ perfil: PERFIL, pastaNavegador: join(pastaTarefa, 'navegador'), extras: MCP_EXTRAS }), null, 2))
  const args = argsClaude({ mcpConfig: mcp, maxTurnos: MAX_TURNOS, sessao, pastaTarefa })
  return new Promise((resolve) => {
    // .cmd do npm no Windows só roda via shell; aí cada argumento vai entre aspas
    const filho = WIN
      ? spawn([CLAUDE_BIN, ...args].map(aspasWindows).join(' '), { cwd: pastaTarefa, shell: true })
      : spawn(CLAUDE_BIN, args, { cwd: pastaTarefa })
    let out = ''
    let errTxt = ''
    const relogio = setTimeout(() => { errTxt += `\nPassou de ${LIMITE_MIN} min; interrompido.`; matar(filho) }, LIMITE_MIN * 60e3)
    filho.stdout.on('data', (d) => { out += d })
    filho.stderr.on('data', (d) => { errTxt += d })
    filho.on('error', (e) => { errTxt += `\n${e.message}` })
    filho.on('close', (codigo) => {
      clearTimeout(relogio)
      writeFileSync(join(pastaTarefa, 'claude-saida.json'), out)
      if (errTxt.trim()) writeFileSync(join(pastaTarefa, 'claude-erro.txt'), errTxt)
      resolve({ codigo, ...lerSaidaClaude(out), stderr: errTxt.trim().slice(-400) })
    })
    filho.stdin.end(prompt)
  })
}

// ------------------------------------------------------------------ login
function caminhoChrome() {
  const candidatos = [
    env.CHROME_PATH,
    WIN && join(env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    WIN && join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    WIN && env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe'),
    !WIN && '/usr/bin/google-chrome',
    !WIN && '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean)
  return candidatos.find((c) => existsSync(c))
}

// Abre o Chrome com o perfil do worker (o mesmo que o Claude usa) e espera fechar.
async function login() {
  const chrome = caminhoChrome()
  if (!chrome) throw new Error('Chrome não encontrado; ponha o caminho em CHROME_PATH no .env')
  mkdirSync(PERFIL, { recursive: true })
  log('Abrindo o navegador do worker no OneFlow. Entre com o login do escritório e FECHE a janela quando terminar.')
  await new Promise((resolve) => {
    const c = spawn(chrome, [`--user-data-dir=${PERFIL}`, '--no-first-run', '--new-window', URL_ONEFLOW], { stdio: 'ignore' })
    c.on('close', resolve)
    c.on('error', (e) => { log('Erro ao abrir o Chrome:', e.message); resolve() })
  })
  const { liberadas } = await gestor('liberar')
  log(`Login concluído. ${liberadas} tarefa(s) voltaram para a fila.`)
}

// ------------------------------------------------------------------ tarefa
async function processar(t) {
  const empresa = t.clientes?.nome || t.cliente_id
  const pastaTarefa = join(DADOS, 'tarefas', t.id)
  // retomada após aprovação reaproveita a sessão; senão começa do zero
  const retomar = t.exige_aprovacao && t.aprovado_em && t.sessao_claude
  if (!retomar) rmSync(pastaTarefa, { recursive: true, force: true })
  mkdirSync(join(pastaTarefa, 'navegador'), { recursive: true })
  rmSync(join(pastaTarefa, 'resultado.json'), { force: true })
  log(`▶ ${t.tipo === 'livre' ? t.titulo : t.tipo} · ${empresa}${t.competencia ? ` · ${t.competencia}` : ''}${retomar ? ' (aprovada)' : ''}`)

  let prompt
  try {
    prompt = montarPrompt(t, { pastaTarefa, urlOneflow: URL_ONEFLOW })
  } catch (e) {
    await gestor('marcar', { id: t.id, status: 'erro', mensagem: e.message })
    return log(`✖ ${empresa}: ${e.message}`)
  }
  if (retomar) prompt = `A tarefa foi aprovada por ${t.aprovado_por || 'o escritório'}. O navegador foi reaberto: refaça o caminho e conclua conforme as regras abaixo.\n\n${prompt}`
  await gestor('marcar', { id: t.id, mensagem: 'O Claude está trabalhando no OneFlow' })

  const saida = await rodarClaude(prompt, { pastaTarefa, sessao: retomar ? t.sessao_claude : null })
  const arqResultado = join(pastaTarefa, 'resultado.json')
  const res = existsSync(arqResultado) ? lerResultado(readFileSync(arqResultado, 'utf8'))
    : { status: 'erro', resumo: '', arquivos: [],
        mensagem: saida.erro || saida.codigo ? `O Claude parou sem terminar: ${(saida.texto || saida.stderr || '').slice(0, 300)}`
          : 'O Claude terminou sem gravar o resultado.' }
  const uso = saida.segundos != null || saida.passos != null ? { segundos: saida.segundos || 0, passos: saida.passos || 0 } : undefined
  const meta = { sessao_claude: saida.sessao || undefined, custo_usd: saida.custo ?? undefined, resumo: res.resumo, uso }

  if (res.status === 'login') {
    await gestor('marcar', { id: t.id, status: 'aguardando_pessoa', mensagem: 'Sessão do OneFlow caiu: entre pelo worker no PC.', ...meta })
    log(`⏸ ${empresa}: precisa de login no OneFlow.`)
    return 'login'
  }
  if (res.status === 'aprovacao') {
    if (!t.exige_aprovacao) {
      await gestor('marcar', { id: t.id, status: 'erro', mensagem: `O Claude pediu aprovação numa tarefa só de consulta: ${res.mensagem}`, ...meta })
      return log(`✖ ${empresa}: pediu aprovação sem precisar.`)
    }
    // print(s) da tela de conferência, para você ver no gestor antes de aprovar
    // só os que o Claude listou (a pasta tem um print por passo do navegador)
    const { arquivos: prints } = res.arquivos.length ? arquivosDaEntrega(pastaTarefa, res.arquivos, EXTENSOES_CONFERENCIA) : { arquivos: [] }
    const subidos = []
    for (const [n, a] of prints.slice(0, 5).entries()) {
      if (statSync(a).size) subidos.push(await subir(t.id, a, 90 + n))
    }
    await gestor('marcar', { id: t.id, status: 'aguardando_aprovacao', mensagem: res.mensagem || 'Pronto para conferir', arquivos: subidos, ...meta })
    return log(`⏸ ${empresa}: esperando aprovação no gestor${subidos.length ? ` (${subidos.length} print(s))` : ''}.`)
  }
  if (res.status === 'erro') {
    await gestor('marcar', { id: t.id, status: 'erro', mensagem: res.mensagem, ...meta })
    return log(`✖ ${empresa}: ${res.mensagem}`)
  }

  const livre = t.tipo === 'livre'
  const { arquivos, faltando } = entregaFinal(pastaTarefa, res.arquivos, { livre })
  const aviso = faltando.length ? `não achei no PC: ${faltando.join(', ')}` : undefined
  // tarefa livre: o Claude disse "ok" (já gravou no OneFlow, por exemplo); arquivo
  // que faltar não desfaz o trabalho: conclui e avisa, em vez de marcar erro
  if (!arquivos.length && livre) {
    await gestor('concluir', { id: t.id, arquivos: [], aviso, ...meta })
    return log(`✔ ${empresa}: concluída sem arquivo${aviso ? ` (${aviso})` : ''}${uso ? ` · ${uso.segundos}s, ${uso.passos} passos` : ''}`)
  }
  if (!arquivos.length) {
    await gestor('marcar', { id: t.id, status: 'erro', mensagem: `O Claude disse que terminou, mas não há arquivo baixado${faltando.length ? ` (${faltando.join(', ')})` : ''}.`, ...meta })
    return log(`✖ ${empresa}: nenhum arquivo.`)
  }
  const subidos = []
  for (const [n, a] of arquivos.entries()) {
    if (statSync(a).size === 0) continue
    subidos.push(await subir(t.id, a, n))
  }
  const r = await gestor('concluir', { id: t.id, arquivos: subidos, aviso, ...meta })
  log(`✔ ${empresa}: ${subidos.length} arquivo(s)${r.baixa ? ', obrigação concluída' : ''}${meta.uso ? ` · ${meta.uso.segundos}s, ${meta.uso.passos} passos` : ''}`)
}

async function uma() {
  const { tarefa } = await gestor('pegar')
  if (!tarefa) return false
  try {
    if ((await processar(tarefa)) === 'login') await login()
  } catch (e) {
    log(`✖ falha inesperada: ${e.message}`)
    await gestor('marcar', { id: tarefa.id, status: 'erro', mensagem: `Falha no worker: ${e.message.slice(0, 300)}` }).catch(() => {})
  }
  return true
}

async function rodar() {
  log(`Worker do Claude ligado. Olhando a fila de ${GESTOR_URL} a cada ${INTERVALO_S}s. Ctrl+C para parar.`)
  for (;;) {
    try {
      while (await uma()) { /* esvazia a fila antes de dormir */ }
    } catch (e) {
      log('Erro ao falar com o gestor:', e.message)
    }
    await dormir(INTERVALO_S)
  }
}

async function testar() {
  const problemas = []
  if (!GESTOR_URL) problemas.push('GESTOR_URL vazio no .env')
  if (TOKEN.length < 24) problemas.push('CLAUDE_WORKER_TOKEN vazio ou curto no .env')
  const versao = await new Promise((resolve) => {
    const c = spawn(WIN ? `${aspasWindows(CLAUDE_BIN)} --version` : CLAUDE_BIN, WIN ? [] : ['--version'], { shell: WIN })
    let o = ''
    c.stdout.on('data', (d) => { o += d })
    c.on('error', () => resolve(null))
    c.on('close', (k) => resolve(k === 0 ? o.trim() : null))
  })
  if (!versao) problemas.push(`Claude Code não encontrado ("${CLAUDE_BIN} --version" falhou). Instale: npm install -g @anthropic-ai/claude-code`)
  else log('Claude Code:', versao)
  if (!caminhoChrome()) problemas.push('Chrome não encontrado (CHROME_PATH)')
  if (GESTOR_URL && TOKEN) {
    try {
      const r = await fetch(`${GESTOR_URL}/.netlify/functions/tarefas-claude-worker`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-worker-token': TOKEN }, body: '{"acao":"?"}',
      })
      const c = await r.json().catch(() => ({}))
      if (r.status === 400) log('Gestor: acesso ok.')
      else problemas.push(`Gestor respondeu ${r.status}: ${c.erro || ''}`)
    } catch (e) { problemas.push(`Gestor inacessível: ${e.message}`) }
  }
  if (!existsSync(PERFIL)) problemas.push('Navegador do worker ainda sem login: rode "node worker.mjs login"')
  if (problemas.length) { problemas.forEach((p) => log('✖', p)); process.exitCode = 1 } else log('Tudo certo.')
}

const comando = process.argv[2] || 'rodar'
const comandos = { rodar, uma, login, testar }
if (!comandos[comando]) {
  console.log('Uso: node worker.mjs [rodar|uma|login|testar]')
  process.exit(1)
}
if (comando !== 'testar' && (!GESTOR_URL || TOKEN.length < 24)) {
  console.error('Preencha GESTOR_URL e CLAUDE_WORKER_TOKEN no .env (copie de .env.exemplo).')
  process.exit(1)
}
comandos[comando]().catch((e) => { console.error(e); process.exit(1) })
