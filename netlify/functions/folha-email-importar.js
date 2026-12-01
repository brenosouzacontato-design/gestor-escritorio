// netlify/functions/folha-email-importar.js
//
// Recebe as guias e os recibos da Folha que o OneFlow manda por e-mail
// (lidos no Gmail por uma tarefa agendada do Claude) e leva para o Gestor:
// sobe o PDF no bucket "documentos", grava o documento já confirmado e
// vinculado à obrigação da competência e dá baixa (status 'concluido').
//
// POST {
//   emailId: string,                // id da mensagem no Gmail (rastreio)
//   arquivos: [{ nome, mime, base64 }]
// }
// O CNPJ e a competência saem do próprio nome do arquivo do OneFlow, ex.:
//   folha_de_pagamento_mensal_11-2026_11-2026_49096629000176.pdf
//   recibo_mensal_de_11-2026_11-2026_60544208000101.pdf
// → { resultados: [{ arquivo, status, cliente, obrigacao, motivo }] }
//   status: 'baixado' | 'anexado_sem_baixa' | 'ja_importado' | 'sem_cliente' | 'sem_obrigacao' | 'ignorado'
//
// Idempotente: o mesmo arquivo (mesmo nome, mesmo cliente) não entra duas vezes.
//
// Autenticação: cabeçalho x-folha-token = FOLHA_EMAIL_TOKEN (variável de
// ambiente no Netlify), ou chamada interna / escritório logado.
// Variáveis de ambiente: SUPABASE_URL, SUPABASE_SERVICE_KEY, FOLHA_EMAIL_TOKEN

const crypto = require('crypto')
const { createClient } = require('@supabase/supabase-js')
const { usuarioEscritorio, chamadaInterna } = require('./lib/autenticacao')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)
const BUCKET = 'documentos'

// Tipo do arquivo do OneFlow → qual obrigação do Gestor recebe a baixa.
// `baixa: false` = anexa à obrigação mas não conclui (relatório auxiliar).
const REGRAS = [
  { re: /dctf|darf|inss/i,                         obrigacao: /dctf|inss/i,              rotulo: 'DCTFWeb / DARF INSS', baixa: true },
  { re: /fgts|gfd|guia_do_fgts/i,                  obrigacao: /fgts/i,                   rotulo: 'FGTS',                baixa: true },
  { re: /esocial|s-?1299|recibo_de_entrega/i,      obrigacao: /e-?social/i,              rotulo: 'eSocial',             baixa: true },
  { re: /folha_de_pagamento|folha_de_13/i,         obrigacao: /folha|pr[oó]-?labore/i,   rotulo: 'Folha de pagamento',  baixa: true },
  { re: /recibo_mensal|recibo_de_13|recibo/i,      obrigacao: /folha|pr[oó]-?labore/i,   rotulo: 'Recibos da folha',    baixa: false },
  { re: /liquidos_a_pagar/i,                       obrigacao: /folha|pr[oó]-?labore/i,   rotulo: 'Líquidos a pagar',    baixa: false },
]
const IGNORAR = /emprestimos|credito_do_trabalhador|pensao_aliment/i

function lerNome(nome) {
  const cnpj = (nome.match(/(\d{14})(?=\D*$)/) || [])[1] || null
  const comp = nome.match(/(\d{2})[-_](\d{4})/)
  return { cnpj, competencia: comp ? `${comp[1]}/${comp[2]}` : null }
}

const soDigitos = (s) => String(s || '').replace(/\D/g, '')

async function acharCliente(cnpj) {
  const { data, error } = await supabase.from('clientes').select('id, nome, cnpj')
  if (error) throw error
  return (data || []).find((c) => soDigitos(c.cnpj) === cnpj) || null
}

// Todas as obrigações da competência que casam com a regra (ex.: a guia da
// DCTFWeb baixa "DCTFWeb" e "INSS Mensal"). Recálculo nunca entra.
async function acharObrigacoes(clienteId, competencia, padrao) {
  const { data, error } = await supabase.from('obrigacoes')
    .select('id, titulo, tipo, status, competencia')
    .eq('cliente_id', clienteId).eq('competencia', competencia)
  if (error) throw error
  return (data || []).filter((o) => {
    const t = `${o.titulo || ''} ${o.tipo || ''}`
    return padrao.test(t) && !/rec[aá]lculo/i.test(t)
  })
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Use POST.' })

  const token = event.headers['x-folha-token'] || event.headers['X-Folha-Token']
  const tokenOk = process.env.FOLHA_EMAIL_TOKEN && token &&
    token.length === process.env.FOLHA_EMAIL_TOKEN.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(process.env.FOLHA_EMAIL_TOKEN))
  if (!tokenOk && !chamadaInterna(event) && !(await usuarioEscritorio(event))) {
    return resposta(401, { error: 'Acesso não autorizado.' })
  }

  let body
  try { body = JSON.parse(event.body) } catch { return resposta(400, { error: 'JSON inválido.' }) }
  const arquivos = Array.isArray(body.arquivos) ? body.arquivos : []
  if (!arquivos.length) return resposta(400, { error: 'Nenhum arquivo enviado.' })

  const resultados = []
  for (const arq of arquivos) {
    const nome = String(arq.nome || '')
    const r = { arquivo: nome }
    try {
      if (IGNORAR.test(nome)) { resultados.push({ ...r, status: 'ignorado', motivo: 'relatório auxiliar' }); continue }
      const regra = REGRAS.find((x) => x.re.test(nome))
      if (!regra) { resultados.push({ ...r, status: 'ignorado', motivo: 'tipo de arquivo não reconhecido' }); continue }

      const { cnpj, competencia } = lerNome(nome)
      const cliente = cnpj ? await acharCliente(cnpj) : null
      if (!cliente) { resultados.push({ ...r, status: 'sem_cliente', motivo: `CNPJ ${cnpj || '?'} não cadastrado no Gestor` }); continue }
      r.cliente = cliente.nome

      const { data: jaTem } = await supabase.from('documentos').select('id')
        .eq('cliente_id', cliente.id).eq('nome_arquivo', nome).limit(1)
      if (jaTem && jaTem.length) { resultados.push({ ...r, status: 'ja_importado' }); continue }

      const obrigs = competencia ? await acharObrigacoes(cliente.id, competencia, regra.obrigacao) : []
      const obrig = obrigs[0] || null
      r.obrigacao = obrigs.length ? `${obrigs.map((o) => o.titulo || o.tipo).join(' + ')} ${competencia}` : null

      const buf = Buffer.from(String(arq.base64 || ''), 'base64')
      if (!buf.length) { resultados.push({ ...r, status: 'ignorado', motivo: 'arquivo vazio' }); continue }
      const path = `${crypto.randomUUID()}.${nome.split('.').pop() || 'pdf'}`
      const up = await supabase.storage.from(BUCKET).upload(path, buf, { contentType: arq.mime || 'application/pdf' })
      if (up.error) throw up.error

      const agora = new Date().toISOString()
      const { error: errDoc } = await supabase.from('documentos').insert({
        cliente_id: cliente.id,
        nome_arquivo: nome,
        storage_path: path,
        tipo_mime: arq.mime || 'application/pdf',
        tamanho_bytes: buf.length,
        tipo_documento_sugerido: regra.rotulo,
        obrigacao_id: obrig ? obrig.id : null,
        status: obrig ? 'confirmado' : 'sem_match',
        confirmado_em: obrig ? agora : null,
        observacao_ia: `Importado do e-mail do OneFlow (Gmail ${body.emailId || ''})`.trim(),
      })
      if (errDoc) {
        await supabase.storage.from(BUCKET).remove([path]).catch(() => {})
        throw errDoc
      }

      if (!obrig) {
        resultados.push({ ...r, status: 'sem_obrigacao', motivo: `sem obrigação "${regra.rotulo}" em ${competencia} — ficou em Documentos › A revisar` })
        continue
      }
      const abertas = obrigs.filter((o) => o.status !== 'concluido').map((o) => o.id)
      if (regra.baixa && abertas.length) {
        const { error: errBaixa } = await supabase.from('obrigacoes')
          .update({ status: 'concluido', updated_at: agora }).in('id', abertas)
        if (errBaixa) throw errBaixa
        resultados.push({ ...r, status: 'baixado' })
      } else {
        resultados.push({ ...r, status: 'anexado_sem_baixa' })
      }
    } catch (e) {
      resultados.push({ ...r, status: 'erro', motivo: e.message || String(e) })
    }
  }
  return resposta(200, { resultados })
}

function resposta(statusCode, corpo) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) }
}
