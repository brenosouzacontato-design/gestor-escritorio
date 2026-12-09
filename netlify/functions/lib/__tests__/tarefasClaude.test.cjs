const { test } = require('node:test')
const assert = require('node:assert/strict')
const { tokenConfere, nomeSeguro, caminhoArquivo, validarArquivos, linhasDocumentos } = require('../tarefasClaude')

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
