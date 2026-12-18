import { useEffect, useMemo, useState } from 'react'
import { CheckIcon, FileTextIcon, InboxIcon, PauseIcon, XIcon } from 'lucide-react'
import RelatorioPendenciasModal from './RelatorioPendenciasModal'
import { guiasPorEmpresa } from '../../lib/trilhaFechamento'
import {
  ETAPAS_FECHAMENTO, indiceEtapa, resumoEmpresa, ultimaMudanca, diasUteisDoMes, concluidasRecentes,
} from '../../lib/andamentoFechamento'
import { listarGuias } from '../entregas/entregasApi'

// Fechamento (única visão da tela, em Empresas.jsx), com uma régua só:
//   A fazer → Em produção → Pronto → Entregue → Visto
// calculada das obrigações da competência e das guias da Central de Entregas
// (ver resumoEmpresa em src/lib/andamentoFechamento.js). "Aguardando cliente"
// é um sinal de bloqueio, não uma etapa.
//
// Em cima, congelados: o ritmo do mês, o funil de etapas e os alertas — os
// dois últimos filtram a lista ao clicar. Embaixo, rolando: a lista por empresa
// (etapa, progresso, o que falta, última mudança) ou a matriz empresa ×
// obrigação. Clicar numa empresa abre a aba dela.

const CHAVE_VISAO = 'fechamento-visao'
const MAX_FALTAM = 3

const ALERTAS = [
  { id: 'vencidas', rotulo: (n) => `${n === 1 ? 'obrigação vencida' : 'obrigações vencidas'}`, tom: 'vencida', conta: (l) => l.r.vencidas },
  { id: 'breve', rotulo: () => 'vencem em até 3 dias', tom: 'breve', conta: (l) => l.r.breve },
  { id: 'falhas', rotulo: (n) => `${n === 1 ? 'envio com falha' : 'envios com falha'}`, tom: 'falhou', conta: (l) => l.r.falhas },
  { id: 'aguardando', rotulo: (n) => `${n === 1 ? 'empresa aguardando' : 'empresas aguardando'} cliente`, tom: 'aguardando', conta: (l) => (l.aguardando ? 1 : 0) },
  { id: 'sem', rotulo: (n) => `${n === 1 ? 'empresa' : 'empresas'} sem obrigação`, tom: 'prazo', conta: (l) => (l.r.etapa == null ? 1 : 0) },
]

// Texto da célula da matriz por estado (o tom vem da classe .fech-cel-<estado>)
const CELULA = {
  na: '—', pendente: 'Pendente', vencida: 'Vencida', concluida: 'Concluída',
  pronta: 'Pronta', falhou: 'Falhou', enviada: 'Enviada', vista: 'Vista',
}
const DICA_CELULA = {
  na: 'Não se aplica', concluida: 'Concluída, sem guia para enviar', pronta: 'Guia anexada, falta enviar ao cliente',
  falhou: 'O envio da guia falhou', enviada: 'Guia enviada, o cliente ainda não abriu', vista: 'O cliente abriu a guia',
}

// Dica da célula enviada/vista: por onde chegou, quando, e quando o cliente viu
function dicaEntrega(i) {
  if (i.estado !== 'enviada' && i.estado !== 'vista') return ''
  const partes = [i.viaPainel ? 'Entregue pelo painel' : 'Enviada ao cliente']
  if (i.entregueEm) partes[0] += ` (${quandoCurto(i.entregueEm)})`
  partes.push(i.estado === 'vista' ? `cliente viu${i.vistaEm ? ` (${quandoCurto(i.vistaEm)})` : ''}` : 'o cliente ainda não abriu')
  return partes.join(' · ')
}

// "hoje, 09:40" · "ontem, 17:02" · "12/12"
function quandoCurto(iso, agora = new Date()) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const dia = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const dif = Math.round((dia(agora) - dia(d)) / 86400000)
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  if (dif === 0) return `hoje, ${hora}`
  if (dif === 1) return `ontem, ${hora}`
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0)

// todosClientes: todas as empresas (sem a busca e a carteira da tela) — o
// relatório de pendências escolhe a carteira por conta própria.
export default function AndamentoFechamento({ rows, todosClientes, carteiraAtual = 'todas', obrigacoes, compSel, statusGeral, entregaEm, onAbrir, onMudarStatusGeral }) {
  const [relatorioAberto, setRelatorioAberto] = useState(false)
  const [guias, setGuias] = useState([])
  const [erroGuias, setErroGuias] = useState(null)
  // Até as guias chegarem, obrigação concluída parece "entregue": os números esperam
  const [guiasCarregadas, setGuiasCarregadas] = useState(false)
  const [visao, setVisao] = useState(() => (localStorage.getItem(CHAVE_VISAO) === 'matriz' ? 'matriz' : 'lista'))
  const [filtro, setFiltro] = useState(null) // { tipo: 'etapa' | 'alerta', id }

  useEffect(() => {
    let vivo = true
    setGuias([])
    setGuiasCarregadas(false)
    listarGuias(compSel)
      .then((g) => { if (vivo) { setGuias(g); setErroGuias(null) } })
      .catch((e) => { if (vivo) setErroGuias(e.message) })
      .finally(() => { if (vivo) setGuiasCarregadas(true) })
    return () => { vivo = false }
  }, [compSel])
  useEffect(() => { setFiltro(null) }, [compSel])

  const escolherVisao = (v) => { setVisao(v); try { localStorage.setItem(CHAVE_VISAO, v) } catch { /* sem localStorage */ } }
  const alternarFiltro = (tipo, id) => setFiltro((f) => (f && f.tipo === tipo && f.id === id ? null : { tipo, id }))

  const linhasTodas = useMemo(() => {
    const hoje = new Date()
    const porEmpresa = guiasPorEmpresa(guias)
    return (todosClientes || rows.map(({ c }) => c)).map((c) => {
      const obs = obrigacoes.filter((o) => o.cliente_id === c.id && o.competencia === compSel)
      const guiasEmp = porEmpresa[c.id] || []
      const status = statusGeral(c.id)
      const r = resumoEmpresa({ obrigacoes: obs, guias: guiasEmp, marcadoEntregue: status === 'entregue', hoje })
      return {
        c, nome: c.nome, status, r, obs, guias: guiasEmp,
        aguardando: status === 'aguardando_cliente',
        ultima: ultimaMudanca({ obrigacoes: obs, guias: guiasEmp, statusEm: entregaEm?.get?.(c.id) }),
      }
    })
  }, [todosClientes, rows, obrigacoes, compSel, guias, statusGeral, entregaEm])
  const linhas = useMemo(() => {
    const porId = new Map(linhasTodas.map((l) => [l.c.id, l]))
    return rows.map(({ c }) => porId.get(c.id)).filter(Boolean)
  }, [linhasTodas, rows])

  const passa = (l) => {
    if (!filtro) return true
    if (filtro.tipo === 'etapa') return l.r.etapa === filtro.id
    return (ALERTAS.find((a) => a.id === filtro.id)?.conta(l) || 0) > 0
  }
  const ordemEtapa = (l) => (l.r.etapa == null ? 99 : indiceEtapa(l.r.etapa))
  const visiveis = linhas.filter(passa).sort((a, b) =>
    ordemEtapa(a) - ordemEtapa(b) || b.r.urgencia - a.r.urgencia
    || (a.r.faltam[0]?.dias ?? Infinity) - (b.r.faltam[0]?.dias ?? Infinity)
    || String(a.nome).localeCompare(String(b.nome)))

  // Ritmo do mês
  const soma = (k) => linhas.reduce((s, l) => s + l.r[k], 0)
  const total = soma('total')
  const [diaUtil, diasUteis] = diasUteisDoMes(new Date())
  const recentes = useMemo(() => concluidasRecentes(obrigacoes.filter((o) => o.competencia === compSel)), [obrigacoes, compSel])
  const ritmo = [
    { id: 'prontas', rotulo: 'prontas', valor: soma('prontas'), classe: 'fech-seg-pronta' },
    { id: 'entregues', rotulo: 'enviadas ao cliente', valor: soma('entregues'), classe: 'fech-seg-enviada' },
    { id: 'vistas', rotulo: 'vistas pelo cliente', valor: soma('vistas'), classe: 'fech-seg-vista' },
  ]

  const rotuloFiltro = !filtro ? '' : filtro.tipo === 'etapa'
    ? ETAPAS_FECHAMENTO.find((e) => e.id === filtro.id)?.rotulo
    : ALERTAS.find((a) => a.id === filtro.id)?.rotulo(2)

  if (rows.length === 0) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)', fontSize: 13, flex: 1 }}>Nenhuma empresa encontrada</div>

  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="fech-topo">
        <section className="fech-ritmo" aria-label="Ritmo do mês">
          <div className="fech-ritmo-item">
            <span className="fech-ritmo-rotulo">Ritmo do mês</span>
            <b className="fech-ritmo-dia">Dia útil {diaUtil} de {diasUteis}</b>
            <span className="fech-barra"><span className="fech-seg-tempo" style={{ width: `${pct(diaUtil, diasUteis)}%` }} /></span>
            <small>{recentes.hoje} concluída{recentes.hoje !== 1 ? 's' : ''} hoje · {recentes.semana} em 7 dias</small>
          </div>
          {ritmo.map((m) => (
            <div key={m.id} className="fech-ritmo-item" title={`${m.valor} de ${total} obrigações ${m.rotulo}`}>
              <span><b className="fech-ritmo-pct">{guiasCarregadas || m.id === 'prontas' ? `${pct(m.valor, total)}%` : '…'}</b> <span className="fech-ritmo-nome">{m.rotulo}</span></span>
              <span className="fech-barra"><span className={m.classe} style={{ width: `${pct(m.valor, total)}%` }} /></span>
              <small>{m.valor} de {total} obrigações</small>
            </div>
          ))}
        </section>

        <div className="fech-funil" role="group" aria-label="Filtrar por etapa">
          {ETAPAS_FECHAMENTO.map((e, i) => {
            const ativo = filtro?.tipo === 'etapa' && filtro.id === e.id
            const qtd = linhas.filter((l) => l.r.etapa === e.id).length
            return (
              <button key={e.id} type="button" className={`fech-etapa ${ativo ? 'ativo' : ''}`} aria-pressed={ativo}
                onClick={() => alternarFiltro('etapa', e.id)} title={`${e.rotulo}: ${e.desc}. Clique para filtrar.`}>
                <span className="fech-etapa-nome"><i className={`fech-ponto fech-et-${e.id}`} />{i + 1} · {e.rotulo}</span>
                <b>{guiasCarregadas ? qtd : '…'}</b>
                <small>{e.desc}</small>
              </button>
            )
          })}
        </div>

        <div className="fech-alertas">
          <span className="fech-alertas-rotulo">Atenção:</span>
          {ALERTAS.map((a) => {
            const qtd = linhas.reduce((s, l) => s + a.conta(l), 0)
            if (!qtd && a.id === 'sem') return null
            const ativo = filtro?.tipo === 'alerta' && filtro.id === a.id
            return (
              <button key={a.id} type="button" className={`fech-alerta fech-tom-${a.tom} ${ativo ? 'ativo' : ''} ${qtd ? '' : 'zerado'}`}
                aria-pressed={ativo} disabled={!qtd} onClick={() => alternarFiltro('alerta', a.id)}>
                {qtd} {a.rotulo(qtd)}
              </button>
            )
          })}
          {filtro && (
            <button type="button" className="fech-alerta fech-limpar" onClick={() => setFiltro(null)}>
              <XIcon size={12} /> Limpar filtro · {rotuloFiltro}
            </button>
          )}
          <button type="button" className="fech-alerta" onClick={() => setRelatorioAberto(true)}
            title="PDF das pendências ou completo (com datas de conclusão, entrega e visualização), por carteira, para mandar no WhatsApp da equipe">
            <FileTextIcon size={12} /> Relatórios
          </button>
          <div className="fech-visao" role="group" aria-label="Visão">
            <button type="button" aria-pressed={visao === 'lista'} className={visao === 'lista' ? 'ativo' : ''} onClick={() => escolherVisao('lista')}>Lista por empresa</button>
            <button type="button" aria-pressed={visao === 'matriz'} className={visao === 'matriz' ? 'ativo' : ''} onClick={() => escolherVisao('matriz')}>Matriz por obrigação</button>
          </div>
        </div>
        {!guiasCarregadas && <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text3)' }}>Carregando as guias da Central de Entregas…</p>}
        {relatorioAberto && (
          <RelatorioPendenciasModal linhas={linhasTodas} competencia={compSel} carteiraInicial={carteiraAtual}
            guiasCarregadas={guiasCarregadas} onClose={() => setRelatorioAberto(false)} />
        )}
        {erroGuias && <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text3)' }} title={erroGuias}>Guias indisponíveis agora: o que foi enviado ou visto pelo cliente pode estar incompleto.</p>}
      </div>

      <div className="fech-rolagem">
        {visiveis.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--text3)', fontSize: 12, padding: '22px 0' }}>
            <InboxIcon size={18} /> Nenhuma empresa com esse filtro
          </div>
        ) : visao === 'lista' ? (
          <ListaEmpresas linhas={visiveis} onAbrir={onAbrir} onMudarStatusGeral={onMudarStatusGeral} />
        ) : (
          <MatrizObrigacoes linhas={visiveis} onAbrir={onAbrir} />
        )}
        <div className="fech-legenda">
          <span><i className="fech-seg-pronta" /> Pronta, falta enviar</span>
          <span><i className="fech-seg-enviada" /> Enviada ao cliente</span>
          <span><i className="fech-seg-vista" /> Vista pelo cliente</span>
          <span><i className="fech-seg-vazio" /> Ainda a fazer</span>
          <span>· Clique na empresa para abrir a aba dela.</span>
        </div>
      </div>
    </div>
  )
}

function SeloEtapa({ etapa }) {
  if (!etapa) return <span className="fech-selo fech-et-sem">Sem obrigação</span>
  const e = ETAPAS_FECHAMENTO.find((x) => x.id === etapa)
  return <span className={`fech-selo fech-et-${etapa}`}>{e.rotulo}</span>
}

function ListaEmpresas({ linhas, onAbrir, onMudarStatusGeral }) {
  return (
    <div className="fech-tabela-caixa">
      <table className="fech-tabela fech-lista-tab">
        <thead>
          <tr>
            <th scope="col" style={{ width: '12%' }}>Etapa</th>
            <th scope="col" style={{ width: '22%' }}>Empresa</th>
            <th scope="col" style={{ width: '16%' }}>Progresso</th>
            <th scope="col">O que falta</th>
            <th scope="col" style={{ width: '14%' }}>Última mudança</th>
            <th scope="col" style={{ width: 76 }}><span className="fech-sr">Ações</span></th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => <LinhaEmpresa key={l.c.id} l={l} onAbrir={onAbrir} onMudarStatusGeral={onMudarStatusGeral} />)}
        </tbody>
      </table>
    </div>
  )
}

function LinhaEmpresa({ l, onAbrir, onMudarStatusGeral }) {
  const { c, r, aguardando, ultima, status } = l
  const entregue = status === 'entregue'
  const w = (n) => `${pct(n, r.total)}%`
  const extras = r.faltam.length - MAX_FALTAM
  const abrir = () => onAbrir(c)
  return (
    <tr className="fech-tr" onClick={abrir}>
      <td>
        <div className="fech-etapa-cel">
          <SeloEtapa etapa={r.etapa} />
          {aguardando && <span className="fech-bloqueio"><PauseIcon size={11} strokeWidth={2.6} /> Aguardando cliente</span>}
          {r.manual && <span className="fech-manual" title="Marcada como entregue no Fechamento, mas ainda tem obrigação ou envio em aberto">marcada como entregue</span>}
        </div>
      </td>
      <th scope="row">
        <button type="button" className="fech-empresa" onClick={(e) => { e.stopPropagation(); abrir() }} title={`Abrir ${c.nome} em uma aba`}>
          <b>{c.nome}</b>
          <small>{[c.regime, c.responsavel, c.carteira].filter(Boolean).join(' · ') || ' '}</small>
        </button>
      </th>
      <td>
        {r.total > 0 ? (
          <>
            <span className="fech-barra fech-barra-seg" title={`${r.prontas} de ${r.total} prontas, ${r.entregues} enviadas, ${r.vistas} vistas pelo cliente`}>
              <span className="fech-seg-vista" style={{ width: w(r.vistas) }} />
              <span className="fech-seg-enviada" style={{ width: w(r.entregues - r.vistas) }} />
              <span className="fech-seg-pronta" style={{ width: w(r.prontas - r.entregues) }} />
            </span>
            <small className="fech-prog-txt">{r.prontas}/{r.total} prontas{r.entregues ? ` · ${r.entregues} env.` : ''}{r.vistas ? ` · ${r.vistas} vistas` : ''}</small>
          </>
        ) : <small className="fech-prog-txt">—</small>}
      </td>
      <td>
        <div className="fech-faltam">
          {r.faltam.slice(0, MAX_FALTAM).map((f) => <span key={f.id} className={`fech-chip fech-tom-${f.tom}`}>{f.texto}</span>)}
          {extras > 0 && <span className="fech-chip fech-tom-prazo" title={r.faltam.slice(MAX_FALTAM).map((f) => f.texto).join('\n')}>+{extras}</span>}
          {r.faltam.length === 0 && r.etapa === 'visto' && <span className="fech-chip fech-tom-ok">Tudo visto pelo cliente</span>}
          {r.faltam.length === 0 && r.etapa === 'entregue' && !r.manual && <span className="fech-chip fech-tom-prazo">Nada pendente</span>}
        </div>
      </td>
      <td>
        {ultima ? (
          <>
            <div className="fech-ultima">{ultima.texto}</div>
            <small className="fech-prog-txt">{quandoCurto(ultima.quando)}</small>
          </>
        ) : <small className="fech-prog-txt">—</small>}
      </td>
      <td>
        <div className="fech-c-acoes">
          {!entregue && (
            <button type="button" onClick={(e) => { e.stopPropagation(); onMudarStatusGeral(c.id, aguardando ? 'a_entregar' : 'aguardando_cliente') }}
              aria-pressed={aguardando} className={`fech-acao ${aguardando ? 'ativo-aguardando' : ''}`}
              aria-label={aguardando ? 'Não está mais aguardando o cliente' : 'Marcar como aguardando cliente'}
              title={aguardando ? 'Não está mais aguardando o cliente' : 'Marcar como aguardando cliente'}>
              <PauseIcon size={13} />
            </button>
          )}
          <button type="button" onClick={(e) => { e.stopPropagation(); onMudarStatusGeral(c.id, entregue ? 'a_entregar' : 'entregue') }}
            aria-pressed={entregue} className={`fech-acao ${entregue ? 'ativo-entregue' : ''}`}
            aria-label={entregue ? 'Desfazer a marcação de entregue' : 'Marcar como entregue à mão'}
            title={entregue ? 'Desfazer a marcação de entregue' : 'Marcar como entregue à mão'}>
            <CheckIcon size={13} strokeWidth={3} />
          </button>
        </div>
      </td>
    </tr>
  )
}

function MatrizObrigacoes({ linhas, onAbrir }) {
  // Colunas: as obrigações que aparecem nas empresas visíveis, das mais comuns às raras
  const colunas = useMemo(() => {
    const cont = new Map()
    for (const l of linhas) for (const [titulo, i] of Object.entries(l.r.celulas)) if (i.estado !== 'na') cont.set(titulo, (cont.get(titulo) || 0) + 1)
    return [...cont.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t)
  }, [linhas])

  const rodape = colunas.map((t) => {
    let feitas = 0, tot = 0
    for (const l of linhas) {
      const e = l.r.celulas[t]?.estado
      if (!e || e === 'na') continue
      tot++
      if (!['pendente', 'vencida'].includes(e)) feitas++
    }
    return `${feitas}/${tot}`
  })

  return (
    <div className="fech-tabela-caixa fech-matriz-caixa">
      <table className="fech-tabela fech-matriz">
        <thead>
          <tr>
            <th scope="col" className="fech-fixa">Empresa</th>
            {colunas.map((t) => <th key={t} scope="col" title={t}>{t}</th>)}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => (
            <tr key={l.c.id} className="fech-tr" onClick={() => onAbrir(l.c)}>
              <th scope="row" className="fech-fixa">
                <button type="button" className="fech-empresa" onClick={(e) => { e.stopPropagation(); onAbrir(l.c) }} title={`Abrir ${l.c.nome} em uma aba`}>
                  <b>{l.c.nome}</b>
                  <small><SeloEtapaTexto etapa={l.r.etapa} />{l.aguardando ? ' · aguardando cliente' : ''}</small>
                </button>
              </th>
              {colunas.map((t) => {
                const i = l.r.celulas[t]
                if (!i) return <td key={t}><span className="fech-cel fech-cel-na" title="Não gerada nesta competência">—</span></td>
                const breve = i.estado === 'pendente' && i.dias != null && i.dias <= 3
                const texto = breve ? (i.dias === 0 ? 'Vence hoje' : i.dias === 1 ? 'Amanhã' : `Vence ${String(i.vencimento).slice(8, 10)}/${String(i.vencimento).slice(5, 7)}`)
                  : i.viaPainel && i.estado === 'enviada' ? 'No painel' : CELULA[i.estado]
                const dica = dicaEntrega(i) || DICA_CELULA[i.estado] || (i.vencimento ? `Vencimento ${i.vencimento.split('-').reverse().join('/')}` : '')
                return <td key={t}><span className={`fech-cel fech-cel-${breve ? 'breve' : i.estado}`} title={dica}>{texto}</span></td>
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className="fech-fixa">Feitas / total</th>
            {rodape.map((v, k) => <td key={colunas[k]}>{v}</td>)}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

function SeloEtapaTexto({ etapa }) {
  if (!etapa) return 'Sem obrigação'
  return ETAPAS_FECHAMENTO.find((x) => x.id === etapa).rotulo
}
