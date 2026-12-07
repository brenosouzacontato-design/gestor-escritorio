import { useEffect, useMemo, useState } from 'react'
import { CheckIcon, UserIcon, InboxIcon } from 'lucide-react'
import { COR_ROXO } from '../../components/TrilhaProgresso'
import { trilhaEmpresa, guiasPorEmpresa, ETAPAS_TRILHA } from '../../lib/trilhaFechamento'
import { pendenciasEmpresa, faltaEntregarEmpresa, ordenarAndamento, ORDENS_ANDAMENTO } from '../../lib/andamentoFechamento'
import { listarGuias } from '../entregas/entregasApi'

// Visão Andamento do Fechamento (única visão da tela, em Empresas.jsx): uma
// linha por empresa com a etapa do mês, o quanto já foi feito, as obrigações
// pendentes e as guias prontas que falta entregar — as duas em ordem de
// vencimento (src/lib/andamentoFechamento.js). Clicar na empresa abre a aba
// dela (EmpresaAbaPage), com a lista completa.

const COLUNAS = '240px 140px 100px minmax(340px, 1.3fr) minmax(280px, 1fr) 64px'
const MAX_PEND = 3
const MAX_ENT = 2
const COR_ETAPA = ['var(--text3)', 'var(--warn)', COR_ROXO, 'var(--ok)', 'var(--ok)', '#2563EB']
const TOM = {
  vencida: { cor: 'var(--danger)', bg: 'var(--danger-dim)' },
  breve: { cor: 'var(--warn)', bg: 'var(--warn-dim)' },
  cliente: { cor: COR_ROXO, bg: 'rgba(124,58,237,.12)' },
  prazo: { cor: 'var(--text2)', bg: 'var(--surface2)' },
}
const REGIME = { 'Lucro Presumido': 'LP', 'Lucro Real': 'LR' }
const CHAVE_ORDEM = 'fechamento-andamento-ordem'

const dataCurta = (d) => (d ? String(d).slice(0, 10).split('-').reverse().slice(0, 2).join('/') : '')

function quandoPendencia(p) {
  if (p.dias == null) return p.vencida ? 'vencida' : 'sem data'
  if (p.dias < 0) return `venceu há ${-p.dias}d`
  if (p.dias === 0) return 'vence hoje'
  if (p.dias <= 3) return `em ${p.dias}d`
  return dataCurta(p.vencimento)
}

function Chip({ cor, bg, contorno, title, children }) {
  return (
    <span title={title} style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, borderRadius: 99,
      padding: '3px 9px', whiteSpace: 'nowrap', color: cor, background: contorno ? 'var(--surface)' : bg,
      boxShadow: contorno ? `inset 0 0 0 1.5px ${cor}` : 'none' }}>
      {children}
    </span>
  )
}

function BotaoFiltro({ ativo, onClick, children, title }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={ativo} title={title}
      style={{ borderRadius: 99, padding: '5px 11px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer',
        border: `1px solid ${ativo ? 'var(--text1)' : 'var(--border)'}`, background: ativo ? 'var(--text1)' : 'var(--surface)',
        color: ativo ? 'var(--surface)' : 'var(--text2)' }}>
      {children}
    </button>
  )
}

function Legenda({ cor, contorno, children }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
      <span style={{ width: 9, height: 9, borderRadius: 99, background: contorno ? 'transparent' : cor, boxShadow: contorno ? `inset 0 0 0 2px ${cor}` : 'none' }} />
      {children}
    </span>
  )
}

export default function AndamentoFechamento({ rows, obrigacoes, compSel, statusGeral, onAbrir, onMudarStatusGeral }) {
  const [guias, setGuias] = useState([])
  const [erroGuias, setErroGuias] = useState(null)
  const [ordem, setOrdem] = useState(() => (ORDENS_ANDAMENTO[localStorage.getItem(CHAVE_ORDEM)] ? localStorage.getItem(CHAVE_ORDEM) : 'venc'))
  const [esconderFinalizadas, setEsconderFinalizadas] = useState(false)
  const [soEntregaPendente, setSoEntregaPendente] = useState(false)

  useEffect(() => {
    let vivo = true
    setGuias([])
    listarGuias(compSel)
      .then((g) => { if (vivo) { setGuias(g); setErroGuias(null) } })
      .catch((e) => { if (vivo) setErroGuias(e.message) })
    return () => { vivo = false }
  }, [compSel])

  const escolherOrdem = (id) => { setOrdem(id); try { localStorage.setItem(CHAVE_ORDEM, id) } catch { /* sem localStorage */ } }

  const linhas = useMemo(() => {
    const hoje = new Date()
    const porEmpresa = guiasPorEmpresa(guias)
    return rows.map(({ c }) => {
      const obs = obrigacoes.filter((o) => o.cliente_id === c.id && o.competencia === compSel)
      const guiasEmp = porEmpresa[c.id] || []
      const status = statusGeral(c.id)
      const trilha = trilhaEmpresa({ obrigacoes: obs, guias: guiasEmp, marcadoConcluido: status === 'entregue', aguardando: status === 'aguardando_cliente' })
      return {
        c, nome: c.nome, status, trilha,
        pct: trilha.total > 0 ? Math.round((trilha.feitas / trilha.total) * 100) : 0,
        pendencias: pendenciasEmpresa(obs, hoje),
        faltaEntregar: faltaEntregarEmpresa(guiasEmp, hoje),
        guiasTotal: guiasEmp.length,
      }
    })
  }, [rows, obrigacoes, compSel, guias, statusGeral])

  const visiveis = useMemo(() => ordenarAndamento(
    linhas.filter((l) => (!esconderFinalizadas || l.trilha.etapa < 4) && (!soEntregaPendente || l.faltaEntregar.length > 0)),
    ordem,
  ), [linhas, ordem, esconderFinalizadas, soEntregaPendente])

  const comPendencia = linhas.filter((l) => l.pendencias.length > 0).length
  const comEntrega = linhas.filter((l) => l.faltaEntregar.length > 0).length
  const guiasProntas = linhas.reduce((n, l) => n + l.faltaEntregar.length, 0)
  const HEAD = { fontSize: 10.5, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: 0.4 }

  if (rows.length === 0) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13, flex: 1 }}>Nenhuma empresa encontrada</div>

  return (
    <div style={{ flex: 1, overflow: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 12, color: 'var(--text2)', marginRight: 6 }}>
          <b style={{ color: 'var(--text1)' }}>{linhas.length}</b> empresas · <b style={{ color: 'var(--text1)' }}>{comPendencia}</b> com obrigações pendentes · <b style={{ color: 'var(--ok)' }}>{guiasProntas}</b> guia{guiasProntas !== 1 ? 's' : ''} pronta{guiasProntas !== 1 ? 's' : ''} para entregar
        </span>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text3)', marginLeft: 'auto' }}>Ordenar:</span>
        {Object.entries(ORDENS_ANDAMENTO).map(([id, o]) => (
          <BotaoFiltro key={id} ativo={ordem === id} onClick={() => escolherOrdem(id)}>{o.rotulo}</BotaoFiltro>
        ))}
        <span style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 2px' }} />
        <BotaoFiltro ativo={esconderFinalizadas} onClick={() => setEsconderFinalizadas((v) => !v)} title="Esconde as empresas com as guias já entregues">Esconder finalizadas</BotaoFiltro>
        <BotaoFiltro ativo={soEntregaPendente} onClick={() => setSoEntregaPendente((v) => !v)}>Só com entrega pendente ({comEntrega})</BotaoFiltro>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 11.5, color: 'var(--text2)' }}>
        <Legenda cor="var(--danger)">Vencida</Legenda>
        <Legenda cor="var(--warn)">Vence em até 3 dias</Legenda>
        <Legenda cor={COR_ROXO}>Com o cliente</Legenda>
        <Legenda cor="var(--text3)">No prazo</Legenda>
        <Legenda cor="var(--ok)" contorno>Pronta, falta entregar</Legenda>
        {erroGuias && <span style={{ color: 'var(--text3)' }} title={erroGuias}>· Guias indisponíveis agora: a coluna de entregas pode estar incompleta.</span>}
      </div>

      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', overflowX: 'auto' }}>
        <div style={{ display: 'grid', gridTemplateColumns: COLUNAS, gap: 16, padding: '10px 14px', minWidth: 1220, borderBottom: '1px solid var(--border)', background: 'var(--surface2)' }}>
          <span style={HEAD}>Empresa</span><span style={HEAD}>Etapa</span><span style={HEAD}>Feitas</span>
          <span style={HEAD}>Pendentes, por vencimento</span><span style={HEAD}>Prontas, falta entregar</span><span style={{ ...HEAD, textAlign: 'right' }}>Ações</span>
        </div>
        {visiveis.length === 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--text3)', fontSize: 12, padding: '22px 0' }}>
            <InboxIcon size={18} /> Nenhuma empresa com esse filtro
          </div>
        )}
        {visiveis.map((l) => <LinhaAndamento key={l.c.id} l={l} onAbrir={onAbrir} onMudarStatusGeral={onMudarStatusGeral} />)}
      </div>
      <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text3)' }}>
        Clique na empresa para abrir em uma aba, com todas as pendências e guias. Guias e aberturas vêm da Central de Entregas.
      </p>
    </div>
  )
}

function LinhaAndamento({ l, onAbrir, onMudarStatusGeral }) {
  const { c, trilha, pct, pendencias, faltaEntregar, status, guiasTotal } = l
  const entregue = status === 'entregue'
  const aguardando = status === 'aguardando_cliente'
  const temVencida = pendencias.some((p) => p.tom === 'vencida')
  const corPct = temVencida ? 'var(--danger)' : pct === 100 ? 'var(--ok)' : 'var(--warn)'
  const etapa = trilha.etapa
  const restoPend = pendencias.slice(MAX_PEND)
  const restoEnt = faltaEntregar.slice(MAX_ENT)
  const vazioEnt = guiasTotal === 0 ? 'Sem guias anexadas' : 'Todas entregues'
  const parar = (e) => e.stopPropagation()

  return (
    <div role="button" tabIndex={0} onClick={() => onAbrir(c)} onKeyDown={(e) => { if (e.key === 'Enter') onAbrir(c) }}
      title={`Abrir ${c.nome} em uma aba`}
      style={{ display: 'grid', gridTemplateColumns: COLUNAS, gap: 16, alignItems: 'center', padding: '10px 14px', minWidth: 1220, cursor: 'pointer',
        borderBottom: '1px solid var(--border)', boxShadow: `inset 3px 0 0 ${temVencida ? 'var(--danger)' : 'transparent'}` }}
      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface2)' }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}>

      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span title={c.nome} style={{ fontSize: 13, fontWeight: 700, color: 'var(--text1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.nome}</span>
          <span title={c.regime || 'Simples Nacional'} style={{ flexShrink: 0, fontSize: 9.5, fontWeight: 800, borderRadius: 4, padding: '1px 5px', color: '#2563EB', background: 'rgba(37,99,235,.12)' }}>
            {REGIME[c.regime] || 'SN'}
          </span>
        </span>
        <span style={{ fontSize: 11.5, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {[c.responsavel, c.carteira].filter(Boolean).join(' · ') || '—'}
        </span>
      </span>

      <span style={{ display: 'flex', flexDirection: 'column', gap: 5 }} title={trilha.vazia ? 'Sem obrigações na competência' : ETAPAS_TRILHA[etapa].rotulo}>
        <span style={{ display: 'grid', gridTemplateColumns: `repeat(${ETAPAS_TRILHA.length}, minmax(0, 1fr))`, gap: 3, opacity: trilha.vazia ? 0.45 : 1 }}>
          {ETAPAS_TRILHA.map((e, i) => (
            <span key={e.id} style={{ height: 5, borderRadius: 99, background: i <= etapa && !trilha.vazia ? COR_ETAPA[etapa] : 'var(--surface3)' }} />
          ))}
        </span>
        <span style={{ fontSize: 11.5, fontWeight: 600, color: trilha.vazia ? 'var(--text3)' : COR_ETAPA[etapa] }}>
          {trilha.vazia ? 'Sem obrigações' : ETAPAS_TRILHA[etapa].rotulo}
        </span>
      </span>

      <span style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ fontSize: 12, color: 'var(--text2)' }}>
          <b style={{ color: corPct, fontSize: 13 }}>{trilha.total > 0 ? `${pct}%` : '—'}</b>{trilha.total > 0 ? ` · ${trilha.feitas}/${trilha.total}` : ''}
        </span>
        <span style={{ height: 4, background: 'var(--surface3)', borderRadius: 99, overflow: 'hidden' }}>
          <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: corPct, borderRadius: 99 }} />
        </span>
      </span>

      <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
        {pendencias.length === 0
          ? <span style={{ fontSize: 12, fontWeight: 600, color: trilha.total ? 'var(--ok)' : 'var(--text3)' }}>{trilha.total ? 'Nenhuma pendente' : '—'}</span>
          : pendencias.slice(0, MAX_PEND).map((p) => (
            <Chip key={p.id} {...TOM[p.tom]} title={`${p.titulo}${p.vencimento ? ` · vence ${dataCurta(p.vencimento)}` : ''}${p.cliente ? ' · com o cliente' : ''}`}>
              <b>{p.titulo}</b><span style={{ opacity: 0.85 }}>{quandoPendencia(p)}</span>
            </Chip>
          ))}
        {restoPend.length > 0 && (
          <Chip cor="var(--text2)" bg="var(--surface2)" title={restoPend.map((p) => `${p.titulo} · ${quandoPendencia(p)}`).join('\n')}>+{restoPend.length}</Chip>
        )}
      </span>

      <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
        {faltaEntregar.length === 0
          ? <span style={{ fontSize: 12, fontWeight: 600, color: guiasTotal ? 'var(--ok)' : 'var(--text3)' }}>{vazioEnt}</span>
          : faltaEntregar.slice(0, MAX_ENT).map((g) => (
            <Chip key={g.id} cor={g.falhou ? 'var(--danger)' : 'var(--ok)'} contorno title={g.falhou ? `Envio falhou: ${g.erro}` : `${g.titulo} · pronta, falta entregar`}>
              <b>{g.titulo}</b><span style={{ opacity: 0.85 }}>{g.falhou ? 'envio falhou' : g.vencimento ? `vence ${dataCurta(g.vencimento)}` : 'pronta'}</span>
            </Chip>
          ))}
        {restoEnt.length > 0 && (
          <Chip cor="var(--ok)" bg="var(--ok-dim)" title={restoEnt.map((g) => g.titulo).join('\n')}>+{restoEnt.length}</Chip>
        )}
      </span>

      <span style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
        {!entregue && (
          <button type="button" onClick={(e) => { parar(e); onMudarStatusGeral(c.id, aguardando ? 'a_entregar' : 'aguardando_cliente') }}
            onKeyDown={parar} aria-pressed={aguardando} aria-label={aguardando ? 'Não está mais aguardando o cliente' : 'Marcar como aguardando cliente'}
            title={aguardando ? 'Não está mais aguardando o cliente' : 'Marcar como aguardando cliente'}
            style={{ width: 28, height: 28, borderRadius: 7, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: `1px solid ${aguardando ? COR_ROXO : 'var(--border)'}`, background: aguardando ? 'rgba(124,58,237,.12)' : 'var(--surface2)', color: aguardando ? COR_ROXO : 'var(--text3)' }}>
            <UserIcon size={13} />
          </button>
        )}
        <button type="button" onClick={(e) => { parar(e); onMudarStatusGeral(c.id, entregue ? 'a_entregar' : 'entregue') }}
          onKeyDown={parar} aria-pressed={entregue} aria-label={entregue ? 'Voltar para em andamento' : 'Marcar como concluído'}
          title={entregue ? 'Voltar para em andamento' : 'Marcar como concluído'}
          style={{ width: 28, height: 28, borderRadius: 7, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
            border: `1px solid ${entregue ? 'var(--ok)' : 'var(--border)'}`, background: entregue ? 'var(--ok)' : 'var(--surface2)', color: entregue ? '#fff' : 'var(--text3)' }}>
          <CheckIcon size={13} strokeWidth={3} />
        </button>
      </span>
    </div>
  )
}
