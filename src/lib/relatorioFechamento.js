// relatorioFechamento.js
//
// Relatório de pendências do Fechamento (botão "Relatório de pendências" em
// src/pages/fechamento/AndamentoFechamento.jsx): o que falta em cada empresa
// na competência, com a etapa e o status de cada item, para mandar no WhatsApp
// da equipe. Uma carteira só ou todas (agrupadas por carteira).
//
// montarRelatorioFechamento: regras (sem React nem banco) — testes em
//   src/lib/__tests__/relatorioFechamento.test.mjs;
// gerarRelatorioFechamentoPdf: o PDF (pdf-lib, A4, várias páginas);
// legendaRelatorioFechamento: o texto que vai junto com o PDF no WhatsApp.

import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib'
import { ETAPAS_FECHAMENTO, indiceEtapa } from './andamentoFechamento.js'

export const SEM_CARTEIRA = 'Sem carteira'

// Status de cada item "o que falta" (tom de resumoEmpresa), na ordem de gravidade
export const STATUS_ITEM = {
  vencida: { rotulo: 'VENCIDA', cor: [0.73, 0.11, 0.11] },
  falhou: { rotulo: 'ENVIO FALHOU', cor: [0.73, 0.11, 0.11] },
  breve: { rotulo: 'VENCE EM ATÉ 3 DIAS', cor: [0.71, 0.33, 0.04] },
  enviar: { rotulo: 'PRONTA, FALTA ENVIAR', cor: [0.11, 0.38, 0.75] },
  cliente: { rotulo: 'COM O CLIENTE', cor: [0.45, 0.25, 0.65] },
  prazo: { rotulo: 'NO PRAZO', cor: [0.35, 0.38, 0.43] },
}
const COR_ETAPA = {
  a_fazer: [0.73, 0.11, 0.11], producao: [0.71, 0.33, 0.04], pronto: [0.11, 0.38, 0.75],
  entregue: [0.08, 0.5, 0.24], visto: [0.08, 0.5, 0.24], sem: [0.42, 0.45, 0.5],
}
const rotuloEtapa = (id) => ETAPAS_FECHAMENTO.find((e) => e.id === id)?.rotulo || 'Sem obrigação'

// Empresa entra no relatório quando ainda tem algo a fazer ou a enviar, está
// aguardando o cliente ou foi marcada como entregue com algo em aberto.
const temPendencia = (l) => l.r.faltam.length > 0 || l.aguardando || l.r.manual
  || (l.r.etapa != null && indiceEtapa(l.r.etapa) < indiceEtapa('entregue'))

// linhas: as da tela ({ c, nome, status, r: resumoEmpresa, aguardando })
// carteira: 'todas' ou o nome de uma carteira
export function montarRelatorioFechamento(linhas, { competencia, carteira = 'todas', emitidoEm = new Date() } = {}) {
  const daCarteira = (linhas || []).filter((l) => carteira === 'todas' || (l.c.carteira || SEM_CARTEIRA) === carteira)
  const pendentes = daCarteira.filter(temPendencia)
  const ordem = (etapa) => (etapa == null ? 99 : indiceEtapa(etapa))
  const empresas = pendentes
    .map((l) => ({
      id: l.c.id,
      nome: String(l.nome || l.c.nome || '').replace(/^[\d./-]+\s+/, ''),
      cnpj: l.c.cnpj || null,
      carteira: l.c.carteira || SEM_CARTEIRA,
      etapa: l.r.etapa,
      etapaRotulo: rotuloEtapa(l.r.etapa),
      aguardando: !!l.aguardando,
      manual: !!l.r.manual,
      total: l.r.total, prontas: l.r.prontas, entregues: l.r.entregues, vistas: l.r.vistas,
      urgencia: l.r.urgencia,
      itens: l.r.faltam.map((f) => ({
        status: f.tom, statusRotulo: STATUS_ITEM[f.tom]?.rotulo || f.tom,
        titulo: f.titulo || f.texto, prazo: f.prazo || '', cliente: !!f.cliente, dias: f.dias ?? null,
      })),
    }))
    .sort((a, b) => a.carteira.localeCompare(b.carteira, 'pt-BR')
      || ordem(a.etapa) - ordem(b.etapa)
      || b.urgencia - a.urgencia || a.nome.localeCompare(b.nome, 'pt-BR'))

  const contaItens = (tom) => empresas.reduce((s, e) => s + e.itens.filter((i) => i.status === tom).length, 0)
  const porEtapa = ETAPAS_FECHAMENTO.map((e) => ({ id: e.id, rotulo: e.rotulo, qtd: daCarteira.filter((l) => l.r.etapa === e.id).length }))
  const carteiras = [...new Set(empresas.map((e) => e.carteira))]
  return {
    competencia,
    carteira,
    emitidoEm,
    totalEmpresas: daCarteira.length,
    emDia: daCarteira.length - pendentes.length,
    porEtapa,
    totais: {
      empresas: empresas.length,
      itens: empresas.reduce((s, e) => s + e.itens.length, 0),
      vencidas: contaItens('vencida'),
      falhas: contaItens('falhou'),
      breve: contaItens('breve'),
      enviar: contaItens('enviar'),
      cliente: contaItens('cliente'),
      prazo: contaItens('prazo'),
      aguardando: empresas.filter((e) => e.aguardando).length,
    },
    grupos: carteiras.map((nome) => ({ carteira: nome, empresas: empresas.filter((e) => e.carteira === nome) })),
  }
}

const fmtEmitido = (d) => `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
const rotuloCarteira = (c) => (c === 'todas' ? 'Todas as carteiras' : `Carteira ${c}`)

// Texto que acompanha o PDF no WhatsApp
export function legendaRelatorioFechamento(rel) {
  const t = rel.totais
  const linhas = [
    `*Pendências do fechamento — ${rel.competencia}*`,
    rotuloCarteira(rel.carteira),
    '',
    t.empresas === 0 ? '✅ Nenhuma pendência: tudo entregue.' : `🏢 ${t.empresas} de ${rel.totalEmpresas} empresas com pendência`,
  ]
  if (t.vencidas) linhas.push(`🔴 ${t.vencidas} vencida${t.vencidas > 1 ? 's' : ''}`)
  if (t.falhas) linhas.push(`⚠️ ${t.falhas} envio${t.falhas > 1 ? 's' : ''} com falha`)
  if (t.breve) linhas.push(`🟠 ${t.breve} vence${t.breve > 1 ? 'm' : ''} em até 3 dias`)
  if (t.enviar) linhas.push(`📤 ${t.enviar} pronta${t.enviar > 1 ? 's' : ''}, falta enviar`)
  if (t.cliente) linhas.push(`⏳ ${t.cliente} com o cliente`)
  if (t.prazo) linhas.push(`🗓️ ${t.prazo} no prazo`)
  linhas.push('', `Detalhes no PDF · emitido em ${fmtEmitido(rel.emitidoEm)}`)
  return linhas.join('\n')
}

export function nomeArquivoRelatorioFechamento(rel) {
  const comp = String(rel.competencia || '').replace('/', '-')
  const cart = rel.carteira === 'todas' ? 'todas as carteiras' : rel.carteira
  return `Pendencias fechamento ${comp} - ${cart}.pdf`.replace(/[\\/:*?"<>|]+/g, '-')
}

// ---------- PDF ----------

const A4 = [595.28, 841.89]
const M = 36
const C = {
  texto: rgb(0.12, 0.14, 0.18), suave: rgb(0.42, 0.45, 0.5), borda: rgb(0.85, 0.87, 0.9),
  faixa: rgb(0.1, 0.16, 0.29), fundo: rgb(0.96, 0.97, 0.98), branco: rgb(1, 1, 1),
}
const cor = (arr) => rgb(...arr)

// Helvetica padrão só tem WinAnsi: troca o que não cabe (emoji, símbolos)
export function textoPdf(t) {
  return String(t ?? '')
    .replace(/[\u2010-\u2012]/g, '-')
    .replace(/[^\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/g, '')
}

function quebrar(texto, fonte, tam, largura) {
  const linhas = []
  let atual = ''
  for (const palavra of textoPdf(texto).split(' ')) {
    const tentativa = atual ? `${atual} ${palavra}` : palavra
    if (fonte.widthOfTextAtSize(tentativa, tam) <= largura || !atual) { atual = tentativa; continue }
    linhas.push(atual)
    atual = palavra
  }
  if (atual) linhas.push(atual)
  return linhas.length ? linhas : ['']
}

export async function gerarRelatorioFechamentoPdf(rel) {
  const pdf = await PDFDocument.create()
  pdf.setTitle(`Pendências do fechamento ${rel.competencia} — ${rotuloCarteira(rel.carteira)}`)
  pdf.setCreator('Gestor Escritório')
  const reg = await pdf.embedFont(StandardFonts.Helvetica)
  const neg = await pdf.embedFont(StandardFonts.HelveticaBold)
  const [W, H] = A4
  const larg = W - 2 * M
  let pagina
  let y

  const texto = (t, x, yy, { fonte = reg, tam = 9, c = C.texto } = {}) =>
    pagina.drawText(textoPdf(t), { x, y: yy, size: tam, font: fonte, color: c })
  const largura = (t, fonte, tam) => fonte.widthOfTextAtSize(textoPdf(t), tam)
  const chip = (t, x, yy, corFundo, { tam = 6.8 } = {}) => {
    const w = largura(t, neg, tam) + 8
    pagina.drawRectangle({ x, y: yy - 3, width: w, height: tam + 5, color: corFundo })
    texto(t, x + 4, yy, { fonte: neg, tam, c: C.branco })
    return w
  }

  const novaPagina = () => {
    pagina = pdf.addPage(A4)
    y = H - M
  }
  const garantir = (altura) => { if (y - altura < M + 18) novaPagina() }

  // ── Cabeçalho ──
  novaPagina()
  pagina.drawRectangle({ x: 0, y: H - 78, width: W, height: 78, color: C.faixa })
  texto('RELATÓRIO DE PENDÊNCIAS DO FECHAMENTO', M, H - 30, { fonte: neg, tam: 8, c: rgb(0.7, 0.76, 0.86) })
  texto(`Competência ${rel.competencia} · ${rotuloCarteira(rel.carteira)}`, M, H - 50, { fonte: neg, tam: 16, c: C.branco })
  texto(`Emitido em ${fmtEmitido(rel.emitidoEm)}`, M, H - 66, { tam: 8.5, c: rgb(0.8, 0.84, 0.9) })
  y = H - 100

  // ── Resumo ──
  const t = rel.totais
  const cards = [
    ['Empresas com pendência', `${t.empresas} de ${rel.totalEmpresas}`, C.texto],
    ['Vencidas', String(t.vencidas), t.vencidas ? cor(STATUS_ITEM.vencida.cor) : C.texto],
    ['Envio falhou', String(t.falhas), t.falhas ? cor(STATUS_ITEM.falhou.cor) : C.texto],
    ['Vencem em até 3 dias', String(t.breve), t.breve ? cor(STATUS_ITEM.breve.cor) : C.texto],
    ['Prontas, falta enviar', String(t.enviar), t.enviar ? cor(STATUS_ITEM.enviar.cor) : C.texto],
    ['Com o cliente', String(t.cliente), C.texto],
  ]
  const wCard = (larg - 5 * 6) / 6
  cards.forEach(([rot, val, c], i) => {
    const x = M + i * (wCard + 6)
    pagina.drawRectangle({ x, y: y - 40, width: wCard, height: 44, color: C.fundo, borderColor: C.borda, borderWidth: 0.6 })
    quebrar(rot.toUpperCase(), neg, 6, wCard - 10).slice(0, 2).forEach((ln, j) => texto(ln, x + 5, y - 6 - j * 7, { fonte: neg, tam: 6, c: C.suave }))
    texto(val, x + 5, y - 34, { fonte: neg, tam: 13, c })
  })
  y -= 56
  const etapas = rel.porEtapa.map((e) => `${e.rotulo}: ${e.qtd}`).join('   ·   ')
  texto(`Etapas: ${etapas}${t.aguardando ? `   ·   Aguardando cliente: ${t.aguardando}` : ''}`, M, y, { tam: 8, c: C.suave })
  y -= 18

  if (t.empresas === 0) {
    texto('Nenhuma pendência: todas as empresas estão com tudo entregue.', M, y, { fonte: neg, tam: 11, c: cor(COR_ETAPA.entregue) })
  }

  // ── Empresas ──
  const colStatus = 118
  for (const grupo of rel.grupos) {
    if (rel.carteira === 'todas') {
      garantir(60)
      pagina.drawRectangle({ x: M, y: y - 5, width: larg, height: 18, color: C.faixa })
      texto(`CARTEIRA ${grupo.carteira.toUpperCase()}`, M + 6, y, { fonte: neg, tam: 9, c: C.branco })
      const n = `${grupo.empresas.length} empresa${grupo.empresas.length > 1 ? 's' : ''}`
      texto(n, M + larg - 6 - largura(n, reg, 8), y, { tam: 8, c: rgb(0.8, 0.84, 0.9) })
      y -= 24
    }
    for (const e of grupo.empresas) {
      const linhasItens = e.itens.map((i) => quebrar([i.titulo, i.prazo].filter(Boolean).join(' · '), reg, 8.5, larg - colStatus - 12))
      const alturaItens = linhasItens.reduce((s, l) => s + l.length * 10.5 + 3, 0)
      garantir(34 + Math.min(alturaItens, 120))
      // nome + etapa
      const corEtapa = cor(COR_ETAPA[e.etapa || 'sem'])
      pagina.drawRectangle({ x: M, y: y - 4, width: 3, height: 14, color: corEtapa })
      const nome = quebrar(e.nome, neg, 10.5, larg - 150)[0]
      texto(nome, M + 8, y, { fonte: neg, tam: 10.5 })
      let xChip = M + larg
      const etapaTxt = e.etapaRotulo.toUpperCase()
      xChip -= largura(etapaTxt, neg, 6.8) + 8
      chip(etapaTxt, xChip, y, corEtapa)
      if (e.aguardando) {
        const tx = 'AGUARDANDO CLIENTE'
        xChip -= largura(tx, neg, 6.8) + 8 + 4
        chip(tx, xChip, y, cor(STATUS_ITEM.cliente.cor))
      }
      y -= 12
      const detalhes = [
        e.cnpj,
        e.total ? `${e.prontas}/${e.total} prontas · ${e.entregues} enviadas · ${e.vistas} vistas` : 'sem obrigações na competência',
        e.manual ? 'marcada como entregue com item em aberto' : null,
      ].filter(Boolean).join('  ·  ')
      texto(detalhes, M + 8, y, { tam: 7.5, c: C.suave })
      y -= 13
      if (e.itens.length === 0) {
        texto(e.aguardando ? 'Aguardando o cliente.' : 'Nada pendente nas obrigações; falta concluir a entrega.', M + 12, y, { tam: 8.5, c: C.suave })
        y -= 12
      }
      e.itens.forEach((i, k) => {
        const linhas = linhasItens[k]
        garantir(linhas.length * 10.5 + 4)
        const st = STATUS_ITEM[i.status] || STATUS_ITEM.prazo
        chip(st.rotulo, M + 12, y, cor(st.cor), { tam: 6.2 })
        linhas.forEach((ln, j) => texto(ln, M + 12 + colStatus, y - j * 10.5, { tam: 8.5 }))
        y -= linhas.length * 10.5 + 3
      })
      y -= 4
      pagina.drawLine({ start: { x: M, y: y + 2 }, end: { x: M + larg, y: y + 2 }, thickness: 0.5, color: C.borda })
      y -= 10
    }
  }

  // ── Rodapé com páginas ──
  const paginas = pdf.getPages()
  paginas.forEach((p, i) => {
    const rod = `Pendências do fechamento ${rel.competencia} · ${rotuloCarteira(rel.carteira)} · página ${i + 1} de ${paginas.length}`
    p.drawText(textoPdf(rod), { x: M, y: 18, size: 7, font: reg, color: C.suave })
  })
  return pdf.save()
}
