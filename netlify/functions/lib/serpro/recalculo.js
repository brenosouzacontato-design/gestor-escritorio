// netlify/functions/lib/serpro/recalculo.js
//
// Recálculo de guia do PGDAS a partir de uma obrigação pendente (botão
// "Recalcular guia" no Fechamento): emite o DAS com a data de consolidação
// (= data em que o cliente vai pagar), manda para Documentos do cliente e
// para o WhatsApp, cria/atualiza a obrigação "RECALCULO PGDAS" da mesma
// competência e registra o recálculo em recalculos_guia — de onde sai o
// relatório por empresa para cobrar. Tabela: supabase-schema-recalculo-guias.sql.

const { enviarDocumento, numeroWhatsapp } = require('../whatsapp')
const em = require('./emissao')

const { ErroHttp, uuid, ok, link } = em
const NOME_TIPO = 'RECALCULO PGDAS'

const hoje = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10) // Brasília

function dataBr(iso) {
  if (!iso) return ''
  const [a, m, d] = String(iso).slice(0, 10).split('-')
  return `${d}/${m}/${a}`
}
const moeda = (v) => (v == null ? '' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))

function legenda(cliente, competencia, guia) {
  const linhas = [`*DAS recalculado — ${cliente.nome}*`, `Competência: ${competencia}`]
  if (guia.total != null) linhas.push(`Valor: ${moeda(guia.total)}`)
  const pagar = guia.validade || guia.vencimento
  if (pagar) linhas.push(`Pagar até: ${dataBr(pagar)}`)
  return linhas.join('\n')
}

// Obrigação "RECALCULO PGDAS" da competência: cria (concluída) ou, se já
// houver uma (índice único cliente+tipo+competência; o tipo pode ser recorrente
// e já ter sido gerado no mês), conclui a que estiver em aberto e registra no histórico.
async function obrigacaoRecalculo(sb, { cliente, competencia, dataConsolidacao, quem, total }) {
  const tipo = await ok(sb.from('tipos_obrigacao').select('id, nome, departamento_id').ilike('nome', NOME_TIPO).eq('ativo', true).limit(1).maybeSingle())
  if (!tipo) throw new ErroHttp(500, 'Rode supabase-schema-recalculo-guias.sql no Supabase (falta o tipo RECALCULO PGDAS).')
  const descricao = `Guia recalculada para pagamento em ${dataBr(dataConsolidacao)}${total != null ? ` (${moeda(total)})` : ''}`
  const data = hoje()
  const ja = await ok(sb.from('obrigacoes').select('id, status').eq('cliente_id', cliente.id)
    .eq('tipo_obrigacao_id', tipo.id).eq('competencia', competencia).limit(1).maybeSingle())
  if (ja) {
    if (ja.status !== 'concluido') {
      await ok(sb.from('obrigacoes').update({ status: 'concluido', data_conclusao: data }).eq('id', ja.id))
      await ok(sb.from('etapas_obrigacao').update({ status: 'concluido', data_conclusao: data, responsavel: quem })
        .eq('obrigacao_id', ja.id).neq('status', 'concluido'))
    }
    await ok(sb.from('historico_obrigacao').insert({ obrigacao_id: ja.id, descricao: `${ja.status === 'concluido' ? 'Novo recálculo' : 'Recálculo feito'} — ${descricao}`, autor: quem }))
    return ja.id
  }
  const [o] = await ok(sb.from('obrigacoes').insert({
    cliente_id: cliente.id, tipo: tipo.nome, titulo: tipo.nome, competencia,
    tipo_obrigacao_id: tipo.id, departamento_id: tipo.departamento_id,
    status: 'concluido', data_inicio: data, data_conclusao: data, vencimento: dataConsolidacao || data,
  }).select('id'))
  const etapas = await ok(sb.from('etapas_template').select('id, nome, ordem').eq('tipo_obrigacao_id', tipo.id).order('ordem'))
  if (etapas.length) {
    await ok(sb.from('etapas_obrigacao').insert(etapas.map((e) => ({
      obrigacao_id: o.id, etapas_template_id: e.id, nome: e.nome, ordem: e.ordem,
      status: 'concluido', data_prevista: data, data_conclusao: data, responsavel: quem,
    }))))
  }
  await ok(sb.from('historico_obrigacao').insert({ obrigacao_id: o.id, descricao, autor: quem }))
  return o.id
}

// p: { cliente_id, competencia 'MM/AAAA', data_consolidacao 'AAAA-MM-DD', obrigacao_id?, whatsapp? (número/grupo; '' = não enviar) , enviar_whatsapp }
async function recalcularDas(sb, p, quem) {
  const competencia = String(p.competencia || '')
  if (!/^\d{2}\/\d{4}$/.test(competencia)) throw new ErroHttp(400, 'Competência inválida (MM/AAAA)')
  const dataConsolidacao = p.data_consolidacao || hoje()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataConsolidacao)) throw new ErroHttp(400, 'Data de pagamento inválida')
  if (dataConsolidacao < hoje()) throw new ErroHttp(400, 'A data de pagamento não pode ser no passado')

  const emitido = await em.emitirDas(sb, { cliente_id: p.cliente_id, periodo: competencia, data_consolidacao: dataConsolidacao, criadoPor: quem })
  const { guia, cliente } = emitido

  // Documentos do cliente (painel/entregas); a demonstração não vai
  let documentoId = null
  if (guia.ambiente === 'producao') {
    try { documentoId = await em.enviarParaDocumentos(sb, guia.id) } catch (e) { console.error('[recalculo] documentos', e.message) }
  }

  // WhatsApp
  let destino = null, whatsOk = null, whatsErro = null
  if (p.enviar_whatsapp) {
    const cad = await ok(sb.from('clientes').select('telefone, whatsapp_entrega').eq('id', cliente.id).maybeSingle())
    destino = numeroWhatsapp(p.whatsapp || cad?.whatsapp_entrega || cad?.telefone)
    if (!destino) {
      whatsOk = false; whatsErro = 'Empresa sem WhatsApp de entrega'
    } else {
      const envio = await enviarDocumento(destino, {
        media: await link(sb, guia.arquivo_path, 3600),
        fileName: em.nomeArquivo(guia, cliente),
        caption: legenda(cliente, competencia, guia),
      })
      whatsOk = envio.sucesso; whatsErro = envio.erro || null
      if (documentoId && envio.sucesso) {
        await sb.from('documentos').update({ entregue_em: new Date().toISOString(), entrega_canal: 'whatsapp', entrega_destino: destino, entrega_erro: null })
          .eq('id', documentoId).then(() => null, () => null)
      }
    }
  }

  const obrigacaoId = await obrigacaoRecalculo(sb, { cliente, competencia, dataConsolidacao, quem, total: guia.total })
  if (p.obrigacao_id) {
    await sb.from('historico_obrigacao').insert({
      obrigacao_id: uuid(p.obrigacao_id, 'obrigacao_id'),
      descricao: `Guia recalculada (Integra Contador) para ${dataBr(dataConsolidacao)}${guia.total != null ? ` — ${moeda(guia.total)}` : ''}`,
      autor: quem,
    }).then(() => null, () => null)
  }

  const [registro] = await ok(sb.from('recalculos_guia').insert({
    cliente_id: cliente.id, competencia, data_consolidacao: dataConsolidacao,
    obrigacao_origem_id: p.obrigacao_id || null, obrigacao_id: obrigacaoId, integra_guia_id: guia.id,
    total: guia.total, whatsapp_destino: destino, whatsapp_ok: whatsOk, whatsapp_erro: whatsErro, criado_por: quem,
  }).select('*'))

  return { guia, url: emitido.url, recalculo: registro, documento_id: documentoId, whatsapp: { destino, ok: whatsOk, erro: whatsErro } }
}

// Relatório por empresa: { de, ate } em 'AAAA-MM-DD' (inclusive), pela data do recálculo.
async function relatorioRecalculos(sb, { de, ate } = {}) {
  let q = sb.from('recalculos_guia').select('*, clientes(id, nome, cnpj)').order('criado_em', { ascending: false }).limit(5000)
  if (de) q = q.gte('criado_em', `${de}T00:00:00-03:00`)
  if (ate) q = q.lte('criado_em', `${ate}T23:59:59-03:00`)
  const linhas = await ok(q)
  const porEmpresa = new Map()
  for (const r of linhas) {
    const k = r.cliente_id
    if (!porEmpresa.has(k)) porEmpresa.set(k, { cliente_id: k, nome: r.clientes?.nome || '—', cnpj: r.clientes?.cnpj || '', quantidade: 0, total_guias: 0, ultimo: null, competencias: [] })
    const e = porEmpresa.get(k)
    e.quantidade++
    e.total_guias += Number(r.total) || 0
    if (!e.ultimo || r.criado_em > e.ultimo) e.ultimo = r.criado_em
    if (!e.competencias.includes(r.competencia)) e.competencias.push(r.competencia)
  }
  return {
    empresas: [...porEmpresa.values()].sort((a, b) => b.quantidade - a.quantidade || a.nome.localeCompare(b.nome)),
    recalculos: linhas.map(({ clientes, ...r }) => ({ ...r, nome: clientes?.nome || '—' })),
  }
}

module.exports = { recalcularDas, relatorioRecalculos, legenda, _hoje: hoje }
