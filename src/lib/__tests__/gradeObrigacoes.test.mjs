import { test } from 'node:test'
import assert from 'node:assert/strict'
import { competencias, sugerir, pendentes, chaveCelula as k } from '../gradeObrigacoes.js'

test('competencias vira o ano', () => {
  assert.deepEqual(competencias('11/2026', 3), ['11/2026', '12/2026', '01/2027'])
})

const tipos = [
  { id: 'pg', recorrente: true, ativo: true, periodicidade: 'mensal' },
  { id: 'tri', recorrente: true, ativo: true, periodicidade: 'trimestral' },
  { id: 'avulso', recorrente: false, ativo: true },
]

test('sugere mensal todo mês e trimestral a cada 3, respeitando o que já existe', () => {
  const comps = competencias('01/2027', 4)
  const s = sugerir({
    clienteIds: ['a'], comps, tipos, excluidos: new Set(),
    existentes: [{ cliente_id: 'a', tipo_obrigacao_id: 'tri', competencia: '12/2026' }],
  })
  assert.deepEqual(s[k('a', '01/2027')], ['pg'])
  assert.deepEqual(s[k('a', '03/2027')], ['pg', 'tri'])
  assert.deepEqual(s[k('a', '04/2027')], ['pg'])
})

test('exclusão e início no escritório cortam sugestões', () => {
  const comps = competencias('01/2027', 2)
  const s = sugerir({
    clienteIds: ['a', 'b'], comps, tipos: [tipos[0]], existentes: [],
    excluidos: new Set(['b|pg']), inicios: { a: '2027-02-10' },
  })
  assert.deepEqual(Object.keys(s), [k('a', '02/2027')])
})

test('pendentes junta sugestão + acréscimo, tira removidas e já geradas', () => {
  const cel = k('a', '01/2027')
  const p = pendentes(
    { [cel]: ['pg', 'tri'] },
    { [cel]: { add: ['avulso', 'pg'], del: ['tri'] }, [k('a', '02/2027')]: { del: ['x'] } },
    { [cel]: new Set(['pg']) },
  )
  assert.deepEqual(p, { [cel]: ['avulso'] })
})
