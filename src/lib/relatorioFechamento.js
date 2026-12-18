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
export const COR_ETAPA = {
  a_fazer: [0.73, 0.11, 0.11], producao: [0.71, 0.33, 0.04], pronto: [0.11, 0.38, 0.75],
  entregue: [0.08, 0.5, 0.24], visto: [0.08, 0.5, 0.24], sem: [0.42, 0.45, 0.5],
}
export const rotuloEtapa = (id) => ETAPAS_FECHAMENTO.find((e) => e.id === id)?.rotulo || 'Sem obrigação'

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

export const fmtEmitido = (d) => `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
export const rotuloCarteira = (c) => (c === 'todas' ? 'Todas as carteiras' : `Carteira ${c}`)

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
// Tabela em A4 paisagem: uma linha por empresa (Empresa · Etapa · Progresso ·
// O que falta), agrupada por carteira, com faixa de resumo no topo e legenda
// das cores no rodapé.

const PAISAGEM = [841.89, 595.28]
const M = 28
const C = {
  texto: rgb(0.12, 0.14, 0.18), suave: rgb(0.45, 0.48, 0.53), borda: rgb(0.86, 0.88, 0.91),
  tinta: rgb(0.1, 0.16, 0.29), zebra: rgb(0.97, 0.975, 0.985), cabec: rgb(0.92, 0.94, 0.97),
  trilho: rgb(0.88, 0.9, 0.93), branco: rgb(1, 1, 1), ok: rgb(0.08, 0.5, 0.24),
}
const cor = (arr) => rgb(...arr)
const clara = (arr, f = 0.86) => rgb(...arr.map((v) => v + (1 - v) * f))

// Helvetica padrão só tem WinAnsi: troca o que não cabe (emoji, símbolos)
export function textoPdf(t) {
  return String(t ?? '')
    .replace(/[\u2010-\u2012]/g, '-')
    .replace(/[^\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/g, '')
}

export function quebrar(texto, fonte, tam, largura) {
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

// Rótulo curto do status, para a coluna "O que falta"
const CURTO = { vencida: 'Vencida', falhou: 'Falhou', breve: 'Vence já', enviar: 'Enviar', cliente: 'Cliente', prazo: 'No prazo' }

export async function gerarRelatorioFechamentoPdf(rel) {
  const pdf = await PDFDocument.create()
  pdf.setTitle(`Pendências do fechamento ${rel.competencia} — ${rotuloCarteira(rel.carteira)}`)
  pdf.setCreator('Gestor Escritório')
  const reg = await pdf.embedFont(StandardFonts.Helvetica)
  const neg = await pdf.embedFont(StandardFonts.HelveticaBold)
  const [W, H] = PAISAGEM
  const larg = W - 2 * M
  const RODAPE = 34
  let pagina
  let y

  const texto = (t, x, yy, { fonte = reg, tam = 8.5, c = C.texto } = {}) =>
    pagina.drawText(textoPdf(t), { x, y: yy, size: tam, font: fonte, color: c })
  const largura = (t, fonte, tam) => fonte.widthOfTextAtSize(textoPdf(t), tam)
  const ret = (x, yy, w, h, c) => pagina.drawRectangle({ x, y: yy, width: w, height: h, color: c })

  // colunas da tabela
  const COL = [
    { id: 'empresa', titulo: 'Empresa', w: 205 },
    { id: 'etapa', titulo: 'Etapa', w: 78 },
    { id: 'progresso', titulo: 'Progresso', w: 104 },
    { id: 'falta', titulo: 'O que falta', w: larg - 205 - 78 - 104 },
  ]
  const xCol = []
  COL.reduce((x, c) => { xCol.push(x); return x + c.w }, M)
  const PAD = 6
  const LH = 10.5 // altura de linha de texto
  const larguraItem = COL[3].w - 2 * PAD - 52

  const cabecalhoTabela = () => {
    ret(M, y - 16, larg, 16, C.cabec)
    COL.forEach((c, i) => texto(c.titulo.toUpperCase(), xCol[i] + PAD, y - 11, { fonte: neg, tam: 6.8, c: C.suave }))
    y -= 16
  }
  let carteiraAtual = null
  const novaPagina = (continua = false) => {
    pagina = pdf.addPage(PAISAGEM)
    y = H - M
    // faixa fina de título em toda página
    texto('PENDÊNCIAS DO FECHAMENTO', M, y - 8, { fonte: neg, tam: 7.5, c: C.suave })
    const dir = `Competência ${rel.competencia} · ${rotuloCarteira(rel.carteira)}`
    texto(dir, M + larg - largura(dir, neg, 7.5), y - 8, { fonte: neg, tam: 7.5, c: C.suave })
    y -= 16
    if (continua) {
      if (carteiraAtual && rel.carteira === 'todas') {
        texto(`Carteira ${carteiraAtual} (continuação)`, M, y - 8, { fonte: neg, tam: 9, c: C.tinta })
        y -= 16
      }
      cabecalhoTabela()
    }
  }
  const cabe = (altura) => y - altura >= M + RODAPE

  // ── Primeira página: título e resumo ──
  novaPagina()
  texto(`Competência ${rel.competencia}`, M, y - 20, { fonte: neg, tam: 20, c: C.tinta })
  const sub = `${rotuloCarteira(rel.carteira)} · emitido em ${fmtEmitido(rel.emitidoEm)}`
  texto(sub, M, y - 34, { tam: 9, c: C.suave })
  y -= 48

  const t = rel.totais
  // número grande + rótulo, lado a lado
  const kpis = [
    ['empresas com pendência', `${t.empresas}/${rel.totalEmpresas}`, C.tinta],
    ['vencidas', t.vencidas, t.vencidas ? cor(STATUS_ITEM.vencida.cor) : C.suave],
    ['envios com falha', t.falhas, t.falhas ? cor(STATUS_ITEM.falhou.cor) : C.suave],
    ['vencem em até 3 dias', t.breve, t.breve ? cor(STATUS_ITEM.breve.cor) : C.suave],
    ['prontas, falta enviar', t.enviar, t.enviar ? cor(STATUS_ITEM.enviar.cor) : C.suave],
    ['com o cliente', t.cliente, t.cliente ? cor(STATUS_ITEM.cliente.cor) : C.suave],
    ['no prazo', t.prazo, C.suave],
  ]
  const wK = larg / kpis.length
  pagina.drawLine({ start: { x: M, y: y + 4 }, end: { x: M + larg, y: y + 4 }, thickness: 0.6, color: C.borda })
  kpis.forEach(([rot, val, c], i) => {
    const x = M + i * wK
    texto(String(val), x, y - 20, { fonte: neg, tam: 20, c })
    texto(rot, x, y - 32, { tam: 7.5, c: C.suave })
  })
  y -= 44

  // barra das etapas (empresas por etapa)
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
    const leg = rel.porEtapa.map((e) => `${e.rotulo}: ${e.qtd}`).join('    ')
    texto(`Empresas por etapa — ${leg}${t.aguardando ? `    ·    aguardando cliente: ${t.aguardando}` : ''}`, M, y - 6, { tam: 7.5, c: C.suave })
    y -= 20
  }

  if (t.empresas === 0) {
    texto('Nenhuma pendência: todas as empresas estão com tudo entregue.', M, y - 14, { fonte: neg, tam: 12, c: C.ok })
  }

  // ── Tabela ──
  for (const grupo of rel.grupos) {
    carteiraAtual = grupo.carteira
    if (!cabe(16 + 16 + 30)) novaPagina()
    if (rel.carteira === 'todas') {
      ret(M, y - 18, 3, 14, C.tinta)
      texto(`Carteira ${grupo.carteira}`, M + 8, y - 14, { fonte: neg, tam: 11, c: C.tinta })
      const n = `${grupo.empresas.length} empresa${grupo.empresas.length > 1 ? 's' : ''} com pendência`
      texto(n, M + larg - largura(n, reg, 8), y - 14, { tam: 8, c: C.suave })
      y -= 24
    }
    cabecalhoTabela()

    grupo.empresas.forEach((e, idx) => {
      const nomeLinhas = quebrar(e.nome, neg, 8.5, COL[0].w - 2 * PAD).slice(0, 2)
      const itens = e.itens.length ? e.itens : [{ status: e.aguardando ? 'cliente' : 'enviar', titulo: e.aguardando ? 'Aguardando o cliente' : 'Concluir a entrega', prazo: '' }]
      const itensLinhas = itens.map((i) => quebrar([i.titulo, i.prazo].filter(Boolean).join(' — '), reg, 8, larguraItem))
      const altItens = itensLinhas.reduce((s, l) => s + l.length * LH, 0)
      const altNome = nomeLinhas.length * LH + (e.cnpj ? 9 : 0)
      const alt = Math.max(altItens, altNome, 22) + 2 * PAD

      if (!cabe(alt)) novaPagina(true)
      if (idx % 2 === 1) ret(M, y - alt, larg, alt, C.zebra)
      const topo = y - PAD - 7

      // Empresa
      nomeLinhas.forEach((ln, j) => texto(ln, xCol[0] + PAD, topo - j * LH, { fonte: neg, tam: 8.5 }))
      if (e.cnpj) texto(e.cnpj, xCol[0] + PAD, topo - nomeLinhas.length * LH, { tam: 7, c: C.suave })

      // Etapa (pílula clara com texto na cor da etapa)
      const corEt = COR_ETAPA[e.etapa || 'sem']
      const rotEt = e.etapaRotulo
      const wEt = largura(rotEt, neg, 7.2) + 10
      ret(xCol[1] + PAD, topo - 3.5, wEt, 12, clara(corEt))
      texto(rotEt, xCol[1] + PAD + 5, topo, { fonte: neg, tam: 7.2, c: cor(corEt) })
      if (e.aguardando) texto('aguardando cliente', xCol[1] + PAD, topo - 13, { tam: 6.8, c: cor(STATUS_ITEM.cliente.cor) })
      else if (e.manual) texto('marcada entregue', xCol[1] + PAD, topo - 13, { tam: 6.8, c: C.suave })

      // Progresso: barra (prontas / enviadas / vistas) + números
      const wBar = COL[2].w - 2 * PAD
      const xb = xCol[2] + PAD
      ret(xb, topo - 1, wBar, 6, C.trilho)
      if (e.total) {
        const seg = (n, c, x0) => { const w = (n / e.total) * wBar; if (w > 0) ret(x0, topo - 1, w, 6, c); return x0 + w }
        let xx = seg(e.vistas, C.ok, xb)
        xx = seg(e.entregues - e.vistas, rgb(0.45, 0.72, 0.52), xx)
        seg(e.prontas - e.entregues, cor(STATUS_ITEM.enviar.cor), xx)
        texto(`${e.prontas}/${e.total} prontas · ${e.entregues} env. · ${e.vistas} vistas`, xb, topo - 12, { tam: 6.8, c: C.suave })
      } else {
        texto('sem obrigações', xb, topo - 12, { tam: 6.8, c: C.suave })
      }

      // O que falta: status curto colorido + texto
      let yi = topo
      itens.forEach((i, k) => {
        const st = STATUS_ITEM[i.status] || STATUS_ITEM.prazo
        pagina.drawCircle({ x: xCol[3] + PAD + 3, y: yi + 2.6, size: 2.6, color: cor(st.cor) })
        texto(CURTO[i.status] || st.rotulo, xCol[3] + PAD + 9, yi, { fonte: neg, tam: 7.2, c: cor(st.cor) })
        itensLinhas[k].forEach((ln, j) => texto(ln, xCol[3] + PAD + 52, yi - j * LH, { tam: 8 }))
        yi -= itensLinhas[k].length * LH
      })

      y -= alt
      pagina.drawLine({ start: { x: M, y }, end: { x: M + larg, y }, thickness: 0.4, color: C.borda })
    })
    y -= 14
  }

  // ── Rodapé: legenda + páginas ──
  const paginas = pdf.getPages()
  paginas.forEach((p, i) => {
    let x = M
    for (const [tom, st] of Object.entries(STATUS_ITEM)) {
      p.drawCircle({ x: x + 3, y: 21.6, size: 2.6, color: cor(st.cor) })
      const extenso = st.rotulo.toLowerCase()
      const rot = CURTO[tom].toLowerCase() === extenso ? CURTO[tom] : `${CURTO[tom]} = ${extenso}`
      p.drawText(textoPdf(rot), { x: x + 9, y: 19, size: 6.8, font: reg, color: C.suave })
      x += reg.widthOfTextAtSize(textoPdf(rot), 6.8) + 22
    }
    const pg = `página ${i + 1} de ${paginas.length}`
    p.drawText(pg, { x: M + larg - reg.widthOfTextAtSize(pg, 7), y: 19, size: 7, font: reg, color: C.suave })
  })
  return pdf.save()
}
