import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tipoRecalculo, codigoReceita, itensDaSituacao, valorBase, guiaDoItem, mensagemDebitos } from '../debitosEmpresa.js'

const situacao = {
  data_emissao: '2026-12-18',
  debitos: [
    { tributo: '1099-01 - CP-SEGUR.', competencia: '03/2026', vencimento: '2026-04-20', valorOriginal: 500, saldoDevedor: 450, valor: 560.1, situacao: 'DEVEDOR' },
    { tributo: 'SIMPLES NACIONAL', competencia: '08/2026', vencimento: '2026-09-22', valorOriginal: 300, valor: 330 },
    { tributo: 'Débito sem código', valor: 10 },
  ],
  dividas_ativas: [{ inscricao: '70 6 26 000123-45', tributo: 'IRPJ', valor: 1000 }],
  parcelamentos: [{ modalidade: 'PARCSN', valor: 120, parcelas: '3/60' }],
}

test('tipo de recálculo pelo tributo', () => {
  assert.equal(tipoRecalculo('2172-01 COFINS'), 'darf')
  assert.equal(tipoRecalculo('Simples Nacional'), 'das')
  assert.equal(tipoRecalculo('DAS - SIMEI'), 'mei')
  assert.equal(tipoRecalculo('Multa por atraso'), null)
  assert.equal(codigoReceita('5952 PIS/COFINS/CSLL'), '5952-01')
})

test('itens: débitos, dívida ativa e parcelamentos numa lista só', () => {
  const itens = itensDaSituacao(situacao)
  assert.deepEqual(itens.map((i) => [i.id, i.grupo, i.tipo]), [
    ['d0', 'receita', 'darf'], ['d1', 'simples', 'das'], ['d2', 'receita', null], ['a0', 'pgfn', null], ['p0', 'parcelamento', null],
  ])
  assert.equal(valorBase(itens[0]), 450)
  assert.equal(valorBase(itens[1]), 300)
  assert.deepEqual(itensDaSituacao(null), [])
})

test('casa a guia recalculada ainda válida', () => {
  const [darf, das] = itensDaSituacao(situacao)
  const guias = [
    { id: 'g3', tipo: 'das', referencia: '08/2026', validade: '2026-12-10', total: 1 },
    { id: 'g2', tipo: 'darf', referencia: '1099-01 03/2026', validade: '2026-12-31', total: 600 },
  ]
  assert.equal(guiaDoItem(darf, guias, '2026-12-18').id, 'g2')
  assert.equal(guiaDoItem(das, guias, '2026-12-18'), null) // vencida
})

test('mensagem agrupada com total e anexos', () => {
  const itens = itensDaSituacao(situacao)
  const msg = mensagemDebitos({
    cliente: { nome: 'Padaria', cnpj: '11.222.333/0001-81' }, dataPosicao: '2026-12-18',
    itens: [{ ...itens[1], guia: { total: 350.5, validade: '2026-12-30' } }, itens[0], itens[3], itens[4]],
    observacao: 'Pagar até o fim do mês.', comRelatorio: true,
  })
  assert.match(msg, /\*Débitos em aberto — Padaria\*/)
  assert.ok(msg.indexOf('*Simples Nacional*') < msg.indexOf('*Receita Federal*'))
  assert.match(msg, /R\$\s?350,50 para pagar até 30\/12\/2026 \(guia em anexo\)/)
  assert.match(msg, /Valor atualizado: R\$\s?560,10/)
  assert.match(msg, /parcelas 3\/60/)
  assert.match(msg, /Total em aberto: R\$\s?1\.910,60/) // 350,50 + 560,10 + 1.000 (parcelamento fora)
  assert.match(msg, /A guia segue/)
  assert.match(msg, /relatório completo/)
  assert.match(msg, /Pagar até o fim do mês\./)
})

test('mensagem sem débitos, com a CND federal em anexo', () => {
  const msg = mensagemDebitos({ cliente: { nome: 'ACME', cnpj: '00.000.000/0001-00' }, dataPosicao: '2026-12-20', itens: [], cnd: { situacao: 'regular', validade: '2027-06-18' } })
  assert.match(msg, /^\*Situação fiscal — ACME\*/)
  assert.match(msg, /Nenhum débito em aberto/)
  assert.match(msg, /Certidão Negativa de Débitos federal \(válida até 18\/06\/2027\) também vai em anexo/)
  assert.doesNotMatch(msg, /Total em aberto/)
})
