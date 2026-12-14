// netlify/functions/lib/dadosGuia.js
//
// Leitura da guia anexada pela IA (valor, vencimento, imposto e competência) e
// gravação em documentos. Cada guia é lida uma vez. Nas obrigações de recálculo
// o imposto e a competência da guia substituem a competência da obrigação
// (mesma regra da tela: src/lib/recalculo.js).
// Colunas: supabase-schema-documentos-valor-guia.sql e supabase-schema-guia-referencia.sql.

const { extrairValorGuia } = require('./extrairValorGuia')

const ehRecalculo = (o) => /rec[aá]lcul/i.test(`${o?.titulo || ''} ${o?.tipo || ''}`)
const dadosDaGuia = (doc) => [doc?.guia_tributo, doc?.guia_competencia].filter(Boolean).join(' ')

// doc: select('*, obrigacoes(titulo, tipo)')
function faltaLer(doc) {
  return !doc.valor_guia_extraido_em || (ehRecalculo(doc.obrigacoes) && 'guia_info_em' in doc && !doc.guia_info_em)
}

// Lê e grava; devolve o documento com os campos preenchidos.
async function lerGuia(supabase, doc, { timeoutMs, extrair = extrairValorGuia } = {}) {
  const { data: arquivo, error } = await supabase.storage.from('documentos').download(doc.storage_path)
  if (error) throw error
  const g = await extrair({
    arquivoBase64: Buffer.from(await arquivo.arrayBuffer()).toString('base64'),
    mimeType: doc.tipo_mime || arquivo.type || 'application/pdf',
    filename: doc.nome_arquivo,
    apiKey: process.env.ANTHROPIC_API_KEY,
    timeoutMs,
  })
  const agora = new Date().toISOString()
  const patch = {}
  // releitura só pelo imposto/competência: não mexe no valor, que pode ter sido corrigido à mão
  if (!doc.valor_guia_extraido_em) Object.assign(patch, { valor_guia: g.valor, vencimento_guia: g.vencimento, valor_guia_extraido_em: agora })
  if ('guia_info_em' in doc) Object.assign(patch, { guia_tributo: g.tributo, guia_competencia: g.competencia, guia_info_em: agora })
  const { error: errUpdate } = await supabase.from('documentos').update(patch).eq('id', doc.id)
  if (errUpdate) throw errUpdate
  return { ...doc, ...patch, observacao: g.observacao }
}

// Antes de mandar mensagem: garante os dados das guias de recálculo. Nunca
// impede o envio — sem conseguir ler, a mensagem só sai sem eles.
async function completarRecalculos(supabase, docs, { timeoutMs = 8000, extrair } = {}) {
  return Promise.all(docs.map(async (d) => {
    if (!ehRecalculo(d.obrigacoes)) return d
    try {
      const { data, error } = await supabase.from('documentos').select('*').eq('id', d.id).maybeSingle()
      if (error || !data) return d
      const doc = { ...data, obrigacoes: d.obrigacoes }
      const lido = 'guia_info_em' in doc && faltaLer(doc) ? await lerGuia(supabase, doc, { timeoutMs, extrair }) : doc
      return { ...d, guia_tributo: lido.guia_tributo, guia_competencia: lido.guia_competencia, valor_guia: lido.valor_guia, vencimento_guia: lido.vencimento_guia }
    } catch (e) {
      console.warn('dadosGuia: guia de recálculo não lida:', d.id, e.message)
      return d
    }
  }))
}

// Texto da competência na mensagem: no recálculo, o que está na guia.
function referenciaDe(doc) {
  return ehRecalculo(doc.obrigacoes) ? dadosDaGuia(doc) : doc.obrigacoes?.competencia || ''
}

module.exports = { ehRecalculo, faltaLer, lerGuia, completarRecalculos, referenciaDe }
