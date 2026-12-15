import { create } from 'zustand'
import { supabase } from '../lib/supabase'

// Competência padrão = mês anterior (mesmo default que Painel/Empresas/
// Obrigações já usavam cada um com seu próprio estado local).
function competenciaPadrao() {
  const d = new Date(); d.setMonth(d.getMonth() - 1)
  return String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear()
}

export const useStore = create((set, get) => ({
  // ── Estado ──────────────────────────────────────────────────────────────────
  clientes: [],
  tarefas: [],
  fechamentos: [],
  obrigacoes: [],
  prospectos: [],
  lancamentosContabeisResumo: { conciliados: 0, aConciliar: 0 },
  loading: false,
  syncingErp: false,
  // Competência única — só o Painel tem o seletor (Overview.jsx); Empresas
  // e Obrigações só leem esse valor, sem controle próprio (ver plano).
  competenciaSelecionada: competenciaPadrao(),
  setCompetenciaSelecionada: (c) => set({ competenciaSelecionada: c }),
  oneflowConfig: {
    userToken: '',
    refreshToken: '',
    escritorioToken: '',
    escritorioHash: '',
    tokenExpiresAt: null,
    configurado: false,
  },

  // ── Clientes ─────────────────────────────────────────────────────────────────
  fetchClientes: async () => {
    set({ loading: true })
    const { data, error } = await supabase
      .from('clientes')
      .select('*')
      .eq('ativo', true)
      .order('nome')
    if (error) console.error('fetchClientes error:', error)
    if (!error) set({ clientes: data || [] })
    set({ loading: false })
  },

  addCliente: async (cliente) => {
    const { data, error } = await supabase.from('clientes').insert(cliente).select().single()
    if (!error) set(s => ({ clientes: [...s.clientes, data] }))
    return { data, error }
  },

  updateCliente: async (id, updates) => {
    const { data, error } = await supabase
      .from('clientes').update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', id).select().single()
    if (!error) set(s => ({ clientes: s.clientes.map(c => c.id === id ? data : c) }))
    return { data, error }
  },

  deleteCliente: async (id) => {
    const { error } = await supabase.from('clientes').update({ ativo: false, updated_at: new Date().toISOString() }).eq('id', id)
    // some com ela na hora, junto das tarefas e obrigações (o histórico fica no banco)
    if (!error) set(s => ({
      clientes: s.clientes.filter(c => c.id !== id),
      tarefas: s.tarefas.filter(t => t.cliente_id !== id),
      obrigacoes: s.obrigacoes.filter(o => o.cliente_id !== id),
    }))
    return { error }
  },

  fetchClientesExcluidos: async () => {
    const { data, error } = await supabase
      .from('clientes').select('id, nome, cnpj, regime, updated_at').eq('ativo', false).order('nome')
    return { data: data || [], error }
  },

  restaurarCliente: async (id) => {
    const { error } = await supabase
      .from('clientes').update({ ativo: true, updated_at: new Date().toISOString() }).eq('id', id)
    if (!error) await Promise.all([get().fetchClientes(), get().fetchTarefas(), get().fetchObrigacoes()])
    return { error }
  },

  syncEmpresasOneFlow: async (empresas) => {
    if (!empresas?.length) return { error: 'Nenhuma empresa recebida' }
    // quem já está no cadastro não entra de novo, mesmo com o CNPJ gravado com
    // pontuação: sem isso uma empresa excluída voltava na sincronização
    const { data: cadastro, error: errCadastro } = await supabase.from('clientes').select('cnpj')
    if (errCadastro) return { error: errCadastro }
    const cadastrados = new Set((cadastro || []).map(c => String(c.cnpj || '').replace(/\D/g, '')))
    const registros = empresas
      .filter(e => e.cnpj)
      .map(e => ({
        nome: e.nome || e.razao || 'Sem nome',
        cnpj: e.cnpj.replace(/\D/g, ''),
        regime: 'Simples Nacional',
        oneflow_hash: e.app_hash || null,
        oneflow_token: e.token || null,
        ativo: true,
      }))
    const { data, error } = await supabase
      .from('clientes')
      .upsert(registros.filter(r => !cadastrados.has(r.cnpj)), { onConflict: 'cnpj', ignoreDuplicates: true })
      .select()
    console.log('syncEmpresasOneFlow result:', data?.length, 'error:', JSON.stringify(error))

    // Reconciliação: desativa clientes já vinculados ao OneFlow (têm
    // oneflow_app_hash ou oneflow_token) cujo CNPJ sumiu da lista atual do
    // ERP -- sem isso, empresa removida/desligada no ERP ficava presa como
    // ativa aqui pra sempre (upsert acima só insere, nunca atualiza nem
    // remove quem já existe).
    let desativadas = 0
    if (!error) {
      const cnpjsAtivosErp = new Set(registros.map(r => r.cnpj))
      const { data: vinculadas } = await supabase
        .from('clientes')
        .select('id, cnpj')
        .eq('ativo', true)
        .or('oneflow_app_hash.not.is.null,oneflow_token.not.is.null')
      const paraDesativar = (vinculadas || []).filter(c => c.cnpj && !cnpjsAtivosErp.has(c.cnpj.replace(/\D/g, '')))
      if (paraDesativar.length > 0) {
        const { error: errDesativar } = await supabase
          .from('clientes')
          .update({ ativo: false })
          .in('id', paraDesativar.map(c => c.id))
        if (!errDesativar) desativadas = paraDesativar.length
      }
      await get().fetchClientes()
    }
    return { data, error, desativadas }
  },

  // ── Tarefas ──────────────────────────────────────────────────────────────────
  fetchTarefas: async () => {
    const { data, error } = await supabase
      .from('tarefas')
      .select('*, clientes(nome, cnpj, ativo)')
      .order('vencimento', { ascending: true, nullsFirst: false })
    if (!error) set({ tarefas: (data || []).filter(t => t.clientes?.ativo !== false) })
  },

  addTarefa: async (tarefa) => {
    const { data, error } = await supabase.from('tarefas').insert(tarefa).select('*, clientes(nome, cnpj)').single()
    if (!error) set(s => ({ tarefas: [data, ...s.tarefas] }))
    return { data, error }
  },

  toggleTarefa: async (id) => {
    const tarefa = get().tarefas.find(t => t.id === id)
    if (!tarefa) return
    const concluida = !tarefa.concluida
    const { data, error } = await supabase
      .from('tarefas')
      .update({ concluida, concluida_em: concluida ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
      .eq('id', id).select('*, clientes(nome, cnpj)').single()
    if (!error) set(s => ({ tarefas: s.tarefas.map(t => t.id === id ? data : t) }))
  },

  deleteTarefa: async (id) => {
    const { error } = await supabase.from('tarefas').delete().eq('id', id)
    if (!error) set(s => ({ tarefas: s.tarefas.filter(t => t.id !== id) }))
    return { error }
  },

  // ── Fechamentos ERP ──────────────────────────────────────────────────────────
  fetchFechamentos: async () => {
    const { data, error } = await supabase
      .from('fechamentos_erp')
      .select('*, clientes(nome)')
      .order('sincronizado_em', { ascending: false })
    if (!error) set({ fechamentos: data || [] })
  },

  upsertFechamento: async (fechamento) => {
    const { data, error } = await supabase
      .from('fechamentos_erp')
      .upsert(fechamento, { onConflict: 'cliente_id,competencia,tipo' })
      .select().single()
    if (!error) {
      set(s => {
        const sem = s.fechamentos.filter(
          f => !(f.cliente_id === fechamento.cliente_id && f.competencia === fechamento.competencia && f.tipo === fechamento.tipo)
        )
        return { fechamentos: [data, ...sem] }
      })
    }
    return { data, error }
  },

  // ── Obrigações ───────────────────────────────────────────────────────────────
  // O Supabase devolve no máximo 1000 linhas por consulta; com várias
  // competências acumuladas a lista ficava cortada (e parte da competência
  // atual sumia do Fechamento). Busca em páginas até acabar.
  fetchObrigacoes: async () => {
    const PAGINA = 1000
    const todas = []
    for (let de = 0; ; de += PAGINA) {
      const { data, error } = await supabase
        .from('obrigacoes')
        .select('*, clientes(nome, ativo), tipos_obrigacao(dias_lembrete)')
        .order('competencia', { ascending: false })
        .order('id', { ascending: true })
        .range(de, de + PAGINA - 1)
      if (error) { console.error('fetchObrigacoes error:', error); return }
      todas.push(...(data || []))
      if (!data || data.length < PAGINA) break
    }
    set({ obrigacoes: todas.filter(o => o.clientes?.ativo !== false) }) // sem as de empresas excluídas
  },

  upsertObrigacao: async (obrigacao) => {
    const { data, error } = await supabase
      .from('obrigacoes')
      .upsert({ ...obrigacao, updated_at: new Date().toISOString() }, { onConflict: 'cliente_id,tipo,competencia' })
      .select().single()
    if (error) console.error('upsertObrigacao error:', error)
    if (!error) {
      set(s => {
        const sem = s.obrigacoes.filter(o =>
          !(o.cliente_id === obrigacao.cliente_id && o.tipo === obrigacao.tipo && o.competencia === obrigacao.competencia)
        )
        return { obrigacoes: [data, ...sem] }
      })
    }
    return { data, error }
  },

  gerarObrigacoesMes: async (competencia) => {
    const { clientes } = get()
    const TIPOS = ['PGDAS', 'DCTFWeb', 'eSocial', 'NFS-e']
    const VENCIMENTOS = { PGDAS: 20, DCTFWeb: 15, eSocial: 7, 'NFS-e': 10 }

    const [mes, ano] = competencia.split('/')
    const registros = []

    clientes.forEach(cliente => {
      TIPOS.forEach(tipo => {
        const dia = VENCIMENTOS[tipo] || 20
        const d = new Date(parseInt(ano), parseInt(mes), dia)
        registros.push({
          cliente_id: cliente.id,
          tipo,
          competencia,
          status: 'pendente',
          vencimento: d.toISOString().split('T')[0],
          updated_at: new Date().toISOString(),
        })
      })
    })

    const { data, error } = await supabase
      .from('obrigacoes')
      .upsert(registros, { onConflict: 'cliente_id,tipo,competencia', ignoreDuplicates: true })
      .select()

    if (error) { console.error('gerarObrigacoesMes error:', error); throw error }
    await get().fetchObrigacoes()
    return { data }
  },

  // ── OneFlow config ───────────────────────────────────────────────────────────
  setOneflowConfig: (cfg) => {
    set(s => ({ oneflowConfig: { ...s.oneflowConfig, ...cfg } }))
    const { userToken, refreshToken, escritorioToken, escritorioHash, tokenExpiresAt } = { ...get().oneflowConfig, ...cfg }
    supabase.from('configuracoes').upsert([
      { chave: 'of_user_token', valor: userToken },
      { chave: 'of_refresh_token', valor: refreshToken },
      { chave: 'of_escritorio_token', valor: escritorioToken },
      { chave: 'of_escritorio_hash', valor: escritorioHash },
      { chave: 'of_token_expires_at', valor: tokenExpiresAt },
    ], { onConflict: 'chave' })
  },

  loadOneflowConfig: async () => {
    const { data } = await supabase.from('configuracoes').select('*').like('chave', 'of_%')
    if (data?.length) {
      const cfg = {}
      data.forEach(r => {
        if (r.chave === 'of_user_token') cfg.userToken = r.valor
        if (r.chave === 'of_refresh_token') cfg.refreshToken = r.valor
        if (r.chave === 'of_escritorio_token') cfg.escritorioToken = r.valor
        if (r.chave === 'of_escritorio_hash') cfg.escritorioHash = r.valor
        if (r.chave === 'of_token_expires_at') cfg.tokenExpiresAt = r.valor
      })
      cfg.configurado = !!(cfg.userToken)
      set(s => ({ oneflowConfig: { ...s.oneflowConfig, ...cfg } }))
    }
  },

  // ── Prospectos ───────────────────────────────────────────────────────────────
  fetchProspectos: async () => {
    const { data, error } = await supabase
      .from('prospectos')
      .select('*')
      .order('created_at', { ascending: false })
    if (error) console.error('fetchProspectos error:', error)
    if (!error) set({ prospectos: data || [] })
  },

  addProspecto: async (prospecto) => {
    const { data, error } = await supabase.from('prospectos').insert(prospecto).select().single()
    if (!error) set(s => ({ prospectos: [data, ...s.prospectos] }))
    return { data, error }
  },

  updateProspecto: async (id, updates) => {
    const { data, error } = await supabase
      .from('prospectos')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', id).select().single()
    if (!error) set(s => ({ prospectos: s.prospectos.map(p => p.id === id ? data : p) }))
    return { data, error }
  },

  deleteProspecto: async (id) => {
    const { error } = await supabase.from('prospectos').delete().eq('id', id)
    if (!error) set(s => ({ prospectos: s.prospectos.filter(p => p.id !== id) }))
    return { error }
  },

  converterProspectoEmCliente: async (prospecto, dadosCliente) => {
    const { data: cliente, error: errCliente } = await supabase.from('clientes').insert({
      nome: dadosCliente.nome || prospecto.nome,
      cnpj: dadosCliente.cnpj || null,
      regime: dadosCliente.regime || 'Simples Nacional',
      ativo: true,
    }).select().single()
    if (errCliente) return { error: errCliente }
    await supabase.from('prospectos').update({ status: 'convertido', updated_at: new Date().toISOString() }).eq('id', prospecto.id)
    set(s => ({
      clientes: [...s.clientes, cliente],
      prospectos: s.prospectos.map(p => p.id === prospecto.id ? { ...p, status: 'convertido' } : p),
    }))
    return { data: cliente }
  },

  // ── Lançamentos Contábeis (resumo pro Painel) ──────────────────────────────────
  fetchLancamentosContabeisResumo: async () => {
    const [{ count: conciliados, error: errC }, { count: aConciliar, error: errA }] = await Promise.all([
      supabase.from('lancamentos_contabeis').select('id', { count: 'exact', head: true }).eq('conciliado', true),
      supabase.from('lancamentos_contabeis').select('id', { count: 'exact', head: true }).eq('conciliado', false),
    ])
    if (errC || errA) { console.error('fetchLancamentosContabeisResumo error:', errC || errA); return }
    set({ lancamentosContabeisResumo: { conciliados: conciliados || 0, aConciliar: aConciliar || 0 } })
  },

  // ── Init ──────────────────────────────────────────────────────────────────────
  init: async () => {
    const { fetchClientes, fetchTarefas, fetchFechamentos, loadOneflowConfig, fetchObrigacoes, fetchProspectos, fetchLancamentosContabeisResumo } = get()
    await Promise.all([fetchClientes(), fetchTarefas(), fetchFechamentos(), loadOneflowConfig(), fetchObrigacoes(), fetchProspectos(), fetchLancamentosContabeisResumo()])
  },
}))
