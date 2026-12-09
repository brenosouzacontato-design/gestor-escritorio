// netlify/functions/tarefas-claude-worker.js
//
// Porta do worker do Claude que roda no PC do escritório (deploy/claude-worker/).
// O worker NÃO tem a chave do Supabase: tudo passa por aqui, com o cabeçalho
// x-worker-token = CLAUDE_WORKER_TOKEN (variável do Netlify, 24+ caracteres).
// Só mexe em tarefas_robo com executor = 'claude'. Ver docs/tarefas-claude.md.
//
//   POST { acao: 'pegar' }                     → { tarefa | null }  (a mais antiga na fila, já 'processando';
//                                                 antes cria as tarefas das agendas mensais vencidas e
//                                                 pula as agendadas para depois)
//   POST { acao: 'marcar', id, status?, mensagem?, resumo?, sessao_claude?, custo_usd?, arquivos?, uso? } → { ok }
//                                                 (uso = { segundos, passos } da rodada; soma em parametros.uso)
//                                                 (arquivos só com status 'aguardando_aprovacao': print da conferência)
//   POST { acao: 'upload', id, nome, n? }      → { path, url }  (PUT do arquivo direto no storage)
//   POST { acao: 'concluir', id, resumo?, arquivos: [{path,nome,tamanho}], sessao_claude?, custo_usd?, aviso? }
//                                              (prints png/jpg ficam só na tarefa; aviso = arquivo listado que o PC não achou)
//                                              → { ok, documentos: n, baixa: bool }
//   POST { acao: 'liberar' }                   → { liberadas: n }  (após o login: 'aguardando_pessoa' volta à fila)

const { createClient } = require('@supabase/supabase-js')
const {
  STATUS_DO_WORKER, tokenConfere, caminhoArquivo, validarArquivos, linhasDocumentos,
  proximaExecucao, competenciaDaAgenda, somarUso,
} = require('./lib/tarefasClaude')

const BUCKET = 'documentos'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SELECT = '*,clientes(id,nome,cnpj),obrigacoes(id,titulo,tipo,competencia,status)'
const HORAS_TRAVADA = 2
const MAX_TENTATIVAS = 3

class ErroHttp extends Error {
  constructor(status, mensagem) {
    super(mensagem)
    this.status = status
  }
}

const json = (statusCode, corpo) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
const agora = () => new Date().toISOString()

function cabecalho(event, nome) {
  const h = event.headers || {}
  const k = Object.keys(h).find((x) => x.toLowerCase() === nome)
  return k ? h[k] : undefined
}

function uuid(v) {
  if (!UUID.test(String(v || ''))) throw new ErroHttp(400, 'id inválido')
  return v
}

async function ok(q) {
  const { data, error } = await q
  if (error) {
    if (/agendada_para|tarefas_claude_agenda|agenda_id/.test(error.message || '')) throw new ErroHttp(500, 'Rode supabase-schema-tarefas-claude-livre.sql no Supabase.')
    if (/executor|aguardando_aprovacao|arquivos/.test(error.message || '')) throw new ErroHttp(500, 'Rode supabase-schema-tarefas-claude.sql no Supabase.')
    throw new ErroHttp(500, error.message)
  }
  return data
}

// tarefa do Claude que está com o worker
async function daVez(sb, id, status = ['processando']) {
  const t = await ok(sb.from('tarefas_robo').select('*').eq('id', uuid(id)).eq('executor', 'claude').maybeSingle())
  if (!t) throw new ErroHttp(404, 'Tarefa não encontrada')
  if (!status.includes(t.status)) throw new ErroHttp(409, `Tarefa está '${t.status}', não com o worker.`)
  return t
}

// worker caiu no meio (PC desligou): volta para a fila, até MAX_TENTATIVAS
async function reabrirTravadas(sb) {
  const limite = new Date(Date.now() - HORAS_TRAVADA * 3600e3).toISOString()
  const travadas = await ok(sb.from('tarefas_robo').select('id,tentativas')
    .eq('executor', 'claude').eq('status', 'processando').lt('robo_em', limite))
  for (const t of travadas) {
    const esgotou = (t.tentativas || 0) >= MAX_TENTATIVAS
    await ok(sb.from('tarefas_robo').update({
      status: esgotou ? 'erro' : 'na_fila',
      robo_mensagem: esgotou ? 'O Claude parou no meio desta tarefa várias vezes. Confira no OneFlow e tente de novo.'
        : 'O Claude parou no meio (PC desligado?); voltou para a fila.',
      robo_em: agora(), atualizado_em: agora(),
    }).eq('id', t.id).eq('status', 'processando'))
  }
}

// Agendas mensais vencidas viram tarefas (uma por empresa). O update com o
// proxima_em antigo no filtro garante que duas chamadas juntas não dupliquem.
async function rodarAgendas(sb) {
  const ts = agora()
  const vencidas = await ok(sb.from('tarefas_claude_agenda').select('*').eq('ativo', true).lte('proxima_em', ts).limit(20))
  let criadas = 0
  for (const a of vencidas) {
    const proxima = proximaExecucao(a.dia_mes, String(a.hora).slice(0, 5), new Date())
    const marcou = await ok(sb.from('tarefas_claude_agenda')
      .update({ proxima_em: proxima, ultima_em: ts, atualizado_em: ts })
      .eq('id', a.id).eq('proxima_em', a.proxima_em).select('id'))
    if (!marcou.length) continue
    const comp = competenciaDaAgenda(a.competencia_ref, a.proxima_em)
    const linhas = (a.cliente_ids || []).map((cliente_id) => ({
      tipo: 'livre', executor: 'claude', exige_aprovacao: true, cliente_id, competencia: comp,
      titulo: a.titulo, instrucao: a.instrucao, agenda_id: a.id, criado_por: a.criado_por || 'agenda',
    }))
    if (linhas.length) criadas += (await ok(sb.from('tarefas_robo').insert(linhas).select('id'))).length
  }
  return criadas
}

async function executar(p, sb) {
  switch (p.acao) {
    case 'pegar': {
      await reabrirTravadas(sb)
      await rodarAgendas(sb)
      const fila = await ok(sb.from('tarefas_robo').select(SELECT)
        .eq('executor', 'claude').eq('status', 'na_fila')
        .or(`agendada_para.is.null,agendada_para.lte.${agora()}`)
        .order('criado_em', { ascending: true }).limit(5))
      for (const t of fila) {
        const ts = agora()
        const pegou = await ok(sb.from('tarefas_robo').update({
          status: 'processando', robo_mensagem: 'O Claude começou', robo_em: ts, atualizado_em: ts,
          tentativas: (t.tentativas || 0) + 1,
        }).eq('id', t.id).eq('status', 'na_fila').select('id'))
        if (pegou.length) return { tarefa: { ...t, status: 'processando', tentativas: (t.tentativas || 0) + 1 } }
      }
      return { tarefa: null }
    }

    case 'marcar': {
      const t = await daVez(sb, p.id)
      const patch = { robo_em: agora(), atualizado_em: agora() }
      if (p.status) {
        if (!STATUS_DO_WORKER.includes(p.status)) throw new ErroHttp(400, `Status não permitido: ${p.status}`)
        if (p.status === 'aguardando_aprovacao' && t.aprovado_em) throw new ErroHttp(409, 'Tarefa já aprovada; conclua.')
        patch.status = p.status
      }
      if (p.mensagem != null) patch.robo_mensagem = String(p.mensagem).slice(0, 500) || null
      if (p.resumo != null) patch.resumo = String(p.resumo).slice(0, 4000) || null
      if (p.sessao_claude) patch.sessao_claude = String(p.sessao_claude).slice(0, 100)
      if (Number.isFinite(Number(p.custo_usd)) && p.custo_usd != null) patch.custo_usd = Number(p.custo_usd)
      if (p.uso) patch.parametros = somarUso(t.parametros, p.uso)
      if (p.arquivos != null && p.status === 'aguardando_aprovacao') {
        const { arquivos, erro } = validarArquivos(t.id, p.arquivos)
        if (erro) throw new ErroHttp(400, erro)
        patch.arquivos = arquivos
      }
      await ok(sb.from('tarefas_robo').update(patch).eq('id', t.id).eq('status', 'processando'))
      return { ok: true }
    }

    case 'upload': {
      const t = await daVez(sb, p.id)
      const path = caminhoArquivo(t.id, p.nome, Number.isInteger(p.n) ? p.n : 0)
      if (!path) throw new ErroHttp(400, `Tipo de arquivo não aceito: ${p.nome}`)
      const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true })
      if (error) throw new ErroHttp(500, error.message)
      return { path, url: data.signedUrl }
    }

    case 'concluir': {
      const t = await daVez(sb, p.id)
      const { arquivos, erro } = validarArquivos(t.id, p.arquivos)
      if (erro) throw new ErroHttp(400, erro)
      const ts = agora()
      let documentos = 0
      const docs = linhasDocumentos(t, arquivos, ts)
      if (docs.length) {
        const inseridos = await ok(sb.from('documentos').insert(docs).select('id'))
        documentos = inseridos.length
      }
      let baixa = false
      if (t.dar_baixa && t.obrigacao_id) {
        const r = await ok(sb.from('obrigacoes').update({ status: 'concluido', updated_at: ts })
          .eq('id', t.obrigacao_id).neq('status', 'concluido').select('id'))
        baixa = r.length > 0
      }
      const prints = arquivos.length - docs.length
      const partes = [documentos ? `${documentos} arquivo(s) no gestor` : 'Concluída (resposta no resumo)']
      if (prints) partes.push(`${prints} print(s) de comprovação`)
      if (baixa) partes.push('obrigação concluída')
      if (p.aviso) partes.push(String(p.aviso).slice(0, 200))
      await ok(sb.from('tarefas_robo').update({
        status: 'ok', robo_mensagem: partes.join(' · '), robo_em: ts, atualizado_em: ts,
        resumo: p.resumo != null ? String(p.resumo).slice(0, 4000) : t.resumo,
        arquivos, arquivo_path: arquivos[0] ? arquivos[0].path : null, arquivo_nome: arquivos[0] ? arquivos[0].nome : null,
        sessao_claude: p.sessao_claude ? String(p.sessao_claude).slice(0, 100) : t.sessao_claude,
        custo_usd: Number.isFinite(Number(p.custo_usd)) && p.custo_usd != null ? Number(p.custo_usd) : t.custo_usd,
        ...(p.uso ? { parametros: somarUso(t.parametros, p.uso) } : {}),
      }).eq('id', t.id).eq('status', 'processando'))
      return { ok: true, documentos, baixa }
    }

    case 'liberar': {
      const r = await ok(sb.from('tarefas_robo').update({
        status: 'na_fila', robo_mensagem: 'Login feito; voltou para a fila.', robo_em: agora(), atualizado_em: agora(),
      }).eq('executor', 'claude').eq('status', 'aguardando_pessoa').select('id'))
      return { liberadas: r.length }
    }

    default:
      throw new ErroHttp(400, 'Ação desconhecida')
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { erro: 'Use POST' })
  const esperado = process.env.CLAUDE_WORKER_TOKEN
  if (!esperado || esperado.length < 24) return json(503, { erro: 'Configure CLAUDE_WORKER_TOKEN (24+ caracteres) no Netlify.' })
  if (!tokenConfere(cabecalho(event, 'x-worker-token'), esperado)) return json(401, { erro: 'Token do worker inválido' })
  let p
  try { p = JSON.parse(event.body || '{}') } catch { return json(400, { erro: 'Corpo inválido' }) }
  try {
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    return json(200, await executar(p, sb))
  } catch (e) {
    const status = e instanceof ErroHttp ? e.status : 500
    if (status === 500) console.error('[tarefas-claude-worker]', e)
    return json(status, { erro: e.message })
  }
}
