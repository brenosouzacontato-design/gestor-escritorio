// netlify/functions/lib/serpro/emissao.js
//
// Emissão de guias pelo Integra Contador (SERPRO), compartilhada entre a tela
// (integra-contador.js) e o assistente do grupo ANALISTA JR do WhatsApp
// (integra-whatsapp-background.js): certificado do escritório, cliente SERPRO com token
// reaproveitado, registro de cada chamada (cobrada por requisição), PDF no bucket
// "documentos" + linha em integra_guias, e o envio da guia para Documentos do cliente.
// Ver docs/integra-contador.md.

const crypto = require('crypto')
const { lerPfx } = require('../nfse/certificado')
const { decifrar } = require('../nfse/cofre')
const { criarCliente, PARTES_TRIAL } = require('./integraContador')
const s = require('./servicos')
const { ligarParcelaAoGestor } = require('./parcelaGestor')

const BUCKET = 'documentos'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOME_TIPO = { darf: 'DARF', das: 'DAS', parcela: 'DAS PARCELAMENTO' }

class ErroHttp extends Error {
  constructor(status, mensagem) {
    super(mensagem)
    this.status = status
  }
}

const ambiente = () => (process.env.SERPRO_AMBIENTE === 'trial' ? 'trial' : 'producao')
const digitos = (v) => String(v || '').replace(/\D/g, '')

function uuid(v, nome = 'id') {
  if (!UUID.test(String(v || ''))) throw new ErroHttp(400, `${nome} inválido`)
  return v
}

async function ok(q) {
  const { data, error } = await q
  if (error) {
    if (/serpro_config|integra_guias|integra_chamadas/.test(error.message || '')) throw new ErroHttp(500, 'Rode supabase-schema-integra-contador.sql no Supabase.')
    throw new ErroHttp(500, error.message)
  }
  return data
}

async function empresa(sb, id) {
  const c = await ok(sb.from('clientes').select('id,nome,cnpj').eq('id', uuid(id, 'cliente_id')).maybeSingle())
  if (!c) throw new ErroHttp(404, 'Empresa não encontrada')
  if (digitos(c.cnpj).length !== 14) throw new ErroHttp(400, `${c.nome} está sem CNPJ no cadastro`)
  return c
}

// ---------------------------------------------------------------- certificado do escritório
async function certificado(sb) {
  return (await ok(sb.from('serpro_config').select('*').eq('id', 1).maybeSingle())) || null
}

let _cliente = null // reaproveita o token do SERPRO enquanto a function estiver "quente"
const esquecerCliente = () => { _cliente = null }

async function clienteSerpro(sb) {
  if (ambiente() === 'trial') {
    // a demonstração só responde aos documentos fictícios dos cenários; o contratante é o do cenário
    return { cli: criarCliente({ ambiente: 'trial', contratante: '00000000000000' }), contratante: '00000000000000' }
  }
  const cfg = await certificado(sb)
  if (!cfg) throw new ErroHttp(400, 'Cadastre o certificado A1 do escritório (Integra Contador → Configuração).')
  const chaveCache = `${cfg.atualizado_em}|${process.env.SERPRO_CONSUMER_KEY || ''}`
  if (!_cliente || _cliente.chave !== chaveCache) {
    const cert = lerPfx(decifrar(cfg.pfx_cifrado), decifrar(cfg.senha_cifrada).toString('utf8'))
    _cliente = {
      chave: chaveCache,
      contratante: cert.cnpj,
      cli: criarCliente({
        consumerKey: process.env.SERPRO_CONSUMER_KEY, consumerSecret: process.env.SERPRO_CONSUMER_SECRET,
        tls: cert.tls, contratante: cert.cnpj,
      }),
    }
  }
  return _cliente
}

// Chama o SERPRO registrando a chamada (o contrato é cobrado por requisição).
async function chamar(sb, clienteId, servico, contribuinte, dados) {
  const { cli } = await clienteSerpro(sb)
  const inicio = Date.now()
  // na demonstração cada cenário só aceita os documentos fictícios dele
  const partes = ambiente() === 'trial' ? (PARTES_TRIAL[servico.idServico] || PARTES_TRIAL[servico.idSistema] || PARTES_TRIAL.padrao) : null
  const registrar = (ok_, status, mensagem) => sb.from('integra_chamadas').insert({
    cliente_id: clienteId, id_sistema: servico.idSistema, id_servico: servico.idServico, status, ok: ok_,
    mensagem: mensagem ? String(mensagem).slice(0, 500) : null, duracao_ms: Date.now() - inicio, ambiente: ambiente(),
  }).then(() => null, () => null)
  try {
    const r = await cli.chamar(servico.operacao, { contribuinte, ...servico, dados, partes })
    await registrar(true, r.status, null)
    return r.dados
  } catch (e) {
    await registrar(false, e.status || null, e.message)
    throw e
  }
}

async function link(sb, caminho, segundos = 600) {
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(caminho, segundos)
  if (error) throw new ErroHttp(500, error.message)
  return data.signedUrl
}

// Guarda o PDF e a linha em integra_guias. Devolve { guia, url, pdf }.
async function guardarGuia(sb, { cliente, tipo, sistema, referencia, parametros, resultado, criadoPor }) {
  const id = crypto.randomUUID()
  const caminho = `integra/${id}.pdf`
  const { error } = await sb.storage.from(BUCKET).upload(caminho, resultado.pdf, { contentType: 'application/pdf', upsert: false })
  if (error) throw new ErroHttp(500, `Falha ao guardar o PDF: ${error.message}`)
  const [guia] = await ok(sb.from('integra_guias').insert({
    id, cliente_id: cliente.id, tipo, sistema, referencia, parametros,
    numero_documento: resultado.numero_documento || null,
    principal: resultado.principal ?? null, multa: resultado.multa ?? null, juros: resultado.juros ?? null,
    total: resultado.total ?? (resultado.valor ?? null),
    vencimento: resultado.vencimento || null, validade: resultado.validade || null,
    arquivo_path: caminho, ambiente: ambiente(), criado_por: criadoPor || null,
  }).select('*'))
  return { guia, url: await link(sb, caminho), pdf: resultado.pdf }
}

// ---------------------------------------------------------------- emissões
// form: ver servicos.dadosDarf
async function emitirDarf(sb, { cliente_id, form, criadoPor }) {
  const cliente = await empresa(sb, cliente_id)
  const dados = s.dadosDarf(form)
  const r = s.resultadoDarf(await chamar(sb, cliente.id, s.SERVICOS.darf, cliente.cnpj, dados))
  const g = await guardarGuia(sb, {
    cliente, tipo: 'darf', sistema: 'SICALC', referencia: `${dados.codigoReceita}-${dados.codigoReceitaExtensao} ${dados.dataPA}`,
    parametros: dados, resultado: r, criadoPor,
  })
  return { ...g, cliente }
}

async function emitirDas(sb, { cliente_id, periodo, data_consolidacao, criadoPor }) {
  const cliente = await empresa(sb, cliente_id)
  const dados = s.dadosDas({ periodo, data_consolidacao })
  const r = s.resultadoDas(await chamar(sb, cliente.id, s.SERVICOS.das, cliente.cnpj, dados))
  const c = s.competencia(periodo)
  const g = await guardarGuia(sb, { cliente, tipo: 'das', sistema: 'PGDASD', referencia: `${c.mes}/${c.ano}`, parametros: dados, resultado: r, criadoPor })
  return { ...g, cliente }
}

async function emitirParcela(sb, { cliente_id, sistema, parcela, valor, criadoPor }) {
  const cliente = await empresa(sb, cliente_id)
  const servico = s.servicoParcelamento(sistema, 'emitir')
  const dados = s.dadosParcela(parcela)
  const r = s.resultadoDasParcela(await chamar(sb, cliente.id, servico, cliente.cnpj, dados))
  const v = Number(valor) > 0 ? Number(valor) : null // a emissão não devolve valor: vem da lista de parcelas
  const g = await guardarGuia(sb, {
    cliente, tipo: 'parcela', sistema, referencia: s.parcelaBr(dados.parcelaParaEmitir), parametros: dados,
    resultado: { ...r, valor: v }, criadoPor,
  })
  return { ...g, cliente }
}

const nomeArquivo = (g, cliente) =>
  `${NOME_TIPO[g.tipo]} ${(g.sistema && g.tipo === 'parcela') ? g.sistema + ' ' : ''}${cliente.nome.slice(0, 40)} ${String(g.referencia || '').replace(/\//g, '-')}.pdf`
    .replace(/[\\:*?"<>|]+/g, '-')

// Cria o documento do cliente (status confirmado, valor e vencimento preenchidos): a guia segue o
// fluxo normal de Documentos/Entregas. Devolve o id do documento; enviarParaDocumentosDetalhado também diz o que foi ligado
// (parcela: parcelamento, obrigação, tarefa e avisos).
const enviarParaDocumentos = async (sb, id) => (await enviarParaDocumentosDetalhado(sb, id)).documentoId

async function enviarParaDocumentosDetalhado(sb, id) {
  const g = await ok(sb.from('integra_guias').select('*, clientes(id,nome,cnpj)').eq('id', uuid(id)).maybeSingle())
  if (!g) throw new ErroHttp(404, 'Guia não encontrada')
  if (g.documento_id) return { documentoId: g.documento_id }
  if (g.ambiente !== 'producao') throw new ErroHttp(400, 'Guia da demonstração (dados simulados) não vai para Documentos.')
  const baixado = await sb.storage.from(BUCKET).download(g.arquivo_path)
  if (baixado.error) throw new ErroHttp(500, baixado.error.message)
  const agora = new Date().toISOString()
  // parcela do Simples/MEI: cadastra o parcelamento, cria a tarefa e liga à obrigação (lib/serpro/parcelaGestor.js)
  const ligacao = g.tipo === 'parcela' ? await ligarParcelaAoGestor(sb, g, g.clientes) : null
  const [doc] = await ok(sb.from('documentos').insert({
    cliente_id: g.cliente_id, nome_arquivo: nomeArquivo(g, g.clientes), storage_path: g.arquivo_path,
    tipo_mime: 'application/pdf', tamanho_bytes: (await baixado.data.arrayBuffer()).byteLength,
    tipo_documento_sugerido: g.tipo === 'parcela' ? `PARCELAMENTO ${g.sistema}` : NOME_TIPO[g.tipo],
    status: 'confirmado', confirmado_em: agora,
    valor_guia: g.total, vencimento_guia: g.validade || g.vencimento, valor_guia_extraido_em: agora,
    ...(ligacao ? ligacao.campos : {}),
  }).select('id'))
  await ok(sb.from('integra_guias').update({ documento_id: doc.id }).eq('id', g.id))
  if (!ligacao) return { documentoId: doc.id }
  const { campos, ...resto } = ligacao
  return { documentoId: doc.id, ...resto }
}

module.exports = {
  BUCKET, ErroHttp, ambiente, uuid, ok, empresa, certificado, clienteSerpro, esquecerCliente, chamar, link,
  guardarGuia, emitirDarf, emitirDas, emitirParcela, enviarParaDocumentos, enviarParaDocumentosDetalhado, nomeArquivo,
}
