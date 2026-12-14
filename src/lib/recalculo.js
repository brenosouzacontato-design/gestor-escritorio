// recalculo.js — obrigação de recálculo de guia (RECALCULO PGDAS, RECALCULO INSS...)
// A competência dela é o mês em que o recálculo foi pedido, não a da guia.
// O que vale mostrar é o imposto e a competência impressos na guia anexada
// (colunas de supabase-schema-guia-referencia.sql). Mesma regra no servidor:
// netlify/functions/lib/dadosGuia.js.
export const ehRecalculo = (o) => /rec[aá]lcul/i.test(`${o?.titulo || ''} ${o?.tipo || ''}`)

// "DAS Simples Nacional 08/2026"; '' se a guia ainda não foi lida ou não traz
export const dadosDaGuia = (doc) => [doc?.guia_tributo, doc?.guia_competencia].filter(Boolean).join(' ')

// Texto ao lado do título: no recálculo, o que está nas guias anexadas (nunca
// a competência da obrigação); nas demais, a competência da obrigação.
export function referenciaDe(obrigacao, docs, competencia = obrigacao?.competencia) {
  if (!ehRecalculo(obrigacao)) return competencia || null
  const lista = (Array.isArray(docs) ? docs : [docs]).filter((d) => d && d.painel_exibicao !== 'visivel')
  return [...new Set(lista.map(dadosDaGuia).filter(Boolean))].join(' · ') || null
}

// Guia que ainda precisa ser lida pela IA (extrair-valor-guia.js). A de
// recálculo lida antes destas colunas existirem é lida mais uma vez.
export function faltaLer(doc, obrigacao) {
  if (!doc || !('valor_guia_extraido_em' in doc)) return false
  return !doc.valor_guia_extraido_em || (ehRecalculo(obrigacao) && 'guia_info_em' in doc && !doc.guia_info_em)
}

// Campos do documento a partir da resposta de extrair-valor-guia
export const camposLidos = (r) => {
  const agora = new Date().toISOString()
  return {
    valor_guia: r.valor, vencimento_guia: r.vencimento, valor_guia_extraido_em: agora,
    guia_tributo: r.tributo ?? null, guia_competencia: r.competencia ?? null, guia_info_em: agora,
  }
}
