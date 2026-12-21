// netlify/functions/lib/serpro/debitos.js
//
// Débitos da empresa pelo Integra Contador (aba "Débitos" da empresa,
// src/pages/empresa/DebitosEmpresa.jsx):
//
//   1. debitos_solicitar → SITFIS SOLICITARPROTOCOLO91 (Apoiar): pede o Relatório de Situação Fiscal
//   2. debitos_relatorio → SITFIS RELATORIOSITFIS92 (Emitir): busca o PDF (a Receita pode pedir para
//      esperar: volta { espera_ms } e a tela tenta de novo) e guarda no bucket "documentos"
//   3. debitos_ler       → a IA lê o PDF (lib/extrairSituacaoFiscal.js) e grava em situacao_fiscal_rfb
//      (a mesma tabela do upload manual: o painel do cliente também é atualizado)
//   4. debito_recalcular → DARF (Sicalc) ou DAS (PGDAS-D) de um débito, com a data de pagamento escolhida;
//      conta no relatório de recálculos (recalculos_guia)
//   5. debitos_enviar    → manda ao cliente pelo WhatsApp o texto montado na tela (só os itens marcados)
//      e, em seguida, os PDFs das guias recalculadas (e o relatório e a CND, se pedidos)
//
// CND federal: o Integra Contador não emite certidão (o catálogo do SERPRO não tem esse serviço;
// o SITFIS só devolve o relatório). debitos_ultimo traz a CND federal que já está no gestor
// (cnd_manual, enviada em Situação Fiscal / CND ou pelo WhatsApp) para a tela mostrar e mandar.
//
// Cada chamada ao SERPRO é cobrada; a leitura do relatório usa a ANTHROPIC_API_KEY.

const crypto = require('crypto')
const { extrairSituacaoFiscal } = require('../extrairSituacaoFiscal')
const { enviarMensagem, enviarDocumento, numeroWhatsapp } = require('../whatsapp')
const { ErroIntegra } = require('./integraContador')
const em = require('./emissao')

const { ErroHttp, uuid, ok, empresa, chamar, link, BUCKET } = em

const SITFIS = {
  protocolo: { operacao: 'Apoiar', idSistema: 'SITFIS', idServico: 'SOLICITARPROTOCOLO91', versaoSistema: '2.0' },
  relatorio: { operacao: 'Emitir', idSistema: 'SITFIS', idServico: 'RELATORIOSITFIS92', versaoSistema: '2.0' },
}

const hoje = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10) // Brasília
const competenciaAtual = () => { const h = hoje(); return `${h.slice(5, 7)}/${h.slice(0, 4)}` }

// tempoEspera do SITFIS: a documentação não diz a unidade. Número pequeno = segundos.
function esperaMs(v) {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 5000
  const ms = n < 600 ? n * 1000 : n
  return Math.min(Math.max(ms, 2000), 60000)
}

// Resposta do SOLICITARPROTOCOLO91 → { protocolo } ou { espera_ms }
function lerProtocolo(dados) {
  const d = dados || {}
  if (d.protocoloRelatorio) return { protocolo: String(d.protocoloRelatorio), espera_ms: d.tempoEspera != null ? esperaMs(d.tempoEspera) : 0 }
  if (d.tempoEspera != null) return { protocolo: null, espera_ms: esperaMs(d.tempoEspera) }
  throw new ErroIntegra('O SERPRO não devolveu o protocolo do relatório de situação fiscal.')
}

// Resposta do RELATORIOSITFIS92 → { pdf: Buffer } ou { espera_ms }
function lerRelatorio(dados) {
  const d = dados || {}
  if (d.pdf) {
    const buf = Buffer.from(String(d.pdf), 'base64')
    if (buf.subarray(0, 4).toString('latin1') !== '%PDF') throw new ErroIntegra('O relatório devolvido pelo SERPRO não é PDF.')
    return { pdf: buf }
  }
  if (d.tempoEspera != null) return { espera_ms: esperaMs(d.tempoEspera) }
  throw new ErroIntegra('O SERPRO não devolveu o relatório de situação fiscal.')
}

// "1099-01 - CP SEGURADOS" → { codigo: '1099', extensao: '01' }
function codigoReceita(tributo) {
  const m = String(tributo || '').match(/^\s*(\d{4})(?:\s*[-/]\s*(\d{2}))?/)
  return m ? { codigo: m[1], extensao: m[2] || '01' } : null
}

// Período do relatório ('MM/AAAA', o último mês do período) → dataPA do Sicalc conforme o tipo
function periodoSicalc(competencia, tipoPa = 'ME') {
  const m = String(competencia || '').match(/^(\d{2})\/(\d{4})$/)
  if (!m) return String(competencia || '')
  if (tipoPa === 'TR') return `0${Math.ceil(Number(m[1]) / 3)}/${m[2]}`
  if (tipoPa === 'AN') return m[2]
  return `${m[1]}/${m[2]}`
}

// ---------------------------------------------------------------- 1-3: buscar e ler o relatório
async function solicitar(sb, p) {
  const cliente = await empresa(sb, p.cliente_id)
  return lerProtocolo(await chamar(sb, cliente.id, SITFIS.protocolo, cliente.cnpj, ''))
}

async function relatorio(sb, p) {
  const cliente = await empresa(sb, p.cliente_id)
  const protocolo = String(p.protocolo || '').trim()
  if (!protocolo) throw new ErroHttp(400, 'Falta o protocolo do relatório')
  const r = lerRelatorio(await chamar(sb, cliente.id, SITFIS.relatorio, cliente.cnpj, { protocoloRelatorio: protocolo }))
  if (!r.pdf) return { pronto: false, espera_ms: r.espera_ms }
  const caminho = `integra/sitfis/${cliente.id}/${hoje()}-${crypto.randomUUID().slice(0, 8)}.pdf`
  const { error } = await sb.storage.from(BUCKET).upload(caminho, r.pdf, { contentType: 'application/pdf', upsert: false })
  if (error) throw new ErroHttp(500, `Falha ao guardar o relatório: ${error.message}`)
  return { pronto: true, path: caminho, url: await link(sb, caminho) }
}

async function ler(sb, p) {
  const cliente = await empresa(sb, p.cliente_id)
  const caminho = String(p.path || '')
  if (!caminho.startsWith(`integra/sitfis/${cliente.id}/`)) throw new ErroHttp(400, 'Relatório inválido')
  const baixado = await sb.storage.from(BUCKET).download(caminho)
  if (baixado.error) throw new ErroHttp(500, baixado.error.message)
  const pdfBase64 = Buffer.from(await baixado.data.arrayBuffer()).toString('base64')
  let ex
  try {
    ex = await extrairSituacaoFiscal({ pdfBase64, filename: `situacao-fiscal-${cliente.nome}.pdf`, apiKey: process.env.ANTHROPIC_API_KEY })
  } catch (e) {
    throw new ErroHttp(e.status || 502, `Relatório baixado, mas a leitura falhou: ${e.message}`)
  }
  const [linha] = await ok(sb.from('situacao_fiscal_rfb').upsert({
    cliente_id: cliente.id, competencia: competenciaAtual(), data_emissao: ex.dataEmissao || hoje(),
    situacao_geral: ex.situacaoGeral, debitos: ex.debitos, parcelamentos: ex.parcelamentos, dividas_ativas: ex.dividasAtivas,
    storage_path: caminho, observacao_ia: ex.observacao || null,
  }, { onConflict: 'cliente_id,competencia' }).select('*'))
  return { situacao: linha }
}

// CND federal mais recente com PDF (linhas de cnd_manual da empresa) → { path, nome, situacao, validade, competencia, vencida } ou null
const ordCompetencia = (c) => { const [m, a] = String(c || '').split('/'); return `${a || ''}${m || ''}` }
function cndFederalVigente(linhas, dia = hoje()) {
  const l = (linhas || []).filter((x) => x.anexo_federal_path)
    .sort((a, b) => ordCompetencia(b.competencia).localeCompare(ordCompetencia(a.competencia)) || String(b.atualizado_em || '').localeCompare(String(a.atualizado_em || '')))[0]
  if (!l) return null
  return {
    path: l.anexo_federal_path, nome: l.anexo_federal_nome || null, situacao: l.situacao_federal || null,
    validade: l.validade_federal || null, competencia: l.competencia, vencida: !!(l.validade_federal && l.validade_federal < dia),
  }
}

// a coluna da CND federal pode ainda não existir (supabase-schema-cnd-federal.sql): aí não há CND
async function cndDaEmpresa(sb, clienteId) {
  const { data, error } = await sb.from('cnd_manual')
    .select('competencia, situacao_federal, anexo_federal_path, anexo_federal_nome, validade_federal, atualizado_em')
    .eq('cliente_id', clienteId).not('anexo_federal_path', 'is', null)
  if (error) return null
  const cnd = cndFederalVigente(data)
  if (!cnd) return null
  return { ...cnd, url: await link(sb, cnd.path).catch(() => null) }
}

// Último relatório da empresa + CND federal + guias geradas nos últimos 60 dias (para a tela casar com os débitos)
async function ultimo(sb, p) {
  const id = uuid(p.cliente_id, 'cliente_id')
  const desde = new Date(Date.now() - 60 * 86400e3).toISOString()
  const [situacoes, guias, cnd] = await Promise.all([
    ok(sb.from('situacao_fiscal_rfb').select('*').eq('cliente_id', id).order('created_at', { ascending: false }).limit(12)),
    ok(sb.from('integra_guias').select('id, tipo, sistema, referencia, parametros, principal, multa, juros, total, vencimento, validade, criado_em, ambiente')
      .eq('cliente_id', id).in('tipo', ['darf', 'das']).gte('criado_em', desde).order('criado_em', { ascending: false })),
    cndDaEmpresa(sb, id),
  ])
  // a mais nova pela competência (MM/AAAA) e, no empate, pela data de criação
  const ord = (s) => { const [m, a] = String(s.competencia || '').split('/'); return `${a || ''}${m || ''}` }
  const situacao = situacoes.sort((a, b) => ord(b).localeCompare(ord(a)) || String(b.created_at).localeCompare(String(a.created_at)))[0] || null
  return { situacao, url: situacao?.storage_path ? await link(sb, situacao.storage_path).catch(() => null) : null, guias, cnd }
}

// ---------------------------------------------------------------- 4: recalcular um débito
// p: { cliente_id, tipo: 'darf'|'das', tributo?, codigo_receita?, tipo_pa?, periodo 'MM/AAAA', vencimento?, valor?, data_consolidacao }
async function recalcular(sb, p, quem) {
  const data = String(p.data_consolidacao || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) throw new ErroHttp(400, 'Escolha a data do pagamento')
  if (data < hoje()) throw new ErroHttp(400, 'A data de pagamento não pode ser no passado')
  let r
  if (p.tipo === 'das') {
    r = await em.emitirDas(sb, { cliente_id: p.cliente_id, periodo: p.periodo, data_consolidacao: data, criadoPor: quem })
  } else if (p.tipo === 'darf') {
    const cod = codigoReceita(p.codigo_receita || p.tributo)
    if (!cod) throw new ErroHttp(400, 'Informe o código da receita (ex.: 1099-01)')
    const tipoPa = String(p.tipo_pa || 'ME').toUpperCase()
    r = await em.emitirDarf(sb, {
      cliente_id: p.cliente_id, criadoPor: quem,
      form: { codigo_receita: `${cod.codigo}-${cod.extensao}`, tipo_pa: tipoPa, periodo: periodoSicalc(p.periodo, tipoPa),
        vencimento: p.vencimento, valor: p.valor, data_consolidacao: data },
    })
  } else {
    throw new ErroHttp(400, 'Esse débito não é recalculado pelo Integra Contador (escolha DARF ou DAS)')
  }
  // conta no relatório de recálculos (cobrança), como o recálculo a partir da obrigação
  await sb.from('recalculos_guia').insert({
    cliente_id: r.cliente.id, competencia: String(p.periodo || r.guia.referencia || ''), data_consolidacao: data,
    integra_guia_id: r.guia.id, total: r.guia.total, criado_por: quem,
  }).then(() => null, () => null)
  return { guia: r.guia, url: r.url }
}

// ---------------------------------------------------------------- 5: enviar ao cliente
// p: { cliente_id, whatsapp?, texto, guias: [id], relatorio_path?, cnd_path? }
async function enviar(sb, p) {
  const cliente = await empresa(sb, p.cliente_id)
  const texto = String(p.texto || '').trim()
  if (!texto) throw new ErroHttp(400, 'A mensagem está vazia')
  if (texto.length > 6000) throw new ErroHttp(400, 'Mensagem longa demais para o WhatsApp (marque menos itens)')
  const cad = await ok(sb.from('clientes').select('telefone, whatsapp_entrega').eq('id', cliente.id).maybeSingle())
  const destino = numeroWhatsapp(p.whatsapp || cad?.whatsapp_entrega || cad?.telefone)
  if (!destino) throw new ErroHttp(400, 'Empresa sem WhatsApp de entrega: informe o número')

  const ids = [...new Set((Array.isArray(p.guias) ? p.guias : []).map((x) => uuid(x, 'guia')))]
  if (ids.length > 20) throw new ErroHttp(400, 'No máximo 20 guias por envio')
  const guias = ids.length ? await ok(sb.from('integra_guias').select('*').in('id', ids).eq('cliente_id', cliente.id)) : []
  if (guias.length !== ids.length) throw new ErroHttp(400, 'Alguma guia não é desta empresa')
  const relatorio = p.relatorio_path ? String(p.relatorio_path) : null
  if (relatorio && !relatorio.startsWith(`integra/sitfis/${cliente.id}/`) && !(await relatorioDaEmpresa(sb, cliente.id, relatorio))) {
    throw new ErroHttp(400, 'Relatório inválido')
  }
  const cnd = p.cnd_path ? await cndDoEnvio(sb, cliente.id, String(p.cnd_path)) : null

  const msg = await enviarMensagem(destino, texto)
  if (!msg.sucesso) return { destino, texto: { ok: false, erro: msg.erro }, arquivos: [] }

  const arquivos = []
  for (const g of ids.map((id) => guias.find((x) => x.id === id))) {
    const envio = await enviarDocumento(destino, {
      media: await link(sb, g.arquivo_path, 3600), fileName: em.nomeArquivo(g, cliente),
      caption: [g.tipo === 'das' ? 'DAS' : 'DARF', g.referencia, g.total != null ? moeda(g.total) : '', g.validade ? `pagar até ${dataBr(g.validade)}` : '']
        .filter(Boolean).join(' · '),
    })
    arquivos.push({ id: g.id, ok: envio.sucesso, erro: envio.erro || null })
  }
  if (relatorio) {
    const envio = await enviarDocumento(destino, {
      media: await link(sb, relatorio, 3600), fileName: `Situacao fiscal ${cliente.nome.slice(0, 40)}.pdf`.replace(/[\\:*?"<>|/]+/g, '-'),
      caption: 'Relatório de Situação Fiscal (Receita Federal)',
    })
    arquivos.push({ id: 'relatorio', ok: envio.sucesso, erro: envio.erro || null })
  }
  if (cnd) {
    const envio = await enviarDocumento(destino, {
      media: await link(sb, cnd.anexo_federal_path, 3600), fileName: `CND federal ${cliente.nome.slice(0, 40)}.pdf`.replace(/[\\:*?"<>|/]+/g, '-'),
      caption: ['Certidão de Débitos federal (Receita/PGFN)', cnd.validade_federal ? `válida até ${dataBr(cnd.validade_federal)}` : ''].filter(Boolean).join(' · '),
    })
    arquivos.push({ id: 'cnd', ok: envio.sucesso, erro: envio.erro || null })
  }
  return { destino, texto: { ok: true }, arquivos }
}

async function relatorioDaEmpresa(sb, clienteId, caminho) {
  const r = await ok(sb.from('situacao_fiscal_rfb').select('id').eq('cliente_id', clienteId).eq('storage_path', caminho).limit(1))
  return r.length > 0
}

async function cndDoEnvio(sb, clienteId, caminho) {
  const r = await ok(sb.from('cnd_manual').select('anexo_federal_path, validade_federal').eq('cliente_id', clienteId).eq('anexo_federal_path', caminho).limit(1))
  if (!r.length) throw new ErroHttp(400, 'CND inválida')
  return r[0]
}

const moeda = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBr = (iso) => String(iso || '').slice(0, 10).split('-').reverse().join('/')

const ACOES = {
  debitos_solicitar: (sb, p) => solicitar(sb, p),
  debitos_relatorio: (sb, p) => relatorio(sb, p),
  debitos_ler: (sb, p) => ler(sb, p),
  debitos_ultimo: (sb, p) => ultimo(sb, p),
  debito_recalcular: (sb, p, quem) => recalcular(sb, p, quem),
  debitos_enviar: (sb, p) => enviar(sb, p),
}

module.exports = { ACOES, SITFIS, cndFederalVigente, lerProtocolo, lerRelatorio, esperaMs, codigoReceita, periodoSicalc }
