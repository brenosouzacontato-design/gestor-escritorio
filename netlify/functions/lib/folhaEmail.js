// netlify/functions/lib/folhaEmail.js
//
// Núcleo da importação das guias e recibos que o OneFlow manda por e-mail
// (Folha mensal, Folha de 13º, DCTF Web, Guia FGTS...). Usado por:
//   - folha-email-importar.js: recebe os PDFs já baixados (tarefa do Claude);
//   - folha-email-buscar.js: o próprio Gestor lê o Gmail (botão no Fechamento).
//
// O CNPJ e a competência saem do nome do arquivo do OneFlow, ex.:
//   folha_de_pagamento_mensal_11-2026_11-2026_49096629000176.pdf
//   dctf_web_-_guia_de_recolhimento_11-2026_60544208000101.pdf
// Cada arquivo vira um documento confirmado e vinculado à obrigação da
// competência; os que são guia dão baixa (status 'concluido').
// Idempotente: o mesmo arquivo (mesmo nome, mesmo cliente) não entra duas vezes.

const crypto = require('crypto')

const BUCKET = 'documentos'

// Tipo do arquivo do OneFlow → qual obrigação do Gestor recebe a baixa.
// `baixa: false` = anexa à obrigação mas não conclui (relatório auxiliar).
const REGRAS = [
  { re: /dctf|darf|inss/i,                         obrigacao: /dctf|inss/i,              rotulo: 'DCTFWeb / DARF INSS', baixa: true },
  { re: /fgts|gfd|guia_do_fgts/i,                  obrigacao: /fgts/i,                   rotulo: 'FGTS',                baixa: true },
  { re: /esocial|s-?1299|recibo_de_entrega/i,      obrigacao: /e-?social/i,              rotulo: 'eSocial',             baixa: true },
  // 13º antes da folha: vai para a obrigação do 13º ("1º Parcela 13º Salário"), não para a Folha do mês
  { re: /folha_de_13/i,                            obrigacao: /13/,                      rotulo: 'Folha do 13º',        baixa: true },
  { re: /recibo_de_13/i,                           obrigacao: /13/,                      rotulo: 'Recibos do 13º',      baixa: false },
  { re: /folha_de_pagamento/i,                     obrigacao: /folha|pr[oó]-?labore/i,   rotulo: 'Folha de pagamento',  baixa: true },
  { re: /recibo_mensal|recibo/i,                   obrigacao: /folha|pr[oó]-?labore/i,   rotulo: 'Recibos da folha',    baixa: false },
  { re: /liquidos_a_pagar/i,                       obrigacao: /folha|pr[oó]-?labore/i,   rotulo: 'Líquidos a pagar',    baixa: false },
]
const IGNORAR = /emprestimos|credito_do_trabalhador|pensao_aliment/i

const soDigitos = (s) => String(s || '').replace(/\D/g, '')

function lerNome(nome) {
  const cnpj = (String(nome).match(/(\d{14})(?=\D*$)/) || [])[1] || null
  const comp = String(nome).match(/(\d{2})[-_](\d{4})/)
  return { cnpj, competencia: comp ? `${comp[1]}/${comp[2]}` : null }
}

async function acharCliente(supabase, cnpj) {
  const { data, error } = await supabase.from('clientes').select('id, nome, cnpj')
  if (error) throw error
  return (data || []).find((c) => soDigitos(c.cnpj) === cnpj) || null
}

// Todas as obrigações da competência que casam com o padrão (ex.: a guia da
// DCTFWeb baixa "DCTFWeb" e "INSS Mensal"). Recálculo nunca entra.
async function acharObrigacoes(supabase, clienteId, competencia, padrao) {
  const { data, error } = await supabase.from('obrigacoes')
    .select('id, titulo, tipo, status, competencia')
    .eq('cliente_id', clienteId).eq('competencia', competencia)
  if (error) throw error
  return (data || []).filter((o) => {
    const t = `${o.titulo || ''} ${o.tipo || ''}`
    return padrao.test(t) && !/rec[aá]lculo/i.test(t)
  })
}

// Conclui as obrigações abertas quando o arquivo é guia (regra.baixa).
async function darBaixa(supabase, r, regra, obrigs) {
  const abertas = obrigs.filter((o) => o.status !== 'concluido').map((o) => o.id)
  if (!regra.baixa || !abertas.length) return { ...r, status: 'anexado_sem_baixa' }
  const { error } = await supabase.from('obrigacoes')
    .update({ status: 'concluido', updated_at: new Date().toISOString() }).in('id', abertas)
  if (error) throw error
  return { ...r, status: 'baixado' }
}

// arquivos: [{ nome, mime, base64 }] → [{ arquivo, status, cliente, obrigacao, motivo }]
// status: 'baixado' | 'anexado_sem_baixa' | 'ja_importado' | 'sem_cliente' | 'sem_obrigacao' | 'ignorado' | 'erro'
async function importarArquivos(supabase, { emailId, arquivos }) {
  const resultados = []
  for (const arq of arquivos || []) {
    const nome = String(arq.nome || '')
    const r = { arquivo: nome }
    try {
      if (IGNORAR.test(nome)) { resultados.push({ ...r, status: 'ignorado', motivo: 'relatório auxiliar' }); continue }
      const regra = REGRAS.find((x) => x.re.test(nome))
      if (!regra) { resultados.push({ ...r, status: 'ignorado', motivo: 'tipo de arquivo não reconhecido' }); continue }

      const { cnpj, competencia } = lerNome(nome)
      const cliente = cnpj ? await acharCliente(supabase, cnpj) : null
      if (!cliente) { resultados.push({ ...r, status: 'sem_cliente', motivo: `CNPJ ${cnpj || '?'} não cadastrado no Gestor` }); continue }
      r.cliente = cliente.nome

      const obrigs = competencia ? await acharObrigacoes(supabase, cliente.id, competencia, regra.obrigacao) : []
      const obrig = obrigs[0] || null
      r.obrigacao = obrigs.length ? `${obrigs.map((o) => o.titulo || o.tipo).join(' + ')} ${competencia}` : null

      // Já importado: só segue se tinha ficado sem obrigação e agora ela existe
      // (o PDF chegou antes de a obrigação ser criada) — aí liga e dá a baixa.
      const { data: jaTem } = await supabase.from('documentos').select('id, status')
        .eq('cliente_id', cliente.id).eq('nome_arquivo', nome).limit(1)
      if (jaTem && jaTem.length) {
        if (!(jaTem[0].status === 'sem_match' && obrig)) { resultados.push({ ...r, status: 'ja_importado' }); continue }
        const { error: errLiga } = await supabase.from('documentos')
          .update({ obrigacao_id: obrig.id, status: 'confirmado', confirmado_em: new Date().toISOString() })
          .eq('id', jaTem[0].id)
        if (errLiga) throw errLiga
        resultados.push(await darBaixa(supabase, r, regra, obrigs))
        continue
      }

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
        observacao_ia: `Importado do e-mail do OneFlow (Gmail ${emailId || ''})`.trim(),
      })
      if (errDoc) {
        await supabase.storage.from(BUCKET).remove([path]).catch(() => {})
        throw errDoc
      }

      if (!obrig) {
        resultados.push({ ...r, status: 'sem_obrigacao', motivo: `sem obrigação "${regra.rotulo}" em ${competencia} — ficou em Documentos › A revisar` })
        continue
      }
      resultados.push(await darBaixa(supabase, r, regra, obrigs))
    } catch (e) {
      resultados.push({ ...r, status: 'erro', motivo: e.message || String(e) })
    }
  }
  return resultados
}

// ---------- Guia do Simples Nacional ----------
// Os PDFs do PGDAS não trazem o CNPJ no nome de forma confiável e a baixa do
// PGDAS já é feita pela "Declaração do Simples". Aqui só conferimos se o PGDAS
// da competência já está concluído no Gestor.

function ehEmailSimples(assunto) {
  return /simples\s+nacional|pgdas/i.test(String(assunto || ''))
}

// "Guia do Simples Nacional de 10/2026" + nomes dos anexos → { cnpj, competencia }
function lerSimples(assunto, nomes) {
  const m = String(assunto || '').match(/(\d{2})\/(\d{4})/)
  let cnpj = null
  for (const n of nomes || []) {
    const d = (String(n).match(/(\d{14})(?=\D*$)/) || [])[1]
    if (d) { cnpj = d; break }
  }
  return { cnpj, competencia: m ? `${m[1]}/${m[2]}` : null }
}

// → { status: 'simples_ok' | 'atencao', cliente, obrigacao, motivo }
async function conferirSimples(supabase, { assunto, nomes, nomeEmpresa }) {
  const { cnpj, competencia } = lerSimples(assunto, nomes)
  let cliente = cnpj ? await acharCliente(supabase, cnpj) : null
  if (!cliente && nomeEmpresa) {
    const { data } = await supabase.from('clientes').select('id, nome, cnpj')
    const alvo = String(nomeEmpresa).trim().toUpperCase()
    cliente = (data || []).find((c) => String(c.nome || '').trim().toUpperCase() === alvo) || null
  }
  if (!cliente) return { status: 'atencao', motivo: `Guia do Simples ${competencia || ''}: empresa não encontrada no Gestor`.trim() }
  if (!competencia) return { status: 'atencao', cliente: cliente.nome, motivo: 'Guia do Simples: competência não identificada no assunto' }
  const obrigs = await acharObrigacoes(supabase, cliente.id, competencia, /pgdas|\bdas\b|simples/i)
  if (!obrigs.length) return { status: 'atencao', cliente: cliente.nome, motivo: `sem obrigação PGDAS em ${competencia}` }
  const abertas = obrigs.filter((o) => o.status !== 'concluido')
  if (abertas.length) {
    return { status: 'atencao', cliente: cliente.nome, obrigacao: `PGDAS ${competencia}`, motivo: `PGDAS ${competencia} ainda não está concluído — suba a declaração em Fechamento › Declaração do Simples` }
  }
  return { status: 'simples_ok', cliente: cliente.nome, obrigacao: `PGDAS ${competencia}` }
}

// Mensagens que trazem exatamente os mesmos arquivos (reenvio) → fica só a mais recente.
function semReenvios(mensagens) {
  const porChave = new Map()
  for (const m of [...mensagens].sort((a, b) => a.data - b.data)) {
    porChave.set(m.anexos.map((a) => a.nome).sort().join('|'), m)
  }
  return [...porChave.values()].sort((a, b) => a.data - b.data)
}

// PDFs do OneFlow que ficaram "sem obrigação" porque chegaram antes de ela ser
// criada no Gestor: se agora a obrigação existe, liga o documento e dá a baixa.
// Não depende do Gmail (o e-mail já está marcado e não é lido de novo).
// → resultados como os de importarArquivos (só os que mudaram)
async function religarPendentes(supabase) {
  const { data: docs, error } = await supabase.from('documentos')
    .select('id, cliente_id, nome_arquivo, clientes(nome)')
    .eq('status', 'sem_match').ilike('observacao_ia', '%OneFlow%')
  if (error) throw error
  const resultados = []
  for (const d of docs || []) {
    const nome = String(d.nome_arquivo || '')
    const r = { arquivo: nome, cliente: d.clientes?.nome || null }
    try {
      const regra = REGRAS.find((x) => x.re.test(nome))
      const { competencia } = lerNome(nome)
      if (!regra || !competencia) continue
      const obrigs = await acharObrigacoes(supabase, d.cliente_id, competencia, regra.obrigacao)
      if (!obrigs.length) continue
      r.obrigacao = `${obrigs.map((o) => o.titulo || o.tipo).join(' + ')} ${competencia}`
      const { error: errLiga } = await supabase.from('documentos')
        .update({ obrigacao_id: obrigs[0].id, status: 'confirmado', confirmado_em: new Date().toISOString() })
        .eq('id', d.id)
      if (errLiga) throw errLiga
      resultados.push(await darBaixa(supabase, r, regra, obrigs))
    } catch (e) {
      resultados.push({ ...r, status: 'erro', motivo: e.message || String(e) })
    }
  }
  return resultados
}

// Resumo da busca para o WhatsApp (Analista Jr), nos mesmos grupos da tela do
// Fechamento. itens: os de lib/guiasEmail.rodada.
const GRUPOS_RESUMO = [
  ['baixado', '✅ *Baixa dada*'],
  ['anexado_sem_baixa', '📎 *Só anexado*'],
  ['simples_ok', '🧾 *Simples já entregue*'],
  ['ja_importado', '♻️ *Já estava importado*'],
  ['atencao', '⚠️ *Precisa de atenção*'],
]
const ATENCAO = new Set(['sem_cliente', 'sem_obrigacao', 'erro', 'atencao'])
const arquivoCurto = (nome) => String(nome || '')
  .replace(/\.pdf$/i, '').replace(/_\d{2}-\d{4}.*$/, '').replace(/_-_/g, ' ').replace(/_/g, ' ').trim()

function resumoWhatsapp(itens) {
  const lidos = (itens || []).filter((i) => i.threadId !== 'religados').length
  const linhas = (itens || []).flatMap((i) => i.resultados || []).filter((r) => r.status !== 'ignorado')
  if (!linhas.length) return '📭 *Guias do e-mail (OneFlow)*\nNenhum e-mail novo do OneFlow para importar.'
  const partes = [`📥 *Guias do e-mail (OneFlow)*\n${lidos} e-mail${lidos !== 1 ? 's' : ''} lido${lidos !== 1 ? 's' : ''}`]
  for (const [grupo, titulo] of GRUPOS_RESUMO) {
    const doGrupo = linhas.filter((r) => (grupo === 'atencao' ? ATENCAO.has(r.status) : r.status === grupo))
    if (!doGrupo.length) continue
    const porEmpresa = new Map()
    for (const r of doGrupo) {
      const k = r.cliente || '(empresa não identificada)'
      if (!porEmpresa.has(k)) porEmpresa.set(k, [])
      const desc = r.obrigacao || arquivoCurto(r.arquivo)
      porEmpresa.get(k).push(grupo === 'atencao' && r.motivo ? `${desc}: ${r.motivo}` : desc)
    }
    const corpo = [...porEmpresa.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([emp, descs]) => `• ${emp} — ${[...new Set(descs.filter(Boolean))].join('; ')}`).join('\n')
    partes.push(`${titulo} (${doGrupo.length})\n${corpo}`)
  }
  return partes.join('\n\n')
}

module.exports = {
  resumoWhatsapp,
  religarPendentes,
  REGRAS,
  semReenvios,
  IGNORAR,
  lerNome,
  importarArquivos,
  ehEmailSimples,
  lerSimples,
  conferirSimples,
}
