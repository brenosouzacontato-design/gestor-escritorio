import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chaveTitulo, agruparPorTitulo, filtrarGrupos, filtrarEmpresas } from '../tarefasPorTitulo.js'

const t = (id, titulo, nome, extra = {}) => ({
  id, titulo, cliente_id: nome ? `c-${nome}` : null,
  clientes: nome ? { nome, cnpj: extra.cnpj || null } : null, ...extra,
})

test('título igual sem acento, caixa e espaços extras vira a mesma chave', () => {
  assert.equal(chaveTitulo('  Conferir  Folha de Março '), 'conferir folha de marco')
  assert.equal(chaveTitulo('CONFERIR FOLHA DE MARÇO'), chaveTitulo('conferir folha de marco'))
  assert.equal(chaveTitulo(null), '')
})

test('agrupa a mesma tarefa de várias empresas e ordena por empresa', () => {
  const grupos = agruparPorTitulo([
    t(1, 'Enviar DCTFWeb', 'Zeta Ltda'),
    t(2, 'enviar dctfweb', 'Alfa ME', { concluida: true }),
    t(3, 'Outra coisa', 'Alfa ME'),
    t(4, 'Enviar DCTFWeb', null),
    t(5, '   ', 'Beta'),
  ])
  assert.equal(grupos.length, 2)
  const [dctf, outra] = grupos
  assert.equal(dctf.titulo, 'Enviar DCTFWeb')
  assert.deepEqual(dctf.tarefas.map(x => x.id), [2, 1, 4]) // sem empresa por último
  assert.equal(dctf.qtdEmpresas, 3)
  assert.equal(dctf.qtdAbertas, 2)
  assert.equal(outra.tarefas.length, 1)
})

test('a mesma empresa duas vezes conta uma empresa só', () => {
  const [g] = agruparPorTitulo([t(1, 'X', 'Alfa'), t(2, 'X', 'Alfa')])
  assert.equal(g.tarefas.length, 2)
  assert.equal(g.qtdEmpresas, 1)
})

test('busca de grupos ignora acento', () => {
  const grupos = agruparPorTitulo([t(1, 'Declaração anual', 'A'), t(2, 'Folha', 'B')])
  assert.deepEqual(filtrarGrupos(grupos, 'declaracao').map(g => g.titulo), ['Declaração anual'])
  assert.equal(filtrarGrupos(grupos, '').length, 2)
})

test('busca de empresas por nome ou CNPJ', () => {
  const lista = [t(1, 'X', 'Padaria São João', { cnpj: '12.345.678/0001-90' }), t(2, 'X', 'Mercado Bom'), t(3, 'X', null)]
  assert.deepEqual(filtrarEmpresas(lista, 'sao joao').map(x => x.id), [1])
  assert.deepEqual(filtrarEmpresas(lista, '12345678').map(x => x.id), [1])
  assert.deepEqual(filtrarEmpresas(lista, 'sem empresa').map(x => x.id), [3])
  assert.equal(filtrarEmpresas(lista, '').length, 3)
})
