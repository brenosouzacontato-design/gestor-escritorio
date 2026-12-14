import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lerDinheiro, mostrarDinheiro, dozeAnteriores, mesDaFolha, doModelo, acompanharTotal, dividirPelaProporcao, somaSegregada, temProporcao } from '../../pages/integra/pgdasForm.js'

test('dinheiro: os dois últimos dígitos são centavos; vazio não é zero', () => {
  assert.equal(lerDinheiro('1.234,56'), 1234.56)
  assert.equal(lerDinheiro('0,00'), 0)
  assert.equal(lerDinheiro(''), null)
  assert.equal(mostrarDinheiro(1234.5), '1.234,50')
  assert.equal(mostrarDinheiro(null), '')
})

test('meses anteriores', () => {
  assert.deepEqual([dozeAnteriores('01/2026')[0], dozeAnteriores('01/2026')[11]], [202501, 202512])
  assert.deepEqual(dozeAnteriores('13/2026'), [])
  assert.deepEqual([mesDaFolha('10/2026'), mesDaFolha('11/2026'), mesDaFolha('01/2027')], [null, 202611, 202701])
})

test('uma atividade recebe o total; várias só com a proporção, sem perder centavo', () => {
  const um = acompanharTotal(doModelo(null, '11.222.333/0001-81'), 500)
  assert.equal(um[0].atividades[0].parcelas[0].valor, 500)
  const modelo = { estabelecimentos: [{ cnpj: '11222333000181', atividades: [1, 2, 14].map((id) => ({ id, parcelas: [{ parte: 1 / 3 }] })) }] }
  const tres = doModelo(modelo, '11222333000181')
  assert.equal(acompanharTotal(tres, 100), tres)
  assert.ok(temProporcao(tres))
  const d = dividirPelaProporcao(tres, 100)
  assert.equal(somaSegregada(d), 100)
  assert.deepEqual(d[0].atividades.map((a) => a.parcelas[0].valor), [33.34, 33.33, 33.33])
})
