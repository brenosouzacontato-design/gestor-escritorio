// Limite do Simples no consolidado do grupo (src/pages/painel/limiteSimples.js)
// e competências liberadas no seletor do painel (painelRegras.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  janela12Meses, competenciasDoAno, nivelLimite, analisarLimiteEmpresa, analisarLimiteGrupo,
} from '../../pages/painel/limiteSimples.js';
import { opcoesCompetenciaPainel, competenciaPermitida, competenciasParaLiberar } from '../../pages/painel/painelRegras.js';

test('janela de 12 meses atravessa o ano', () => {
  const j = janela12Meses('03/2026');
  assert.equal(j.length, 12);
  assert.equal(j[0], '04/2025');
  assert.equal(j[11], '03/2026');
  assert.deepEqual(competenciasDoAno('03/2026'), ['01/2026', '02/2026', '03/2026']);
});

test('níveis do limite', () => {
  assert.equal(nivelLimite(1000000, 2000000), 'ok');
  assert.equal(nivelLimite(2900000, 3000000), 'atencao'); // 80% do sublimite
  assert.equal(nivelLimite(1000000, 3700000), 'atencao'); // projeção passa o sublimite
  assert.equal(nivelLimite(2000000, 5000000), 'projecao');
  assert.equal(nivelLimite(3700000, 4000000), 'sublimite');
  assert.equal(nivelLimite(4400000, 4500000), 'sublimite20');
  assert.equal(nivelLimite(4900000, 5000000), 'excedido');
  assert.equal(nivelLimite(5800000, 6000000), 'excedido20');
  assert.equal(nivelLimite(90000, 90000, { limite: 81000, sublimite: null }), 'excedido');
  assert.equal(nivelLimite(70000, 75000, { limite: 81000, sublimite: null }), 'atencao');
});

test('empresa: acumulado do ano, últimos 12 e projeção', () => {
  const faturamentos = { '11/2025': 50000, '12/2025': 50000, '01/2026': 100000, '02/2026': 200000, '03/2026': 300000 };
  const a = analisarLimiteEmpresa({ faturamentos, competencia: '03/2026', regime: 'SN' });
  assert.equal(a.acumuladoAno, 600000);
  assert.equal(a.ultimos12, 700000);
  assert.equal(a.mesesDeclarados, 3);
  assert.equal(a.projecaoAno, 600000 + 200000 * 9);
  assert.equal(a.nivel, 'ok');
  const vazio = analisarLimiteEmpresa({ faturamentos: {}, competencia: '03/2026' });
  assert.equal(vazio.acumuladoAno, null);
  assert.equal(vazio.nivel, null);
});

test('MEI usa o limite do MEI', () => {
  const a = analisarLimiteEmpresa({ faturamentos: { '01/2026': 50000, '02/2026': 40000 }, competencia: '02/2026', regime: 'MEI' });
  assert.equal(a.limite, 81000);
  assert.equal(a.nivel, 'excedido');
});

test('grupo: soma das empresas passa o limite mesmo com cada uma abaixo', () => {
  const f = (v) => Object.fromEntries(['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((m) => [`${m}/2026`, v]));
  const a = { id: 'a', nome: 'A', ...analisarLimiteEmpresa({ faturamentos: f(250000), competencia: '10/2026', regime: 'SN' }) };
  const b = { id: 'b', nome: 'B', ...analisarLimiteEmpresa({ faturamentos: f(250000), competencia: '10/2026', regime: 'SN' }) };
  const c = { id: 'c', nome: 'C', ...analisarLimiteEmpresa({ faturamentos: {}, competencia: '10/2026', regime: 'SN' }) };
  assert.equal(a.nivel, 'ok'); // 2,5 mi (projeção 3 mi): sozinha, longe do limite
  const g = analisarLimiteGrupo([a, b, c], '10/2026');
  assert.equal(g.acumuladoAno, 5000000);
  assert.equal(g.nivel, 'excedido');
  assert.equal(g.semDeclaracao.length, 1);
  assert.equal(g.empresas[0].participacao, 50);
  assert.equal(g.parcial, false);
});

test('seletor: automático, liberadas e prévia do escritório', () => {
  assert.deepEqual(opcoesCompetenciaPainel('06/2026'), ['02/2026', '03/2026', '04/2026', '05/2026', '06/2026', '07/2026']);
  assert.deepEqual(opcoesCompetenciaPainel('06/2026', { inicio: '2026-05-01' }), ['05/2026', '06/2026', '07/2026']);
  assert.deepEqual(opcoesCompetenciaPainel('06/2026', { liberadas: ['05/2026', '12/2025', 'lixo'] }), ['12/2025', '05/2026']);
  const admin = opcoesCompetenciaPainel('06/2026', { liberadas: ['12/2025'], admin: true });
  assert.equal(admin[0], '12/2025');
  assert.equal(admin.length, 7);
  assert.equal(competenciaPermitida(['12/2025', '05/2026'], '06/2026'), '05/2026');
  assert.equal(competenciaPermitida(['12/2025', '05/2026'], '01/2026'), '12/2025');
  assert.equal(competenciaPermitida(['12/2025', '05/2026'], '10/2025'), '12/2025');
  assert.equal(competenciaPermitida(['12/2025', '05/2026'], '05/2026'), '05/2026');
  const liberar = competenciasParaLiberar(new Date(2026, 5, 15), ['01/2024']);
  assert.equal(liberar[0], '07/2026');
  assert.equal(liberar[liberar.length - 1], '01/2024');
});
