// Trava de documento de outra empresa (lib/empresaDoDocumento.js)
import test from 'node:test'
import assert from 'node:assert'
import { conferirEmpresa, inscricoesDoTexto } from '../empresaDoDocumento.js'

const clientes = [
  { id: 'a', nome: 'Alfa Ltda', cnpj: '11.222.333/0001-81' },
  { id: 'a2', nome: 'Alfa Filial', cnpj: '11.222.333/0002-62' },
  { id: 'b', nome: 'Beta Ltda', cnpj: '44555666000199' },
  { id: 'm', nome: '48.976.362 Fulana de Tal', cnpj: null },
  { id: 'p', nome: 'Pessoa Física', cnpj: '123.456.789-09' },
  { id: 'n', nome: 'Alfanumérica', cnpj: '12.ABC.345/01DE-35' },
  { id: 's', nome: 'Sem CNPJ', cnpj: '' },
]
const situacao = (texto, id) => conferirEmpresa(texto, id, clientes).situacao

test('documento da própria empresa passa, de outra trava', () => {
  assert.equal(situacao('DAS CNPJ 11.222.333/0001-81', 'a'), 'ok')
  const r = conferirEmpresa('DAS CNPJ 11.222.333/0001-81', 'b', clientes)
  assert.equal(r.situacao, 'outra_empresa')
  assert.ok(r.empresas.some((c) => c.id === 'a'))
  assert.equal(situacao('CNPJ 44.555.666/0001-99', 's'), 'outra_empresa')
})

test('nota entre dois clientes passa nos dois', () => {
  const nota = 'Prestador 11.222.333/0001-81 Tomador 44.555.666/0001-99'
  assert.equal(situacao(nota, 'a'), 'ok')
  assert.equal(situacao(nota, 'b'), 'ok')
  assert.equal(situacao(nota, 'm'), 'outra_empresa')
})

test('matriz e filial são a mesma empresa', () => {
  assert.equal(situacao('CNPJ 11.222.333/0001-81', 'a2'), 'ok')
})

test('formatos: sem pontuação, espaçado, nome do arquivo, só a raiz, alfanumérico, CPF', () => {
  assert.equal(situacao('44555666000199_-_DCTFWeb_11-2026.pdf', 'a'), 'outra_empresa')
  assert.equal(situacao('44.555.666 / 0001 - 99', 'b'), 'ok')
  assert.equal(situacao('CNPJ: 44.555.666 - BETA', 'b'), 'ok')
  assert.equal(situacao('48.976.362/0001-49', 'm'), 'ok')
  assert.equal(situacao('12.ABC.345/01DE-35', 'n'), 'ok')
  assert.equal(situacao('CPF 123.456.789-09', 'a'), 'outra_empresa')
})

test('sem cliente reconhecido não trava; valor em reais não é raiz de CNPJ', () => {
  assert.equal(situacao('', 'a'), 'sem_base')
  assert.equal(situacao('Banco 00.000.000/0001-91', 'a'), 'sem_base')
  assert.equal(situacao('Receita bruta 44.555.666,00', 'a'), 'sem_base')
  assert.deepEqual(inscricoesDoTexto('R$ 144.555.666,00').raizes, [])
})
