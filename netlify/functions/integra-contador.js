// netlify/functions/integra-contador.js
//
// Integra Contador (SERPRO): recálculo de DARF (Sicalc), DAS do Simples (PGDAS-D) e DAS das parcelas
// de parcelamentos do Simples/MEI. Só o escritório logado (lib/autenticacao.js).
// Biblioteca: lib/serpro/. Tabelas: supabase-schema-integra-contador.sql. Ver docs/integra-contador.md.
//
// Variáveis no Netlify: SERPRO_CONSUMER_KEY, SERPRO_CONSUMER_SECRET (Área do Cliente SERPRO),
// NFSE_CERT_KEY (cofre do certificado, a mesma da NFS-e) e, opcional, SERPRO_AMBIENTE=trial
// (demonstração pública, dados simulados).
//
//   POST { acao: 'status' }                                   → { ambiente, chaves, certificado }
//   POST { acao: 'salvar_certificado', pfx_base64, senha }    → { certificado }  (e-CNPJ do escritório)
//   POST { acao: 'darf', cliente_id, form }                   → { guia, url }  form: ver lib/serpro/servicos.dadosDarf
//   POST { acao: 'das', cliente_id, periodo, data_consolidacao? } → { guia, url }
//   POST { acao: 'parcelamentos' }                            → { parcelamentos: [{ sistema, nome }] }
//   POST { acao: 'parcelas', cliente_id, sistema }            → { parcelas: [{ parcela: 'MM/AAAA', valor }] }
//   POST { acao: 'parcela', cliente_id, sistema, parcela }    → { guia, url }
//   POST { acao: 'historico', cliente_id? }                   → { guias, consumo_mes }
//   POST { acao: 'arquivo', id }                              → { url }   (link assinado, 10 min)
//   POST { acao: 'enviar_documentos', id }                    → { documento_id, parcelamento_id?, obrigacao_id?, tarefa_criada?, avisos? }
//        (vai para Documentos do cliente; parcela: cadastra o parcelamento e liga à obrigação, lib/serpro/parcelaGestor.js)
//   POST { acao: 'recalcular_das', cliente_id, competencia, data_consolidacao, obrigacao_id?, enviar_whatsapp, whatsapp? }
//        → { guia, url, recalculo, whatsapp }  (recálculo a partir da obrigação PGDAS; ver lib/serpro/recalculo.js)
//   POST { acao: 'recalculos', de?, ate? }                    → { empresas, recalculos }  (relatório para cobrar)
//   POST { acao: 'debitos_*' | 'debito_recalcular', ... }  débitos da empresa (situação fiscal pelo SITFIS, recálculo
//        de cada débito e envio ao cliente; aba Débitos da empresa — lib/serpro/debitos.js)
//   POST { acao: 'pgdas_*', ... }  declaração do Simples: simular, transmitir, PDFs e DAS (lib/serpro/pgdasDeclaracao.js)

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio, usuarioEscritorio } = require('./lib/autenticacao')
const { lerPfx, diasRestantes } = require('./lib/nfse/certificado')
const { cifrar } = require('./lib/nfse/cofre')
const { ErroIntegra } = require('./lib/serpro/integraContador')
const s = require('./lib/serpro/servicos')
const em = require('./lib/serpro/emissao')
const { recalcularDas, relatorioRecalculos } = require('./lib/serpro/recalculo')
const { ACOES: ACOES_PGDAS } = require('./lib/serpro/pgdasDeclaracao')
const { ACOES: ACOES_DEBITOS } = require('./lib/serpro/debitos')

const { ErroHttp, ambiente, uuid, ok, empresa, certificado, chamar, link } = em

const json = (statusCode, corpo) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })

function resumoCert(cfg) {
  if (!cfg) return null
  const ate = cfg.cert_valido_ate ? new Date(cfg.cert_valido_ate) : null
  return {
    cnpj: cfg.cert_cnpj, titular: cfg.cert_titular, valido_ate: cfg.cert_valido_ate,
    dias_restantes: ate ? Math.floor((ate.getTime() - Date.now()) / 86400000) : null,
    atualizado_em: cfg.atualizado_em,
  }
}

const quem = async (event) => { const u = await usuarioEscritorio(event); return (u && u.email) || null }
const semPdf = ({ pdf, cliente, ...r }) => r // a tela abre o PDF pelo link assinado

// ---------------------------------------------------------------- ações
async function executar(p, event, sb) {
  if (Object.hasOwn(ACOES_PGDAS, String(p.acao))) return ACOES_PGDAS[p.acao](sb, p, await quem(event))
  if (Object.hasOwn(ACOES_DEBITOS, String(p.acao))) return ACOES_DEBITOS[p.acao](sb, p, await quem(event))
  switch (p.acao) {
    case 'status': {
      let cert = null
      try { cert = resumoCert(await certificado(sb)) } catch (e) { if (e.status !== 500) throw e; return { ambiente: ambiente(), erro: e.message } }
      return {
        ambiente: ambiente(),
        chaves: !!(process.env.SERPRO_CONSUMER_KEY && process.env.SERPRO_CONSUMER_SECRET),
        cofre: !!process.env.NFSE_CERT_KEY,
        certificado: cert,
      }
    }

    case 'salvar_certificado': {
      const pfx = Buffer.from(String(p.pfx_base64 || ''), 'base64')
      if (pfx.length < 100) throw new ErroHttp(400, 'Envie o arquivo .pfx/.p12 do certificado')
      let cert
      try { cert = lerPfx(pfx, String(p.senha || '')) } catch (e) { throw new ErroHttp(400, e.message) }
      if (cert.cnpj.length !== 14) throw new ErroHttp(400, 'Esse certificado não é um e-CNPJ (o Integra Contador exige o e-CNPJ do contratante).')
      if (diasRestantes(cert) < 0) throw new ErroHttp(400, 'Esse certificado está vencido.')
      const usuario = await usuarioEscritorio(event)
      await ok(sb.from('serpro_config').upsert({
        id: 1, pfx_cifrado: cifrar(pfx), senha_cifrada: cifrar(String(p.senha || '')),
        cert_cnpj: cert.cnpj, cert_titular: cert.titular, cert_valido_ate: cert.validoAte.toISOString(),
        atualizado_por: (usuario && usuario.email) || null, atualizado_em: new Date().toISOString(),
      }))
      em.esquecerCliente()
      return { certificado: resumoCert(await certificado(sb)) }
    }

    case 'darf':
      return semPdf(await em.emitirDarf(sb, { cliente_id: p.cliente_id, form: p.form, criadoPor: await quem(event) }))

    case 'das':
      return semPdf(await em.emitirDas(sb, { cliente_id: p.cliente_id, periodo: p.periodo, data_consolidacao: p.data_consolidacao, criadoPor: await quem(event) }))

    case 'parcelamentos':
      return { parcelamentos: Object.entries(s.PARCELAMENTOS).map(([sistema, x]) => ({ sistema, nome: x.nome })) }

    case 'parcelas': {
      const cliente = await empresa(sb, p.cliente_id)
      const servico = s.servicoParcelamento(p.sistema, 'parcelas')
      const lista = s.resultadoParcelas(await chamar(sb, cliente.id, servico, cliente.cnpj, ''))
      return { parcelas: lista.map((x) => ({ parcela: s.parcelaBr(x.parcela), valor: x.valor })) }
    }

    case 'parcela':
      return semPdf(await em.emitirParcela(sb, { cliente_id: p.cliente_id, sistema: p.sistema, parcela: p.parcela, valor: p.valor, criadoPor: await quem(event) }))

    case 'historico': {
      let q = sb.from('integra_guias').select('*, clientes(nome)').order('criado_em', { ascending: false }).limit(100)
      if (p.cliente_id) q = q.eq('cliente_id', uuid(p.cliente_id, 'cliente_id'))
      const inicioMes = new Date(); inicioMes.setDate(1); inicioMes.setHours(0, 0, 0, 0)
      const [guias, chamadas] = await Promise.all([
        ok(q),
        ok(sb.from('integra_chamadas').select('id', { count: 'exact', head: true }).gte('criado_em', inicioMes.toISOString()).eq('ambiente', 'producao')),
      ])
      return { guias, consumo_mes: chamadas }
    }

    case 'arquivo': {
      const g = await ok(sb.from('integra_guias').select('arquivo_path').eq('id', uuid(p.id)).maybeSingle())
      if (!g) throw new ErroHttp(404, 'Guia não encontrada')
      return { url: await link(sb, g.arquivo_path) }
    }

    case 'enviar_documentos':
      {
        // parcela do Simples/MEI: também cadastra o parcelamento, cria a tarefa e liga à obrigação
        const r = await em.enviarParaDocumentosDetalhado(sb, p.id)
        return { documento_id: r.documentoId, parcelamento_id: r.parcelamentoId || null, obrigacao_id: r.obrigacaoId || null,
          tarefa_criada: !!r.tarefaCriada, avisos: r.avisos || [] }
      }

    case 'recalcular_das': {
      const { guia, url, recalculo, whatsapp } = await recalcularDas(sb, p, await quem(event))
      return { guia, url, recalculo, whatsapp }
    }

    case 'recalculos':
      return relatorioRecalculos(sb, { de: p.de, ate: p.ate })

    default:
      throw new ErroHttp(400, 'Ação desconhecida')
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { erro: 'Use POST' })
  const negado = await exigirEscritorio(event, 'integra-contador', { sempre: true })
  if (negado) return negado
  let p
  try { p = JSON.parse(event.body || '{}') } catch { return json(400, { erro: 'Corpo inválido' }) }
  try {
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    return json(200, await executar(p, event, sb))
  } catch (e) {
    const status = e instanceof ErroHttp ? e.status : (e instanceof ErroIntegra ? (e.status >= 400 && e.status < 500 ? 422 : 502) : 500)
    if (status === 500) console.error('[integra-contador]', e)
    return json(status, { erro: e.message, mensagens: e.mensagens || undefined })
  }
}

// para os testes
exports._executar = executar
