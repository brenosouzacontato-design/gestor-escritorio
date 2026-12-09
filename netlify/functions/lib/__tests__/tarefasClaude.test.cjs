const { test } = require('node:test')
const assert = require('node:assert/strict')
const { tokenConfere, nomeSeguro, caminhoArquivo, validarArquivos, linhasDocumentos, proximaExecucao, competenciaDaAgenda, somarUso } = require('../tarefasClaude')

const ID = '11111111-2222-3333-4444-555555555555'

test('tokenConfere exige token longo e igual', () => {
  const t = 'a'.repeat(24)
  assert.equal(tokenConfere(t, t), true)
  assert.equal(tokenConfere('b'.repeat(24), t), false)
  assert.equal(tokenConfere('', ''), false)
  assert.equal(tokenConfere('curto', 'curto'), false)
})

test('nomeSeguro tira acento, barra e recusa tipo estranho', () => {
  assert.equal(nomeSeguro('Relatório da Folha 10/2026.PDF'), 'Relatorio_da_Folha_10_2026.pdf')
  assert.equal(nomeSeguro('../../x.pdf'), 'x.pdf')
  assert.equal(nomeSeguro('virus.exe'), null)
  assert.equal(nomeSeguro('semextensao'), null)
})

test('caminhoArquivo fica dentro da pasta da tarefa', () => {
  assert.equal(caminhoArquivo(ID, 'folha.pdf', 1), `tarefas-robo/${ID}/01-folha.pdf`)
})

test('validarArquivos barra caminho de outra tarefa e tipos não aceitos', () => {
  const ok = validarArquivos(ID, [{ path: `tarefas-robo/${ID}/00-folha.pdf`, nome: 'Folha.pdf', tamanho: 10 }])
  assert.equal(ok.arquivos[0].mime, 'application/pdf')
  assert.match(validarArquivos(ID, [{ path: 'tarefas-robo/outra/00-x.pdf' }]).erro, /fora da tarefa/)
  assert.match(validarArquivos(ID, [{ path: `tarefas-robo/${ID}/../x.pdf` }]).erro, /fora da tarefa/)
  assert.match(validarArquivos(ID, [{ path: `tarefas-robo/${ID}/x.exe` }]).erro, /não aceito/)
  assert.deepEqual(validarArquivos(ID, null), { arquivos: [] })
})

test('linhasDocumentos liga cliente e obrigação', () => {
  const [l] = linhasDocumentos({ cliente_id: 'c', obrigacao_id: 'o', tipo: 'relatorio_folha' },
    [{ path: 'p', nome: 'n.pdf', mime: 'application/pdf', tamanho: 3 }], 'agora')
  assert.equal(l.obrigacao_id, 'o')
  assert.equal(l.status, 'confirmado')
  assert.equal(l.tipo_documento_sugerido, 'RELATÓRIO DA FOLHA')
})

test('proximaExecucao: dia/hora de Brasília, sempre no futuro', () => {
  // 09/12/2026 10:00 em Brasília = 13:00 UTC
  const agora = new Date('2026-12-09T13:00:00Z')
  assert.equal(proximaExecucao(10, '08:00', agora), '2026-12-10T11:00:00.000Z')
  assert.equal(proximaExecucao(9, '11:30', agora), '2026-12-09T14:30:00.000Z')
  // já passou neste mês: vai para o mês seguinte (virando o ano)
  assert.equal(proximaExecucao(5, '08:00', agora), '2027-01-05T11:00:00.000Z')
  assert.equal(proximaExecucao(9, '10:00', agora), '2027-01-09T13:00:00.000Z')
  // 31/12 22:00 em Brasília já é 01/01 em UTC; o mês que conta é o de Brasília
  assert.equal(proximaExecucao(31 - 3, '08:00', new Date('2027-01-01T01:00:00Z')), '2027-01-28T11:00:00.000Z')
  assert.equal(proximaExecucao(29, '08:00', agora), null)
  assert.equal(proximaExecucao(5, '25:00', agora), null)
})

test('competenciaDaAgenda: mês anterior, atual ou nenhuma', () => {
  assert.equal(competenciaDaAgenda('anterior', '2027-01-05T11:00:00Z'), '12/2026')
  assert.equal(competenciaDaAgenda('atual', '2027-01-05T11:00:00Z'), '01/2027')
  assert.equal(competenciaDaAgenda('nenhuma', '2027-01-05T11:00:00Z'), null)
  // 01/02 01:00 UTC ainda é 31/01 em Brasília
  assert.equal(competenciaDaAgenda('atual', '2027-02-01T01:00:00Z'), '01/2027')
})

test('linhasDocumentos da tarefa livre', () => {
  const arq = [{ path: 'p', nome: 'n.pdf', mime: 'application/pdf', tamanho: 3 }]
  assert.equal(linhasDocumentos({ cliente_id: 'c', tipo: 'livre' }, arq, 'agora')[0].tipo_documento_sugerido, 'TAREFA DO CLAUDE')
  assert.equal(linhasDocumentos({ cliente_id: 'c', tipo: 'livre', titulo: 'Férias do João' }, arq, 'agora')[0].tipo_documento_sugerido, 'Férias do João')
})

test('somarUso acumula as rodadas e ignora lixo', () => {
  const a = somarUso({ outra: 1 }, { segundos: 80, passos: 25 })
  assert.deepEqual(a, { outra: 1, uso: { segundos: 80, passos: 25, rodadas: 1 } })
  const b = somarUso(a, { segundos: 40.4, passos: 10 })
  assert.deepEqual(b.uso, { segundos: 120, passos: 35, rodadas: 2 })
  assert.deepEqual(somarUso(null, {}), {})
  assert.deepEqual(somarUso([], { segundos: -5 }), {})
})

test('linhasDocumentos deixa o print de comprovação fora dos documentos', () => {
  const arq = [{ path: 'p1', nome: 'r.pdf', mime: 'application/pdf' }, { path: 'p2', nome: 'tela.png', mime: 'image/png' }]
  const l = linhasDocumentos({ cliente_id: 'c', tipo: 'livre' }, arq, 'agora')
  assert.equal(l.length, 1)
  assert.equal(l[0].storage_path, 'p1')
})
