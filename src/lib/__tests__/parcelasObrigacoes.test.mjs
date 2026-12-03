import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mesesDasParcelas } from '../guiaParcelamento.js'

test('meses das parcelas restantes, com dia ajustado ao fim do mês', () => {
  const m = mesesDasParcelas({ inicio: '2026-12-31', parcela: 58, total: 60, dia: 31 })
  assert.deepEqual(m, [
    { competencia: '12/2026', vencimento: '2026-12-31', parcela: 58 },
    { competencia: '01/2027', vencimento: '2027-01-31', parcela: 59 },
    { competencia: '02/2027', vencimento: '2027-02-28', parcela: 60 },
  ])
})

test('sem total não cria nada', () => {
  assert.deepEqual(mesesDasParcelas({ inicio: '2026-12-10', parcela: 1, total: null }), [])
})
