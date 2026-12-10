import { useEffect, useMemo, useState } from 'react'
import {
  CheckIcon, UserIcon, InboxIcon, CircleDashedIcon, HourglassIcon, CheckCircle2Icon,
  ListChecksIcon, ClipboardCheckIcon, SendIcon, EyeIcon,
} from 'lucide-react'
import { useStore } from '../../store'
import { trilhaEmpresa, guiasPorEmpresa } from '../../lib/trilhaFechamento'
import {
  pendenciasEmpresa, faltaEntregarEmpresa, ordenarAndamento, ORDENS_ANDAMENTO,
  contagensFechamento, tarefaDaCompetencia,
} from '../../lib/andamentoFechamento'
import { listarGuias } from '../entregas/entregasApi'

// Visão em linha do Fechamento (única visão da tela, em Empresas.jsx): uma
// linha por empresa com o status geral primeiro e, em seguida, quanto já foi
// feito de atividades (tarefas), obrigações, documentos entregues ao cliente e
// documentos que ele visualizou — ícone, contagem e uma barrinha de progresso.
// A lista vem ordenada pelo status geral (a entregar, aguardando, entregue).
// Clicar na linha abre a aba da empresa (EmpresaAbaPage).
//
// Largura: a lista é um container (styles.css, .fech-*). Quando a tela fica
// estreita (abas lado a lado, tablet), as colunas somem nesta ordem: docs
// vistos, docs entregues, obrigações e ações; o status vira só o ícone. Nome da
// empresa e atividades aparecem sempre.

const CHAVE_ORDEM = 'fechamento-andamento-ordem'

const STATUS = {
  a_entregar: { rotulo: 'A entregar', Icon: CircleDashedIcon },
  aguardando_cliente: { rotulo: 'Aguardando cliente', Icon: HourglassIcon },
  entregue: { rotulo: 'Entregue', Icon: CheckCircle2Icon },
}

const COLUNAS = [
  { id: 'atividades', rotulo: 'Atividades', curto: 'Atividades', Icon: ListChecksIcon, classe: 'fech-c-at', frase: 'concluídas' },
  { id: 'obrigacoes', rotulo: 'Obrigações', curto: 'Obrigações', Icon: ClipboardCheckIcon, classe: 'fech-c-ob', frase: 'concluídas' },
  { id: 'docsEntregues', rotulo: 'Documentos entregues', curto: 'Docs entregues', Icon: SendIcon, classe: 'fech-c-de', frase: 'entregues ao cliente' },
  { id: 'docsVistos', rotulo: 'Documentos visualizados', curto: 'Docs vistos', Icon: EyeIcon, classe: 'fech-c-dv', frase: 'visualizados pelo cliente' },
]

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

// Selo do status geral; na lista estreita fica só o ícone (.fech-status-rotulo some)
function SeloStatus({ status, children }) {
  const { rotulo, Icon } = STATUS[status] || STATUS.a_entregar
  return (
    <span className={`fech-status fech-st-${status}`} title={rotulo}>
      <Icon size={15} aria-hidden="true" />
      {children ?? <span className="fech-status-rotulo">{rotulo}</span>}
    </span>
  )
}

// Ícone + contagem em cima, barrinha embaixo. Tudo feito: ícone de ok e só o total.
function Progresso({ col, valor, detalhe }) {
  const [feitas, total] = valor
  const ok = total > 0 && feitas === total
  const pct = total ? Math.round((feitas / total) * 100) : 0
  const nivel = ok ? 'ok' : pct < 40 ? 'baixo' : 'meio'
  const Icon = ok ? CheckCircle2Icon : col.Icon
  const titulo = total === 0 ? `${col.rotulo}: nenhum na competência`
    : `${col.rotulo}: ${feitas} de ${total} ${col.frase}${detalhe ? `\n${detalhe}` : ''}`
  return (
    <span className={`fech-prog ${col.classe}`} title={titulo}>
      <span className={`fech-prog-num ${total === 0 ? 'vazio' : ''}`}>
        <Icon size={18} strokeWidth={2.4} aria-hidden="true" className={ok ? 'fech-ok' : ''} />
        {total === 0 ? '—' : ok ? total : `${feitas}/${total}`}
      </span>
      <span className="fech-barra" style={{ visibility: total ? 'visible' : 'hidden' }}>
        <span className={`fech-barra-${nivel}`} style={{ width: `${pct}%` }} />
      </span>
    </span>
  )
}

export default function AndamentoFechamento({ rows, obrigacoes, compSel, statusGeral, onAbrir, onMudarStatusGeral }) {
  const tarefas = useStore((s) => s.tarefas || [])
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
    const tarefasComp = tarefas.filter((t) => tarefaDaCompetencia(t, compSel))
    return rows.map(({ c }) => {
      const obs = obrigacoes.filter((o) => o.cliente_id === c.id && o.competencia === compSel)
      const tfs = tarefasComp.filter((t) => t.cliente_id === c.id)
      const guiasEmp = porEmpresa[c.id] || []
      const status = statusGeral(c.id)
      const trilha = trilhaEmpresa({ obrigacoes: obs, guias: guiasEmp, marcadoConcluido: status === 'entregue', aguardando: status === 'aguardando_cliente' })
      return {
        c, nome: c.nome, status, trilha,
        pct: trilha.total > 0 ? Math.round((trilha.feitas / trilha.total) * 100) : 0,
        pendencias: pendenciasEmpresa(obs, hoje),
        faltaEntregar: faltaEntregarEmpresa(guiasEmp, hoje),
        contagens: contagensFechamento({ obrigacoes: obs, tarefas: tfs, guias: guiasEmp }),
        tarefasAbertas: tfs.filter((t) => !t.concluida).map((t) => t.titulo),
      }
    })
  }, [rows, obrigacoes, tarefas, compSel, guias, statusGeral])

  const visiveis = useMemo(() => ordenarAndamento(
    linhas.filter((l) => (!esconderFinalizadas || l.trilha.etapa < 4) && (!soEntregaPendente || l.faltaEntregar.length > 0)),
    ordem,
  ), [linhas, ordem, esconderFinalizadas, soEntregaPendente])

  const porStatus = (s) => linhas.filter((l) => l.status === s).length
  const comEntrega = linhas.filter((l) => l.faltaEntregar.length > 0).length

  if (rows.length === 0) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13, flex: 1 }}>Nenhuma empresa encontrada</div>

  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        {Object.keys(STATUS).map((s) => (
          <SeloStatus key={s} status={s}>{STATUS[s].rotulo}: <b>{porStatus(s)}</b></SeloStatus>
        ))}
        <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text3)', marginLeft: 'auto' }}>Ordenar:</span>
        {Object.entries(ORDENS_ANDAMENTO).map(([id, o]) => (
          <BotaoFiltro key={id} ativo={ordem === id} onClick={() => escolherOrdem(id)}>{o.rotulo}</BotaoFiltro>
        ))}
        <span style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 2px' }} />
        <BotaoFiltro ativo={esconderFinalizadas} onClick={() => setEsconderFinalizadas((v) => !v)} title="Esconde as empresas com as guias já entregues">Esconder finalizadas</BotaoFiltro>
        <BotaoFiltro ativo={soEntregaPendente} onClick={() => setSoEntregaPendente((v) => !v)}>Só com entrega pendente ({comEntrega})</BotaoFiltro>
      </div>
      {erroGuias && <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text3)' }} title={erroGuias}>Guias indisponíveis agora: as colunas de documentos podem estar incompletas.</p>}

      <div className="fech-lista">
        <div className="fech-linha fech-cabecalho">
          <span className="fech-c-st"><span className="fech-status-rotulo">Status geral</span></span>
          <span>Empresa</span>
          {COLUNAS.map((col) => <span key={col.id} className={col.classe} title={col.rotulo}>{col.curto}</span>)}
          <span className="fech-c-acoes" style={{ textAlign: 'right' }}>Ações</span>
        </div>
        {visiveis.length === 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--text3)', fontSize: 12, padding: '22px 0' }}>
            <InboxIcon size={18} /> Nenhuma empresa com esse filtro
          </div>
        )}
        {visiveis.map((l) => <LinhaFechamento key={l.c.id} l={l} onAbrir={onAbrir} onMudarStatusGeral={onMudarStatusGeral} />)}
      </div>
      <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text3)' }}>
        Clique na linha para abrir a empresa em uma aba. Documentos são as guias da competência na Central de Entregas.
      </p>
    </div>
  )
}

function LinhaFechamento({ l, onAbrir, onMudarStatusGeral }) {
  const { c, status, contagens, pendencias, faltaEntregar, tarefasAbertas } = l
  const entregue = status === 'entregue'
  const aguardando = status === 'aguardando_cliente'
  const parar = (e) => e.stopPropagation()
  const lista = (itens) => (itens.length ? `Pendentes: ${itens.slice(0, 6).join(', ')}${itens.length > 6 ? ` e mais ${itens.length - 6}` : ''}` : '')
  const detalhe = {
    atividades: lista(tarefasAbertas),
    obrigacoes: lista(pendencias.map((p) => p.titulo)),
    docsEntregues: faltaEntregar.length ? `Falta entregar: ${faltaEntregar.slice(0, 6).map((g) => g.titulo).join(', ')}` : '',
  }

  return (
    <div role="button" tabIndex={0} className={`fech-linha fech-item fech-faixa-${status}`}
      onClick={() => onAbrir(c)} onKeyDown={(e) => { if (e.key === 'Enter') onAbrir(c) }}
      title={`Abrir ${c.nome} em uma aba`}>
      <span className="fech-c-st"><SeloStatus status={status} /></span>
      <span className="fech-nome">
        <b title={c.nome}>{c.nome}</b>
        <small>{[c.responsavel, c.carteira].filter(Boolean).join(' · ') || ' '}</small>
      </span>
      {COLUNAS.map((col) => <Progresso key={col.id} col={col} valor={contagens[col.id]} detalhe={detalhe[col.id]} />)}
      <span className="fech-c-acoes">
        {!entregue && (
          <button type="button" onClick={(e) => { parar(e); onMudarStatusGeral(c.id, aguardando ? 'a_entregar' : 'aguardando_cliente') }}
            onKeyDown={parar} aria-pressed={aguardando} className={`fech-acao ${aguardando ? 'ativo-aguardando' : ''}`}
            aria-label={aguardando ? 'Não está mais aguardando o cliente' : 'Marcar como aguardando cliente'}
            title={aguardando ? 'Não está mais aguardando o cliente' : 'Marcar como aguardando cliente'}>
            <UserIcon size={13} />
          </button>
        )}
        <button type="button" onClick={(e) => { parar(e); onMudarStatusGeral(c.id, entregue ? 'a_entregar' : 'entregue') }}
          onKeyDown={parar} aria-pressed={entregue} className={`fech-acao ${entregue ? 'ativo-entregue' : ''}`}
          aria-label={entregue ? 'Voltar para a entregar' : 'Marcar como entregue'}
          title={entregue ? 'Voltar para a entregar' : 'Marcar como entregue'}>
          <CheckIcon size={13} strokeWidth={3} />
        </button>
      </span>
    </div>
  )
}
