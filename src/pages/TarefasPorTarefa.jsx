import { useState, useMemo, useEffect } from 'react'
import { SearchIcon, Trash2Icon, Building2Icon, CheckIcon, AlertTriangleIcon } from 'lucide-react'
import { Modal, fmtDate, useToast } from '../components/shared'
import { supabase } from '../lib/supabase'
import { agruparPorTitulo, filtrarGrupos, filtrarEmpresas } from '../lib/tarefasPorTitulo'

// Visão "Por tarefa" da tela de Tarefas: escolhe uma tarefa (agrupada pelo
// título — as do "+ Tarefas em lote" viram uma linha por empresa), vê em quais
// empresas ela está e apaga as que caíram na empresa errada.
//
// tarefas: a lista já filtrada pelo departamento/cliente da tela.
// colunas: COLUNAS do quadro, para mostrar em que coluna cada uma está.
export default function TarefasPorTarefa({ tarefas, colunas, statusDe, onAbrir, onExcluidas }) {
  const { show } = useToast()
  const grupos = useMemo(() => agruparPorTitulo(tarefas), [tarefas])

  const [buscaTarefa,  setBuscaTarefa]  = useState('')
  const [buscaEmpresa, setBuscaEmpresa] = useState('')
  const [chave,        setChave]        = useState(null)
  const [selecionadas, setSelecionadas] = useState(() => new Set())
  const [confirmar,    setConfirmar]    = useState(false)
  const [excluindo,    setExcluindo]    = useState(false)

  const gruposVisiveis = useMemo(() => filtrarGrupos(grupos, buscaTarefa), [grupos, buscaTarefa])
  const grupo = grupos.find(g => g.chave === chave) || null
  const linhas = useMemo(() => grupo ? filtrarEmpresas(grupo.tarefas, buscaEmpresa) : [], [grupo, buscaEmpresa])

  // Trocar de tarefa limpa a seleção e a busca de empresa; depois de excluir,
  // tira da seleção o que não existe mais.
  useEffect(() => { setSelecionadas(new Set()); setBuscaEmpresa('') }, [chave])
  useEffect(() => {
    const ids = new Set((grupo?.tarefas || []).map(t => t.id))
    setSelecionadas(s => new Set([...s].filter(id => ids.has(id))))
  }, [grupo])

  const alternar = (id) => setSelecionadas(s => {
    const n = new Set(s)
    n.has(id) ? n.delete(id) : n.add(id)
    return n
  })
  const todasVisiveisMarcadas = linhas.length > 0 && linhas.every(t => selecionadas.has(t.id))
  const alternarTodas = () => setSelecionadas(s => {
    const n = new Set(s)
    if (todasVisiveisMarcadas) linhas.forEach(t => n.delete(t.id))
    else linhas.forEach(t => n.add(t.id))
    return n
  })

  const aExcluir = (grupo?.tarefas || []).filter(t => selecionadas.has(t.id))

  const excluir = async () => {
    const ids = aExcluir.map(t => t.id)
    if (!ids.length) return
    setExcluindo(true)
    try {
      // documentos.tarefa_id e obrigacoes.task_id apontam para a tarefa sem
      // "on delete": solta o vínculo antes, senão o delete é recusado. O
      // documento continua guardado em Documentos (lembretes e licenças já
      // se resolvem sozinhos pelo próprio vínculo).
      const r1 = await supabase.from('documentos').update({ tarefa_id: null }).in('tarefa_id', ids)
      if (r1.error) throw r1.error
      const r2 = await supabase.from('obrigacoes').update({ task_id: null }).in('task_id', ids)
      if (r2.error && !['42703', 'PGRST204'].includes(r2.error.code)) throw r2.error
      const apagar = () => supabase.from('tarefas').delete().in('id', ids).select('id')
      let { data, error } = await apagar()
      // tarefa_comentarios foi criada fora dos .sql do repositório: se a
      // chave dela não tiver "on delete cascade", o banco recusa (23503).
      // Aí apaga o chat dessas tarefas e tenta de novo.
      if (error?.code === '23503' && /tarefa_comentarios/.test(`${error.message} ${error.details || ''}`)) {
        const r3 = await supabase.from('tarefa_comentarios').delete().in('tarefa_id', ids)
        if (r3.error) throw r3.error
        ;({ data, error } = await apagar())
      }
      if (error) throw error
      const apagadas = data?.length ?? 0
      if (apagadas < ids.length) show(`${apagadas} de ${ids.length} excluídas — as outras não puderam ser apagadas com seu acesso`)
      else show(`${apagadas} tarefa${apagadas !== 1 ? 's' : ''} excluída${apagadas !== 1 ? 's' : ''}`)
      setConfirmar(false)
      await onExcluidas?.()
    } catch (e) {
      show('Erro ao excluir: ' + e.message)
    }
    setExcluindo(false)
  }

  const nomeColuna = (t) => colunas.find(c => c.id === statusDe(t)) || colunas[0]

  return (
    <div style={{ display:'flex', gap:12, flexWrap:'wrap', alignItems:'flex-start' }}>
      {/* Lista de tarefas (agrupadas pelo título) */}
      <div className="card" style={{ flex:'1 1 260px', maxWidth:360, padding:10, display:'flex', flexDirection:'column', gap:8 }}>
        <div style={{ position:'relative' }}>
          <SearchIcon size={13} style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', color:'var(--text3)' }} />
          <input value={buscaTarefa} onChange={e => setBuscaTarefa(e.target.value)} placeholder="Buscar tarefa"
            style={{ paddingLeft:28, width:'100%' }} />
        </div>
        <div style={{ fontSize:11, color:'var(--text3)' }}>
          {gruposVisiveis.length} tarefa{gruposVisiveis.length !== 1 ? 's' : ''} · as de mesmo título ficam juntas
        </div>
        <div style={{ display:'flex', flexDirection:'column', gap:2, maxHeight:'calc(100vh - 260px)', overflowY:'auto' }}>
          {gruposVisiveis.length === 0 && (
            <div style={{ textAlign:'center', color:'var(--text3)', fontSize:12, padding:'20px 0' }}>Nenhuma tarefa{buscaTarefa ? ' com essa busca' : ''}.</div>
          )}
          {gruposVisiveis.map(g => {
            const ativo = g.chave === chave
            return (
              <button key={g.chave} onClick={() => setChave(g.chave)}
                style={{ display:'flex', alignItems:'center', gap:8, width:'100%', textAlign:'left', padding:'7px 9px', cursor:'pointer',
                  border:`1px solid ${ativo ? 'var(--accent)' : 'transparent'}`, borderRadius:'var(--r-sm)',
                  background: ativo ? 'var(--accent-dim)' : 'transparent', color:'var(--text1)' }}>
                <span style={{ flex:1, minWidth:0, fontSize:12.5, fontWeight: ativo ? 700 : 600, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }} title={g.titulo}>
                  {g.titulo}
                </span>
                <span className={`badge ${g.qtdEmpresas > 1 ? 'badge-accent' : 'badge-gray'}`} style={{ flexShrink:0 }}
                  title={`${g.tarefas.length} tarefa${g.tarefas.length !== 1 ? 's' : ''} em ${g.qtdEmpresas} empresa${g.qtdEmpresas !== 1 ? 's' : ''}`}>
                  <Building2Icon size={10} /> {g.qtdEmpresas}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Empresas da tarefa escolhida */}
      <div className="card" style={{ flex:'2 1 420px', minWidth:0, padding:12 }}>
        {!grupo ? (
          <div className="empty" style={{ padding:'50px 16px' }}>Escolha uma tarefa à esquerda para ver as empresas atribuídas a ela.</div>
        ) : (
          <>
            <div style={{ display:'flex', alignItems:'baseline', gap:8, flexWrap:'wrap', marginBottom:10 }}>
              <span style={{ fontWeight:700, fontSize:14, color:'var(--text1)' }}>{grupo.titulo}</span>
              <span style={{ fontSize:12, color:'var(--text3)' }}>
                {grupo.qtdEmpresas} empresa{grupo.qtdEmpresas !== 1 ? 's' : ''} · {grupo.qtdAbertas} aberta{grupo.qtdAbertas !== 1 ? 's' : ''}
              </span>
            </div>

            <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', marginBottom:8 }}>
              <div style={{ position:'relative', flex:'1 1 200px' }}>
                <SearchIcon size={13} style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', color:'var(--text3)' }} />
                <input value={buscaEmpresa} onChange={e => setBuscaEmpresa(e.target.value)} placeholder="Buscar empresa ou CNPJ"
                  style={{ paddingLeft:28, width:'100%' }} />
              </div>
              <button className="btn btn-sm btn-danger" disabled={selecionadas.size === 0} onClick={() => setConfirmar(true)}
                style={{ opacity: selecionadas.size === 0 ? .5 : 1 }}>
                <Trash2Icon size={12} /> Excluir selecionadas ({selecionadas.size})
              </button>
            </div>

            <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:12, color:'var(--text2)', padding:'6px 4px', borderBottom:'1px solid var(--border)', cursor:'pointer' }}>
              <input type="checkbox" checked={todasVisiveisMarcadas} onChange={alternarTodas} disabled={linhas.length === 0} />
              {buscaEmpresa ? `Marcar as ${linhas.length} encontradas` : `Marcar todas (${linhas.length})`}
            </label>

            <div style={{ maxHeight:'calc(100vh - 340px)', overflowY:'auto' }}>
              {linhas.length === 0 && (
                <div style={{ textAlign:'center', color:'var(--text3)', fontSize:12, padding:'20px 0' }}>Nenhuma empresa com essa busca.</div>
              )}
              {linhas.map(t => {
                const col = nomeColuna(t)
                const marcada = selecionadas.has(t.id)
                return (
                  <div key={t.id} style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 4px', borderBottom:'1px solid var(--border)',
                    background: marcada ? 'var(--danger-dim)' : 'transparent' }}>
                    <input type="checkbox" checked={marcada} onChange={() => alternar(t.id)} />
                    <div style={{ flex:1, minWidth:0, cursor:'pointer' }} onClick={() => alternar(t.id)}>
                      <div style={{ fontSize:12.5, fontWeight:600, color: t.clientes?.nome ? 'var(--text1)' : 'var(--text3)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}
                        title={t.clientes?.nome || 'Sem empresa'}>
                        {t.clientes?.nome || 'Sem empresa'}
                      </div>
                      <div style={{ fontSize:11, color:'var(--text3)', display:'flex', gap:8, flexWrap:'wrap' }}>
                        {t.clientes?.cnpj && <span>{t.clientes.cnpj}</span>}
                        {t.vencimento && <span>Venc. {fmtDate(String(t.vencimento).slice(0, 10))}</span>}
                        {t.responsavel && <span>{t.responsavel}</span>}
                      </div>
                    </div>
                    <span className="badge" style={{ background: col.bg, color: col.color, flexShrink:0 }}>
                      {col.id === 'concluido' && <CheckIcon size={10} />} {col.label}
                    </span>
                    <button className="btn btn-sm btn-ghost" onClick={() => onAbrir(t)} title="Abrir a tarefa" style={{ flexShrink:0 }}>Abrir</button>
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>

      {confirmar && (
        <Modal onClose={() => !excluindo && setConfirmar(false)}>
          <p className="modal-title">Excluir {aExcluir.length} tarefa{aExcluir.length !== 1 ? 's' : ''}?</p>
          <div style={{ fontSize:12.5, color:'var(--text2)', marginBottom:10 }}>
            A tarefa <b>{grupo?.titulo}</b> será apagada destas empresas:
          </div>
          <div style={{ maxHeight:240, overflowY:'auto', border:'1px solid var(--border)', borderRadius:'var(--r-sm)', padding:'4px 10px', marginBottom:12 }}>
            {aExcluir.map(t => (
              <div key={t.id} style={{ fontSize:12.5, padding:'5px 0', borderBottom:'1px solid var(--border)', display:'flex', gap:8 }}>
                <span style={{ flex:1, minWidth:0 }}>{t.clientes?.nome || 'Sem empresa'}</span>
                {t.vencimento && <span style={{ color:'var(--text3)', fontSize:11 }}>{fmtDate(String(t.vencimento).slice(0, 10))}</span>}
              </div>
            ))}
          </div>
          <div className="notice" style={{ background:'var(--danger-dim)', borderColor:'rgba(248,113,113,.3)', color:'var(--danger)' }}>
            <AlertTriangleIcon size={14} style={{ flexShrink:0, marginTop:1 }} />
            <span>Não dá para desfazer. Comentários e lembretes dessas tarefas também somem; os anexos continuam em Documentos.</span>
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
