// netlify/functions/lib/serpro/pgdasDeclaracao.js
//
// Declaração do Simples pelo gestor: liberar empresa → simular → transmitir → PDFs e DAS → baixa na atividade.
// Regras do pedido em pgdas.js; tabelas em supabase-schema-simples-declaracoes.sql.
//
// A transmissão recebe só o id da simulação: vai exatamente o que foi conferido na tela, com os
// valores calculados pela Receita para comparação (diferença de R$ 0,01 = não transmite).
// Se a resposta não chega, a declaração PODE ter sido entregue: fica "incerta" e só volta a ser
// transmitida depois de conferir na Receita (pgdas_conferir).

const em = require('./emissao')
const p = require('./pgdas')
const { levarAoPainel } = require('./pgdasPainel')

const { ErroHttp, uuid, ambiente } = em
const ESPERA_CONFERIR_MS = 2 * 60 * 1000
const NOMES = { declaracao: 'DECLARAÇÃO DO SIMPLES', recibo: 'RECIBO DA DECLARAÇÃO DO SIMPLES', maed: 'NOTIFICAÇÃO DE MULTA DO SIMPLES', darf_maed: 'DARF DE MULTA DO SIMPLES' }
const COLUNAS = 'id, cliente_id, pa, status, origem, tipo, numero_anterior, faturamento, formulario, valores, total, numero_declaracao, transmitida_em, arquivos, documentos, guia_id, erro, ambiente, criado_por, criado_em, envio_iniciado_em, transmitida_por'

async function ok(q) {
  const { data, error } = await q
  if (error) {
    if (/does not exist|schema cache/i.test(error.message || '') && /simples_(empresas|declaracoes)/.test(error.message)) {
      throw new ErroHttp(500, 'Rode supabase-schema-simples-declaracoes.sql no Supabase.')
    }
    const e = new ErroHttp(500, error.message)
    e.codigo = error.code
    throw e
  }
  return data
}

const periodoBr = (pa) => `${String(pa).slice(4)}/${String(pa).slice(0, 4)}`

async function liberada(sb, clienteId) {
  const cliente = await em.empresa(sb, clienteId)
  const cfg = await ok(sb.from('simples_empresas').select('*').eq('cliente_id', cliente.id).maybeSingle())
  if (!cfg) throw new ErroHttp(403, `${cliente.nome} não está liberada para transmitir o Simples pelo gestor.`)
  return { cliente, cfg }
}

async function linha(sb, id) {
  const d = await ok(sb.from('simples_declaracoes').select('*').eq('id', uuid(id)).maybeSingle())
  if (!d) throw new ErroHttp(404, 'Declaração não encontrada')
  return d
}

async function mudar(sb, id, patch) {
  const [d] = await ok(sb.from('simples_declaracoes').update(patch).eq('id', id).select(COLUNAS))
  return d
}

// Sobe os PDFs que vieram; falha de armazenamento não desfaz a transmissão (dá para buscar de novo)
async function guardarPdfs(sb, d, pdfs) {
  const arquivos = { ...(d.arquivos || {}) }
  for (const [tipo, pdf] of Object.entries(pdfs)) {
    if (!pdf) continue
    const caminho = `integra/pgdas/${d.id}/${tipo}.pdf`
    const { error } = await sb.storage.from(em.BUCKET).upload(caminho, pdf, { contentType: 'application/pdf', upsert: true })
    if (error) console.error('[pgdas] pdf', tipo, error.message)
    else arquivos[tipo] = caminho
  }
  const salva = await mudar(sb, d.id, { arquivos })
  // chegou o PDF da declaração: vai para o painel do cliente
  return pdfs.declaracao && arquivos.declaracao ? { ...salva, painel: await levarAoPainel(sb, salva) } : salva
}

// ---------------------------------------------------------------- empresas liberadas
async function empresas(sb) {
  const lista = await ok(sb.from('simples_empresas').select('cliente_id, regime, modelo, clientes(nome, cnpj, ativo)'))
  return {
    atividades: p.ATIVIDADES, tributos: p.TRIBUTOS,
    empresas: lista.filter((e) => e.clientes?.ativo !== false).map((e) => ({ cliente_id: e.cliente_id, regime: e.regime, modelo: e.modelo, nome: e.clientes?.nome, cnpj: e.clientes?.cnpj }))
      .sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR')),
  }
}

async function liberar(sb, { cliente_id, regime }, quem) {
  const cliente = await em.empresa(sb, cliente_id)
  if (!['competencia', 'caixa'].includes(regime || 'competencia')) throw new ErroHttp(400, 'Regime inválido')
  await ok(sb.from('simples_empresas').upsert({ cliente_id: cliente.id, regime: regime || 'competencia', criado_por: quem }, { onConflict: 'cliente_id' }))
  return empresas(sb)
}

async function retirar(sb, { cliente_id }) {
  await ok(sb.from('simples_empresas').delete().eq('cliente_id', uuid(cliente_id, 'cliente_id')))
  return empresas(sb)
}

async function listar(sb, { cliente_id }) {
  const { cliente } = await liberada(sb, cliente_id)
  const lista = await ok(sb.from('simples_declaracoes').select(COLUNAS).eq('cliente_id', cliente.id).order('criado_em', { ascending: false }).limit(40))
  // situação da atividade PGDAS do mês e se os documentos já estão nela (lido na hora: alguém pode ter mexido no Fechamento)
  const entregues = lista.filter((d) => d.status === 'transmitida')
  if (!entregues.length) return { declaracoes: lista }
  const ids = entregues.flatMap((d) => Object.values(d.documentos || {}))
  const [obrigacoes, docs, painel] = await Promise.all([
    atividadesPgdas(sb, cliente.id, [...new Set(entregues.map((d) => periodoBr(d.pa)))]),
    ids.length ? ok(sb.from('documentos').select('id, obrigacao_id').in('id', ids)) : [],
    ok(sb.from('dados_gerenciais_simples').select('storage_path, rbt12').eq('cliente_id', cliente.id).in('competencia', [...new Set(entregues.map((d) => periodoBr(d.pa)))])),
  ])
  return {
    declaracoes: lista.map((d) => {
      if (d.status !== 'transmitida') return d
      const doMes = obrigacoes.filter((o) => o.competencia === periodoBr(d.pa))
      const meus = docs.filter((x) => Object.values(d.documentos || {}).includes(x.id))
      const prontos = Object.keys(d.arquivos || {}).length + (d.guia_id ? 1 : 0)
      const noPainel = painel.find((x) => x.storage_path && x.storage_path === (d.arquivos || {}).declaracao)
      return { ...d, no_painel: noPainel ? (noPainel.rbt12 === null ? 'parcial' : 'completo') : null, atividade: doMes.length === 1 ? doMes[0] : null, anexada: prontos > 0 && meus.length >= prontos && meus.every((x) => x.obrigacao_id) }
    }),
  }
}

// ---------------------------------------------------------------- simular
async function ultimaNaReceita(sb, cliente, pa) {
  try {
    return p.ultimaDoIndice(await em.chamar(sb, cliente.id, p.SERVICOS_PGDAS.indice, cliente.cnpj, { periodoApuracao: String(pa) }), pa)
  } catch (e) {
    if (p.semDeclaracao(e)) return null
    throw e
  }
}

async function simular(sb, { cliente_id, form }, quem) {
  const { cliente, cfg } = await liberada(sb, cliente_id)
  const opcoes = { cnpj: cliente.cnpj, regime: cfg.regime }
  const { pa } = p.montarDeclaracao(form, opcoes) // valida antes de gastar requisição
  // original ou retificadora: quem diz é a Receita
  const anterior = await ultimaNaReceita(sb, cliente, pa)
  const m = p.montarDeclaracao(form, { ...opcoes, tipo: anterior ? 2 : 1 })
  const r = p.resultadoDeclaracao(await em.chamar(sb, cliente.id, p.SERVICOS_PGDAS.declarar, cliente.cnpj, m.dados))
  const [d] = await ok(sb.from('simples_declaracoes').insert({
    cliente_id: cliente.id, pa, tipo: anterior ? 2 : 1, numero_anterior: anterior ? anterior.numero : null,
    faturamento: m.faturamento, formulario: form, pedido: m.dados, valores: r.valores, total: r.total,
    ambiente: ambiente(), criado_por: quem,
  }).select(COLUNAS))
  if (m.faturamento > 0) await ok(sb.from('simples_empresas').update({ modelo: p.modeloDe(form) }).eq('cliente_id', cliente.id))
  return { declaracao: d, anterior, avisos: m.avisos }
}

// ---------------------------------------------------------------- transmitir
async function transmitir(sb, { id }, quem) {
  const d = await linha(sb, id)
  const { cliente } = await liberada(sb, d.cliente_id)
  if (d.ambiente !== ambiente()) throw new ErroHttp(400, 'Essa simulação é de outro ambiente. Simule de novo.')
  // trava: só uma chamada consegue tirar a linha de "simulada"; o índice único barra outra do mesmo período
  let travadas
  try {
    travadas = await ok(sb.from('simples_declaracoes')
      .update({ status: 'transmitindo', envio_iniciado_em: new Date().toISOString(), transmitida_por: quem, erro: null })
      .eq('id', d.id).eq('status', 'simulada').select('id'))
  } catch (e) {
    if (e.codigo === '23505') throw new ErroHttp(409, 'Já existe uma transmissão desse período sem resposta. Use "Conferir na Receita" nela.')
    throw e
  }
  if (!travadas.length) throw new ErroHttp(409, 'Essa declaração já foi enviada. Atualize a lista.')

  let r
  try {
    r = p.resultadoDeclaracao(await em.chamar(sb, cliente.id, p.SERVICOS_PGDAS.declarar, cliente.cnpj, p.paraTransmitir(d.pedido, d.valores)))
    if (!r.numero) throw new Error('A Receita respondeu sem o número da declaração.')
  } catch (e) {
    const recusada = p.recusaClara(e)
    const declaracao = await mudar(sb, d.id, { status: recusada ? 'simulada' : 'incerta', erro: e.message.slice(0, 1000) })
    return { declaracao, recusada, erro: recusada ? `Não foi transmitida. ${e.message}` : `A resposta da Receita não chegou (${e.message}). A declaração pode ter sido entregue: confira antes de repetir.` }
  }
  // primeiro o número (o que não pode se perder), depois os PDFs
  await mudar(sb, d.id, { status: 'transmitida', numero_declaracao: r.numero, transmitida_em: r.transmitida_em || new Date().toISOString(), erro: null })
  return { declaracao: await guardarPdfs(sb, d, r.pdfs) }
}

// Transmissão sem resposta: vê na Receita se entrou
async function conferir(sb, { id }) {
  const d = await linha(sb, id)
  if (!['transmitindo', 'incerta'].includes(d.status)) throw new ErroHttp(400, 'Essa declaração não está aguardando conferência.')
  if (Date.now() - new Date(d.envio_iniciado_em).getTime() < ESPERA_CONFERIR_MS) throw new ErroHttp(409, 'O envio acabou de ser feito. Espere dois minutos e confira de novo.')
  const cliente = await em.empresa(sb, d.cliente_id)
  const ultima = await ultimaNaReceita(sb, cliente, d.pa)
  if (!ultima || ultima.numero === d.numero_anterior) {
    return { entregue: false, declaracao: await mudar(sb, d.id, { status: 'simulada', erro: 'Conferido na Receita: não foi entregue. Pode transmitir de novo.' }) }
  }
  const salva = await mudar(sb, d.id, { status: 'transmitida', numero_declaracao: ultima.numero, transmitida_em: ultima.transmitida_em, erro: null })
  return { entregue: true, declaracao: await buscarPdfs(sb, salva, cliente).catch(() => salva) }
}

// ---------------------------------------------------------------- PDFs e DAS
async function buscarPdfs(sb, d, cliente) {
  const r = p.resultadoConsulta(await em.chamar(sb, cliente.id, p.SERVICOS_PGDAS.porNumero, cliente.cnpj, { numeroDeclaracao: d.numero_declaracao }))
  return guardarPdfs(sb, d, r.pdfs)
}

async function pdfs(sb, { id }) {
  const d = await linha(sb, id)
  if (d.status !== 'transmitida') throw new ErroHttp(400, 'Essa declaração ainda não foi transmitida.')
  return { declaracao: await buscarPdfs(sb, d, await em.empresa(sb, d.cliente_id)) }
}

// Última declaração do período, mesmo feita no portal ou em outro sistema
async function buscar(sb, { cliente_id, periodo }, quem) {
  const { cliente } = await liberada(sb, cliente_id)
  const pa = p.periodoApuracao(periodo)
  const r = p.resultadoConsulta(await em.chamar(sb, cliente.id, p.SERVICOS_PGDAS.ultima, cliente.cnpj, { periodoApuracao: String(pa) }))
  let d = await ok(sb.from('simples_declaracoes').select('*').eq('cliente_id', cliente.id).eq('numero_declaracao', r.numero).limit(1).maybeSingle())
  if (!d) {
    [d] = await ok(sb.from('simples_declaracoes').insert({
      cliente_id: cliente.id, pa, status: 'transmitida', origem: 'receita', numero_declaracao: r.numero, ambiente: ambiente(), criado_por: quem,
    }).select('*'))
  }
  return { declaracao: await guardarPdfs(sb, d, r.pdfs) }
}

// Declaração de antes desta função, ou leitura que falhou
async function painel(sb, { id }) {
  const d = await linha(sb, id)
  if (d.status !== 'transmitida' || !(d.arquivos || {}).declaracao) throw new ErroHttp(400, 'Falta o PDF da declaração. Use "Buscar PDFs" antes.')
  if (d.ambiente !== 'producao') throw new ErroHttp(400, 'Declaração da demonstração (dados simulados) não vai para o painel.')
  const r = await levarAoPainel(sb, d)
  if (r === 'falhou') throw new ErroHttp(500, 'Não consegui gravar no painel do cliente. Tente de novo.')
  if (!r) throw new ErroHttp(409, 'Há uma declaração mais nova desse período: é ela que vale no painel.')
  return { painel: r }
}

async function das(sb, { id }, quem) {
  const d = await linha(sb, id)
  if (d.status !== 'transmitida') throw new ErroHttp(400, 'Transmita a declaração antes de gerar o DAS.')
  const { guia, url } = await em.emitirDas(sb, { cliente_id: d.cliente_id, periodo: periodoBr(d.pa), criadoPor: quem })
  return { guia, url, declaracao: await mudar(sb, d.id, { guia_id: guia.id }) }
}

async function arquivo(sb, { id, tipo }) {
  const d = await linha(sb, id)
  const caminho = NOMES[tipo] && (d.arquivos || {})[tipo]
  if (!caminho) throw new ErroHttp(404, 'PDF não encontrado')
  return { url: await em.link(sb, caminho) }
}

// Declaração, recibo (e multa) + DAS → Documentos do cliente. Repetir não duplica.
async function enviarDocumentos(sb, { id }) {
  let d = await linha(sb, id)
  if (d.status !== 'transmitida') throw new ErroHttp(400, 'Essa declaração ainda não foi transmitida.')
  if (d.ambiente !== 'producao') throw new ErroHttp(400, 'Declaração da demonstração (dados simulados) não vai para Documentos.')
  const cliente = await em.empresa(sb, d.cliente_id)
  for (const [tipo, caminho] of Object.entries(d.arquivos || {})) {
    if ((d.documentos || {})[tipo]) continue
    const baixado = await sb.storage.from(em.BUCKET).download(caminho)
    if (baixado.error) throw new ErroHttp(500, baixado.error.message)
    const [doc] = await ok(sb.from('documentos').insert({
      cliente_id: cliente.id, storage_path: caminho, tipo_mime: 'application/pdf',
      nome_arquivo: `${NOMES[tipo]} ${cliente.nome.slice(0, 40)} ${periodoBr(d.pa).replace('/', '-')}.pdf`.replace(/[\\/:*?"<>|]+/g, '-'),
      tamanho_bytes: (await baixado.data.arrayBuffer()).byteLength,
      tipo_documento_sugerido: NOMES[tipo], status: 'confirmado', confirmado_em: new Date().toISOString(),
    }).select('id'))
    d = { ...d, ...(await mudar(sb, d.id, { documentos: { ...(d.documentos || {}), [tipo]: doc.id } })) }
  }
  if (d.guia_id && !(d.documentos || {}).das) {
    const das_ = await em.enviarParaDocumentos(sb, d.guia_id)
    d = { ...d, ...(await mudar(sb, d.id, { documentos: { ...(d.documentos || {}), das: das_ } })) }
  }
  const { pedido, ...declaracao } = d
  return { declaracao }
}

// ---------------------------------------------------------------- atividade do mês (PGDAS)
// Obrigações PGDAS das competências; o recálculo é outra atividade
async function atividadesPgdas(sb, clienteId, competencias) {
  const lista = await ok(sb.from('obrigacoes').select('id, titulo, tipo, status, competencia').eq('cliente_id', clienteId).in('competencia', competencias))
  return lista.filter((o) => { const t = `${o.titulo || ''} ${o.tipo || ''}`; return /PGDAS/i.test(t) && !/rec[aá]lculo/i.test(t) })
}

const hoje = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10) // Brasília
const DAS_MINIMO = 10 // abaixo disso a Receita não emite o DAS (MSG_ISN_066)

// Anexa declaração, recibo e DAS na atividade PGDAS do mês e dá baixa nela.
// Só baixa com tudo pronto: faltando algum PDF, anexa o que tem, deixa aberta e avisa.
async function baixar(sb, { id }, quem) {
  let d = await linha(sb, id)
  if (d.status !== 'transmitida') throw new ErroHttp(400, 'Essa declaração ainda não foi transmitida.')
  if (d.ambiente !== 'producao') throw new ErroHttp(400, 'Declaração da demonstração (dados simulados) não dá baixa em atividade.')
  const avisos = []
  const faltaPdf = () => !(d.arquivos || {}).declaracao || !(d.arquivos || {}).recibo
  if (faltaPdf()) {
    try { d = { ...d, ...(await buscarPdfs(sb, d, await em.empresa(sb, d.cliente_id))) } } catch (e) { avisos.push(`PDFs não vieram da Receita: ${e.message}`) }
  }
  d = { ...d, ...(await enviarDocumentos(sb, { id })).declaracao }

  const competencia = periodoBr(d.pa)
  const achadas = await atividadesPgdas(sb, d.cliente_id, [competencia])
  if (achadas.length !== 1) {
    avisos.push(`${achadas.length ? 'Há mais de uma atividade' : 'Não há atividade'} PGDAS em ${competencia}: os arquivos ficaram em Documentos, sem baixa.`)
    return { declaracao: d, atividade: null, baixada: false, avisos }
  }
  const [o] = achadas

  // no painel do cliente aparecem só as guias, como nas guias que chegam do OneFlow por e-mail
  const docs = Object.entries(d.documentos || {})
  for (const [exibicao, tipos] of [['guia', ['das', 'darf_maed']], ['oculto', ['declaracao', 'recibo', 'maed']]]) {
    const ids = docs.filter(([t]) => tipos.includes(t)).map(([, x]) => x)
    if (ids.length) await ok(sb.from('documentos').update({ obrigacao_id: o.id, painel_exibicao: exibicao }).in('id', ids).is('obrigacao_id', null))
  }

  if (faltaPdf()) avisos.push('Falta o PDF da declaração ou do recibo: a atividade continua aberta.')
  const semDas = !d.guia_id && (d.total === null || Number(d.total) >= DAS_MINIMO)
  if (semDas) avisos.push('Falta gerar o DAS: a atividade continua aberta.')
  if (o.status === 'nao_aplica') avisos.push('A atividade está marcada como "não se aplica" e não foi alterada.')
  if (faltaPdf() || semDas || o.status === 'nao_aplica') return { declaracao: d, atividade: o, baixada: false, avisos }

  const jaBaixada = o.status === 'concluido'
  if (!jaBaixada) {
    const data = hoje()
    await ok(sb.from('etapas_obrigacao').update({ status: 'concluido', data_conclusao: data, responsavel: quem }).eq('obrigacao_id', o.id).neq('status', 'concluido'))
    await ok(sb.from('obrigacoes').update({ status: 'concluido', data_conclusao: data, updated_at: new Date().toISOString() }).eq('id', o.id))
  }
  // o histórico não derruba a baixa
  await sb.from('historico_obrigacao').insert({
    obrigacao_id: o.id, autor: quem,
    descricao: `${jaBaixada ? 'Documentos anexados' : 'Baixa'} pela declaração do Simples nº ${d.numero_declaracao} (Integra Contador)`,
  }).then(() => null, () => null)
  return { declaracao: d, atividade: { ...o, status: 'concluido' }, baixada: true, avisos }
}

const ACOES = {
  pgdas_empresas: empresas, pgdas_liberar: liberar, pgdas_retirar: retirar, pgdas_listar: listar,
  pgdas_simular: simular, pgdas_transmitir: transmitir, pgdas_conferir: conferir, pgdas_pdfs: pdfs,
  pgdas_buscar: buscar, pgdas_das: das, pgdas_arquivo: arquivo, pgdas_enviar_documentos: enviarDocumentos,
  pgdas_baixar: baixar, pgdas_painel: painel,
}

module.exports = { ACOES }
