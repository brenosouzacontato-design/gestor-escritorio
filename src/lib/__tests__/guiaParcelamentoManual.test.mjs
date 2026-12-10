import test from 'node:test';
import assert from 'node:assert/strict';
import { sugestaoManual, dadosGuiaManual, mesesDasParcelas } from '../guiaParcelamento.js';

test('sugestão pelo nome do arquivo: dívida ativa → PGFN com a conta', () => {
  const s = sugestaoManual('ENTRADA PARCELAMENTO DIVIDA ATIVA 018049498_ADRIANA DE CASSIA SANTANA.pdf', '48.711.107/0001-74');
  assert.equal(s.origem, 'PGFN');
  assert.equal(s.conta, '018049498');
  assert.equal(s.documento, '48711107000174');
});

test('sugestão: MEI sem dívida ativa → PARCMEI', () => {
  assert.equal(sugestaoManual('ENTRADA PARCELAMENTO MEI CLAUDIO.pdf').origem, 'PARCMEI');
});

test('formulário incompleto lista o que falta', () => {
  const r = dadosGuiaManual({ origem: 'PGFN', documento: '48711107000174', conta: '018049498' });
  assert.deepEqual(r.faltando, ['parcela', 'total de parcelas', 'valor', 'vencimento']);
});

test('formulário completo vira dados da guia e gera as parcelas mensais', () => {
  const { dados } = dadosGuiaManual({
    origem: 'PGFN', documento: '48.711.107/0001-74', conta: '018049498',
    parcela: '1', totalParcelas: '60', valor: '1.234,56', vencimento: '2026-12-30',
  }, 'TEMPERO DE FAMILIA');
  assert.equal(dados.documentoDigitos, '48711107000174');
  assert.equal(dados.valor, 1234.56);
  assert.equal(dados.competencia, '12/2026');
  assert.equal(dados.linhaDigitavel, null);
  const meses = mesesDasParcelas({ inicio: dados.vencimento, parcela: dados.parcela, total: dados.totalParcelas });
  assert.equal(meses.length, 60);
  assert.deepEqual(meses[1], { competencia: '01/2027', vencimento: '2027-01-30', parcela: 2 });
  assert.equal(meses[2].vencimento, '2027-02-28');
});

test('valor com ponto decimal e parcela maior que o total', () => {
  assert.equal(dadosGuiaManual({ origem: 'PGFN', documento: '12345678901', conta: '1', parcela: '1', totalParcelas: '2', valor: '300.50', vencimento: '2026-12-30' }).dados.valor, 300.5);
  assert.ok(dadosGuiaManual({ origem: 'PGFN', documento: '12345678901', conta: '1', parcela: '5', totalParcelas: '2', valor: '1', vencimento: '2026-12-30' }).faltando.includes('parcela maior que o total'));
});
