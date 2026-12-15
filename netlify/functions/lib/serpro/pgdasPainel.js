// netlify/functions/lib/serpro/pgdasPainel.js
//
// Declaração do Simples transmitida (ou buscada na Receita) pelo gestor → painel
// do cliente (dados_gerenciais_simples), em dois tempos:
//   1. na hora: PDF, faturamento e DAS, com os valores da própria Receita;
//   2. em segundo plano: a IA lê o PDF e completa RBT12, alíquota, anexo e
//      histórico (declaracao-simples-email-background.js → lerNoPainel).
// Nada aqui derruba a transmissão: o retorno diz só como ficou o painel.

const { carregarDeclaracaoNoPainel } = require('../declaracaoSimplesPainel')
const { dispararBackground } = require('../dispararBackground')

const BUCKET = 'documentos'
const competenciaDe = (pa) => `${String(pa).slice(4)}/${String(pa).slice(0, 4)}`
const numero = (v) => (v === null || v === undefined ? null : Number(v))

async function ok(q) {
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return data
}

// Retificada depois: o painel fica com a mais nova
async function haMaisNova(sb, d) {
  const outras = await ok(sb.from('simples_declaracoes').select('id, transmitida_em, numero_declaracao')
    .eq('cliente_id', d.cliente_id).eq('pa', d.pa).eq('status', 'transmitida').eq('ambiente', 'producao'))
  // número = CNPJ base + período + sequência: no mesmo período, maior é mais nova
  return (outras || []).some((o) => o.id !== d.id && String(o.numero_declaracao || '') > String(d.numero_declaracao || ''))
}

// → 'carregando' (gravado, IA completando) | 'parcial' (IA não começou) | 'falhou' | null (não se aplica)
async function levarAoPainel(sb, d, { disparar = dispararBackground } = {}) {
  const caminho = (d.arquivos || {}).declaracao
  if (!caminho || d.ambiente !== 'producao' || d.status !== 'transmitida') return null
  try {
    if (await haMaisNova(sb, d)) return null
    const linha = {
      cliente_id: d.cliente_id, competencia: competenciaDe(d.pa), storage_path: caminho,
      observacao_ia: `Declaração nº ${d.numero_declaracao}, trazida da Receita pelo gestor.`,
    }
    // coluna que não vai no upsert mantém o que já estava no painel
    if (numero(d.faturamento) !== null) linha.faturamento_periodo = numero(d.faturamento)
    if (numero(d.total) !== null) linha.valor_das = numero(d.total)
    await ok(sb.from('dados_gerenciais_simples').upsert(linha, { onConflict: 'cliente_id,competencia' }))
  } catch (e) {
    console.error('[pgdas] painel:', e.message)
    return 'falhou'
  }
  try {
    await disparar('declaracao-simples-email-background', { pgdas: [d.id] })
    return 'carregando'
  } catch (e) {
    console.error('[pgdas] leitura para o painel:', e.message)
    return 'parcial'
  }
}

// Segundo tempo. Período, faturamento e DAS ficam os da Receita, não os lidos pela IA.
async function lerNoPainel(sb, id, { apiKey, carregar = carregarDeclaracaoNoPainel }) {
  const d = await ok(sb.from('simples_declaracoes').select('*').eq('id', id).maybeSingle())
  const caminho = d && (d.arquivos || {}).declaracao
  if (!caminho) throw new Error('declaração sem PDF')
  if (d.ambiente !== 'producao' || d.status !== 'transmitida' || await haMaisNova(sb, d)) return null
  const { data: blob, error } = await sb.storage.from(BUCKET).download(caminho)
  if (error) throw new Error(error.message)
  return carregar(sb, {
    base64: Buffer.from(await blob.arrayBuffer()).toString('base64'),
    nomeArquivo: `declaracao-simples-${d.pa}.pdf`, storagePath: caminho, clienteId: d.cliente_id, apiKey,
    oficiais: { competencia: competenciaDe(d.pa), faturamentoPeriodo: numero(d.faturamento), valorDas: numero(d.total) },
  })
}

module.exports = { levarAoPainel, lerNoPainel }
