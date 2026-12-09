import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  fmtCnpj, preencher, montarPrompt, lerResultado, lerSaidaClaude, arquivosDaEntrega,
  argsClaude, configMcp, aspasWindows, lerEnv, mimeDe, EXTENSOES_CONFERENCIA, entregaFinal,
} from '../lib.mjs'

const tarefa = {
  id: '11111111-2222-3333-4444-555555555555', tipo: 'relatorio_folha', competencia: '10/2026',
  clientes: { nome: 'Padaria Boa Ltda', cnpj: '11222333000181' },
}

test('fmtCnpj formata 14 dígitos', () => {
  assert.equal(fmtCnpj('11222333000181'), '11.222.333/0001-81')
})

test('preencher para em variável desconhecida', () => {
  assert.equal(preencher('a {x} b', { x: 1 }), 'a 1 b')
  assert.throws(() => preencher('{empresa}', {}), /desconhecida/)
  assert.equal(preencher('{\n  "status": 1 }', {}), '{\n  "status": 1 }') // JSON do modelo passa intacto
})

test('montarPrompt: relatório da folha, só consulta', () => {
  const p = montarPrompt(tarefa, { pastaTarefa: 'C:/t', urlOneflow: 'https://app.omie.com.br/' })
  assert.match(p, /Padaria Boa Ltda/)
  assert.match(p, /11\.222\.333\/0001-81/)
  assert.match(p, /10\/2026/)
  assert.match(p, /Não confirme, salve, calcule/)
  assert.match(p, /resultado\.json/)
  assert.doesNotMatch(p, /\{empresa\}|\{competencia\}/)
})

test('montarPrompt: instrução, aprovação pendente e aprovada', () => {
  const t = { ...tarefa, instrucao: 'Só o resumo geral', exige_aprovacao: true }
  assert.match(montarPrompt(t, { pastaTarefa: 'x', urlOneflow: 'u' }), /Só o resumo geral[\s\S]*PARE ANTES/)
  const ap = { ...t, aprovado_em: '2026-12-09T10:00:00Z', aprovado_por: 'ana@x' }
  assert.match(montarPrompt(ap, { pastaTarefa: 'x', urlOneflow: 'u' }), /APROVADA por ana@x/)
})

test('montarPrompt recusa empresa sem CNPJ e tipo sem modelo', () => {
  assert.throws(() => montarPrompt({ ...tarefa, clientes: { nome: 'X' } }, { pastaTarefa: 'x', urlOneflow: 'u' }), /CNPJ/)
  assert.throws(() => montarPrompt({ ...tarefa, tipo: 'nao_existe' }, { pastaTarefa: 'x', urlOneflow: 'u' }), /Sem modelo/)
  assert.throws(() => montarPrompt({ ...tarefa, tipo: '../x' }, { pastaTarefa: 'x', urlOneflow: 'u' }), /inválido/)
})

test('lerResultado tolera cercas e BOM, e nunca lança', () => {
  const r = lerResultado('\uFEFF```json\n{"status":"ok","resumo":"feito","arquivos":["C:/x/folha.pdf"]}\n```')
  assert.equal(r.status, 'ok')
  assert.deepEqual(r.arquivos, ['folha.pdf'])
  assert.equal(lerResultado('lixo').status, 'erro')
  assert.equal(lerResultado('{"status":"talvez"}').status, 'erro')
})

test('lerSaidaClaude pega sessão, custo e uso', () => {
  const s = lerSaidaClaude('aviso qualquer\n{"type":"result","is_error":false,"result":"ok","session_id":"abc","total_cost_usd":0.42,"duration_ms":80400,"num_turns":25}')
  assert.deepEqual(s, { sessao: 'abc', custo: 0.42, erro: false, texto: 'ok', segundos: 80, passos: 25 })
  assert.equal(lerSaidaClaude('{"type":"result","session_id":"x"}').segundos, null)
  assert.equal(lerSaidaClaude('').erro, true)
})

test('arquivosDaEntrega: listados ou, sem lista, todos os documentos', () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-'))
  mkdirSync(join(d, 'navegador', 'sub'), { recursive: true })
  writeFileSync(join(d, 'navegador', 'sub', 'folha.pdf'), 'x')
  writeFileSync(join(d, 'navegador', 'tela.png'), 'x')
  writeFileSync(join(d, 'resultado.json'), '{}')
  assert.equal(arquivosDaEntrega(d, ['folha.pdf']).arquivos.length, 1)
  assert.deepEqual(arquivosDaEntrega(d, ['outro.pdf']).faltando, ['outro.pdf'])
  const tudo = arquivosDaEntrega(d, []).arquivos
  assert.equal(tudo.length, 1) // png e resultado.json ficam de fora
})

test('argsClaude restringe ferramentas e retoma sessão', () => {
  const a = argsClaude({ mcpConfig: 'm.json', maxTurnos: 10, sessao: 's1', pastaTarefa: 'p' })
  assert.ok(a.includes('--strict-mcp-config'))
  assert.equal(a[a.indexOf('--resume') + 1], 's1')
  assert.ok(a.indexOf('Bash') > a.indexOf('--disallowedTools'))
  assert.ok(!argsClaude({ mcpConfig: 'm', maxTurnos: 1, pastaTarefa: 'p' }).includes('--resume'))
})

test('configMcp usa cmd /c no Windows', () => {
  const w = configMcp({ perfil: 'P', pastaNavegador: 'N', windows: true }).mcpServers.playwright
  assert.equal(w.command, 'cmd')
  assert.deepEqual(w.args.slice(0, 3), ['/c', 'npx', '-y'])
  assert.ok(w.args.includes('--user-data-dir'))
  assert.equal(configMcp({ perfil: 'P', pastaNavegador: 'N', windows: false }).mcpServers.playwright.command, 'npx')
})

test('aspasWindows, lerEnv e mimeDe', () => {
  assert.equal(aspasWindows('C:\\Program Files\\x'), '"C:\\Program Files\\x"')
  assert.equal(aspasWindows('-p'), '-p')
  assert.deepEqual(lerEnv('# c\nA=1\nB = "dois"\n'), { A: '1', B: 'dois' })
  assert.equal(mimeDe('a.PDF'), 'application/pdf')
})

test('montarPrompt: tarefa livre usa o pedido e só para se for gravar', () => {
  const livre = {
    ...tarefa, tipo: 'livre', competencia: null, titulo: 'Férias do João',
    instrucao: 'Calcular as férias do João Silva de 10/01 a 08/02, com {chaves} no texto', exige_aprovacao: true,
  }
  const p = montarPrompt(livre, { pastaTarefa: 'x', urlOneflow: 'u' })
  assert.match(p, /Férias do João/)
  assert.match(p, /João Silva de 10\/01 a 08\/02, com \{chaves\}/)  // texto do usuário não é tratado como variável
  assert.match(p, /Competência: não informada/)
  assert.match(p, /só consulta, confere ou baixa[\s\S]*status "ok"/)
  assert.match(p, /PARE ANTES do clique[\s\S]*status "aprovacao"/)
  assert.doesNotMatch(p, /Detalhes do escritório/)  // o pedido não aparece duas vezes
  const ap = montarPrompt({ ...livre, aprovado_em: '2026-12-09T10:00:00Z', aprovado_por: 'ana@x' }, { pastaTarefa: 'x', urlOneflow: 'u' })
  assert.match(ap, /APROVADA por ana@x/)
})

test('arquivosDaEntrega com extensões de conferência acha o print', () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-'))
  mkdirSync(join(d, 'navegador'))
  writeFileSync(join(d, 'navegador', 'conferencia.png'), 'x')
  assert.equal(arquivosDaEntrega(d, ['conferencia.png']).arquivos.length, 0)
  assert.equal(arquivosDaEntrega(d, ['conferencia.png'], EXTENSOES_CONFERENCIA).arquivos.length, 1)
})

test('entregaFinal: na livre, o print listado vale como comprovante', () => {
  const d = mkdtempSync(join(tmpdir(), 'cw-'))
  mkdirSync(join(d, 'navegador'))
  writeFileSync(join(d, 'navegador', 'apos-finalizar.png'), 'x')
  writeFileSync(join(d, 'navegador', 'recibo.pdf'), 'x')
  const livre = entregaFinal(d, ['apos-finalizar.png'], { livre: true })
  assert.equal(livre.arquivos.length, 1)
  assert.deepEqual(livre.faltando, [])
  // fora da livre continua exigindo documento
  assert.equal(entregaFinal(d, ['apos-finalizar.png']).arquivos.length, 0)
  const misto = entregaFinal(d, ['recibo.pdf', 'apos-finalizar.png', 'sumiu.pdf'], { livre: true })
  assert.equal(misto.arquivos.length, 2)
  assert.deepEqual(misto.faltando, ['sumiu.pdf'])
  // sem lista: só documentos, nunca os prints de cada passo
  assert.equal(entregaFinal(d, [], { livre: true }).arquivos.length, 1)
})
