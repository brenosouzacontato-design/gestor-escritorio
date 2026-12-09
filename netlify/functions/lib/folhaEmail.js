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
//   pgdas_-_guia_de_recolhimento_11-2026_49096629000176.pdf (e-mail do Simples)
//   DAS do MEI (obrigação "DAS MEI - Guia" do OneFlow): nome ainda não visto num
//   e-mail real; a regra aceita "pgmei", "das_mei", "mei" como palavra solta.
// Cada arquivo vira um documento confirmado e vinculado à obrigação da
// competência; os que são guia dão baixa (status 'concluido').
// Painel do cliente: só a guia aparece sozinha (painel_exibicao 'guia'); os
// demais (declaração, recibos, folha...) entram 'oculto' e o escritório
// decide se vão para o painel (supabase-schema-painel-exibicao.sql).
// Idempotente: o mesmo arquivo (mesmo nome, mesmo cliente) não entra duas vezes.

const crypto = require('crypto')

const BUCKET = 'documentos'

// Tipo do arquivo do OneFlow → qual obrigação do Gestor recebe a baixa.
// `baixa: false` = anexa à obrigação mas não conclui (relatório auxiliar).
// `excluir` = obrigações que casam com `obrigacao` mas não são a certa.
// `declaracao` = PDF que alimenta o painel (faturamento, RBT12, DAS): 1 é o
// preferido, 2 só se o e-mail não trouxe o 1.
const PGDAS = /pgdas|\bdas\b/i
const NAO_PGDAS = /parcel|mei/i
// "mei" como palavra no nome do arquivo (o _ do OneFlow conta como separador).
const MEI_ARQUIVO = /(^|[^a-z])(pg|das[_ -]*)?mei([^a-z]|$)/i
const MEI_OBRIGACAO = /pgmei|\bmei\b|simei/i
const REGRAS = [
  // DAS do MEI: antes do Simples ("das_mei_..._simples_nacional" cairia na guia do PGDAS)
  { re: MEI_ARQUIVO,                               obrigacao: MEI_OBRIGACAO, excluir: /parcel/i, rotulo: 'Guia do DAS MEI', baixa: true },
  // e-mail "Guia do Simples Nacional": antes das outras (o recibo do PGDAS não é recibo da folha)
  { re: /pgdas.*guia|guia.*simples/i,              obrigacao: PGDAS, excluir: NAO_PGDAS, rotulo: 'Guia do DAS (Simples Nacional)', baixa: true },
  { re: /pgdas.*recibo/i,                          obrigacao: PGDAS, excluir: NAO_PGDAS, rotulo: 'Recibo do PGDAS-D',              baixa: false },
  { re: /pgdas.*declara/i,                         obrigacao: PGDAS, excluir: NAO_PGDAS, rotulo: 'Declaração do PGDAS-D',          baixa: false, declaracao: 1 },
  { re: /pgdas.*extrato/i,                         obrigacao: PGDAS, excluir: NAO_PGDAS, rotulo: 'Extrato do PGDAS-D',             baixa: false, declaracao: 2 },
  { re: /detalhamento.*simples/i,                  obrigacao: PGDAS, excluir: NAO_PGDAS, rotulo: 'Detalhamento do cálculo do Simples', baixa: false },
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

// Guia a pagar (vai sozinha para o painel do cliente) × demais documentos.
const ehGuia = (nome) => /guia|darf/i.test(String(nome || '')) || MEI_ARQUIVO.test(String(nome || ''))
const exibicaoNoPainel = (nome) => (ehGuia(nome) ? 'guia' : 'oculto')

// Coluna que ainda não existe no banco (SQL não rodado).
const colunaAusente = (error, coluna) => !!error && (['42703', 'PGRST204'].includes(error.code) || new RegExp(coluna).test(error.message || ''))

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
async function acharObrigacoes(supabase, clienteId, competencia, padrao, excluir = null) {
  const { data, error } = await supabase.from('obrigacoes')
    .select('id, titulo, tipo, status, competencia')
    .eq('cliente_id', clienteId).eq('competencia', competencia)
  if (error) throw error
  return (data || []).filter((o) => {
    const t = `${o.titulo || ''} ${o.tipo || ''}`
    return padrao.test(t) && !/rec[aá]lculo/i.test(t) && !(excluir && excluir.test(t))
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

// Por que o PDF não foi ligado sozinho a uma obrigação (texto do resumo e de A revisar).
function pendenciaDoArquivo({ cliente, cnpj, regra, competencia }) {
  if (!cliente) return cnpj ? `CNPJ ${cnpj} não cadastrado no Gestor` : 'CNPJ não encontrado no nome do arquivo'
  if (!regra) return 'tipo de arquivo não reconhecido'
  if (!competencia) return 'competência não encontrada no nome do arquivo'
  return `sem obrigação "${regra.rotulo}" em ${competencia}`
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
      // Sem regra (tipo novo do OneFlow) ou sem empresa cadastrada o PDF não se
      // perde: entra em Documentos › A revisar para alguém vincular à obrigação.
      const regra = REGRAS.find((x) => x.re.test(nome)) || null

      const { cnpj, competencia } = lerNome(nome)
      const cliente = cnpj ? await acharCliente(supabase, cnpj) : null
      if (cliente) { r.cliente = cliente.nome; r.clienteId = cliente.id }

      if (regra?.declaracao && cliente) r.declaracao = regra.declaracao
      const obrigs = cliente && regra && competencia
        ? await acharObrigacoes(supabase, cliente.id, competencia, regra.obrigacao, regra.excluir) : []
      const obrig = obrigs[0] || null
      r.obrigacao = obrigs.length ? `${obrigs.map((o) => o.titulo || o.tipo).join(' + ')} ${competencia}` : null

      // Já importado: só segue se tinha ficado sem obrigação e agora ela existe
      // (o PDF chegou antes de a obrigação ser criada) — aí liga e dá a baixa.
      const busca = supabase.from('documentos').select('id, status').eq('nome_arquivo', nome)
      const { data: jaTem } = await (cliente ? busca.eq('cliente_id', cliente.id) : busca.is('cliente_id', null)).limit(1)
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
      const exibicao = exibicaoNoPainel(nome)
      const pendencia = pendenciaDoArquivo({ cliente, cnpj, regra, competencia })
      const linha = {
        cliente_id: cliente ? cliente.id : null,
        nome_arquivo: nome,
        storage_path: path,
        tipo_mime: arq.mime || 'application/pdf',
        tamanho_bytes: buf.length,
        tipo_documento_sugerido: regra ? regra.rotulo : 'Arquivo do OneFlow (tipo não reconhecido)',
        obrigacao_id: obrig ? obrig.id : null,
        status: obrig ? 'confirmado' : 'sem_match',
        confirmado_em: obrig ? agora : null,
        observacao_ia: [`Importado do e-mail do OneFlow${emailId ? ` (Gmail ${emailId})` : ''}`,
          obrig ? null : `${pendencia}. Escolha a empresa e a obrigação e confirme.`].filter(Boolean).join('. '),
        painel_exibicao: exibicao,
      }
      const inserir = (l) => supabase.from('documentos').insert(l).select('id').single()
      let { data: novo, error: errDoc } = await inserir(linha)
      let comExibicao = true
      if (colunaAusente(errDoc, 'painel_exibicao')) { // banco sem o SQL do painel: segue como antes
        const { painel_exibicao: _, ...semColuna } = linha
        comExibicao = false
        ;({ data: novo, error: errDoc } = await inserir(semColuna))
      }
      if (errDoc) {
        await supabase.storage.from(BUCKET).remove([path]).catch(() => {})
        throw errDoc
      }
      r.documentoId = novo?.id || null
      r.exibicao = comExibicao ? exibicao : null

      if (!obrig) {
        resultados.push({ ...r, status: cliente ? 'sem_obrigacao' : 'sem_cliente',
          motivo: `${pendencia} — ficou em Documentos › A revisar para vincular a uma obrigação` })
        continue
      }
      resultados.push(await darBaixa(supabase, r, regra, obrigs))
    } catch (e) {
      resultados.push({ ...r, status: 'erro', motivo: e.message || String(e) })
    }
  }
  return resultados
}

// Declarações do Simples importadas agora → as que vão para o painel: uma
// por empresa e competência, a declaração (1) antes do extrato (2).
// resultados: os de importarArquivos → [{ clienteId, documentoIds: [id...] }]
function declaracoesParaPainel(resultados) {
  const grupos = new Map()
  for (const r of resultados || []) {
    if (!r.declaracao || !r.documentoId || !r.clienteId) continue
    const k = `${r.clienteId}|${lerNome(r.arquivo).competencia || ''}`
    if (!grupos.has(k)) grupos.set(k, [])
    grupos.get(k).push(r)
  }
  return [...grupos.values()].map((rs) => ({
    clienteId: rs[0].clienteId,
    documentoIds: rs.sort((a, b) => a.declaracao - b.declaracao).map((r) => r.documentoId),
  }))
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
  let clientes = null // só busca a lista se algum PDF estiver sem empresa
  for (const d of docs || []) {
    const nome = String(d.nome_arquivo || '')
    const r = { arquivo: nome, cliente: d.clientes?.nome || null }
    try {
      const regra = REGRAS.find((x) => x.re.test(nome))
      const { cnpj, competencia } = lerNome(nome)
      let clienteId = d.cliente_id
      // PDF de empresa que não estava cadastrada: se agora está, passa a ser dela.
      if (!clienteId) {
        if (!cnpj) continue
        if (!clientes) {
          const { data, error: errCli } = await supabase.from('clientes').select('id, nome, cnpj')
          if (errCli) throw errCli
          clientes = data || []
        }
        const cliente = clientes.find((c) => soDigitos(c.cnpj) === cnpj)
        if (!cliente) continue
        clienteId = cliente.id
        r.cliente = cliente.nome
      }
      const obrigs = regra && competencia
        ? await acharObrigacoes(supabase, clienteId, competencia, regra.obrigacao, regra.excluir) : []
      if (!obrigs.length) {
        if (clienteId === d.cliente_id) continue
        const { error: errCli } = await supabase.from('documentos').update({ cliente_id: clienteId }).eq('id', d.id)
        if (errCli) throw errCli
        resultados.push({ ...r, status: 'sem_obrigacao',
          motivo: `empresa cadastrada; ${pendenciaDoArquivo({ cliente: true, regra, competencia })} — continua em Documentos › A revisar` })
        continue
      }
      r.obrigacao = `${obrigs.map((o) => o.titulo || o.tipo).join(' + ')} ${competencia}`
      const { error: errLiga } = await supabase.from('documentos')
        .update({ cliente_id: clienteId, obrigacao_id: obrigs[0].id, status: 'confirmado', confirmado_em: new Date().toISOString() })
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
  const empresas = (painel) => [...new Set(linhas.filter((r) => r.painel === painel).map((r) => r.cliente))].sort()
  if (empresas('carregando').length) {
    partes.push(`📊 *Declaração do Simples indo para o painel*\n${empresas('carregando').map((c) => `• ${c}`).join('\n')}`)
  }
  if (empresas('falhou').length) {
    partes.push(`⚠️ *Declaração não foi para o painel* (suba em Fechamento › Declaração do Simples)\n${empresas('falhou').map((c) => `• ${c}`).join('\n')}`)
  }
  return partes.join('\n\n')
}

module.exports = {
  ehGuia,
  exibicaoNoPainel,
  declaracoesParaPainel,
  resumoWhatsapp,
  religarPendentes,
  REGRAS,
  semReenvios,
  IGNORAR,
  lerNome,
  importarArquivos,
}
