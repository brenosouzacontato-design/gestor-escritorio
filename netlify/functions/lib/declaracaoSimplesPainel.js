// netlify/functions/lib/declaracaoSimplesPainel.js
//
// Declaração do Simples (PGDAS-D) → painel do cliente: a IA lê o PDF
// (lib/extrairDeclaracaoSimples.js) e grava faturamento, RBT12, alíquota e DAS
// em dados_gerenciais_simples — o mesmo resultado do upload em Fechamento
// (painelApi.uploadDeclaracaoSimples). Usado pelo grupo Documentos do WhatsApp
// (documento-processar-background.mjs) e pelas guias do e-mail do OneFlow
// (declaracao-simples-email-background.js), também para a declaração transmitida
// pelo gestor (lib/serpro/pgdasPainel.js, que passa os valores `oficiais`).

const { extrairDeclaracaoSimples } = require('./extrairDeclaracaoSimples')

// Lê e grava. → { clienteId, competencia, extraido, historico } ou lança erro.
// Sem nenhum número lido, lança erro com `naoEhDeclaracao = true`.
async function carregarDeclaracaoNoPainel(supabase, { base64, nomeArquivo, storagePath, clienteId = null, clientes = null, apiKey, competenciaPadrao = null, oficiais = null }) {
  const extraido = await extrairDeclaracaoSimples({
    pdfBase64: base64, filename: nomeArquivo, clientes: clienteId ? null : clientes, apiKey,
  })
  if (extraido.faturamentoPeriodo == null && extraido.rbt12 == null && extraido.valorDas == null) {
    const e = new Error(`não parece uma Declaração do Simples Nacional${extraido.observacao ? ` (${extraido.observacao})` : ''}.`)
    e.naoEhDeclaracao = true
    throw e
  }
  // valores que já vieram da Receita valem mais que a leitura do PDF
  for (const [campo, valor] of Object.entries(oficiais || {})) if (valor !== null) extraido[campo] = valor
  const cliente = clienteId || extraido.clienteId
  if (!cliente) {
    const e = new Error('empresa não identificada na declaração.')
    e.semEmpresa = true
    throw e
  }

  const competencia = extraido.competencia || competenciaPadrao
  if (!competencia) throw new Error('competência não identificada na declaração.')
  const { error } = await supabase.from('dados_gerenciais_simples').upsert({
    cliente_id: cliente,
    competencia,
    faturamento_periodo: extraido.faturamentoPeriodo,
    rbt12: extraido.rbt12,
    aliquota_efetiva: extraido.aliquotaEfetiva,
    valor_das: extraido.valorDas,
    anexo: extraido.anexo,
    receita_por_tipo: extraido.receitaPorTipo?.length > 0 ? extraido.receitaPorTipo : null,
    storage_path: storagePath || null,
    observacao_ia: extraido.observacao,
  }, { onConflict: 'cliente_id,competencia' })
  if (error) throw new Error(error.message)

  const historico = extraido.historicoReceita?.length
    ? await preencherHistorico(supabase, cliente, competencia, extraido.historicoReceita).catch(() => 0) : 0
  if (extraido.municipio || extraido.dataAbertura) await preencherCadastro(supabase, cliente, extraido).catch(() => {})
  return { clienteId: cliente, competencia, extraido, historico }
}

// Mesmo critério de painelApi.js: só preenche competências que ainda não têm registro.
async function preencherHistorico(supabase, clienteId, competenciaAtualDoc, historico) {
  const linhas = historico
    .filter((h) => h.competencia && h.competencia !== competenciaAtualDoc && h.faturamento != null)
    .map((h) => ({
      cliente_id: clienteId,
      competencia: h.competencia,
      faturamento_periodo: h.faturamento,
      observacao_ia: `Preenchido automaticamente a partir do histórico de RBT12 da declaração de ${competenciaAtualDoc}.`,
    }))
  if (!linhas.length) return 0
  const { data, error } = await supabase.from('dados_gerenciais_simples')
    .upsert(linhas, { onConflict: 'cliente_id,competencia', ignoreDuplicates: true }).select()
  if (error) throw error
  return data?.length || 0
}

// Município e data de abertura no cadastro, só quando ainda estão vazios.
async function preencherCadastro(supabase, clienteId, { municipio, dataAbertura }) {
  const { data: atual } = await supabase.from('clientes').select('municipio, data_abertura').eq('id', clienteId).maybeSingle()
  const patch = {}
  if (municipio && !atual?.municipio) patch.municipio = municipio
  if (dataAbertura && !atual?.data_abertura) patch.data_abertura = dataAbertura
  if (Object.keys(patch).length) await supabase.from('clientes').update(patch).eq('id', clienteId)
}

module.exports = { carregarDeclaracaoNoPainel }
