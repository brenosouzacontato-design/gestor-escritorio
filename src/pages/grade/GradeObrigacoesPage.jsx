// GradeObrigacoesPage.jsx
// Grade de obrigações: empresas nas linhas, meses nas colunas. Cada célula
// mostra como etiquetas as obrigações já geradas (travadas) e as que vão
// ser geradas: as recorrentes que se aplicam à empresa vêm sugeridas, e dá
// pra acrescentar qualquer tipo cadastrado ou tirar uma sugestão. No fim,
// "Gerar todas" ou só as etiquetas selecionadas (clique na etiqueta, ou na
// caixinha da linha/coluna). O rascunho fica guardado neste navegador.
// Regras puras: src/lib/gradeObrigacoes.js.
import { useEffect, useMemo, useRef, useState } from 'react'
import { LayoutGridIcon, PlusIcon, XIcon, SearchIcon, RefreshCwIcon, CheckIcon } from 'lucide-react'
import { useStore } from '../../store'
import { useToast } from '../../components/shared'
import { listarTodosTiposObrigacaoComEtapas, carregarDadosGrade, gerarObrigacoesGrade } from '../andamento/andamentoApi'
import { competencias, ordinal, deOrdinal, rotuloMes, chaveCelula, sugerir, pendentes, ehSugestao } from '../../lib/gradeObrigacoes'

const CHAVE_RASCUNHO = 'grade-obrigacoes-rascunho'
const lerRascunho = () => { try { return JSON.parse(localStorage.getItem(CHAVE_RASCUNHO)) || {} } catch { return {} } }

function compAtual() {
  const d = new Date()
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

const COR_STATUS = {
  concluido: { color: 'var(--ok)', bg: 'var(--ok-dim)' },
  vencido: { color: 'var(--danger)', bg: 'var(--danger-dim)' },
  nao_aplica: { color: 'var(--text3)', bg: 'var(--surface2)' },
  pendente: { color: 'var(--text2)', bg: 'var(--surface2)' },
}

const estiloChip = { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10.5, fontWeight: 600, padding: '2px 6px', borderRadius: 99, whiteSpace: 'nowrap', lineHeight: 1.3 }

export default function GradeObrigacoesPage() {
  const clientes = useStore((s) => s.clientes)
  const { show } = useToast()

  const [inicio, setInicio] = useState(() => deOrdinal(ordinal(compAtual()) - 1))
  const [nMeses, setNMeses] = useState(6)
  const [depto, setDepto] = useState('')
  const [busca, setBusca] = useState('')
  const [carteira, setCarteira] = useState('')

  const [tipos, setTipos] = useState([])
  const [obrigacoes, setObrigacoes] = useState([])
  const [excluidos, setExcluidos] = useState(new Set())
  const [carregando, setCarregando] = useState(true)
  const [recarregar, setRecarregar] = useState(0)

  const [rascunho, setRascunho] = useState(lerRascunho) // { [cel]: { add:[], del:[] } }
  const [selecao, setSelecao] = useState(new Set())     // "cel#tipoId"
  const [popover, setPopover] = useState(null)          // { cel, clienteId, x, y }
  const [gerando, setGerando] = useState(null)          // { feitas, total }
  const [erros, setErros] = useState([])

  useEffect(() => { localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify(rascunho)) }, [rascunho])

  const comps = useMemo(() => competencias(inicio, nMeses), [inicio, nMeses])

  useEffect(() => {
    let vivo = true
    setCarregando(true)
    // 11 meses antes do início: a periodicidade (trimestral/anual) olha pra trás
    const janela = competencias(deOrdinal(ordinal(inicio) - 11), nMeses + 11)
    Promise.all([listarTodosTiposObrigacaoComEtapas(), carregarDadosGrade(janela)])
      .then(([t, d]) => {
        if (!vivo) return
        setTipos(t)
        setObrigacoes(d.obrigacoes)
        setExcluidos(new Set(d.excluidos.map((e) => `${e.cliente_id}|${e.tipo_obrigacao_id}`)))
      })
      .catch((e) => show('Erro ao carregar a grade: ' + e.message))
      .finally(() => vivo && setCarregando(false))
    return () => { vivo = false }
  }, [inicio, nMeses, recarregar])

  const tipoPorId = useMemo(() => Object.fromEntries(tipos.map((t) => [t.id, t])), [tipos])
  const departamentos = useMemo(() => {
    const m = new Map()
    for (const t of tipos) if (t.departamentos) m.set(t.departamentos.id, t.departamentos.nome)
    return [...m].sort((a, b) => a[1].localeCompare(b[1]))
  }, [tipos])
  const tipoVisivel = (id) => !depto || tipoPorId[id]?.departamento_id === depto

  const carteiras = useMemo(() => [...new Set(clientes.map((c) => c.carteira).filter(Boolean))].sort(), [clientes])
  const linhas = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return clientes.filter((c) => (!carteira || c.carteira === carteira)
      && (!q || c.nome.toLowerCase().includes(q) || (c.cnpj || '').replace(/\D/g, '').includes(q.replace(/\D/g, '') || '§')))
  }, [clientes, busca, carteira])

  // já geradas, por célula (só as competências visíveis)
  const { geradasPorCel, geradasSet } = useMemo(() => {
    const porCel = {}, set = {}
    const visiveis = new Set(comps)
    for (const o of obrigacoes) {
      if (!visiveis.has(o.competencia)) continue
      const cel = chaveCelula(o.cliente_id, o.competencia)
      ;(porCel[cel] ||= []).push(o)
      ;(set[cel] ||= new Set()).add(o.tipo_obrigacao_id)
    }
    return { geradasPorCel: porCel, geradasSet: set }
  }, [obrigacoes, comps])

  const sugestoes = useMemo(() => sugerir({
    clienteIds: clientes.map((c) => c.id), comps, tipos, existentes: obrigacoes, excluidos,
    inicios: Object.fromEntries(clientes.map((c) => [c.id, c.inicio_escritorio || null])),
  }), [clientes, comps, tipos, obrigacoes, excluidos])

  const pend = useMemo(() => pendentes(sugestoes, rascunho, geradasSet), [sugestoes, rascunho, geradasSet])

  // tudo que está pendente e visível (linhas filtradas, departamento filtrado)
  const visiveisPendentes = useMemo(() => {
    const lista = []
    for (const c of linhas) for (const comp of comps) {
      const cel = chaveCelula(c.id, comp)
      for (const t of pend[cel] || []) if (tipoVisivel(t) && tipoPorId[t]) lista.push({ cel, clienteId: c.id, competencia: comp, tipoId: t })
    }
    return lista
  }, [linhas, comps, pend, depto, tipoPorId])

  const selecionadasVisiveis = visiveisPendentes.filter((p) => selecao.has(`${p.cel}#${p.tipoId}`))

  // ── edição do rascunho ────────────────────────────────────────────────────
  function mexer(cel, fn) {
    setRascunho((r) => {
      const atual = { add: [...(r[cel]?.add || [])], del: [...(r[cel]?.del || [])] }
      fn(atual)
      const novo = { ...r }
      if (!atual.add.length && !atual.del.length) delete novo[cel]
      else novo[cel] = atual
      return novo
    })
  }
  function acrescentar(clienteId, compsAlvo, tipoId) {
    for (const comp of compsAlvo) {
      const cel = chaveCelula(clienteId, comp)
      if (geradasSet[cel]?.has(tipoId)) continue
      mexer(cel, (a) => {
        a.del = a.del.filter((x) => x !== tipoId)
        if (!ehSugestao(sugestoes, cel, tipoId) && !a.add.includes(tipoId)) a.add.push(tipoId)
      })
      setSelecao((s) => new Set(s).add(`${cel}#${tipoId}`))
    }
  }
  function remover(cel, tipoId) {
    mexer(cel, (a) => {
      a.add = a.add.filter((x) => x !== tipoId)
      if (ehSugestao(sugestoes, cel, tipoId) && !a.del.includes(tipoId)) a.del.push(tipoId)
    })
    setSelecao((s) => { const n = new Set(s); n.delete(`${cel}#${tipoId}`); return n })
  }
  function alternar(chaves) {
    setSelecao((s) => {
      const n = new Set(s)
      const todas = chaves.length > 0 && chaves.every((k) => n.has(k))
      for (const k of chaves) todas ? n.delete(k) : n.add(k)
      return n
    })
  }
  const chavesDe = (filtro) => visiveisPendentes.filter(filtro).map((p) => `${p.cel}#${p.tipoId}`)
  const estadoCaixa = (chaves) => (chaves.length === 0 ? 'vazio' : chaves.every((k) => selecao.has(k)) ? 'todas' : chaves.some((k) => selecao.has(k)) ? 'parte' : 'nenhuma')

  // ── gerar ─────────────────────────────────────────────────────────────────
  async function gerar(lista) {
    const semEtapas = lista.filter((p) => !(tipoPorId[p.tipoId]?.etapas_template || []).length)
    const itens = lista.filter((p) => !semEtapas.includes(p))
      .map((p) => ({ clienteId: p.clienteId, competencia: p.competencia, tipo: tipoPorId[p.tipoId] }))
    if (!itens.length) { show(semEtapas.length ? 'Esses tipos não têm etapas cadastradas.' : 'Nada para gerar.'); return }
    if (!window.confirm(`Gerar ${itens.length} obrigação(ões)?`)) return
    setGerando({ feitas: 0, total: itens.length })
    setErros([])
    try {
      const r = await gerarObrigacoesGrade(itens, (feitas, total) => setGerando({ feitas, total }))
      const nomeCli = Object.fromEntries(clientes.map((c) => [c.id, c.nome]))
      setErros([
        ...semEtapas.map((p) => `${nomeCli[p.clienteId]} — ${tipoPorId[p.tipoId]?.nome}: tipo sem etapas cadastradas`),
        ...r.erros.map((e) => `${nomeCli[e.clienteId]} — ${e.msg}`),
      ])
      // tira do rascunho o que deu certo
      const falhou = new Set(r.erros.map((e) => `${chaveCelula(e.clienteId, e.competencia)}#${e.tipoId}`))
      const feitos = lista.filter((p) => !falhou.has(`${p.cel}#${p.tipoId}`) && !semEtapas.includes(p))
      setRascunho((rs) => {
        const novo = { ...rs }
        for (const p of feitos) {
          if (!novo[p.cel]) continue
          const add = (novo[p.cel].add || []).filter((x) => x !== p.tipoId)
          if (!add.length && !(novo[p.cel].del || []).length) delete novo[p.cel]
          else novo[p.cel] = { ...novo[p.cel], add }
        }
        return novo
      })
      setSelecao((s) => { const n = new Set(s); for (const p of feitos) n.delete(`${p.cel}#${p.tipoId}`); return n })
      show(`${r.criadas} criada(s)${r.reativadas ? `, ${r.reativadas} reativada(s)` : ''}${r.erros.length ? `, ${r.erros.length} com erro` : ''}`)
      setRecarregar((x) => x + 1)
    } catch (e) {
      show('Erro ao gerar: ' + e.message)
    } finally {
      setGerando(null)
    }
  }

  const [mesIni, anoIni] = inicio.split('/')

  return (
    <div className="page" style={{ maxWidth: 'none' }}>
      <div className="section-hdr" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <LayoutGridIcon size={18} />
        <h2 style={{ margin: 0, fontSize: 17 }}>Grade de obrigações</h2>
        <span style={{ fontSize: 12, color: 'var(--text3)' }}>Empresas × meses. Acrescente etiquetas e gere todas ou só as selecionadas.</span>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '12px 0' }}>
        <label style={{ fontSize: 12, color: 'var(--text2)' }}>A partir de{' '}
          <input type="month" value={`${anoIni}-${mesIni}`} onChange={(e) => { if (e.target.value) { const [a, m] = e.target.value.split('-'); setInicio(`${m}/${a}`) } }} />
        </label>
        <select value={nMeses} onChange={(e) => setNMeses(Number(e.target.value))}>
          {[3, 6, 12].map((n) => <option key={n} value={n}>{n} meses</option>)}
        </select>
        <select value={depto} onChange={(e) => setDepto(e.target.value)}>
          <option value="">Todos os departamentos</option>
          {departamentos.map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
        </select>
        {carteiras.length > 0 && (
          <select value={carteira} onChange={(e) => setCarteira(e.target.value)}>
            <option value="">Todas as carteiras</option>
            {carteiras.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <div style={{ position: 'relative' }}>
          <SearchIcon size={13} style={{ position: 'absolute', left: 8, top: 9, color: 'var(--text3)' }} />
          <input placeholder="Empresa ou CNPJ" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ paddingLeft: 26 }} />
        </div>
        <button className="btn btn-sm btn-ghost" onClick={() => setRecarregar((x) => x + 1)} title="Recarregar"><RefreshCwIcon size={13} /></button>
        <div style={{ flex: 1 }} />
        {Object.keys(rascunho).length > 0 && (
          <button className="btn btn-sm btn-ghost" onClick={() => { if (window.confirm('Desfazer tudo que foi acrescentado ou tirado à mão?')) { setRascunho({}); setSelecao(new Set()) } }}>Limpar alterações</button>
        )}
        <button className="btn btn-sm" disabled={!!gerando || !selecionadasVisiveis.length} onClick={() => gerar(selecionadasVisiveis)}>
          Gerar selecionadas ({selecionadasVisiveis.length})
        </button>
        <button className="btn btn-sm btn-accent" disabled={!!gerando || !visiveisPendentes.length} onClick={() => gerar(visiveisPendentes)}>
          Gerar todas ({visiveisPendentes.length})
        </button>
      </div>

      <div style={{ display: 'flex', gap: 12, fontSize: 11, color: 'var(--text3)', marginBottom: 8, flexWrap: 'wrap' }}>
        <span><span style={{ ...estiloChip, border: '1px dashed var(--accent)', color: 'var(--accent)' }}>PGDAS</span> sugerida</span>
        <span><span style={{ ...estiloChip, background: 'var(--accent)', color: '#fff' }}>PGDAS</span> selecionada (clique para marcar)</span>
        <span><span style={{ ...estiloChip, ...corStatus('pendente') }}>PGDAS</span> já gerada</span>
        <span><span style={{ ...estiloChip, ...corStatus('concluido') }}>PGDAS</span> concluída</span>
      </div>

      {gerando && (
        <div className="card" style={{ padding: 10, marginBottom: 8, fontSize: 12 }}>
          Gerando {gerando.feitas}/{gerando.total}…
          <div style={{ height: 4, background: 'var(--surface2)', borderRadius: 4, marginTop: 6 }}>
            <div style={{ height: 4, width: `${(100 * gerando.feitas) / Math.max(1, gerando.total)}%`, background: 'var(--accent)', borderRadius: 4 }} />
          </div>
        </div>
      )}
      {erros.length > 0 && (
        <div className="card" style={{ padding: 10, marginBottom: 8, fontSize: 12, color: 'var(--danger)' }}>
          <strong>Não foram geradas:</strong>
          <ul style={{ margin: '4px 0 0 16px' }}>{erros.slice(0, 20).map((e, i) => <li key={i}>{e}</li>)}</ul>
          {erros.length > 20 && <div>… e mais {erros.length - 20}</div>}
          <button className="btn btn-sm btn-ghost" onClick={() => setErros([])} style={{ marginTop: 4 }}>Fechar</button>
        </div>
      )}

      {carregando ? (
        <div className="center" style={{ padding: 40 }}><div className="spinner" /></div>
      ) : (
        <div style={{ overflow: 'auto', maxHeight: 'calc(100vh - 230px)', border: '1px solid var(--border)', borderRadius: 8 }}>
          <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12, minWidth: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...th, left: 0, zIndex: 3, minWidth: 220, textAlign: 'left' }}>
                  <Caixa estado={estadoCaixa(chavesDe(() => true))} onClick={() => alternar(chavesDe(() => true))} /> Empresa ({linhas.length})
                </th>
                {comps.map((comp) => {
                  const chaves = chavesDe((p) => p.competencia === comp)
                  return (
                    <th key={comp} style={{ ...th, minWidth: 170 }}>
                      <Caixa estado={estadoCaixa(chaves)} onClick={() => alternar(chaves)} /> {rotuloMes(comp)}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {linhas.map((c) => {
                const chavesLinha = chavesDe((p) => p.clienteId === c.id)
                return (
                  <tr key={c.id}>
                    <td style={{ ...td, position: 'sticky', left: 0, zIndex: 1, background: 'var(--surface)', fontWeight: 500 }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                        <Caixa estado={estadoCaixa(chavesLinha)} onClick={() => alternar(chavesLinha)} />
                        <span style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.nome}>{c.nome}</span>
                      </div>
                    </td>
                    {comps.map((comp) => {
                      const cel = chaveCelula(c.id, comp)
                      const ja = (geradasPorCel[cel] || []).filter((o) => tipoVisivel(o.tipo_obrigacao_id))
                      const pe = (pend[cel] || []).filter((t) => tipoVisivel(t) && tipoPorId[t])
                      return (
                        <td key={comp} style={td}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, alignItems: 'center' }}>
                            {ja.map((o) => (
                              <span key={o.id} title={`Já gerada — ${o.status}`} style={{ ...estiloChip, ...corStatus(o.status), textDecoration: o.status === 'nao_aplica' ? 'line-through' : 'none' }}>
                                {o.status === 'concluido' && <CheckIcon size={10} />}{tipoPorId[o.tipo_obrigacao_id]?.nome || o.titulo}
                              </span>
                            ))}
                            {pe.map((t) => {
                              const k = `${cel}#${t}`
                              const sel = selecao.has(k)
                              const sug = ehSugestao(sugestoes, cel, t)
                              return (
                                <span key={t} onClick={() => alternar([k])} title={sug ? 'Sugerida (recorrente). Clique para selecionar.' : 'Acrescentada. Clique para selecionar.'}
                                  style={{ ...estiloChip, cursor: 'pointer', border: `1px ${sug ? 'dashed' : 'solid'} var(--accent)`,
                                    background: sel ? 'var(--accent)' : 'transparent', color: sel ? '#fff' : 'var(--accent)' }}>
                                  {tipoPorId[t].nome}
                                  <XIcon size={10} style={{ opacity: 0.7 }} onClick={(e) => { e.stopPropagation(); remover(cel, t) }} />
                                </span>
                              )
                            })}
                            <button onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPopover({ cel, clienteId: c.id, comp, x: r.left, y: r.bottom }) }}
                              title="Acrescentar obrigação" style={{ border: '1px dashed var(--border)', background: 'none', borderRadius: 99, width: 18, height: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'var(--text3)', padding: 0 }}>
                              <PlusIcon size={11} />
                            </button>
                          </div>
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
              {linhas.length === 0 && <tr><td colSpan={comps.length + 1} className="empty" style={{ padding: 30, textAlign: 'center' }}>Nenhuma empresa</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {popover && (
        <EscolherTipo
          popover={popover}
          tipos={tipos.filter((t) => tipoVisivel(t.id))}
          ja={new Set([...(geradasSet[popover.cel] || []), ...(pend[popover.cel] || [])])}
          onFechar={() => setPopover(null)}
          onEscolher={(tipoId, todosMeses) => {
            acrescentar(popover.clienteId, todosMeses ? comps.filter((x) => ordinal(x) >= ordinal(popover.comp)) : [popover.comp], tipoId)
          }}
        />
      )}
    </div>
  )
}

function corStatus(status) {
  const c = COR_STATUS[status] || COR_STATUS.pendente
  return { color: c.color, background: c.bg }
}

const th = { position: 'sticky', top: 0, zIndex: 2, background: 'var(--surface2)', padding: '8px 10px', borderBottom: '1px solid var(--border)', fontWeight: 600, fontSize: 12, whiteSpace: 'nowrap', textAlign: 'left' }
const td = { padding: '6px 8px', borderBottom: '1px solid var(--border)', borderRight: '1px solid var(--border)', verticalAlign: 'top' }

function Caixa({ estado, onClick }) {
  if (estado === 'vazio') return <span style={{ display: 'inline-block', width: 13 }} />
  return (
    <input type="checkbox" checked={estado === 'todas'} ref={(el) => { if (el) el.indeterminate = estado === 'parte' }}
      onChange={onClick} style={{ verticalAlign: 'middle', margin: 0, cursor: 'pointer' }} title="Selecionar / tirar seleção" />
  )
}

// Lista dos tipos cadastrados para acrescentar numa célula
function EscolherTipo({ popover, tipos, ja, onFechar, onEscolher }) {
  const [q, setQ] = useState('')
  const [todosMeses, setTodosMeses] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    const fora = (e) => { if (ref.current && !ref.current.contains(e.target)) onFechar() }
    const esc = (e) => { if (e.key === 'Escape') onFechar() }
    setTimeout(() => document.addEventListener('mousedown', fora), 0)
    window.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', fora); window.removeEventListener('keydown', esc) }
  }, [onFechar])
  const lista = tipos.filter((t) => t.nome.toLowerCase().includes(q.trim().toLowerCase()))
  const largura = 260
  const left = Math.min(popover.x, window.innerWidth - largura - 10)
  const top = Math.min(popover.y + 4, window.innerHeight - 340)
  return (
    <div ref={ref} style={{ position: 'fixed', left, top, width: largura, zIndex: 3000, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.18)', padding: 8 }}>
      <input autoFocus placeholder="Buscar obrigação" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%', boxSizing: 'border-box', marginBottom: 6 }} />
      <label style={{ fontSize: 11, color: 'var(--text2)', display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
        <input type="checkbox" checked={todosMeses} onChange={(e) => setTodosMeses(e.target.checked)} /> Também nos meses seguintes da grade
      </label>
      <div style={{ maxHeight: 240, overflowY: 'auto' }}>
        {lista.map((t) => {
          const tem = ja.has(t.id)
          return (
            <div key={t.id} onClick={() => { if (!tem || todosMeses) onEscolher(t.id, todosMeses) }}
              style={{ padding: '5px 6px', borderRadius: 5, fontSize: 12, cursor: tem && !todosMeses ? 'default' : 'pointer', opacity: tem && !todosMeses ? 0.45 : 1, display: 'flex', justifyContent: 'space-between', gap: 6 }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface2)' }} onMouseLeave={(e) => { e.currentTarget.style.background = 'none' }}>
              <span>{t.nome}</span>
              <span style={{ fontSize: 10, color: 'var(--text3)' }}>{tem ? 'na célula' : t.departamentos?.nome}</span>
            </div>
          )
        })}
        {lista.length === 0 && <div style={{ fontSize: 12, color: 'var(--text3)', padding: 6 }}>Nenhum tipo encontrado</div>}
      </div>
    </div>
  )
}
