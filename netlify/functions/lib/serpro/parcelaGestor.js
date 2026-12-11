// netlify/functions/lib/serpro/parcelaGestor.js
//
// Guia de parcela do Simples/MEI emitida pelo Integra Contador (PARCSN, PARCMEI,
// Pert, Relp…) indo para os Documentos da empresa: faz o mesmo que a importação
// de guia na tela Parcelamentos (src/lib/guiaParcelamento.js) faz com PGFN/PARCMEI:
//   1. acha ou cria o parcelamento no gestor (origem = sistema, devedor = CNPJ);
//      parcelamento novo ganha a tarefa "acompanhar e enviar as guias";
//   2. liga a guia à obrigação de parcelamento em aberto do fechamento
//      (competência do mês anterior ao da parcela; senão a do próprio mês);
//   3. grava no documento o vencimento (último dia útil do mês da parcela),
//      o parcelamento e a parcela.
// Nada disso derruba o envio: o que falhar volta em `avisos`.

const NOMES = {
  PARCSN: 'Parcelamento ordinário do Simples Nacional',
  'PARCSN-ESP': 'Parcelamento especial do Simples Nacional',
  PERTSN: 'Pert do Simples Nacional',
  RELPSN: 'Relp do Simples Nacional',
  PARCMEI: 'Parcelamento ordinário do MEI',
  'PARCMEI-ESP': 'Parcelamento especial do MEI',
  PERTMEI: 'Pert do MEI',
  RELPMEI: 'Relp do MEI',
}

const digitos = (v) => String(v || '').replace(/\D/g, '')

// "12/2026" → "2026-12-31" (último dia útil: sábado/domingo voltam para sexta)
function vencimentoDaParcela(referencia) {
  const m = /^(\d{2})\/(\d{4})$/.exec(String(referencia || ''))
  if (!m) return null
  const d = new Date(Date.UTC(Number(m[2]), Number(m[1]), 0))
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

// competências do fechamento onde a guia pode entrar, em ordem de preferência
function competenciasDaParcela(referencia) {
  const m = /^(\d{2})\/(\d{4})$/.exec(String(referencia || ''))
  if (!m) return []
  const mes = Number(m[1]), ano = Number(m[2])
  const ant = mes === 1 ? `12/${ano - 1}` : `${String(mes - 1).padStart(2, '0')}/${ano}`
  return [ant, referencia]
}

// a obrigação é deste tipo de parcelamento? ("PARCELAMENTO SIMPLES", "PARCELAMENTO MEI"…)
function obrigacaoCombina(sistema, o) {
  const t = `${o.titulo || ''} ${o.tipo || ''}`.toUpperCase()
  if (!/PARCEL|PERT|RELP/.test(t)) return false
  return /MEI/.test(sistema) ? /\bMEI/.test(t) : /SIMPLES\b|\bSN\b|PARCSN/.test(t)
}

// obrigações em aberto da empresa → id da escolhida (só quando é inequívoca)
function escolherObrigacao(sistema, referencia, obrigacoes) {
  for (const comp of competenciasDaParcela(referencia)) {
    const daComp = (obrigacoes || []).filter((o) => o.competencia === comp && obrigacaoCombina(sistema, o))
    if (daComp.length === 1) return daComp[0].id
    if (daComp.length > 1) return null
  }
  return null
}

async function acharOuCriarParcelamento(sb, { cliente, sistema, valor, vencimento }) {
  const doc = digitos(cliente.cnpj)
  const { data: existentes, error } = await sb.from('parcelamentos').select('*')
    .eq('origem', sistema).eq('documento_devedor', doc).eq('cliente_id', cliente.id)
    .order('created_at', { ascending: true }).limit(1)
  if (error) throw error
  const agora = new Date().toISOString()
  const existente = existentes && existentes[0]
  if (existente) {
    const patch = { updated_at: agora }
    if (vencimento && (!existente.ultima_guia_vencimento || vencimento >= existente.ultima_guia_vencimento)) {
      patch.ultima_guia_vencimento = vencimento
      if (valor != null) patch.valor_parcela = valor
    }
    if (existente.status !== 'ativo') patch.status = 'ativo'
    const { data, error: e2 } = await sb.from('parcelamentos').update(patch).eq('id', existente.id).select().single()
    if (e2) throw e2
    return { ...data, criado: false }
  }
  const { data, error: e3 } = await sb.from('parcelamentos').insert({
    cliente_id: cliente.id, origem: sistema, documento_devedor: doc, nome_devedor: cliente.nome,
    tipo: `PARCELAMENTO ${sistema}`, descricao: NOMES[sistema] || sistema,
    valor_parcela: valor, vencimento_dia: vencimento ? Number(vencimento.slice(8, 10)) : null,
    ultima_guia_vencimento: vencimento, status: 'ativo',
    // a próxima guia vem pelo Integra, não pelo robô do SISPAR
    busca_automatica: false,
  }).select().single()
  if (e3) throw e3
  return { ...data, criado: true }
}

async function criarTarefa(sb, { cliente, sistema, valor, vencimento }) {
  const { data, error } = await sb.from('tarefas').insert({
    titulo: `Parcelamento ${sistema}: acompanhar e enviar as guias`,
    observacao: [
      `${NOMES[sistema] || sistema}, cadastrado pela guia emitida no Integra Contador.`,
      valor != null ? `Valor da parcela: R$ ${Number(valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}.` : null,
      'Veja em Parcelamentos.',
    ].filter(Boolean).join(' '),
    vencimento: vencimento || null,
    cliente_id: cliente.id, departamento: 'fiscal', prioridade: 'normal', concluida: false,
  }).select('id').single()
  if (error) throw error
  return data
}

// g: linha de integra_guias (tipo 'parcela'); cliente: { id, nome, cnpj }
// → { campos (para o documento), parcelamentoId, obrigacaoId, tarefaCriada, avisos }
async function ligarParcelaAoGestor(sb, g, cliente) {
  const avisos = []
  const sistema = g.sistema
  const valor = g.total != null ? Number(g.total) : null
  const vencimento = g.validade || g.vencimento || vencimentoDaParcela(g.referencia)
  let parc = null
  let tarefaCriada = false
  try {
    parc = await acharOuCriarParcelamento(sb, { cliente, sistema, valor, vencimento })
    if (parc.criado) {
      try { await criarTarefa(sb, { cliente, sistema, valor, vencimento }); tarefaCriada = true }
      catch (e) { avisos.push(`tarefa não criada: ${e.message}`) }
    }
  } catch (e) { avisos.push(`parcelamento não cadastrado: ${e.message}`) }

  let obrigacaoId = null
  try {
    const { data, error } = await sb.from('obrigacoes').select('id, titulo, tipo, competencia')
      .eq('cliente_id', cliente.id).in('competencia', competenciasDaParcela(g.referencia)).in('status', ['pendente', 'vencido'])
    if (error) throw error
    obrigacaoId = escolherObrigacao(sistema, g.referencia, data)
    if (!obrigacaoId) avisos.push('nenhuma obrigação de parcelamento em aberto para ligar a guia')
  } catch (e) { avisos.push(`obrigação não ligada: ${e.message}`) }

  return {
    // o Integra não diz o número da parcela (só o mês): parcela_numero fica vazio
    campos: { vencimento_guia: vencimento, obrigacao_id: obrigacaoId, parcelamento_id: parc ? parc.id : null },
    parcelamentoId: parc ? parc.id : null,
    obrigacaoId,
    tarefaCriada,
    avisos,
  }
}

module.exports = { vencimentoDaParcela, competenciasDaParcela, obrigacaoCombina, escolherObrigacao, ligarParcelaAoGestor }
