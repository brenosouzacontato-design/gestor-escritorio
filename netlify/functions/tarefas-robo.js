// netlify/functions/tarefas-robo.js
//
// Fila de tarefas do robô do OneFlow (deploy/robo-parcelamentos/oneflow.py), que faz na tela
// web do OneFlow o que a API dele não oferece. Tabela: supabase-schema-tarefas-robo.sql.
// Só o escritório logado (lib/autenticacao.js). Ver docs/robo-oneflow.md.
//
//   POST { acao: 'listar', competencia, tipo? }                → { tarefas: [...] }  (a mais recente de cada empresa)
//   POST { acao: 'criar', tipo, competencia, cliente_ids: [],
//          executor?: 'roteiro'|'claude', instrucao?, obrigacao_id?, dar_baixa? }
//                                                              → { criadas: n, ja_na_fila: n, tarefas: [...] }
//   (executor 'claude' = Claude no PC do escritório, deploy/claude-worker/; supabase-schema-tarefas-claude.sql)
//   POST { acao: 'cancelar', id }                              → { ok }   (só enquanto 'na_fila')
//   POST { acao: 'tentar_de_novo', id }                        → { tarefa }  (tarefa com erro volta para a fila)
//   POST { acao: 'concluir_manual', id }                       → { tarefa }  (erro → ok: o trabalho já foi feito,
//                                                                 só a entrega falhou; dá baixa na obrigação se pedida)
//   POST { acao: 'arquivo', id, n? }                           → { url, nome }  (link assinado, 10 min; n = qual dos arquivos)
//   POST { acao: 'aprovar', id }                               → { tarefa }  (aguardando_aprovacao → volta para o Claude concluir)
//
// Tarefas do Claude em texto livre (tela "Tarefas do Claude"; supabase-schema-tarefas-claude-livre.sql):
//   POST { acao: 'criar', tipo: 'livre', executor: 'claude', cliente_ids, instrucao, titulo?,
//          competencia?, agendada_para?, obrigacao_id?, dar_baixa? }
//   POST { acao: 'listar_claude', filtro?: 'abertas'|'todas', cliente_id?, parcelamentos? }  → { tarefas: [...] }  (com clientes(nome))
//        parcelamentos: true = só as tarefas de "cadastrar parcelamento no OneFlow" (marca [parcelamento:…] na instrução)
//   POST { acao: 'cancelar', id }  também recusa uma tarefa 'aguardando_aprovacao'
//   POST { acao: 'agenda_listar' }                              → { agendas: [...] }
//   POST { acao: 'agenda_salvar', id?, titulo, instrucao, cliente_ids, dia_mes, hora, competencia_ref, ativo? }
//                                                              → { agenda }
//   POST { acao: 'agenda_excluir', id }                         → { ok }

const { createClient } = require('@supabase/supabase-js')
const { exigirEscritorio, usuarioEscritorio } = require('./lib/autenticacao')
const { proximaExecucao } = require('./lib/tarefasClaude')

const BUCKET = 'documentos'
const TIPOS = ['relatorio_folha', 'livre']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COMPETENCIA = /^(0[1-9]|1[0-2])\/\d{4}$/
const ATIVAS = ['na_fila', 'processando', 'aguardando_pessoa', 'aguardando_aprovacao']
const EXECUTORES = ['roteiro', 'claude']
// tipos que gravam no OneFlow: o Claude para antes do clique final e espera aprovação
// ('livre': o Claude só para se a tarefa for gravar; consulta termina sozinha)
const EXIGE_APROVACAO = new Set(['livre'])
const MAX_INSTRUCAO = 4000
const FILTROS_CLAUDE = {
  abertas: ['na_fila', 'processando', 'aguardando_pessoa', 'aguardando_aprovacao', 'erro'],
}
const REF_COMPETENCIA = ['anterior', 'atual', 'nenhuma']

class ErroHttp extends Error {
  constructor(status, mensagem) {
    super(mensagem)
    this.status = status
  }
}

const json = (statusCode, corpo) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })

function uuid(v, nome = 'id') {
  if (!UUID.test(String(v || ''))) throw new ErroHttp(400, `${nome} inválido`)
  return v
}

function competencia(v) {
  if (!COMPETENCIA.test(String(v || ''))) throw new ErroHttp(400, 'Competência inválida (use MM/AAAA)')
  return v
}

function tipo(v) {
  const t = v || 'relatorio_folha'
  if (!TIPOS.includes(t)) throw new ErroHttp(400, `Tipo de tarefa desconhecido: ${t}`)
  return t
}

function instrucaoValida(v, obrigatoria) {
  const t = String(v || '').trim()
  if (t.length > MAX_INSTRUCAO) throw new ErroHttp(400, `Instrução longa demais (máx. ${MAX_INSTRUCAO} caracteres)`)
  if (obrigatoria && t.length < 10) throw new ErroHttp(400, 'Descreva a tarefa (pelo menos uma frase).')
  return t
}

const tituloDe = (titulo, instrucao) =>
  (String(titulo || '').trim() || String(instrucao).split(/\r?\n/)[0]).slice(0, 120)

function quando(v) {
  if (v == null || v === '') return null
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) throw new ErroHttp(400, 'Data/hora do agendamento inválida')
  if (d.getTime() > Date.now() + 366 * 864e5) throw new ErroHttp(400, 'Agendamento para mais de um ano à frente')
  // no passado (ou agora) = assim que possível
  return d.getTime() <= Date.now() ? null : d.toISOString()
}

function idsEmpresas(v) {
  const ids = [...new Set((Array.isArray(v) ? v : []).map((id) => uuid(id, 'cliente_id')))]
  if (!ids.length) throw new ErroHttp(400, 'Escolha ao menos uma empresa')
  if (ids.length > 300) throw new ErroHttp(400, 'Muitas empresas de uma vez (máx. 300)')
  return ids
}

function executor(v) {
  const e = v || 'roteiro'
  if (!EXECUTORES.includes(e)) throw new ErroHttp(400, `Executor desconhecido: ${e}`)
  return e
}

async function ok(q) {
  const { data, error } = await q
  if (error) {
    if (/agendada_para|titulo|agenda_id|tarefas_claude_agenda|livre/.test(error.message || '')) throw new ErroHttp(500, 'Rode supabase-schema-tarefas-claude-livre.sql no Supabase.')
    if (/executor|instrucao|obrigacao_id|arquivos|aguardando_aprovacao/.test(error.message || '')) throw new ErroHttp(500, 'Rode supabase-schema-tarefas-claude.sql no Supabase.')
    if (/tarefas_robo/.test(error.message || '')) throw new ErroHttp(500, 'Rode supabase-schema-tarefas-robo.sql no Supabase.')
    throw new ErroHttp(500, error.message)
  }
  return data
}

async function tarefa(sb, id) {
  const t = await ok(sb.from('tarefas_robo').select('*').eq('id', uuid(id)).maybeSingle())
  if (!t) throw new ErroHttp(404, 'Tarefa não encontrada')
  return t
}

async function executar(p, event, sb) {
  switch (p.acao) {
    case 'listar': {
      const linhas = await ok(sb.from('tarefas_robo').select('*')
        .eq('competencia', competencia(p.competencia)).eq('tipo', tipo(p.tipo))
        .order('criado_em', { ascending: false }).limit(1000))
      const porCliente = {}
      for (const l of linhas) if (!porCliente[l.cliente_id]) porCliente[l.cliente_id] = l
      return { tarefas: Object.values(porCliente) }
    }

    case 'criar': {
      const t = tipo(p.tipo)
      const exec = executor(p.executor)
      const livre = t === 'livre'
      if (livre && exec !== 'claude') throw new ErroHttp(400, 'Tarefa em texto livre é só para o Claude')
      const comp = livre && !p.competencia ? null : competencia(p.competencia)
      const extras = {}
      if (exec === 'claude') {
        extras.executor = exec
        extras.exige_aprovacao = EXIGE_APROVACAO.has(t)
        const instrucao = instrucaoValida(p.instrucao, livre)
        if (instrucao) extras.instrucao = instrucao
        if (livre) {
          extras.titulo = tituloDe(p.titulo, instrucao)
          extras.agendada_para = quando(p.agendada_para)
        }
        if (p.obrigacao_id) {
          extras.obrigacao_id = uuid(p.obrigacao_id, 'obrigacao_id')
          extras.dar_baixa = !!p.dar_baixa
        }
      }
      const ids = idsEmpresas(p.cliente_ids)
      if (p.obrigacao_id && ids.length > 1) throw new ErroHttp(400, 'Obrigação ligada só vale para uma empresa por vez')
      // a livre pode repetir (tarefas diferentes para a mesma empresa); as outras, uma ativa por empresa/mês
      let jaNaFila = new Set()
      if (!livre) {
        const ativas = await ok(sb.from('tarefas_robo').select('cliente_id')
          .eq('tipo', t).eq('competencia', comp).in('status', ATIVAS).in('cliente_id', ids))
        jaNaFila = new Set(ativas.map((a) => a.cliente_id))
      }
      const novos = ids.filter((id) => !jaNaFila.has(id))
      let tarefas = []
      if (novos.length) {
        const usuario = await usuarioEscritorio(event)
        const criadoPor = (usuario && usuario.email) || null
        tarefas = await ok(sb.from('tarefas_robo')
          .insert(novos.map((cliente_id) => ({ tipo: t, competencia: comp, cliente_id, criado_por: criadoPor, ...extras })))
          .select('*'))
      }
      return { criadas: tarefas.length, ja_na_fila: jaNaFila.size, tarefas }
    }

    case 'listar_claude': {
      let q = sb.from('tarefas_robo').select('*,clientes(id,nome,cnpj),obrigacoes(id,titulo,competencia,status)')
        .eq('executor', 'claude').order('criado_em', { ascending: false }).limit(p.parcelamentos ? 2000 : 300)
      if (p.parcelamentos) q = q.ilike('instrucao', '%[parcelamento:%')
      if (p.filtro !== 'todas') q = q.in('status', FILTROS_CLAUDE.abertas)
      if (p.cliente_id) q = q.eq('cliente_id', uuid(p.cliente_id, 'cliente_id'))
      return { tarefas: await ok(q) }
    }

    case 'cancelar': {
      const t = await tarefa(sb, p.id)
      if (t.status === 'cancelada') return { ok: true }
      // aguardando_aprovacao: cancelar = recusar (o Claude não grava nada)
      const podeCancelar = t.status === 'na_fila' || (t.status === 'aguardando_aprovacao' && t.executor === 'claude')
      if (!podeCancelar) throw new ErroHttp(409, 'O robô já pegou essa tarefa; não dá mais para cancelar.')
      const usuario = t.status === 'aguardando_aprovacao' ? await usuarioEscritorio(event) : null
      // o filtro de status no update evita corrida com o robô pegando a tarefa agora
      const r = await ok(sb.from('tarefas_robo').update({
        status: 'cancelada', atualizado_em: new Date().toISOString(),
        ...(t.status === 'aguardando_aprovacao'
          ? { robo_mensagem: `Recusada${usuario && usuario.email ? ` por ${usuario.email}` : ''}; nada foi gravado.` } : {}),
      }).eq('id', t.id).eq('status', t.status).select('id'))
      if (!r.length) throw new ErroHttp(409, 'O robô acabou de pegar essa tarefa.')
      return { ok: true }
    }

    case 'tentar_de_novo': {
      const t = await tarefa(sb, p.id)
      if (t.status !== 'erro') throw new ErroHttp(409, 'Só tarefa com erro volta para a fila.')
      const [nova] = await ok(sb.from('tarefas_robo')
        // aprovação vale para o que foi conferido: depois de um erro, o Claude prepara de novo e pede outra
        .update({ status: 'na_fila', robo_mensagem: null, atualizado_em: new Date().toISOString(),
          ...(t.aprovado_em ? { aprovado_em: null, aprovado_por: null, sessao_claude: null } : {}) })
        .eq('id', t.id).eq('status', 'erro').select('*'))
      if (!nova) throw new ErroHttp(409, 'A tarefa mudou enquanto isso; atualize a tela.')
      return { tarefa: nova }
    }

    // O Claude fez o trabalho no OneFlow mas a tarefa terminou em erro (ex.: só
    // faltou o arquivo). "Tentar de novo" refaria a gravação; isto só fecha a tarefa.
    case 'concluir_manual': {
      const t = await tarefa(sb, p.id)
      if (t.status !== 'erro') throw new ErroHttp(409, 'Só tarefa com erro pode ser marcada como feita.')
      const usuario = await usuarioEscritorio(event)
      const ts = new Date().toISOString()
      let baixa = false
      if (t.dar_baixa && t.obrigacao_id) {
        const r = await ok(sb.from('obrigacoes').update({ status: 'concluido', updated_at: ts })
          .eq('id', t.obrigacao_id).neq('status', 'concluido').select('id'))
        baixa = r.length > 0
      }
      const quem = usuario && usuario.email ? ` por ${usuario.email}` : ''
      const [nova] = await ok(sb.from('tarefas_robo')
        .update({ status: 'ok', robo_mensagem: `Marcada como feita${quem}${baixa ? ' · obrigação concluída' : ''}. Antes: ${t.robo_mensagem || 'erro'}`.slice(0, 500),
          atualizado_em: ts })
        .eq('id', t.id).eq('status', 'erro').select('*'))
      if (!nova) throw new ErroHttp(409, 'A tarefa mudou enquanto isso; atualize a tela.')
      return { tarefa: nova }
    }

    case 'arquivo': {
      const t = await tarefa(sb, p.id)
      const lista = Array.isArray(t.arquivos) && t.arquivos.length ? t.arquivos
        : t.arquivo_path ? [{ path: t.arquivo_path, nome: t.arquivo_nome }] : []
      const n = Number.isInteger(p.n) ? p.n : 0
      const arq = lista[n]
      if (!arq) throw new ErroHttp(404, 'Essa tarefa ainda não tem arquivo.')
      const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(arq.path, 600)
      if (error) throw new ErroHttp(500, error.message)
      return { url: data.signedUrl, nome: arq.nome }
    }

    case 'aprovar': {
      const t = await tarefa(sb, p.id)
      if (t.status !== 'aguardando_aprovacao') throw new ErroHttp(409, 'Essa tarefa não está esperando aprovação.')
      const usuario = await usuarioEscritorio(event)
      const agora = new Date().toISOString()
      const [nova] = await ok(sb.from('tarefas_robo')
        .update({ status: 'na_fila', aprovado_em: agora, aprovado_por: (usuario && usuario.email) || null,
          robo_mensagem: 'Aprovada; o Claude vai concluir.', atualizado_em: agora })
        .eq('id', t.id).eq('status', 'aguardando_aprovacao').select('*'))
      if (!nova) throw new ErroHttp(409, 'A tarefa mudou enquanto isso; atualize a tela.')
      return { tarefa: nova }
    }

    case 'agenda_listar': {
      return { agendas: await ok(sb.from('tarefas_claude_agenda').select('*').order('criado_em', { ascending: false })) }
    }

    case 'agenda_salvar': {
      const instrucao = instrucaoValida(p.instrucao, true)
      const dia = Number(p.dia_mes)
      const hora = String(p.hora || '08:00').slice(0, 5)
      const proxima = proximaExecucao(dia, hora)
      if (!proxima) throw new ErroHttp(400, 'Dia (1 a 28) ou hora inválidos')
      const ref = REF_COMPETENCIA.includes(p.competencia_ref) ? p.competencia_ref : 'anterior'
      const ativo = p.ativo !== false
      const dados = {
        titulo: tituloDe(p.titulo, instrucao), instrucao, cliente_ids: idsEmpresas(p.cliente_ids),
        dia_mes: dia, hora, competencia_ref: ref, ativo, proxima_em: proxima, atualizado_em: new Date().toISOString(),
      }
      if (p.id) {
        const [agenda] = await ok(sb.from('tarefas_claude_agenda').update(dados).eq('id', uuid(p.id)).select('*'))
        if (!agenda) throw new ErroHttp(404, 'Agendamento não encontrado')
        return { agenda }
      }
      const usuario = await usuarioEscritorio(event)
      const [agenda] = await ok(sb.from('tarefas_claude_agenda')
        .insert({ ...dados, criado_por: (usuario && usuario.email) || null }).select('*'))
      return { agenda }
    }

    case 'agenda_excluir': {
      await ok(sb.from('tarefas_claude_agenda').delete().eq('id', uuid(p.id)))
      return { ok: true }
    }

    default:
      throw new ErroHttp(400, 'Ação desconhecida')
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { erro: 'Use POST' })
  const negado = await exigirEscritorio(event, 'tarefas-robo', { sempre: true })
  if (negado) return negado
  let p
  try { p = JSON.parse(event.body || '{}') } catch { return json(400, { erro: 'Corpo inválido' }) }
  try {
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    return json(200, await executar(p, event, sb))
  } catch (e) {
    const status = e instanceof ErroHttp ? e.status : 500
    if (status === 500) console.error('[tarefas-robo]', e)
    return json(status, { erro: e.message })
  }
}
