import { useState, useMemo, useEffect } from 'react'
import { SearchIcon, Trash2Icon, Building2Icon, AlertTriangleIcon, RepeatIcon } from 'lucide-react'
import { Modal, fmtDate, useToast } from '../../components/shared'
import { supabase } from '../../lib/supabase'
import { filtrarGrupos, filtrarEmpresas } from '../../lib/tarefasPorTitulo'
import { agruparObrigacoes, competenciasDe, paresExclusao } from '../../lib/obrigacoesPorTipo'

const STATUS = {
  pendente:   { label: 'Pendente',   cor: 'var(--warn)',   bg: 'var(--warn-dim)' },
  vencido:    { label: 'Vencida',    cor: 'var(--danger)', bg: 'var(--danger-dim)' },
  concluido:  { label: 'Concluída',  cor: 'var(--ok)',     bg: 'var(--ok-dim)' },
  nao_aplica: { label: 'Não aplica', cor: 'var(--text3)',  bg: 'var(--surface2)' },
}

// Visão "Por obrigação" do Fechamento: escolhe uma obrigação (agrupada pelo
// tipo), vê em quais empresas ela está, marca as erradas e exclui. Para as
// recorrentes, também tira a empresa da geração automática (lista de
// exceções cliente_tipos_obrigacao_excluidos, a mesma do cadastro da
// empresa), senão o próximo "Gerar" cria de novo.
//
// obrigacoes: as do store (com clientes(nome)); clientes: para o CNPJ da busca.
export default function ObrigacoesPorObrigacao({ obrigacoes, clientes, compSel, onExcluidas }) {
  const { show } = useToast()

  const [competencia,  setCompetencia]  = useState(compSel)
  const [buscaObrig,   setBuscaObrig]   = useState('')
  const [buscaEmpresa, setBuscaEmpresa] = useState('')
  const [chave,        setChave]        = useState(null)
  const [selecionadas, setSelecionadas] = useState(() => new Set())
  const [confirmar,    setConfirmar]    = useState(false)
  const [naoGerarMais, setNaoGerarMais] = useState(true)
  const [excluindo,    setExcluindo]    = useState(false)
  const [tipos,        setTipos]        = useState(new Map()) // id -> { nome, recorrente }

  useEffect(() => { setCompetencia(compSel) }, [compSel])
  useEffect(() => {
    supabase.from('tipos_obrigacao').select('id, nome, recorrente, periodicidade')
      .then(({ data }) => setTipos(new Map((data || []).map(t => [t.id, t]))))
  }, [])

  // CNPJ vem do cadastro (o store só traz o nome junto da obrigação)
  const cnpjDe = useMemo(() => new Map(clientes.map(c => [c.id, c.cnpj])), [clientes])
  const comCnpj = useMemo(() => obrigacoes.map(o => ({
    ...o, clientes: { nome: o.clientes?.nome || '', cnpj: cnpjDe.get(o.cliente_id) || null },
  })), [obrigacoes, cnpjDe])

  const competencias = useMemo(() => {
    const lista = competenciasDe(obrigacoes)
    return lista.includes(compSel) ? lista : [compSel, ...lista]
  }, [obrigacoes, compSel])
  const grupos = useMemo(() => agruparObrigacoes(comCnpj, competencia || null), [comCnpj, competencia])
  const gruposVisiveis = useMemo(() => filtrarGrupos(grupos, buscaObrig), [grupos, buscaObrig])
  const grupo = grupos.find(g => g.chave === chave) || null
  const linhas = useMemo(() => grupo ? filtrarEmpresas(grupo.itens, buscaEmpresa) : [], [grupo, buscaEmpresa])
  const tipo = grupo?.tipoObrigacaoId ? tipos.get(grupo.tipoObrigacaoId) : null

  useEffect(() => { setSelecionadas(new Set()); setBuscaEmpresa('') }, [chave, competencia])
  useEffect(() => {
    const ids = new Set((grupo?.itens || []).map(o => o.id))
    setSelecionadas(s => new Set([...s].filter(id => ids.has(id))))
  }, [grupo])

  const alternar = (id) => setSelecionadas(s => {
    const n = new Set(s)
    n.has(id) ? n.delete(id) : n.add(id)
    return n
  })
  const todasVisiveisMarcadas = linhas.length > 0 && linhas.every(o => selecionadas.has(o.id))
  const alternarTodas = () => setSelecionadas(s => {
    const n = new Set(s)
    if (todasVisiveisMarcadas) linhas.forEach(o => n.delete(o.id))
    else linhas.forEach(o => n.add(o.id))
    return n
  })

  const aExcluir = (grupo?.itens || []).filter(o => selecionadas.has(o.id))
  const pares = paresExclusao(aExcluir)
  const podeTirarDaGeracao = !!tipo?.recorrente && pares.length > 0
  const abrirConfirmacao = () => { setNaoGerarMais(true); setConfirmar(true) }

  const excluir = async () => {
    const ids = aExcluir.map(o => o.id)
    if (!ids.length) return
    setExcluindo(true)
    try {
      // Como no card da empresa: documentos ficam, só soltam o vínculo (a FK
      // de documentos não tem cascade). Etapas, histórico e lembretes saem
      // junto (cascade).
      const r1 = await supabase.from('documentos').update({ obrigacao_id: null, etapa_obrigacao_id: null }).in('obrigacao_id', ids)
      if (r1.error) throw r1.error
      const { data, error } = await supabase.from('obrigacoes').delete().in('id', ids).select('id')
      if (error) throw error
      const apagadas = data?.length ?? 0

      let excecoes = 0
      if (podeTirarDaGeracao && naoGerarMais) {
        const { error: errExc } = await supabase.from('cliente_tipos_obrigacao_excluidos')
          .upsert(pares, { onConflict: 'cliente_id,tipo_obrigacao_id', ignoreDuplicates: true })
        if (errExc) throw new Error(`${apagadas} excluída(s), mas não consegui tirar da geração automática: ${errExc.message}`)
        excecoes = pares.length
      }

      const plural = apagadas !== 1
      let msg = apagadas < ids.length
        ? `${apagadas} de ${ids.length} excluídas — as outras não puderam ser apagadas com seu acesso`
        : `${apagadas} obrigaç${plural ? 'ões' : 'ão'} excluída${plural ? 's' : ''}`
      if (excecoes) msg += ` · "Gerar" não cria mais para ${excecoes} empresa${excecoes !== 1 ? 's' : ''}`
      show(msg)
      setConfirmar(false)
      await onExcluidas?.()
    } catch (e) {
      show('Erro ao excluir: ' + e.message)
      await onExcluidas?.()
    }
    setExcluindo(false)
  }

  return (
    <div style={{ flex:1, overflowY:'auto', padding:16 }}>
      <div style={{ display:'flex', gap:12, flexWrap:'wrap', alignItems:'flex-start', maxWidth:1200, margin:'0 auto' }}>
        {/* Lista de obrigações */}
        <div className="card" style={{ flex:'1 1 260px', maxWidth:360, padding:10, display:'flex', flexDirection:'column', gap:8 }}>
          <select value={competencia} onChange={e => setCompetencia(e.target.value)} title="Competência das obrigações listadas">
            {competencias.map(c => <option key={c} value={c}>Competência {c}{c === compSel ? ' (tela)' : ''}</option>)}
            <option value="">Todas as competências</option>
          </select>
          <div style={{ position:'relative' }}>
            <SearchIcon size={13} style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', color:'var(--text3)' }} />
            <input value={buscaObrig} onChange={e => setBuscaObrig(e.target.value)} placeholder="Buscar obrigação"
              style={{ paddingLeft:28, width:'100%' }} />
          </div>
          <div style={{ fontSize:11, color:'var(--text3)' }}>
            {gruposVisiveis.length} obrigaç{gruposVisiveis.length !== 1 ? 'ões' : 'ão'}
          </div>
          <div style={{ display:'flex', flexDirection:'column', gap:2, maxHeight:'calc(100vh - 290px)', overflowY:'auto' }}>
            {gruposVisiveis.length === 0 && (
              <div style={{ textAlign:'center', color:'var(--text3)', fontSize:12, padding:'20px 0' }}>
                Nenhuma obrigação{buscaObrig ? ' com essa busca' : competencia ? ` em ${competencia}` : ''}.
              </div>
            )}
            {gruposVisiveis.map(g => {
              const ativo = g.chave === chave
              const rec = g.tipoObrigacaoId && tipos.get(g.tipoObrigacaoId)?.recorrente
              return (
                <button key={g.chave} onClick={() => setChave(g.chave)}
                  style={{ display:'flex', alignItems:'center', gap:8, width:'100%', textAlign:'left', padding:'7px 9px', cursor:'pointer',
                    border:`1px solid ${ativo ? 'var(--accent)' : 'transparent'}`, borderRadius:'var(--r-sm)',
                    background: ativo ? 'var(--accent-dim)' : 'transparent', color:'var(--text1)' }}>
                  <span style={{ flex:1, minWidth:0, fontSize:12.5, fontWeight: ativo ? 700 : 600, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }} title={g.titulo}>
                    {g.titulo}
                  </span>
                  {rec && <RepeatIcon size={11} style={{ color:'var(--text3)', flexShrink:0 }} title="Recorrente: o Gerar cria todo período" />}
                  <span className={`badge ${g.qtdEmpresas > 1 ? 'badge-accent' : 'badge-gray'}`} style={{ flexShrink:0 }}
                    title={`${g.itens.length} obrigaç${g.itens.length !== 1 ? 'ões' : 'ão'} em ${g.qtdEmpresas} empresa${g.qtdEmpresas !== 1 ? 's' : ''}`}>
                    <Building2Icon size={10} /> {g.qtdEmpresas}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Empresas da obrigação escolhida */}
        <div className="card" style={{ flex:'2 1 420px', minWidth:0, padding:12 }}>
          {!grupo ? (
            <div className="empty" style={{ padding:'50px 16px' }}>Escolha uma obrigação à esquerda para ver as empresas atribuídas a ela.</div>
          ) : (
            <>
              <div style={{ display:'flex', alignItems:'baseline', gap:8, flexWrap:'wrap', marginBottom:10 }}>
                <span style={{ fontWeight:700, fontSize:14, color:'var(--text1)' }}>{grupo.titulo}</span>
                <span style={{ fontSize:12, color:'var(--text3)' }}>
                  {grupo.qtdEmpresas} empresa{grupo.qtdEmpresas !== 1 ? 's' : ''} · {grupo.qtdAbertas} em aberto
                  {competencia ? ` · ${competencia}` : ' · todas as competências'}
                </span>
                {tipo?.recorrente && (
                  <span className="badge badge-info" title="O botão Gerar cria esta obrigação para todas as empresas que não estão na lista de exceções">
                    <RepeatIcon size={10} /> Recorrente{tipo.periodicidade ? ` (${tipo.periodicidade})` : ''}
                  </span>
                )}
              </div>

              <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', marginBottom:8 }}>
                <div style={{ position:'relative', flex:'1 1 200px' }}>
                  <SearchIcon size={13} style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', color:'var(--text3)' }} />
                  <input value={buscaEmpresa} onChange={e => setBuscaEmpresa(e.target.value)} placeholder="Buscar empresa ou CNPJ"
                    style={{ paddingLeft:28, width:'100%' }} />
                </div>
                <button className="btn btn-sm btn-danger" disabled={selecionadas.size === 0} onClick={abrirConfirmacao}
                  style={{ opacity: selecionadas.size === 0 ? .5 : 1 }}>
                  <Trash2Icon size={12} /> Excluir selecionadas ({selecionadas.size})
                </button>
              </div>

              <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:12, color:'var(--text2)', padding:'6px 4px', borderBottom:'1px solid var(--border)', cursor:'pointer' }}>
                <input type="checkbox" checked={todasVisiveisMarcadas} onChange={alternarTodas} disabled={linhas.length === 0} />
                {buscaEmpresa ? `Marcar as ${linhas.length} encontradas` : `Marcar todas (${linhas.length})`}
              </label>

              <div style={{ maxHeight:'calc(100vh - 360px)', overflowY:'auto' }}>
                {linhas.length === 0 && (
                  <div style={{ textAlign:'center', color:'var(--text3)', fontSize:12, padding:'20px 0' }}>Nenhuma empresa com essa busca.</div>
                )}
                {linhas.map(o => {
                  const st = STATUS[o.status] || STATUS.pendente
                  const marcada = selecionadas.has(o.id)
                  return (
                    <label key={o.id} style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 4px', borderBottom:'1px solid var(--border)', cursor:'pointer',
                      background: marcada ? 'var(--danger-dim)' : 'transparent' }}>
                      <input type="checkbox" checked={marcada} onChange={() => alternar(o.id)} />
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontSize:12.5, fontWeight:600, color: o.clientes?.nome ? 'var(--text1)' : 'var(--text3)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}
                          title={o.clientes?.nome || 'Sem empresa'}>
                          {o.clientes?.nome || 'Sem empresa'}
                        </div>
                        <div style={{ fontSize:11, color:'var(--text3)', display:'flex', gap:8, flexWrap:'wrap' }}>
                          {o.clientes?.cnpj && <span>{o.clientes.cnpj}</span>}
                          {!competencia && <span>Comp. {o.competencia}</span>}
                          {o.vencimento && <span>Venc. {fmtDate(String(o.vencimento).slice(0, 10))}</span>}
                          {o.responsavel && <span>{o.responsavel}</span>}
                        </div>
                      </div>
                      <span className="badge" style={{ background: st.bg, color: st.cor, flexShrink:0 }}>{st.label}</span>
                    </label>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {confirmar && (
        <Modal onClose={() => !excluindo && setConfirmar(false)}>
          <p className="modal-title">Excluir {aExcluir.length} obrigaç{aExcluir.length !== 1 ? 'ões' : 'ão'}?</p>
          <div style={{ fontSize:12.5, color:'var(--text2)', marginBottom:10 }}>
            A obrigação <b>{grupo?.titulo}</b> será apagada destas empresas:
          </div>
          <div style={{ maxHeight:240, overflowY:'auto', border:'1px solid var(--border)', borderRadius:'var(--r-sm)', padding:'4px 10px', marginBottom:12 }}>
            {aExcluir.map(o => (
              <div key={o.id} style={{ fontSize:12.5, padding:'5px 0', borderBottom:'1px solid var(--border)', display:'flex', gap:8 }}>
                <span style={{ flex:1, minWidth:0 }}>{o.clientes?.nome || 'Sem empresa'}</span>
                <span style={{ color:'var(--text3)', fontSize:11 }}>{o.competencia}</span>
              </div>
            ))}
          </div>
          {podeTirarDaGeracao && (
            <label style={{ display:'flex', gap:8, alignItems:'flex-start', fontSize:12.5, color:'var(--text1)', marginBottom:12, cursor:'pointer' }}>
              <input type="checkbox" checked={naoGerarMais} onChange={e => setNaoGerarMais(e.target.checked)} style={{ marginTop:2 }} />
              <span>
                <b>Não gerar mais</b> esta obrigação para {pares.length === 1 ? 'esta empresa' : `estas ${pares.length} empresas`}.
                <span style={{ display:'block', fontSize:11, color:'var(--text3)' }}>
                  Ela é recorrente: sem isso, o próximo "Gerar" cria de novo. Dá para voltar atrás no cadastro da empresa.
                </span>
              </span>
            </label>
          )}
          <div className="notice" style={{ background:'var(--danger-dim)', borderColor:'rgba(248,113,113,.3)', color:'var(--danger)' }}>
            <AlertTriangleIcon size={14} style={{ flexShrink:0, marginTop:1 }} />
            <span>Não dá para desfazer. Etapas, histórico e lembretes dessas obrigações também somem; os anexos continuam em Documentos.</span>
          </div>
          <div style={{ display:'flex', gap:8, justifyContent:'flex-end' }}>
            <button className="btn" onClick={() => setConfirmar(false)} disabled={excluindo}>Cancelar</button>
            <button className="btn btn-danger" onClick={excluir} disabled={excluindo}>
              <Trash2Icon size={13} /> {excluindo ? 'Excluindo...' : `Excluir ${aExcluir.length}`}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
