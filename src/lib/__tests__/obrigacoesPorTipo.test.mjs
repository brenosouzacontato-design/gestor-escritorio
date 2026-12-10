import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chaveObrigacao, agruparObrigacoes, competenciasDe, paresExclusao, nomeObrigacao } from '../obrigacoesPorTipo.js'

const o = (id, nome, empresa, extra = {}) => ({
  id, titulo: nome, tipo: nome, competencia: '11/2026', status: 'pendente',
  cliente_id: empresa ? `c-${empresa}` : null, clientes: empresa ? { nome: empresa } : null, ...extra,
})

test('modelo novo agrupa pelo tipo; o antigo pelo título', () => {
  assert.equal(chaveObrigacao({ tipo_obrigacao_id: 't1', titulo: 'PGDAS' }), 'tipo:t1')
  assert.equal(chaveObrigacao({ tipo: 'DCTFWeb ' }), 'titulo:dctfweb')
  assert.equal(chaveObrigacao({ titulo: '', tipo: null }), '')
  assert.equal(nomeObrigacao({ titulo: null, tipo: 'eSocial' }), 'eSocial')
})

test('mesmo tipo com título diferente fica no mesmo grupo', () => {
  const grupos = agruparObrigacoes([
    o(1, 'PGDAS', 'Zeta', { tipo_obrigacao_id: 't1' }),
    o(2, 'PGDAS-D', 'Alfa', { tipo_obrigacao_id: 't1', status: 'concluido' }),
    o(3, 'DCTFWeb', 'Alfa'),
    o(4, 'dctfweb', 'Beta', { status: 'nao_aplica' }),
    o(5, 'PGDAS', 'Alfa', { tipo_obrigacao_id: 't1', competencia: '10/2026' }),
  ])
  assert.equal(grupos.length, 2)
  const [pgdas, dctf] = grupos
  assert.equal(pgdas.tipoObrigacaoId, 't1')
  assert.deepEqual(pgdas.itens.map(x => x.id), [2, 5, 1]) // Alfa 11/2026, Alfa 10/2026, Zeta
  assert.equal(pgdas.qtdEmpresas, 2)
  assert.equal(pgdas.qtdAbertas, 2)
  assert.equal(dctf.qtdAbertas, 1) // "não aplica" não conta como aberta
})

test('filtra pela competência', () => {
  const lista = [o(1, 'X', 'A'), o(2, 'X', 'B', { competencia: '10/2026' })]
  assert.equal(agruparObrigacoes(lista, '10/2026')[0].itens.length, 1)
  assert.equal(agruparObrigacoes(lista, '09/2026').length, 0)
  assert.equal(agruparObrigacoes(lista, null)[0].itens.length, 2)
})

test('competências da mais recente para a mais antiga', () => {
  const lista = [o(1, 'X', 'A', { competencia: '12/2025' }), o(2, 'X', 'A', { competencia: '01/2026' }), o(3, 'X', 'A')]
  assert.deepEqual(competenciasDe(lista), ['11/2026', '01/2026', '12/2025'])
})

test('pares de exceção: só com tipo e sem repetir', () => {
  const pares = paresExclusao([
    o(1, 'PGDAS', 'Alfa', { tipo_obrigacao_id: 't1' }),
    o(2, 'PGDAS', 'Alfa', { tipo_obrigacao_id: 't1', competencia: '10/2026' }),
    o(3, 'PGDAS', 'Beta', { tipo_obrigacao_id: 't1' }),
    o(4, 'DCTFWeb', 'Alfa'),
  ])
  assert.deepEqual(pares, [
    { cliente_id: 'c-Alfa', tipo_obrigacao_id: 't1' },
    { cliente_id: 'c-Beta', tipo_obrigacao_id: 't1' },
  ])
})
