// Tarefas do Claude (Mais → Tarefas do Claude): o escritório descreve o que quer
// ("calcular as férias do João de 10/01 a 08/02") e a tarefa entra na fila do
// Claude que roda no PC do escritório (deploy/claude-worker/), que faz no OneFlow.
// Pode rodar agora, numa data/hora, ou todo mês (agenda). Consultas terminam
// sozinhas; se for gravar/calcular/transmitir, o Claude para antes e a tarefa
// espera aprovação aqui. Servidor: netlify/functions/tarefas-robo.js.
// Ver docs/tarefas-claude.md.
import { useEffect, useMemo, useState } from 'react'
import { BotIcon, RefreshCwIcon, CheckIcon, XIcon, FileTextIcon, RotateCcwIcon, Trash2Icon, PauseIcon, PlayIcon } from 'lucide-react'
import { useStore } from '../../store'
import { useToast } from '../../components/shared'
import {
  listarTarefasClaude, criarTarefaLivre, recusarTarefa, cancelarTarefa, tentarDeNovo, aprovarTarefa, concluirManual, abrirArquivo,
  listarAgendasClaude, salvarAgendaClaude, excluirAgendaClaude,
} from '../../lib/tarefasRobo'

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16, marginBottom: 14 }
const suave = { color: 'var(--text3)', fontSize: 12 }
const campo = { width: '100%', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', fontSize: 13, background: 'var(--surface)', color: 'var(--text1)', boxSizing: 'border-box' }
// o CSS global dá largura a todo input; rádio e caixinha ficam do tamanho natural
const marcador = { width: 'auto', margin: 0, flex: 'none' }
const rotulo = { fontSize: 12, color: 'var(--text2)', fontWeight: 600, display: 'block', marginBottom: 4 }

const STATUS = {
  na_fila: ['Na fila', 'var(--accent)'],
  agendada: ['Agendada', 'var(--text2)'],
  processando: ['Claude trabalhando…', 'var(--warn)'],
  aguardando_pessoa: ['Esperando login no OneFlow (PC)', 'var(--warn)'],
  aguardando_aprovacao: ['Esperando sua aprovação', 'var(--danger)'],
  ok: ['Pronta', 'var(--ok, #16a34a)'],
  erro: ['Erro', 'var(--danger)'],
  cancelada: ['Cancelada', 'var(--text3)'],
}

const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
// Uso da assinatura do Claude (não é cobrado à parte): tempo de trabalho e passos
// (cada ida e volta com o navegador). Gravado pelo worker em parametros.uso.
const DICA_USO = 'Consumo da sua assinatura do Claude (não é cobrado à parte): tempo de trabalho e passos no navegador. Quanto mais, mais perto do limite de uso.'
const usoDe = (t) => (t.parametros && t.parametros.uso) || null
function textoUso(u) {
  const min = Math.floor((u.segundos || 0) / 60)
  const seg = (u.segundos || 0) % 60
  const tempo = min ? `${min} min${seg ? ` ${seg} s` : ''}` : `${seg} s`
  return `${tempo} · ${u.passos || 0} passos`
}
const agendadaFutura = (t) => t.status === 'na_fila' && t.agendada_para && new Date(t.agendada_para) > new Date()

function competencias() {
  return [0, 1, 2, 3, 4, 5].map((i) => {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i)
    return String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear()
  })
}

// ── escolher empresas (busca + marcar várias) ───────────────────────────────
function EscolherEmpresas({ clientes, marcadas, onMudar }) {
  const [busca, setBusca] = useState('')
  const lista = useMemo(() => {
    const b = busca.trim().toLowerCase()
    const dig = b.replace(/\D/g, '')
    return clientes.filter((c) => !b || (c.nome || '').toLowerCase().includes(b) || (dig && String(c.cnpj || '').includes(dig)))
  }, [clientes, busca])
  const alternar = (id) => onMudar(marcadas.includes(id) ? marcadas.filter((x) => x !== id) : [...marcadas, id])
  return (
    <div>
      <input style={campo} placeholder="Buscar empresa por nome ou CNPJ…" value={busca} onChange={(e) => setBusca(e.target.value)} />
      <div style={{ maxHeight: 170, overflowY: 'auto', border: '1px solid var(--border)', borderTop: 'none', borderRadius: '0 0 var(--r-sm) var(--r-sm)' }}>
        {lista.slice(0, 200).map((c) => (
          <label key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '5px 10px', fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" style={marcador} checked={marcadas.includes(c.id)} onChange={() => alternar(c.id)} />
            <span style={{ flex: 1 }}>{c.nome}</span>
            {!c.cnpj && <span style={{ ...suave, color: 'var(--warn)' }}>sem CNPJ</span>}
          </label>
        ))}
        {!lista.length && <div style={{ ...suave, padding: 10 }}>Nenhuma empresa encontrada.</div>}
      </div>
      <div style={{ ...suave, marginTop: 4 }}>
        {marcadas.length ? `${marcadas.length} empresa(s) marcada(s): uma tarefa para cada.` : 'Marque ao menos uma empresa.'}
        {marcadas.length > 0 && <button type="button" className="btn btn-sm btn-ghost" style={{ marginLeft: 6 }} onClick={() => onMudar([])}>Limpar</button>}
      </div>
    </div>
  )
}

// ── formulário: nova tarefa / agenda ────────────────────────────────────────
function NovaTarefa({ clientes, obrigacoes, onCriada }) {
  const { show } = useToast()
  const [pedido, setPedido] = useState('')
  const [titulo, setTitulo] = useState('')
  const [empresas, setEmpresas] = useState([])
  const [competencia, setCompetencia] = useState('')
  const [quando, setQuando] = useState('agora')
  const [dataHoraAg, setDataHoraAg] = useState('')
  const [dia, setDia] = useState(5)
  const [hora, setHora] = useState('08:00')
  const [compRef, setCompRef] = useState('anterior')
  const [obrigacaoId, setObrigacaoId] = useState('')
  const [darBaixa, setDarBaixa] = useState(true)
  const [salvando, setSalvando] = useState(false)

  const umaEmpresa = empresas.length === 1 ? empresas[0] : null
  const obrigacoesDaEmpresa = useMemo(() => (umaEmpresa
    ? obrigacoes.filter((o) => o.cliente_id === umaEmpresa && o.status !== 'concluido')
      .sort((a, b) => String(b.competencia).localeCompare(String(a.competencia))).slice(0, 40)
    : []), [obrigacoes, umaEmpresa])
  useEffect(() => { setObrigacaoId('') }, [umaEmpresa])

  async function enviar(e) {
    e.preventDefault()
    if (pedido.trim().length < 10) return show('Descreva a tarefa.')
    if (!empresas.length) return show('Marque ao menos uma empresa.')
    setSalvando(true)
    try {
      if (quando === 'mensal') {
        await salvarAgendaClaude({ titulo, instrucao: pedido, cliente_ids: empresas, dia_mes: Number(dia), hora, competencia_ref: compRef })
        show(`Agendado: todo dia ${dia} às ${hora}`)
      } else {
        if (quando === 'data' && !dataHoraAg) { setSalvando(false); return show('Escolha a data e a hora.') }
        const r = await criarTarefaLivre({
          clienteIds: empresas, instrucao: pedido, titulo, competencia,
          agendadaPara: quando === 'data' ? new Date(dataHoraAg).toISOString() : null,
          obrigacaoId: umaEmpresa ? obrigacaoId : null, darBaixa,
        })
        show(`${r.criadas} tarefa(s) na fila do Claude${quando === 'data' ? ` para ${dataHora(new Date(dataHoraAg).toISOString())}` : ''}`)
      }
      setPedido(''); setTitulo(''); setEmpresas([]); setObrigacaoId('')
      onCriada(quando === 'mensal' ? 'agenda' : 'fila')
    } catch (err) {
      show(err.message)
    } finally {
      setSalvando(false)
    }
  }

  return (
    <form style={card} onSubmit={enviar}>
      <div style={{ fontWeight: 600, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}><BotIcon size={16} /> Nova tarefa para o Claude</div>

      <label style={rotulo}>O que o Claude deve fazer no OneFlow?</label>
      <textarea style={{ ...campo, minHeight: 90, resize: 'vertical' }} maxLength={4000} value={pedido} onChange={(e) => setPedido(e.target.value)}
        placeholder="Ex.: Calcular as férias do funcionário João da Silva, gozo de 10/01/2027 a 08/02/2027, sem abono. Baixar o recibo e o aviso de férias em PDF." />

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 12, marginTop: 10 }}>
        <div>
          <label style={rotulo}>Título curto (opcional)</label>
          <input style={campo} maxLength={120} value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Férias do João" />
        </div>
        {quando !== 'mensal' && (
          <div>
            <label style={rotulo}>Competência (opcional)</label>
            <select style={campo} value={competencia} onChange={(e) => setCompetencia(e.target.value)}>
              <option value="">Não se aplica</option>
              {competencias().map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        )}
      </div>

      <div style={{ marginTop: 10 }}>
        <label style={rotulo}>Empresa(s)</label>
        <EscolherEmpresas clientes={clientes} marcadas={empresas} onMudar={setEmpresas} />
      </div>

      <div style={{ marginTop: 12 }}>
        <label style={rotulo}>Quando</label>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
          {[['agora', 'Assim que possível'], ['data', 'Numa data e hora'], ['mensal', 'Todo mês']].map(([v, t]) => (
            <label key={v} style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input type="radio" name="quando" style={marcador} checked={quando === v} onChange={() => setQuando(v)} /> {t}
            </label>
          ))}
        </div>
        {quando === 'data' && (
          <input type="datetime-local" style={{ ...campo, width: 'auto', marginTop: 8 }} value={dataHoraAg} onChange={(e) => setDataHoraAg(e.target.value)} />
        )}
        {quando === 'mensal' && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8, fontSize: 13 }}>
            Todo dia
            <select style={{ ...campo, width: 'auto' }} value={dia} onChange={(e) => setDia(e.target.value)}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            às
            <input type="time" style={{ ...campo, width: 'auto' }} value={hora} onChange={(e) => setHora(e.target.value)} />
            · competência
            <select style={{ ...campo, width: 'auto' }} value={compRef} onChange={(e) => setCompRef(e.target.value)}>
              <option value="anterior">do mês anterior</option>
              <option value="atual">do próprio mês</option>
              <option value="nenhuma">não se aplica</option>
            </select>
          </div>
        )}
        <div style={{ ...suave, marginTop: 6 }}>O Claude roda no PC do escritório: com o PC desligado, a tarefa espera ele ligar.</div>
      </div>

      {umaEmpresa && quando !== 'mensal' && obrigacoesDaEmpresa.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <label style={rotulo}>Ligar a uma obrigação (opcional)</label>
          <select style={campo} value={obrigacaoId} onChange={(e) => setObrigacaoId(e.target.value)}>
            <option value="">Nenhuma</option>
            {obrigacoesDaEmpresa.map((o) => <option key={o.id} value={o.id}>{o.titulo || o.tipo} · {o.competencia}</option>)}
          </select>
          {obrigacaoId && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginTop: 6 }}>
              <input type="checkbox" style={marcador} checked={darBaixa} onChange={(e) => setDarBaixa(e.target.checked)} />
              Dar baixa na obrigação quando a tarefa terminar (os arquivos ficam ligados a ela)
            </label>
          )}
        </div>
      )}

      <div style={{ ...suave, marginTop: 12 }}>
        Consultas e relatórios terminam sozinhos. Se a tarefa for <b>gravar</b> algo (calcular, fechar, transmitir), o Claude prepara, para antes do clique final e espera a sua aprovação aqui.
      </div>
      <div style={{ marginTop: 12 }}>
        <button className="btn btn-accent" type="submit" disabled={salvando}>
          {salvando ? 'Enviando…' : quando === 'mensal' ? 'Salvar agendamento' : 'Mandar para o Claude'}
        </button>
      </div>
    </form>
  )
}

// ── uma tarefa da fila ──────────────────────────────────────────────────────
function LinhaTarefa({ t, onMudou }) {
  const { show } = useToast()
  const [aberta, setAberta] = useState(t.status === 'aguardando_aprovacao')
  const [ocupado, setOcupado] = useState(false)
  const chave = agendadaFutura(t) ? 'agendada' : t.status
  const [rot, cor] = STATUS[chave] || [t.status, 'var(--text2)']
  const arquivos = Array.isArray(t.arquivos) ? t.arquivos : []

  async function acao(fn, msg, confirmar) {
    if (confirmar && !window.confirm(confirmar)) return
    setOcupado(true)
    try { await fn(t.id); show(msg); onMudou() } catch (e) { show(e.message) } finally { setOcupado(false) }
  }

  return (
    <div style={{ borderTop: '1px solid var(--border)', padding: '10px 0' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }} onClick={() => setAberta(!aberta)}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{t.titulo || 'Relatório da folha'}</div>
          <div style={suave}>
            {t.clientes?.nome || '—'}{t.competencia ? ` · ${t.competencia}` : ''} · pedida {dataHora(t.criado_em)}{t.agenda_id ? ' · agenda mensal' : ''}
            {t.obrigacoes ? ` · obrigação: ${t.obrigacoes.titulo}${t.dar_baixa ? ' (dar baixa)' : ''}` : ''}
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: cor }}>{rot}{chave === 'agendada' ? ` · ${dataHora(t.agendada_para)}` : ''}</div>
          {usoDe(t) && <div style={suave} title={DICA_USO}>{textoUso(usoDe(t))}</div>}
        </div>
      </div>

      {aberta && (
        <div style={{ marginTop: 8, fontSize: 13 }}>
          {t.instrucao && <div style={{ ...suave, whiteSpace: 'pre-wrap', marginBottom: 6 }}><b>Pedido:</b> {t.instrucao}</div>}
          {t.robo_mensagem && <div style={{ marginBottom: 6 }}>{t.robo_mensagem}</div>}
          {t.resumo && (
            <div style={{ whiteSpace: 'pre-wrap', background: 'var(--surface2)', borderRadius: 8, padding: 10, marginBottom: 8,
              border: t.status === 'aguardando_aprovacao' ? '1px solid var(--danger)' : 'none' }}>
              {t.status === 'aguardando_aprovacao' && <div style={{ fontWeight: 600, marginBottom: 4 }}>O Claude vai gravar isto no OneFlow:</div>}
              {t.resumo}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {arquivos.map((a, n) => (
              <button key={a.path} className="btn btn-sm" onClick={() => abrirArquivo(t.id, n).catch((e) => show(e.message))}>
                <FileTextIcon size={13} /> {a.nome}
              </button>
            ))}
            {t.status === 'aguardando_aprovacao' && (
              <>
                <button className="btn btn-sm btn-accent" disabled={ocupado}
                  onClick={() => acao(aprovarTarefa, 'Aprovada: o Claude vai concluir', 'Aprovar? O Claude vai gravar no OneFlow exatamente o que está no resumo.')}>
                  <CheckIcon size={13} /> Aprovar e gravar
                </button>
                <button className="btn btn-sm" disabled={ocupado} onClick={() => acao(recusarTarefa, 'Recusada: nada foi gravado', 'Recusar? Nada será gravado.')}>
                  <XIcon size={13} /> Recusar
                </button>
              </>
            )}
            {t.status === 'na_fila' && (
              <button className="btn btn-sm" disabled={ocupado} onClick={() => acao(cancelarTarefa, 'Cancelada')}><XIcon size={13} /> Cancelar</button>
            )}
            {t.status === 'erro' && (
              <>
                <button className="btn btn-sm" disabled={ocupado}
                  onClick={() => acao(concluirManual, 'Marcada como feita', 'Marcar como feita? Use quando o trabalho já está certo no OneFlow (confira o resumo). Nada é refeito.')}>
                  <CheckIcon size={13} /> Já foi feita
                </button>
                <button className="btn btn-sm" disabled={ocupado}
                  onClick={() => acao(tentarDeNovo, 'Voltou para a fila', t.aprovado_em ? 'Tentar de novo? O Claude vai preparar tudo outra vez e pedir nova aprovação. Se o resumo diz que já gravou, use "Já foi feita".' : null)}>
                  <RotateCcwIcon size={13} /> Tentar de novo
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ── agendas mensais ─────────────────────────────────────────────────────────
function Agendas({ agendas, clientes, onMudou }) {
  const { show } = useToast()
  const nomes = useMemo(() => Object.fromEntries(clientes.map((c) => [c.id, c.nome])), [clientes])
  if (!agendas.length) return <div style={suave}>Nenhuma tarefa mensal. Crie uma escolhendo "Todo mês" no formulário.</div>
  const REF = { anterior: 'competência do mês anterior', atual: 'competência do próprio mês', nenhuma: 'sem competência' }

  async function alternar(a) {
    try {
      await salvarAgendaClaude({ ...a, hora: String(a.hora).slice(0, 5), ativo: !a.ativo })
      show(a.ativo ? 'Pausada' : 'Reativada'); onMudou()
    } catch (e) { show(e.message) }
  }
  async function excluir(a) {
    if (!window.confirm(`Excluir a tarefa mensal "${a.titulo}"? As tarefas já criadas continuam.`)) return
    try { await excluirAgendaClaude(a.id); show('Excluída'); onMudou() } catch (e) { show(e.message) }
  }

  return agendas.map((a) => (
    <div key={a.id} style={{ borderTop: '1px solid var(--border)', padding: '10px 0', display: 'flex', gap: 10, opacity: a.ativo ? 1 : 0.6 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{a.titulo}{!a.ativo && ' (pausada)'}</div>
        <div style={suave}>Todo dia {a.dia_mes} às {String(a.hora).slice(0, 5)} · {REF[a.competencia_ref]} · próxima {a.ativo ? dataHora(a.proxima_em) : '—'}</div>
        <div style={suave}>{a.cliente_ids.map((id) => nomes[id] || 'empresa removida').join(', ')}</div>
        <div style={{ ...suave, whiteSpace: 'pre-wrap', marginTop: 4 }}>{a.instrucao}</div>
      </div>
      <div style={{ display: 'flex', gap: 4, alignItems: 'flex-start' }}>
        <button className="btn btn-sm btn-ghost" title={a.ativo ? 'Pausar' : 'Reativar'} onClick={() => alternar(a)}>
          {a.ativo ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
        </button>
        <button className="btn btn-sm btn-ghost" title="Excluir" onClick={() => excluir(a)}><Trash2Icon size={14} /></button>
      </div>
    </div>
  ))
}

export default function TarefasClaudePage() {
  const { show } = useToast()
  const clientesTodos = useStore((s) => s.clientes)
  const obrigacoes = useStore((s) => s.obrigacoes)
  const clientes = useMemo(() => [...clientesTodos].sort((a, b) => (a.nome || '').localeCompare(b.nome || '')), [clientesTodos])
  const [aba, setAba] = useState('fila')
  const [filtro, setFiltro] = useState('abertas')
  const [tarefas, setTarefas] = useState(null)
  const [agendas, setAgendas] = useState([])
  const [carregando, setCarregando] = useState(false)

  async function carregar() {
    setCarregando(true)
    try {
      const [t, a] = await Promise.all([listarTarefasClaude(filtro), listarAgendasClaude()])
      setTarefas(t); setAgendas(a)
    } catch (e) {
      show(e.message); setTarefas((x) => x || [])
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => { carregar() }, [filtro]) // eslint-disable-line react-hooks/exhaustive-deps
  // acompanha o Claude trabalhando sem precisar recarregar
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') carregar() }, 20000)
    return () => clearInterval(id)
  }, [filtro]) // eslint-disable-line react-hooks/exhaustive-deps

  const aprovar = (tarefas || []).filter((t) => t.status === 'aguardando_aprovacao').length
  const usoMes = useMemo(() => {
    const inicio = new Date(); inicio.setDate(1); inicio.setHours(0, 0, 0, 0)
    const doMes = (tarefas || []).filter((t) => usoDe(t) && new Date(t.criado_em) >= inicio)
    if (!doMes.length) return null
    return {
      n: doMes.length,
      segundos: doMes.reduce((a, t) => a + (usoDe(t).segundos || 0), 0),
      passos: doMes.reduce((a, t) => a + (usoDe(t).passos || 0), 0),
    }
  }, [tarefas])

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <NovaTarefa clientes={clientes} obrigacoes={obrigacoes} onCriada={(destino) => { setAba(destino); carregar() }} />

      <div style={card}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
          <button className={`btn btn-sm ${aba === 'fila' ? 'btn-accent' : ''}`} onClick={() => setAba('fila')}>
            Fila{aprovar ? ` · ${aprovar} para aprovar` : ''}
          </button>
          <button className={`btn btn-sm ${aba === 'agenda' ? 'btn-accent' : ''}`} onClick={() => setAba('agenda')}>
            Todo mês ({agendas.filter((a) => a.ativo).length})
          </button>
          <div style={{ flex: 1 }} />
          {aba === 'fila' && (
            <select style={{ ...campo, width: 'auto', padding: '4px 8px' }} value={filtro} onChange={(e) => setFiltro(e.target.value)}>
              <option value="abertas">Abertas</option>
              <option value="todas">Todas (últimas 300)</option>
            </select>
          )}
          <button className="btn btn-sm btn-ghost" onClick={carregar} disabled={carregando} title="Atualizar">
            <RefreshCwIcon size={14} className={carregando ? 'spinning' : ''} />
          </button>
        </div>

        {aba === 'fila' && filtro === 'todas' && usoMes && (
          <div style={{ ...suave, marginBottom: 6 }} title={DICA_USO}>
            Uso neste mês: {textoUso(usoMes)} em {usoMes.n} tarefa(s)
          </div>
        )}
        {aba === 'agenda' && <Agendas agendas={agendas} clientes={clientes} onMudou={carregar} />}
        {aba === 'fila' && (tarefas == null
          ? <div style={suave}>Carregando…</div>
          : !tarefas.length
            ? <div style={suave}>{filtro === 'abertas' ? 'Nada em aberto. As tarefas prontas aparecem em "Todas".' : 'Nenhuma tarefa ainda.'}</div>
            : tarefas.map((t) => <LinhaTarefa key={t.id} t={t} onMudou={carregar} />))}
      </div>
    </div>
  )
}
