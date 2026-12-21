const { test } = require('node:test')
const assert = require('node:assert')
const d = require('../debitos')
const { ErroIntegra } = require('../integraContador')

test('SITFIS: protocolo, espera e PDF do relatório', () => {
  assert.deepStrictEqual(d.lerProtocolo({ protocoloRelatorio: 'abc', tempoEspera: 3 }), { protocolo: 'abc', espera_ms: 3000 })
  assert.deepStrictEqual(d.lerProtocolo({ tempoEspera: 4000 }), { protocolo: null, espera_ms: 4000 })
  assert.throws(() => d.lerProtocolo(null), ErroIntegra)
  const pdf = Buffer.from('%PDF-1.4 teste').toString('base64')
  assert.strictEqual(d.lerRelatorio({ pdf }).pdf.subarray(0, 4).toString(), '%PDF')
  assert.deepStrictEqual(d.lerRelatorio({ tempoEspera: 10 }), { espera_ms: 10000 })
  assert.throws(() => d.lerRelatorio({ pdf: Buffer.from('oi').toString('base64') }), /não é PDF/)
  assert.throws(() => d.lerRelatorio({}), ErroIntegra)
})

test('espera: limites e valor ausente', () => {
  assert.strictEqual(d.esperaMs(null), 5000)
  assert.strictEqual(d.esperaMs(0.5), 2000)
  assert.strictEqual(d.esperaMs(999999), 60000)
})

test('código da receita e período do Sicalc a partir do relatório', () => {
  assert.deepStrictEqual(d.codigoReceita('1099-01 - CP-SEGUR.'), { codigo: '1099', extensao: '01' })
  assert.deepStrictEqual(d.codigoReceita('2172 COFINS'), { codigo: '2172', extensao: '01' })
  assert.strictEqual(d.codigoReceita('SIMPLES NACIONAL'), null)
  assert.strictEqual(d.periodoSicalc('03/2026'), '03/2026')
  assert.strictEqual(d.periodoSicalc('06/2026', 'TR'), '02/2026')
  assert.strictEqual(d.periodoSicalc('12/2025', 'AN'), '2025')
})

test('CND federal: a mais recente com PDF, marcando a vencida', () => {
  assert.strictEqual(d.cndFederalVigente([], '2026-12-21'), null)
  assert.strictEqual(d.cndFederalVigente([{ competencia: '12/2026', situacao_federal: 'regular' }], '2026-12-21'), null)
  const linhas = [
    { competencia: '09/2026', anexo_federal_path: 'a.pdf', situacao_federal: 'regular', validade_federal: '2026-12-01' },
    { competencia: '11/2026', anexo_federal_path: 'b.pdf', anexo_federal_nome: 'cnd.pdf', situacao_federal: 'regular', validade_federal: '2027-05-10' },
    { competencia: '12/2025', anexo_federal_path: 'c.pdf', situacao_federal: 'pendente' },
  ]
  assert.deepStrictEqual(d.cndFederalVigente(linhas, '2026-12-21'),
    { path: 'b.pdf', nome: 'cnd.pdf', situacao: 'regular', validade: '2027-05-10', competencia: '11/2026', vencida: false })
  assert.strictEqual(d.cndFederalVigente(linhas.slice(0, 1), '2026-12-21').vencida, true)
})
