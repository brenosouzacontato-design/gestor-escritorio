// limiteSimples.js
// Faturamento acumulado no ano e alerta de limite do Simples Nacional, para a
// aba Consolidado do painel de grupo (ConsolidadoGrupo.jsx). Sem React nem
// banco — testes em src/lib/__tests__/limiteSimples.test.mjs.
//
// Limites da LC 123/2006 (receita bruta no ano-calendário):
//   - Simples Nacional (EPP): R$ 4.800.000,00 — passou até 20%, a empresa sai
//     do Simples em 1º de janeiro do ano seguinte; mais de 20%, a partir do mês
//     seguinte ao do excesso;
//   - sublimite estadual/municipal: R$ 3.600.000,00 — acima dele ICMS e ISS
//     saem do DAS (mesma regra dos 20%);
//   - MEI: R$ 81.000,00 — até 20% a mais, desenquadra no ano seguinte; mais
//     de 20%, retroage a janeiro.
// Grupo: quando o sócio tem mais de 10% em outra empresa (ou é titular de
// outra empresa do Simples), a receita somada das empresas conta para o
// limite (art. 3º, § 4º, III e IV) — por isso o consolidado compara a soma do
// grupo com o limite do Simples.

export const LIMITE_SIMPLES = 4800000;
export const SUBLIMITE_SIMPLES = 3600000;
export const LIMITE_MEI = 81000;
const TOLERANCIA = 1.2; // excesso de até 20%
const ATENCAO = 0.8; // aviso a partir de 80% do limite que vem primeiro

const comp = (mes, ano) => `${String(mes).padStart(2, '0')}/${ano}`;

// As 12 competências que terminam em `competencia` (inclusive), da mais antiga
// para a mais recente — o que o consolidado busca de cada empresa.
export function janela12Meses(competencia) {
  const [mes, ano] = competencia.split('/').map(Number);
  const lista = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(ano, mes - 1 - i, 1);
    lista.push(comp(d.getMonth() + 1, d.getFullYear()));
  }
  return lista;
}

// Janeiro até `competencia`, do mesmo ano.
export function competenciasDoAno(competencia) {
  const [mes, ano] = competencia.split('/').map(Number);
  return Array.from({ length: mes }, (_, i) => comp(i + 1, ano));
}

const ehMei = (regime) => /mei/i.test(regime || '');

// Nível do alerta de um valor acumulado no ano frente ao limite.
//   'excedido20' passou o limite em mais de 20%; 'excedido' passou o limite;
//   'sublimite20' / 'sublimite' o mesmo com o sublimite (não vale para MEI);
//   'projecao' no ritmo do ano, passa o limite até dezembro;
//   'atencao' já tem 80% do primeiro limite, ou a projeção passa o sublimite;
//   'ok'.
export function nivelLimite(acumulado, projecao, { limite = LIMITE_SIMPLES, sublimite = SUBLIMITE_SIMPLES } = {}) {
  const v = Number(acumulado) || 0;
  const p = Number(projecao) || 0;
  if (v > limite * TOLERANCIA) return 'excedido20';
  if (v > limite) return 'excedido';
  if (sublimite && v > sublimite * TOLERANCIA) return 'sublimite20';
  if (sublimite && v > sublimite) return 'sublimite';
  if (p > limite) return 'projecao';
  if (v >= ATENCAO * (sublimite || limite) || (sublimite && p > sublimite)) return 'atencao';
  return 'ok';
}

export const GRAVIDADE = { ok: 0, atencao: 1, projecao: 2, sublimite: 2, sublimite20: 3, excedido: 3, excedido20: 4 };

const fmtMi = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });

// Texto do alerta para o cliente.
export function mensagemLimite(nivel, { mei = false, projecao = null, ano = null } = {}) {
  const lim = fmtMi(mei ? LIMITE_MEI : LIMITE_SIMPLES);
  const anoSeg = ano ? ` (${ano + 1})` : '';
  switch (nivel) {
    case 'excedido20':
      return mei
        ? `Faturamento passou do limite do MEI (${lim}) em mais de 20%: o desenquadramento retroage a janeiro e os impostos do ano são recalculados como ME.`
        : `Faturamento passou do limite do Simples (${lim}) em mais de 20%: a exclusão do Simples vale a partir do mês seguinte ao do excesso.`;
    case 'excedido':
      return mei
        ? `Faturamento passou do limite do MEI (${lim}): o excesso paga DAS como ME e o MEI deixa de valer a partir de janeiro do ano seguinte${anoSeg}.`
        : `Faturamento passou do limite do Simples (${lim}): a empresa sai do Simples em janeiro do ano seguinte${anoSeg}.`;
    case 'sublimite20':
      return `Faturamento passou do sublimite de ${fmtMi(SUBLIMITE_SIMPLES)} em mais de 20%: ICMS e ISS passam a ser recolhidos fora do DAS já a partir do mês seguinte.`;
    case 'sublimite':
      return `Faturamento passou do sublimite de ${fmtMi(SUBLIMITE_SIMPLES)}: ICMS e ISS passam a ser recolhidos fora do DAS a partir de janeiro do ano seguinte${anoSeg}.`;
    case 'projecao':
      return `No ritmo atual, o faturamento do ano chega a ${fmtMi(projecao)} — acima do limite de ${lim}. Converse com o escritório para planejar.`;
    case 'atencao':
      return mei
        ? `Faturamento perto do limite do MEI (${lim}).`
        : projecao != null
          ? `Faturamento se aproximando do sublimite de ${fmtMi(SUBLIMITE_SIMPLES)} (projeção do ano: ${fmtMi(projecao)}).`
          : `Faturamento se aproximando do sublimite de ${fmtMi(SUBLIMITE_SIMPLES)}.`;
    default:
      return 'Faturamento dentro do limite do Simples Nacional.';
  }
}

// Análise de uma empresa até a competência escolhida.
//   faturamentos: { 'MM/YYYY': faturamento_periodo } (Declarações do Simples);
//   regime: clientes.regime ('SN', 'MEI'...).
export function analisarLimiteEmpresa({ faturamentos = {}, competencia, regime = null }) {
  const [, ano] = competencia.split('/').map(Number);
  const doAno = competenciasDoAno(competencia);
  const valor = (c) => (faturamentos[c] == null ? null : Number(faturamentos[c]));
  const comDado = doAno.filter((c) => valor(c) != null);
  const acumuladoAno = comDado.reduce((s, c) => s + valor(c), 0);
  const ultimos12 = janela12Meses(competencia).reduce((s, c) => s + (valor(c) || 0), 0);
  const mediaMensal = comDado.length ? acumuladoAno / comDado.length : null;
  // projeção: o que já faturou + a média dos meses declarados nos meses que faltam
  const projecaoAno = mediaMensal == null ? null : acumuladoAno + mediaMensal * (12 - doAno.length);
  const mei = ehMei(regime);
  const limite = mei ? LIMITE_MEI : LIMITE_SIMPLES;
  const nivel = comDado.length ? nivelLimite(acumuladoAno, projecaoAno, { limite, sublimite: mei ? null : SUBLIMITE_SIMPLES }) : null;
  return {
    ano,
    mei,
    limite,
    acumuladoAno: comDado.length ? acumuladoAno : null,
    mesesDeclarados: comDado.length,
    mesesNoAno: doAno.length,
    ultimos12: comDado.length || ultimos12 ? ultimos12 : null,
    mediaMensal,
    projecaoAno,
    percentual: comDado.length ? (acumuladoAno / limite) * 100 : null,
    nivel,
    mensagem: nivel ? mensagemLimite(nivel, { mei, projecao: projecaoAno, ano }) : null,
  };
}

// Soma do grupo frente ao limite do Simples. analises: [{ id, nome, ...analisarLimiteEmpresa }]
export function analisarLimiteGrupo(analises, competencia) {
  const [, ano] = competencia.split('/').map(Number);
  const comDado = (analises || []).filter((a) => a.acumuladoAno != null);
  const acumuladoAno = comDado.reduce((s, a) => s + a.acumuladoAno, 0);
  const projecaoAno = comDado.reduce((s, a) => s + (a.projecaoAno ?? a.acumuladoAno), 0);
  const ultimos12 = comDado.reduce((s, a) => s + (a.ultimos12 || 0), 0);
  const nivel = comDado.length ? nivelLimite(acumuladoAno, projecaoAno) : null;
  const empresas = comDado
    .map((a) => ({ ...a, participacao: acumuladoAno > 0 ? (a.acumuladoAno / acumuladoAno) * 100 : 0 }))
    .sort((a, b) => b.acumuladoAno - a.acumuladoAno);
  // mês declarado mais recente que falta em alguma empresa → soma parcial
  const parcial = comDado.some((a) => a.mesesDeclarados < comDado.reduce((m, x) => Math.max(m, x.mesesDeclarados), 0));
  return {
    ano,
    limite: LIMITE_SIMPLES,
    sublimite: SUBLIMITE_SIMPLES,
    acumuladoAno: comDado.length ? acumuladoAno : null,
    projecaoAno: comDado.length ? projecaoAno : null,
    ultimos12: comDado.length ? ultimos12 : null,
    percentual: comDado.length ? (acumuladoAno / LIMITE_SIMPLES) * 100 : null,
    nivel,
    mensagem: nivel ? mensagemLimite(nivel, { projecao: projecaoAno, ano }) : null,
    empresas,
    semDeclaracao: (analises || []).filter((a) => a.acumuladoAno == null),
    parcial,
  };
}
