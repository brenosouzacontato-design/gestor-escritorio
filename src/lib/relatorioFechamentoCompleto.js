// relatorioFechamentoCompleto.js
//
// Versão completa do relatório do Fechamento (o de pendências fica em
// relatorioFechamento.js): TODAS as empresas da carteira, cada obrigação da
// competência com o status e as datas de conclusão, de entrega ao cliente
// (com o canal) e de visualização. Mesmas regras de estado da tela
// (andamentoFechamento.js → estadoObrigacao). Testes em
// src/lib/__tests__/relatorioFechamento.test.mjs.

import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib'
import { ETAPAS_FECHAMENTO, estadoObrigacao } from './andamentoFechamento.js'
import {
  SEM_CARTEIRA, COR_ETAPA, rotuloEtapa, fmtEmitido, rotuloCarteira, textoPdf, quebrar,
} from './relatorioFechamento.js'

// Status de cada obrigação (estadoObrigacao)
export const STATUS_OBRIGACAO = {
  vencida: { rotulo: 'Vencida', cor: [0.73, 0.11, 0.11] },
  falhou: { rotulo: 'Envio falhou', cor: [0.73, 0.11, 0.11] },
  pendente: { rotulo: 'Pendente', cor: [0.71, 0.33, 0.04] },
  pronta: { rotulo: 'Pronta, falta enviar', cor: [0.11, 0.38, 0.75] },
  concluida: { rotulo: 'Concluída', cor: [0.2, 0.45, 0.35] },
  enviada: { rotulo: 'Entregue', cor: [0.08, 0.5, 0.24] },
  vista: { rotulo: 'Vista pelo cliente', cor: [0.05, 0.42, 0.2] },
  na: { rotulo: 'Não se aplica', cor: [0.55, 0.57, 0.6] },
}
const CANAL = { painel: 'painel', whatsapp: 'WhatsApp', manual: 'manual', email: 'e-mail' }
const ORDEM_ESTADO = { vencida: 0, falhou: 1, pendente: 2, pronta: 3, concluida: 4, enviada: 5, vista: 6, na: 7 }

const dia = (v) => (v ? String(v).slice(0, 10) : null)
const maisRecente = (lista) => lista.filter(Boolean).sort().pop() || null

// Uma obrigação com as datas. guiasDela: documentos ligados a ela (listarGuias)
export function linhaObrigacao(o, guiasDela = [], hoje = new Date()) {
  const e = estadoObrigacao(o, guiasDela, hoje)
  const paraCliente = guiasDela.filter((g) => g.painel_exibicao !== 'oculto' || g.entregue_em || g.aberto_em)
  const entregues = paraCliente.filter((g) => g.entregue_em)
  const canais = [...new Set(entregues.map((g) => CANAL[g.entrega_canal] || g.entrega_canal || 'WhatsApp'))]
  const vistas = paraCliente.map((g) => g.aberto_em || (g.entregue_em && g.visto_em) || null)
  const concluida = o.status === 'concluido'
  return {
    id: o.id,
    titulo: o.titulo || o.tipo || 'Obrigação',
    vencimento: dia(o.vencimento),
    estado: e.estado,
    estadoRotulo: STATUS_OBRIGACAO[e.estado]?.rotulo || e.estado,
    concluidaEm: concluida ? dia(o.data_conclusao) || dia(o.updated_at) : null,
    entregueEm: dia(maisRecente(entregues.map((g) => g.entregue_em))),
    entregaParcial: entregues.length > 0 && entregues.length < paraCliente.length,
    canal: canais.join(', ') || null,
    vistaEm: dia(maisRecente(vistas)),
    guias: paraCliente.length,
  }
}

// linhas: as da tela ({ c, nome, status, r, obs, guias, aguardando })
export function montarRelatorioCompleto(linhas, { competencia, carteira = 'todas', emitidoEm = new Date(), hoje = new Date() } = {}) {
  const daCarteira = (linhas || []).filter((l) => carteira === 'todas' || (l.c.carteira || SEM_CARTEIRA) === carteira)
  const empresas = daCarteira.map((l) => {
    const porObrigacao = {}
    for (const g of l.guias || []) if (g.obrigacao_id) (porObrigacao[g.obrigacao_id] ||= []).push(g)
    const obrigacoes = (l.obs || [])
      .map((o) => linhaObrigacao(o, porObrigacao[o.id], hoje))
      .sort((a, b) => (a.vencimento || '9999').localeCompare(b.vencimento || '9999') || a.titulo.localeCompare(b.titulo, 'pt-BR'))
    return {
      id: l.c.id,
      nome: String(l.nome || l.c.nome || '').replace(/^[\d./-]+\s+/, ''),
      cnpj: l.c.cnpj || null,
      carteira: l.c.carteira || SEM_CARTEIRA,
      etapa: l.r.etapa,
      etapaRotulo: rotuloEtapa(l.r.etapa),
      aguardando: !!l.aguardando,
      manual: !!l.r.manual,
      total: l.r.total, prontas: l.r.prontas, entregues: l.r.entregues, vistas: l.r.vistas,
      ultimaConclusao: maisRecente(obrigacoes.map((o) => o.concluidaEm)),
      ultimaEntrega: maisRecente(obrigacoes.map((o) => o.entregueEm)),
      ultimaVista: maisRecente(obrigacoes.map((o) => o.vistaEm)),
      obrigacoes,
    }
  }).sort((a, b) => a.carteira.localeCompare(b.carteira, 'pt-BR') || a.nome.localeCompare(b.nome, 'pt-BR'))

  const todas = empresas.flatMap((e) => e.obrigacoes).filter((o) => o.estado !== 'na')
  const conta = (...estados) => todas.filter((o) => estados.includes(o.estado)).length
  const carteiras = [...new Set(empresas.map((e) => e.carteira))]
  return {
    tipo: 'completo',
    competencia,
    carteira,
    emitidoEm,
    totalEmpresas: empresas.length,
    porEtapa: ETAPAS_FECHAMENTO.map((e) => ({ id: e.id, rotulo: e.rotulo, qtd: empresas.filter((x) => x.etapa === e.id).length })),
    totais: {
      obrigacoes: todas.length,
      concluidas: conta('concluida', 'pronta', 'falhou', 'enviada', 'vista'),
      entregues: conta('enviada', 'vista') + conta('concluida'),
      vistas: conta('vista'),
      pendentes: conta('pendente'),
      vencidas: conta('vencida'),
      falhas: conta('falhou'),
      enviar: conta('pronta'),
    },
    grupos: carteiras.map((nome) => ({ carteira: nome, empresas: empresas.filter((e) => e.carteira === nome) })),
  }
}

const pctTxt = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—')

export function legendaRelatorioCompleto(rel) {
  const t = rel.totais
  return [
    `*Fechamento completo — ${rel.competencia}*`,
    rotuloCarteira(rel.carteira),
    '',
    `🏢 ${rel.totalEmpresas} empresas · ${t.obrigacoes} obrigações`,
    `✅ ${t.concluidas} concluídas (${pctTxt(t.concluidas, t.obrigacoes)})`,
    `📤 ${t.entregues} entregues ao cliente (${pctTxt(t.entregues, t.obrigacoes)})`,
    `👀 ${t.vistas} vistas pelo cliente`,
    ...(t.vencidas ? [`🔴 ${t.vencidas} vencida${t.vencidas > 1 ? 's' : ''}`] : []),
    ...(t.pendentes ? [`🕒 ${t.pendentes} pendente${t.pendentes > 1 ? 's' : ''}`] : []),
    '',
    `Datas de conclusão, entrega e visualização no PDF · emitido em ${fmtEmitido(rel.emitidoEm)}`,
  ].join('\n')
}

export function nomeArquivoRelatorioCompleto(rel) {
  const comp = String(rel.competencia || '').replace('/', '-')
  const cart = rel.carteira === 'todas' ? 'todas as carteiras' : rel.carteira
  return `Fechamento completo ${comp} - ${cart}.pdf`.replace(/[\\/:*?"<>|]+/g, '-')
}

// ---------- PDF ----------
// A4 paisagem. Por carteira, cada empresa tem uma faixa (nome, CNPJ, etapa,
// progresso, últimas datas) e embaixo uma linha por obrigação:
// Obrigação · Vencimento · Status · Concluída em · Entregue em (canal) · Vista em.

const PAISAGEM = [841.89, 595.28]
const M = 28
const C = {
  texto: rgb(0.12, 0.14, 0.18), suave: rgb(0.45, 0.48, 0.53), borda: rgb(0.86, 0.88, 0.91),
  tinta: rgb(0.1, 0.16, 0.29), faixa: rgb(0.93, 0.95, 0.98), cabec: rgb(0.9, 0.92, 0.96),
  branco: rgb(1, 1, 1), ok: rgb(0.08, 0.5, 0.24),
}
const cor = (arr) => rgb(...arr)
const clara = (arr, f = 0.86) => rgb(...arr.map((v) => v + (1 - v) * f))
const br = (iso) => (iso ? iso.split('-').reverse().join('/') : '—')

export async function gerarRelatorioCompletoPdf(rel) {
  const pdf = await PDFDocument.create()
  pdf.setTitle(`Fechamento completo ${rel.competencia} — ${rotuloCarteira(rel.carteira)}`)
  pdf.setCreator('Gestor Escritório')
  const reg = await pdf.embedFont(StandardFonts.Helvetica)
  const neg = await pdf.embedFont(StandardFonts.HelveticaBold)
  const [W, H] = PAISAGEM
  const larg = W - 2 * M
  const RODAPE = 34
  let pagina
  let y

  const texto = (t, x, yy, { fonte = reg, tam = 8, c = C.texto } = {}) =>
    pagina.drawText(textoPdf(t), { x, y: yy, size: tam, font: fonte, color: c })
  const largura = (t, fonte, tam) => fonte.widthOfTextAtSize(textoPdf(t), tam)
  const ret = (x, yy, w, h, c) => pagina.drawRectangle({ x, y: yy, width: w, height: h, color: c })
  const cabe = (altura) => y - altura >= M + RODAPE

  const COL = [
    { titulo: 'Obrigação', w: 250 },
    { titulo: 'Vencimento', w: 70 },
    { titulo: 'Status', w: 118 },
    { titulo: 'Concluída em', w: 82 },
    { titulo: 'Entregue em', w: 150 },
    { titulo: 'Vista em', w: larg - 250 - 70 - 118 - 82 - 150 },
  ]
  const xCol = []
  COL.reduce((x, c) => { xCol.push(x); return x + c.w }, M)
  const PAD = 6
  const LH = 10

  const cabecalhoTabela = () => {
    ret(M, y - 14, larg, 14, C.cabec)
    COL.forEach((c, i) => texto(c.titulo.toUpperCase(), xCol[i] + PAD, y - 9.5, { fonte: neg, tam: 6.6, c: C.suave }))
    y -= 14
  }
  const novaPagina = () => {
    pagina = pdf.addPage(PAISAGEM)
    y = H - M
    texto('FECHAMENTO COMPLETO', M, y - 8, { fonte: neg, tam: 7.5, c: C.suave })
    const dir = `Competência ${rel.competencia} · ${rotuloCarteira(rel.carteira)}`
    texto(dir, M + larg - largura(dir, neg, 7.5), y - 8, { fonte: neg, tam: 7.5, c: C.suave })
    y -= 16
  }

  // ── Título e resumo ──
  novaPagina()
  texto(`Competência ${rel.competencia}`, M, y - 20, { fonte: neg, tam: 20, c: C.tinta })
  texto(`${rotuloCarteira(rel.carteira)} · todas as empresas · emitido em ${fmtEmitido(rel.emitidoEm)}`, M, y - 34, { tam: 9, c: C.suave })
  y -= 48
  const t = rel.totais
  const kpis = [
    ['empresas', rel.totalEmpresas, C.tinta],
    ['obrigações', t.obrigacoes, C.tinta],
    [`concluídas (${pctTxt(t.concluidas, t.obrigacoes)})`, t.concluidas, C.ok],
    [`entregues (${pctTxt(t.entregues, t.obrigacoes)})`, t.entregues, C.ok],
    ['vistas pelo cliente', t.vistas, C.ok],
    ['pendentes', t.pendentes, t.pendentes ? cor(STATUS_OBRIGACAO.pendente.cor) : C.suave],
    ['vencidas', t.vencidas, t.vencidas ? cor(STATUS_OBRIGACAO.vencida.cor) : C.suave],
  ]
  const wK = larg / kpis.length
  pagina.drawLine({ start: { x: M, y: y + 4 }, end: { x: M + larg, y: y + 4 }, thickness: 0.6, color: C.borda })
  kpis.forEach(([rot, val, c], i) => {
    texto(String(val), M + i * wK, y - 20, { fonte: neg, tam: 20, c })
    texto(rot, M + i * wK, y - 32, { tam: 7.5, c: C.suave })
  })
  y -= 44
  const totalEt = rel.porEtapa.reduce((s, e) => s + e.qtd, 0)
  if (totalEt > 0) {
    let x = M
    rel.porEtapa.forEach((e) => {
      if (!e.qtd) return
      const w = (e.qtd / totalEt) * larg
      ret(x, y - 10, w, 10, cor(COR_ETAPA[e.id]))
      if (w > 60) texto(`${e.rotulo} ${e.qtd}`, x + 4, y - 7.5, { fonte: neg, tam: 6.5, c: C.branco })
      x += w
    })
    y -= 16
    texto(`Empresas por etapa — ${rel.porEtapa.map((e) => `${e.rotulo}: ${e.qtd}`).join('    ')}`, M, y - 6, { tam: 7.5, c: C.suave })
    y -= 20
  }

  // ── Empresas ──
  const faixaEmpresa = (e, continuacao = false) => {
    const h = 26
    ret(M, y - h, larg, h, C.faixa)
    ret(M, y - h, 3, h, cor(COR_ETAPA[e.etapa || 'sem']))
    const nome = quebrar(e.nome, neg, 9.5, 330)[0] + (continuacao ? ' (continuação)' : '')
    texto(nome, M + 9, y - 11, { fonte: neg, tam: 9.5 })
    texto([e.cnpj, e.aguardando ? 'aguardando cliente' : null, e.manual ? 'marcada entregue' : null].filter(Boolean).join('  ·  '),
      M + 9, y - 21, { tam: 7, c: C.suave })
    // etapa
    const corEt = COR_ETAPA[e.etapa || 'sem']
    const xEt = M + 360
    const wEt = largura(e.etapaRotulo, neg, 7.2) + 10
    ret(xEt, y - 16, wEt, 12, clara(corEt))
    texto(e.etapaRotulo, xEt + 5, y - 12.5, { fonte: neg, tam: 7.2, c: cor(corEt) })
    // progresso + últimas datas, à direita
    const prog = e.total ? `${e.prontas}/${e.total} concluídas · ${e.entregues} entregues · ${e.vistas} vistas` : 'sem obrigações na competência'
    const datas = `últ. conclusão ${br(e.ultimaConclusao)} · últ. entrega ${br(e.ultimaEntrega)} · últ. vista ${br(e.ultimaVista)}`
    texto(prog, M + larg - 8 - largura(prog, neg, 7.5), y - 11, { fonte: neg, tam: 7.5, c: C.texto })
    texto(datas, M + larg - 8 - largura(datas, reg, 7), y - 21, { tam: 7, c: C.suave })
    y -= h
  }

  for (const grupo of rel.grupos) {
    if (!cabe(24 + 26 + 14 + 24)) novaPagina()
    if (rel.carteira === 'todas') {
      ret(M, y - 18, 3, 14, C.tinta)
      texto(`Carteira ${grupo.carteira}`, M + 8, y - 14, { fonte: neg, tam: 11, c: C.tinta })
      const n = `${grupo.empresas.length} empresa${grupo.empresas.length > 1 ? 's' : ''}`
      texto(n, M + larg - largura(n, reg, 8), y - 14, { tam: 8, c: C.suave })
      y -= 24
    }
    for (const e of grupo.empresas) {
      const linhas = e.obrigacoes.map((o) => quebrar(o.titulo, reg, 8, COL[0].w - 2 * PAD))
      const altLinha = (k) => linhas[k].length * LH + 6
      // faixa + cabeçalho + pelo menos 2 linhas juntos
      const minimo = 26 + 14 + (linhas.length ? altLinha(0) + (linhas[1] ? altLinha(1) : 0) : 16)
      if (!cabe(minimo)) novaPagina()
      faixaEmpresa(e)
      if (!e.obrigacoes.length) {
        texto('Nenhuma obrigação nesta competência.', M + 9, y - 12, { tam: 8, c: C.suave })
        y -= 22
        continue
      }
      cabecalhoTabela()
      e.obrigacoes.forEach((o, k) => {
        const alt = altLinha(k)
        if (!cabe(alt)) { novaPagina(); faixaEmpresa(e, true); cabecalhoTabela() }
        const topo = y - 10
        const st = STATUS_OBRIGACAO[o.estado] || STATUS_OBRIGACAO.pendente
        const apagada = o.estado === 'na'
        const corTxt = apagada ? C.suave : C.texto
        linhas[k].forEach((ln, j) => texto(ln, xCol[0] + PAD, topo - j * LH, { c: corTxt }))
        texto(br(o.vencimento), xCol[1] + PAD, topo, { c: o.estado === 'vencida' ? cor(st.cor) : corTxt })
        pagina.drawCircle({ x: xCol[2] + PAD + 3, y: topo + 2.6, size: 2.8, color: cor(st.cor) })
        texto(o.estadoRotulo, xCol[2] + PAD + 10, topo, { fonte: neg, tam: 7.6, c: cor(st.cor) })
        texto(br(o.concluidaEm), xCol[3] + PAD, topo, { c: o.concluidaEm ? C.texto : C.suave })
        const entrega = o.entregueEm
          ? `${br(o.entregueEm)}${o.canal ? ` · ${o.canal}` : ''}${o.entregaParcial ? ' (parcial)' : ''}`
          : o.estado === 'concluida' ? 'sem guia para enviar' : '—'
        texto(entrega, xCol[4] + PAD, topo, { c: o.entregueEm ? C.texto : C.suave, tam: o.entregueEm ? 8 : 7.4 })
        texto(br(o.vistaEm), xCol[5] + PAD, topo, { c: o.vistaEm ? C.ok : C.suave, fonte: o.vistaEm ? neg : reg })
        y -= alt
        pagina.drawLine({ start: { x: M, y }, end: { x: M + larg, y }, thickness: 0.35, color: C.borda })
      })
      y -= 12
    }
    y -= 6
  }

  // ── Rodapé: legenda + páginas ──
  const paginas = pdf.getPages()
  paginas.forEach((p, i) => {
    let x = M
    for (const st of Object.values(STATUS_OBRIGACAO)) {
      p.drawCircle({ x: x + 3, y: 21.6, size: 2.6, color: cor(st.cor) })
      p.drawText(textoPdf(st.rotulo), { x: x + 9, y: 19, size: 6.8, font: reg, color: C.suave })
      x += reg.widthOfTextAtSize(textoPdf(st.rotulo), 6.8) + 22
    }
    const pg = `página ${i + 1} de ${paginas.length}`
    p.drawText(pg, { x: M + larg - reg.widthOfTextAtSize(pg, 7), y: 19, size: 7, font: reg, color: C.suave })
  })
  return pdf.save()
}
