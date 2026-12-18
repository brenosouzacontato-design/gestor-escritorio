// painelRegras.js
// Regras puras do painel do cliente (sem React nem banco): o que é imposto,
// montagem das guias, pendências do Relatório de Situação Fiscal, honorários
// e os cartões "Vencidos / A vencer". Usadas pelo painel de cada empresa
// (PainelCompartilhadoPage.jsx) e pela aba Consolidado do painel de grupo
// (ConsolidadoGrupo.jsx) — os números das duas telas saem da mesma conta.
import { dadosDaGuia, ehRecalculo, referenciaDe } from '../../lib/recalculo.js';

// Mesmo fallback de PainelClientePage.jsx pra obrigações legadas sem
// tipo_obrigacao_id, mais reconhecimento pelo nome (FGTS, DARF etc. nem
// sempre estão marcados como eh_imposto) — anexo de obrigação que não é
// imposto (ex: holerites na obrigação "Folha") não é guia a pagar.
const NOMES_IMPOSTO = new Set([
  'PGDAS', 'PGMEI', 'PARCELAMENTO MEI', 'PARCELAMENTO SIMPLES',
  'PARCELAMENTO SIMPLIFICADO RFB', 'RECALCULO INSS', 'RECALCULO PGDAS',
  'INSS MENSAL',
]);
const TITULO_IMPOSTO = /\b(pg)?das\b|pgmei|inss|fgts|darf|dctfweb|irrf|irpj|csll|pis|cofins|icms|iss|difal|parcelamento|guia|maed|multa/i;
export function ehImposto(o) {
  return o.tipos_obrigacao?.eh_imposto || NOMES_IMPOSTO.has((o.tipo || '').toUpperCase())
    || TITULO_IMPOSTO.test(`${o.titulo || ''} ${o.tipo || ''}`);
}
// Recálculo do PGDAS não é o DAS do mês: não herda o valor da declaração
// nem a regra de "Sem movimento" — só aparece se tiver guia anexada.
export function ehDas(o) {
  const texto = `${o.titulo || ''} ${o.tipo || ''}`;
  return /\b(pg)?das\b/i.test(texto) && !/rec[aá]lculo/i.test(texto);
}


// O relatório da RFB traz o código da receita ("1099-01 - CP-SEGUR.") —
// traduz pro nome que o cliente reconhece. Sem correspondência, usa o
// texto original sem o período (que já aparece ao lado do nome).
const NOMES_TRIBUTO = [
  [/CP[\s.-]*SEGUR|1099|INSS\s*MENSAL/i, 'INSS Mensal'],
  [/CP[\s.-]*PATRONAL|1138/i, 'INSS Patronal'],
  [/CP[\s.-]*TERCEIROS|1170|1176|1191|1196|1200/i, 'INSS Terceiros'],
  [/CP[\s.-]*(GIL)?RAT|CP[\s.-]*SAT|1646/i, 'INSS RAT'],
  [/SIMPLES\s*NAC|\bDAS\b|\bSN\b/i, 'DAS — Simples Nacional'],
  [/\bMEI\b|SIMEI/i, 'DAS MEI'],
  [/IRRF|0561/i, 'IRRF'],
  [/IRPJ/i, 'IRPJ'],
  [/CSLL/i, 'CSLL'],
  [/COFINS/i, 'COFINS'],
  [/\bPIS\b/i, 'PIS'],
  [/FGTS/i, 'FGTS'],
];
export function nomeTributo(texto) {
  const t = texto || '';
  const achado = NOMES_TRIBUTO.find(([re]) => re.test(t));
  if (achado) return achado[1];
  return t.replace(/\s*(PA\s*)?\d{2}\/\d{4}\s*$/i, '').trim() || 'Débito';
}


export function diasParaVencer(vencimento) {
  if (!vencimento) return null;
  const hoje = new Date(new Date().toDateString());
  return Math.round((new Date(vencimento + 'T00:00:00') - hoje) / 86400000);
}

export function competenciaOrdinal(c) {
  if (!c) return 0;
  const [mes, ano] = c.split('/').map(Number);
  return ano * 100 + mes;
}
// Relatórios extraídos antes do campo "competencia" existir só trazem o
// período dentro do texto do tributo (ex: "1099-01 - CP-SEGUR. 06/2026").
export function competenciaDoTexto(texto) {
  const m = /(\d{2})\/(\d{4})/.exec(texto || '');
  return m ? `${m[1]}/${m[2]}` : null;
}
export const somaValores = (itens) => itens.reduce((s, it) => s + (Number(it.valor) || 0), 0);
export const temValor = (itens) => itens.some((it) => it.valor != null);

export function filtrarOutrasCompetencias({ impostos, outrasObrigacoes, tarefasArea, anexos }, competencia) {
  const outra = (item) => !!item.competencia && item.competencia !== competencia;
  const concluida = (o) => o.status === 'concluido' || o.status === 'nao_aplica';
  return {
    // guia de imposto só aparece no painel da própria competência: as da 09
    // (pagas ou não, mesmo vencendo em outubro) ficam no painel da 09 e não
    // aparecem no da 10. Débito antigo que a Receita ainda cobra aparece em
    // Pendências, pelo Relatório de Situação Fiscal.
    impostos: impostos.filter((o) => !outra(o)),
    outrasObrigacoes: outrasObrigacoes.filter((o) => !outra(o) || !concluida(o)),
    tarefasArea: tarefasArea.filter((t) => !outra(t) || !t.concluida),
  };
}

// Guias de uma obrigação com mais de um arquivo no painel: as que são guia
// (não as marcadas só 'visivel' — declaração, recibo), uma por linha, da que
// vence primeiro para a última. null quando há só uma guia (linha simples).
export function guiasDetalhadas(anexo) {
  const guias = (anexo?.arquivos || []).filter((a) => a.painel_exibicao !== 'visivel');
  if (guias.length < 2) return null;
  return guias
    .map((a) => {
      const vencimento = a.vencimento_guia || null;
      return {
        id: a.id,
        nome: a.nome_arquivo || 'Guia',
        dadosGuia: dadosDaGuia(a),
        parcela: a.parcela_numero ?? null,
        vencimento,
        dias: diasParaVencer(vencimento),
        valor: a.valor_guia != null ? Number(a.valor_guia) : null,
        paga: !!a.pago_em,
        pagoEm: a.pago_em || null,
        baixaManual: !!a.pago_em && (!!a.baixa_manual || !a.comprovante_path),
        baixaJustificativa: a.pago_em ? (a.baixa_justificativa || null) : null,
        anexo: a,
      };
    })
    .sort((x, y) => (x.vencimento || '9999-99-99').localeCompare(y.vencimento || '9999-99-99'));
}

// Impostos da competência: com guia anexada, ou "aguardando guia" se ainda não concluídos. Exceção: o DAS de um mês
// com faturamento zerado na Declaração do Simples não tem guia (não há o
// que pagar) — entra como "Sem movimento" pro cliente saber que está ok.
export function montarGuias({ impostos, anexos, gerenciais, gerenciaisPorComp = {} }, competencia) {
  const zerado = (g) => g != null && g.faturamento_periodo != null && Number(g.faturamento_periodo) === 0;
  const semMovimento = zerado(gerenciais);
  // painel consolidado: cada DAS olha a Declaração do Simples da própria competência
  const gerDe = (o) => (!o.competencia || o.competencia === competencia ? gerenciais : gerenciaisPorComp[o.competencia]) || null;
  const guias = impostos
    // Sem guia anexada ainda: aparece como "aguardando guia" (com o vencimento), a não ser que a
    // obrigação já esteja concluída / não se aplique (ex.: apurado sem valor a pagar).
    .filter((o) => anexos[o.id] || (zerado(gerDe(o)) && ehDas(o)) || !(o.status === 'concluido' || o.status === 'nao_aplica'))
    .map((o) => {
      const das = ehDas(o);
      const ger = gerDe(o);
      const semMovimento = zerado(ger);
      const anexo = anexos[o.id] || null;
      const aguardandoGuia = !anexo && !(das && semMovimento);
      // valor lido da própria guia (IA) tem prioridade — já vem com multa/
      // juros se for o caso; o DAS cai no valor da declaração enquanto a
      // guia não foi lida
      const valorGuia = anexo?.valor_guia != null ? Number(anexo.valor_guia) : null;
      // vencimento impresso na guia é o que vale pro pagamento — o da
      // obrigação às vezes está cadastrado errado (ex: FGTS Digital)
      const vencimento = anexo?.vencimento_guia || o.vencimento || null;
      const guia = {
        id: o.id,
        titulo: o.titulo || o.tipo,
        competencia: o.competencia || competencia,
        // o que aparece ao lado do título: no recálculo, o imposto e a competência da guia anexada
        referencia: referenciaDe(o, anexo?.arquivos?.length ? anexo.arquivos : anexo, o.competencia || competencia),
        recalculo: ehRecalculo(o),
        area: o.departamentos?.nome || null,
        vencimento,
        // vencida + concluída = o escritório já deu baixa, não é alerta
        dias: diasParaVencer(vencimento),
        concluida: o.status === 'concluido' || o.status === 'nao_aplica',
        // pagamento confirmado pelo comprovante (ou marcado na mão no modo de edição)
        paga: !!anexo?.pago_em,
        pagoEm: anexo?.pago_em || null,
        // baixa sem comprovante (marcada à mão pelo escritório): o painel avisa, com a justificativa
        baixaManual: !!anexo?.pago_em && (!!anexo.baixa_manual || !anexo.comprovante_path),
        baixaJustificativa: anexo?.pago_em ? (anexo.baixa_justificativa || null) : null,
        semMovimento: das && semMovimento,
        aguardandoGuia,
        valor: (das && semMovimento) || aguardandoGuia ? null
          : valorGuia ?? (das && ger?.valor_das != null ? Number(ger.valor_das) : null),
        anexo,
      };
      // Mais de uma guia na mesma obrigação (parcelas do parcelamento, guia
      // recalculada…): cada uma vira uma linha com o próprio valor,
      // vencimento, código de barras e PIX; a obrigação fica de cabeçalho com
      // o total — antes só aparecia o valor de uma delas.
      const detalhe = guiasDetalhadas(anexo);
      if (detalhe) {
        const abertas = detalhe.filter((d) => !d.paga);
        const venc = (abertas.length ? abertas : detalhe).map((d) => d.vencimento).filter(Boolean).sort()[0] || o.vencimento || null;
        Object.assign(guia, {
          guiasDetalhe: detalhe,
          // nos cartões e totais do painel entra só o que falta pagar; com
          // todas pagas, o total pago
          valorTotal: detalhe.some((d) => d.valor != null) ? detalhe.reduce((t, d) => t + (d.valor || 0), 0) : null,
          valor: (abertas.length ? abertas : detalhe).some((d) => d.valor != null)
            ? (abertas.length ? abertas : detalhe).reduce((t, d) => t + (d.valor || 0), 0) : null,
          vencimento: venc,
          dias: diasParaVencer(venc),
          paga: abertas.length === 0,
          pagoEm: abertas.length === 0 ? detalhe.map((d) => d.pagoEm).filter(Boolean).sort().pop() || null : null,
          baixaManual: abertas.length === 0 && detalhe.some((d) => d.baixaManual),
          baixaJustificativa: null,
        });
      }
      return guia;
    });
  if (semMovimento && !impostos.some((o) => ehDas(o) && (!o.competencia || o.competencia === competencia))) {
    guias.push({ id: 'das-sem-movimento', titulo: 'DAS — Simples Nacional', competencia, referencia: competencia, area: 'Fiscal',
      vencimento: null, dias: null, concluida: true, semMovimento: true, valor: null, anexo: null });
  }
  return guias.sort((a, b) => (a.vencimento || '9999-99-99').localeCompare(b.vencimento || '9999-99-99'));
}

// Débitos (RFB) + inscrições em Dívida Ativa (PGFN) do relatório mais
// recente, ordenados por competência. `valor` já é o saldo atualizado
// (ver extrair-situacao-fiscal.js).
// Exportada para o painel completo (PainelClientePage) ocultar as mesmas linhas.
export function montarPendencias(situacaoFiscal) {
  if (!situacaoFiscal) return [];
  const debitos = (situacaoFiscal.debitos || []).map((d, i) => ({
    id: `deb-${i}`, origem: 'Receita Federal', nome: nomeTributo(d.tributo), codigo: d.tributo || null,
    competencia: d.competencia || competenciaDoTexto(d.tributo), vencimento: d.vencimento || null,
    valorOriginal: d.valorOriginal ?? null, valor: d.valor ?? null, situacao: d.situacao || null,
  }));
  const dividas = (situacaoFiscal.dividas_ativas || []).map((d, i) => ({
    id: `pgfn-${i}`, origem: 'Dívida Ativa (PGFN)', nome: d.tributo ? nomeTributo(d.tributo) : 'Dívida ativa',
    codigo: [d.tributo, d.inscricao ? `Inscrição ${d.inscricao}` : null].filter(Boolean).join(' · ') || null,
    competencia: d.competencia || competenciaDoTexto(d.tributo), vencimento: null,
    valorOriginal: null, valor: d.valor ?? null, situacao: d.situacao || null,
  }));
  // "A vencer": o vencimento do relatório ainda não passou; relatório lido
  // antes do campo vencimento existir só tem o texto da situação ("A VENCER")
  return [...debitos, ...dividas].map((p) => {
    const dias = diasParaVencer(p.vencimento);
    // `chave` identifica o débito pro recado da linha — o id é só a posição
    // no relatório e mudaria a cada relatório novo enviado
    const chave = `pend-${p.id.split('-')[0]}-${p.codigo || p.nome}-${p.competencia || ''}`;
    return { ...p, chave, dias, aVencer: dias != null ? dias >= 0 : /a\s*vencer/i.test(p.situacao || '') };
  }).sort((a, b) => competenciaOrdinal(a.competencia) - competenciaOrdinal(b.competencia));
}

// Chave da linha de parcelamento do relatório (só o painel completo mostra);
// sem o nº de parcelas, que muda a cada relatório.
export const chaveParcelamentoFiscal = (p) => `pend-parc-${p?.modalidade || ''}`;


// Honorário como "obrigação a pagar" — mesmo formato das guias pra entrar
// nos cards de vencidos/a vencer. Avulso usa a descrição como título.
export function montarHonorarios(honorarios) {
  return (honorarios || []).map((h) => ({
    id: `hon-${h.id}`,
    titulo: h.tipo === 'avulso' ? (h.descricao || 'Honorário avulso') : 'Honorário contábil',
    competencia: h.competencia,
    vencimento: h.vencimento,
    dias: diasParaVencer(h.vencimento),
    concluida: h.status === 'pago',
    dataPagamento: h.data_pagamento,
    valor: h.valor != null ? Number(h.valor) : null,
  }));
}

export const alertaVencida = (g) => !g.semMovimento && !g.concluida && !g.paga && g.dias != null && g.dias < 0;
export const alertaUrgente = (g) => !g.semMovimento && !g.paga && g.dias != null && g.dias >= 0 && g.dias <= 3;

// Cartões "Vencidos / A vencer" e total da lista de impostos, com as mesmas
// regras do painel da empresa:
//   - seção oculta pelo escritório (painel_secoes_ocultas) sai da soma, e item
//     oculto ("item:<id>") também — o cliente não teria como conferir;
//   - "aguardando guia" não entra (sem valor nem guia);
//   - "Vencidos" junta guias vencidas sem baixa, honorários atrasados e débitos
//     do Relatório de Situação Fiscal; débito ainda no prazo é "a vencer", e
//     não conta se a guia do mesmo tributo/competência já está anexada.
// guias: montarGuias(...); honorarios: montarHonorarios(...); pendencias: montarPendencias(...)
// oculta(chave) / itemOculto(id): seção / item escondido do cliente.
export function indicadoresPainel({ guias, honorarios, pendencias, oculta = () => false, itemOculto = () => false }) {
  const guiasCard = guias && !oculta('impostos') ? guias.filter((g) => !g.aguardandoGuia && !itemOculto(g.id)) : [];
  const honorariosCard = oculta('honorarios') ? [] : (honorarios || []).filter((h) => !itemOculto(h.id));
  const pendenciasCard = pendencias && !oculta('pendencias') ? pendencias : [];
  const honorariosAVencer = honorariosCard.filter((h) => !h.concluida && !(h.dias != null && h.dias < 0));
  const honorariosVencidos = honorariosCard.filter(alertaVencida);
  const guiasAVencer = guiasCard.filter((g) => !g.semMovimento && !g.paga && !alertaVencida(g) && !(g.concluida && g.dias != null && g.dias < 0));
  const pendenciasVencidas = pendenciasCard.filter((p) => !p.aVencer);
  const pendenciasAVencer = pendenciasCard.filter((p) => p.aVencer
    && !guiasCard.some((g) => g.competencia === p.competencia && nomeTributo(g.titulo) === p.nome));
  const aVencer = [...guiasAVencer, ...honorariosAVencer, ...pendenciasAVencer]
    .sort((a, b) => (a.vencimento || '9999').localeCompare(b.vencimento || '9999'));
  const guiasVencidas = guiasCard.filter(alertaVencida);
  // Total da lista de impostos: só o que ainda falta pagar (guia vencida em
  // que o escritório já deu baixa não conta)
  const guiasEmAberto = (guias || []).filter((g) => !itemOculto(g.id) && !g.semMovimento && !g.paga && !(g.concluida && g.dias != null && g.dias < 0));
  const vencidos = [...guiasVencidas, ...honorariosVencidos, ...pendenciasVencidas];
  return {
    guiasCard, honorariosCard, pendenciasCard, honorariosAVencer, honorariosVencidos, guiasAVencer, guiasVencidas,
    pendenciasVencidas, pendenciasAVencer, aVencer, vencidos, guiasEmAberto,
  };
}

// Selo "Situação fiscal" do cabeçalho do painel: 'regular', 'pendente' ou null
// (nada informado). Federal: a CND mais nova que o relatório da Receita vence;
// CND vencida não conta. Débito do relatório ainda no prazo (soAVencer) não
// deixa a empresa irregular.
export function situacaoFiscalGeral({ situacaoFiscal, cndManual, soAVencer = false }) {
  const cnd = (esfera) => (cndManual && !cndManual[`vencida_${esfera}`] ? cndManual[`situacao_${esfera}`] : null);
  const relatorio = soAVencer && situacaoFiscal?.situacao_geral === 'pendente' ? 'regular' : situacaoFiscal?.situacao_geral;
  const cndFederalMaisNova = cnd('federal') && (!situacaoFiscal
    || competenciaOrdinal(cndManual.competencia_federal) >= competenciaOrdinal(situacaoFiscal.competencia));
  const federal = cndFederalMaisNova ? cnd('federal') : relatorio;
  const esferas = [federal, cnd('estadual'), cnd('municipal')].filter(Boolean);
  if (esferas.length === 0) return null;
  return esferas.includes('pendente') ? 'pendente' : 'regular';
}

// Guia que sai da lista de impostos do cliente (no modo de edição o escritório
// ainda vê, esmaecida). Guia ANEXADA da competência nunca sai: o cliente
// escolhe a competência e vê todas as guias dela — em aberto, vencida ou paga
// (com o comprovante, ou com a observação de baixa manual). Antes, a guia de
// obrigação concluída e vencida sem pagamento registrado sumia (ex.: DAS e
// INSS da 10 entregues e vencidos em 20/11). Sai só a obrigação concluída e
// vencida que nem tem guia anexada. Só chegam aqui guias da própria
// competência do painel (filtrarOutrasCompetencias tira as das outras).
export function guiaSaiDaLista(g) {
  if (g.paga || g.anexo) return false;
  return !!g.concluida && g.dias != null && g.dias < 0;
}

// Anexos de obrigação → { [obrigacao_id]: principal } para o painel. Uma
// obrigação pode ter vários (guia recalculada, comprovante, declaração,
// recibo, holerite…):
//  - fora do painel: os marcados 'oculto' (documentos que o escritório não
//    mandou para o cliente — supabase-schema-painel-exibicao.sql);
//  - principal: a guia paga, se alguma foi paga (senão a paga "sumia" atrás
//    de outro anexo e voltava a aparecer em aberto); depois a guia mais
//    recente; um documento só 'visivel' (declaração, recibo) só é o principal
//    quando não há guia;
//  - `arquivos`: todos os que ficam no painel, do mais antigo pro mais novo —
//    com mais de um, o painel oferece cada um pelo nome do arquivo.
// docs: documentos confirmados, em ordem de created_at.
export function anexosPorObrigacao(docs) {
  const peso = (d) => (d.pago_em ? 2 : 0) + (d.painel_exibicao === 'visivel' ? 0 : 1);
  const porObrigacao = {};
  const todos = {};
  for (const d of docs || []) {
    if (d.painel_exibicao === 'oculto') continue;
    (todos[d.obrigacao_id] ||= []).push(d);
    const atual = porObrigacao[d.obrigacao_id];
    if (!atual || peso(d) >= peso(atual)) porObrigacao[d.obrigacao_id] = d;
  }
  for (const [id, principal] of Object.entries(porObrigacao)) principal.arquivos = todos[id];
  return porObrigacao;
}


// ---------- Competências do seletor do painel ----------

const compDe = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

// Competências que o painel oferece no seletor do cabeçalho.
//   base: competência do link ('MM/YYYY');
//   inicio: clientes.inicio_escritorio ('AAAA-MM-DD') — nada antes do mês em que o cliente entrou;
//   liberadas: clientes.painel_competencias — as competências que o escritório
//     escolheu deixar disponíveis (uma ou mais). Vazia/null = automático: as 4
//     anteriores à do link, a do link e a seguinte, como sempre foi;
//   admin: a prévia de dentro do app vê o automático mais as liberadas (para
//     conferir e mudar a escolha), sem o limite das liberadas.
// Da mais antiga para a mais recente.
export function opcoesCompetenciaPainel(base, { inicio = null, liberadas = null, admin = false } = {}) {
  const [mesBase, anoBase] = base.split('/').map(Number);
  let automaticas = [];
  for (let i = 4; i >= -1; i--) automaticas.push(compDe(new Date(anoBase, mesBase - 1 - i, 1)));
  if (inicio) {
    const primeira = `${String(inicio).slice(5, 7)}/${String(inicio).slice(0, 4)}`;
    const validas = automaticas.filter((c) => competenciaOrdinal(c) >= competenciaOrdinal(primeira));
    automaticas = validas.length ? validas : [primeira];
  }
  const escolhidas = [...new Set((liberadas || []).filter((c) => /^\d{2}\/\d{4}$/.test(c || '')))];
  if (escolhidas.length === 0) return automaticas;
  const lista = admin ? [...new Set([...automaticas, ...escolhidas])] : escolhidas;
  return lista.sort((a, b) => competenciaOrdinal(a) - competenciaOrdinal(b));
}

// Competência que o painel abre: a pedida, se está entre as opções; senão a
// opção mais recente até ela; senão a primeira (pedida anterior a todas).
export function competenciaPermitida(opcoes, pedida) {
  if (!opcoes?.length) return pedida;
  if (opcoes.includes(pedida)) return pedida;
  const ate = opcoes.filter((c) => competenciaOrdinal(c) <= competenciaOrdinal(pedida));
  return ate.length ? ate[ate.length - 1] : opcoes[0];
}

// Competências que o escritório pode liberar no modo de edição: os últimos
// `meses` meses até o mês seguinte ao de `hoje`, mais as já liberadas fora
// dessa janela. Da mais recente para a mais antiga.
export function competenciasParaLiberar(hoje = new Date(), liberadas = [], meses = 13) {
  const lista = [];
  for (let i = -1; i < meses; i++) lista.push(compDe(new Date(hoje.getFullYear(), hoje.getMonth() - i, 1)));
  return [...new Set([...lista, ...(liberadas || [])])].sort((a, b) => competenciaOrdinal(b) - competenciaOrdinal(a));
}
