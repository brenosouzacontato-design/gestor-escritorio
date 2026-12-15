// netlify/functions/declaracao-simples-email-background.js
//
// Declaração do PGDAS-D que chegou no e-mail "Guia do Simples Nacional" do
// OneFlow (lib/guiasEmail.js) → painel do cliente: faturamento, RBT12,
// alíquota e DAS em dados_gerenciais_simples (lib/declaracaoSimplesPainel.js,
// o mesmo do grupo Documentos do WhatsApp e do upload no Fechamento).
//
// Background Function (sufixo -background): a IA lendo o PDF passa do tempo
// de uma function síncrona. Corpo: { declaracoes: [{ clienteId, documentoIds }] }
// — documentoIds em ordem de preferência (declaração, depois extrato): para
// em quem a IA conseguir ler. Só a própria aplicação chama (x-segredo-interno).
// O resultado fica na observacao_ia do documento. Também aceita { pgdas: [id] }:
// declarações transmitidas pelo gestor (lib/serpro/pgdasPainel.js).

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio } = require('./lib/autenticacao')
const { carregarDeclaracaoNoPainel } = require('./lib/declaracaoSimplesPainel')
const { lerNoPainel } = require('./lib/serpro/pgdasPainel')
const { lerNome } = require('./lib/folhaEmail')

const BUCKET = 'documentos'
const API_KEY = process.env.ANTHROPIC_API_KEY

exports.handler = async (event) => {
  if (await exigirEscritorio(event, 'declaracao-simples-email-background', { sempre: true })) return

  let declaracoes, pgdas
  try {
    ({ declaracoes = [], pgdas = [] } = JSON.parse(event.body || '{}'))
  } catch {
    console.error('declaracao-simples-email-background: corpo inválido')
    return
  }
  if (!Array.isArray(declaracoes) || !Array.isArray(pgdas) || !(declaracoes.length + pgdas.length)) return

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // transmitidas pelo gestor (simples_declaracoes.id)
  for (const id of pgdas) {
    try {
      await lerNoPainel(supabase, id, { apiKey: API_KEY })
    } catch (e) {
      console.error(`declaracao-simples-email-background: declaração ${id}:`, e.message)
    }
  }

  for (const { clienteId, documentoIds } of declaracoes) {
    for (const id of documentoIds || []) {
      try {
        if (await carregarDocumento(supabase, clienteId, id)) break
      } catch (e) {
        console.error(`declaracao-simples-email-background: documento ${id}:`, e.message)
        await anotar(supabase, id, `Painel: não consegui ler a declaração (${e.message})`)
      }
    }
  }
}

// → true quando a declaração foi para o painel.
async function carregarDocumento(supabase, clienteId, id) {
  const { data: doc, error } = await supabase.from('documentos')
    .select('id, cliente_id, nome_arquivo, storage_path').eq('id', id).maybeSingle()
  if (error || !doc) throw new Error(error?.message || 'documento não encontrado')
  const { data: blob, error: errBaixa } = await supabase.storage.from(BUCKET).download(doc.storage_path)
  if (errBaixa) throw new Error(errBaixa.message)
  const base64 = Buffer.from(await blob.arrayBuffer()).toString('base64')

  const r = await carregarDeclaracaoNoPainel(supabase, {
    base64, nomeArquivo: doc.nome_arquivo, storagePath: doc.storage_path,
    clienteId: clienteId || doc.cliente_id, apiKey: API_KEY,
    competenciaPadrao: lerNome(doc.nome_arquivo).competencia,
  })
  const fmt = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  const partes = [`Painel: declaração ${r.competencia} carregada`]
  if (r.extraido.faturamentoPeriodo != null) partes.push(`faturamento ${fmt(r.extraido.faturamentoPeriodo)}`)
  if (r.extraido.valorDas != null) partes.push(`DAS ${fmt(r.extraido.valorDas)}`)
  await anotar(supabase, id, partes.join(', '))
  return true
}

async function anotar(supabase, id, texto) {
  const { data } = await supabase.from('documentos').select('observacao_ia').eq('id', id).maybeSingle()
  const atual = String(data?.observacao_ia || '').replace(/\s*·\s*Painel:.*$/, '')
  await supabase.from('documentos').update({ observacao_ia: `${atual} · ${texto}`.slice(0, 1000) }).eq('id', id)
}
