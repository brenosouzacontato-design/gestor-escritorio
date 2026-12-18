import { useState, useMemo, useEffect, useRef } from 'react'
import { XIcon, ChevronRightIcon, CalendarIcon, CheckIcon, ZapIcon, RefreshCwIcon, Trash2Icon, BarChart3Icon, Share2Icon, EyeIcon, FileIcon, DownloadIcon, FileTextIcon, BellIcon, BellRingIcon, UserIcon, UploadCloudIcon, Loader2Icon, SparklesIcon, MessageSquareIcon, SettingsIcon, PanelTopOpenIcon, EyeOffIcon, CalculatorIcon, ListChecksIcon, ArrowLeftIcon, ChevronDownIcon } from 'lucide-react'
import { useStore } from '../store'
import { useExcluirEmpresa } from '../components/ExcluirEmpresa'
import { DeptChip, PriDot, fmtDate, isOverdue, useToast } from '../components/shared'
import { supabase } from '../lib/supabase'
import { chavePainel, urlPublica } from '../lib/linksPublicos'
import { listarDepartamentos, criarDepartamento, gerarObrigacoesRecorrentesCompetencia } from './andamento/andamentoApi'
import { NovaObrigacaoModal, ModalTarefasLote, ModalObrigacoesLote, ModalBase, ModalAtribuir } from './andamento/modaisObrigacao'
import { atribuidaAoCliente } from '../lib/responsavel'
import { uploadDeclaracaoSimples, uploadSituacaoFiscal, obterCndManual, salvarCndManual, marcarGuiaPaga } from './painel/painelApi'
import PainelViewerModal from './painel/PainelViewerModal'
import {
  listarDocumentosPorCliente, abrirLinkAssinado, uploadArquivo, listarCandidatos, definirExibicaoPainel,
  identificarDocumento, criarDocumento, confirmarDocumento, excluirDocumento, reatribuirDocumento,
  anexarDocumentoAoItem, substituirAnexoDoItem,
  proximaExibicaoPainel, excluirDocumentoComJustificativa,
} from './documentos/documentosApi'
import { travarOutraEmpresa } from '../lib/travaEmpresa'
import { BotaoAnexos, AnexosItemModal } from '../components/AnexosItem'
import OpcoesCandidatos from '../components/OpcoesCandidatos'
import ModalLembrete from '../components/ModalLembrete'
import SugestoesObrigacoes, { regimeSigla } from './assessor/SugestoesObrigacoes'
import { listarLembretesPorItens } from './andamento/lembretesApi'
import AndamentoFechamento from './fechamento/AndamentoFechamento'
import ObrigacoesPorObrigacao from './fechamento/ObrigacoesPorObrigacao'
import GuiasEmailOneflow from './fechamento/GuiasEmailOneflow'
import { ModalRecalcularGuia, podeRecalcular } from './integra/RecalculoGuia'

// Casamento histórico tipo-texto → departamento, só pra competências
// anteriores à adoção do modelo novo (departamento_id em obrigacoes, ver
// supabase-schema-andamento-recorrencia.sql). "Legalização" é o nome novo
// de "Societário" (mesmo registro, renomeado no banco), por isso a chave
// aqui já é o nome atual. "Escritório" não entra mais — deixou de ser
// módulo; "Parcelamento" (única obrigação que só existia lá) vira tarefa
// avulsa sem módulo se precisar.
const LEGACY_DEPT_TIPOS = {
  'Fiscal':      ['PGDAS', 'DCTFWeb', 'NFS-e'],
  'Folha':       ['eSocial', 'Folha'],
  'Legalização': ['Documentos'],
  'Contábil':    ['Extrato Bancário'],
}

const STATUS_OBS       = ['pendente','concluido','nao_aplica','vencido']
const STATUS_OBS_LABEL = { pendente:'Pendente', concluido:'Concluído', nao_aplica:'N/A', vencido:'Vencido' }
const STATUS_OBS_COLOR = {
  pendente:   { bg:'var(--warn-dim)', color:'var(--warn)' },
  concluido:  { bg:'var(--ok-dim)',   color:'var(--ok)' },
  nao_aplica: { bg:'var(--info-dim)', color:'var(--info)' },
  vencido:    { bg:'var(--danger-dim)', color:'var(--danger)' },
}

// Obrigação pendente cujo vencimento está dentro da janela de lembrete do
// seu tipo (dias_lembrete, embutido via fetchObrigacoes's nested select em
// store/index.js) — "vence em breve", distinto de "vencido" (já passou).
function isVencendo(o) {
  if (o.status !== 'pendente' || !o.vencimento) return false
  const dias = o.tipos_obrigacao?.dias_lembrete
  if (dias == null) return false
  const hoje = new Date(new Date().toDateString())
  const venc = new Date(o.vencimento + 'T00:00:00')
  const diff = Math.round((venc - hoje) / 86400000)
  return diff >= 0 && diff <= dias
}

const COR_VENCENDO = '#C2410C'
// Cabeçalho de cada coluna do modal da empresa (obrigações/tarefas "a
// entregar" x "entregue") — só o nome e a contagem, o filtro em si já vem
// pronto de fora (aEntregar/entregues).
// Quem está com a obrigação/tarefa — destacado quando é o cliente (o item
// aparece no painel dele enquanto pendente, ver src/lib/responsavel.js).
function ChipResponsavel({ item }) {
  const cliente = atribuidaAoCliente(item)
  return (
    <span title={cliente ? 'Atribuída ao cliente — aparece no painel dele enquanto pendente' : `Atribuída a ${item.responsavel}`}
      style={{ display:'inline-flex', alignItems:'center', gap:3, fontSize:9.5, fontWeight:600, borderRadius:99, padding:'1px 7px',
        color: cliente ? 'var(--accent)' : 'var(--text2)', background: cliente ? 'var(--accent-dim)' : 'var(--surface3)' }}>
      <UserIcon size={9} /> {item.responsavel}
    </span>
  )
}

// Observação de uma obrigação/tarefa, embaixo do card (clicar edita, quando há onClick)
function ObservacaoCard({ texto, onClick }) {
  return (
    <div onClick={onClick} title={onClick ? 'Editar observação' : undefined}
      style={{ display:'flex', gap:5, marginTop:6, cursor: onClick ? 'pointer' : 'inherit', background:'var(--surface2)', borderRadius:6,
        padding:'4px 7px', fontSize:10.5, color:'var(--text2)', whiteSpace:'pre-wrap', lineHeight:1.4 }}>
      <MessageSquareIcon size={10} style={{ flexShrink:0, marginTop:2 }} /> {texto}
    </div>
  )
}

// Editar a observação (vazio apaga) — mesma ideia do link da carteira (TrabalhoCarteira.jsx)
function ModalObservacao({ titulo, subtitulo, texto: textoInicial, onSalvar, onClose }) {
  const [texto, setTexto] = useState(textoInicial)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState(null)
  const salvar = async () => {
    setSalvando(true)
    setErro(null)
    try { await onSalvar(texto) } catch (e) { setErro(e.message); setSalvando(false) }
  }
  return (
    <div onClick={onClose} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}>
      <div onClick={e => e.stopPropagation()} style={{ width:'100%', maxWidth:460, background:'var(--surface)', borderRadius:'var(--r-lg)', border:'1px solid var(--border)', padding:18, display:'flex', flexDirection:'column', gap:10 }}>
        <div style={{ display:'flex', alignItems:'flex-start', gap:10 }}>
          <span style={{ width:32, height:32, borderRadius:8, background:'var(--accent-dim)', color:'var(--accent)', flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center' }}><MessageSquareIcon size={16} /></span>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:14, fontWeight:700, color:'var(--text1)' }}>Observação</div>
            <div style={{ fontSize:11.5, color:'var(--text3)' }}>{titulo} · {subtitulo}</div>
          </div>
          <button onClick={onClose} style={{ background:'none', border:'none', cursor:'pointer', color:'var(--text3)' }}><XIcon size={16} /></button>
        </div>
        <textarea autoFocus rows={6} value={texto} onChange={e => setTexto(e.target.value)} maxLength={2000}
          placeholder="Ex.: cliente pediu pra pagar dia 25; aguardando extrato do banco..."
          style={{ width:'100%', background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'9px 11px', fontSize:13, color:'var(--text1)', resize:'vertical' }} />
        <div style={{ fontSize:11, color:'var(--text3)', textAlign:'right' }}>{texto.length}/2000 · deixe vazio pra apagar</div>
        {erro && <div style={{ fontSize:12, color:'var(--danger)' }}>{erro}</div>}
        <div style={{ display:'flex', gap:8 }}>
          <button className="btn btn-ghost" style={{ flex:1, justifyContent:'center' }} onClick={onClose}>Cancelar</button>
          <button className="btn btn-accent" style={{ flex:2, justifyContent:'center' }} onClick={salvar} disabled={salvando || texto.trim() === (textoInicial || '').trim()}>
            {salvando ? 'Salvando...' : 'Salvar observação'}
          </button>
        </div>
      </div>
    </div>
  )
}

// Menu da barra superior do Fechamento. O conteúdo fica montado mesmo fechado
// (só escondido): os campos de arquivo e a busca de guias continuam vivos depois
// que o menu fecha. Clicar num item fecha o menu.
function MenuBarra({ rotulo, Icone, children }) {
  const [aberto, setAberto] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!aberto) return
    const fora = (e) => { if (!ref.current?.contains(e.target)) setAberto(false) }
    const esc = (e) => { if (e.key === 'Escape') setAberto(false) }
    document.addEventListener('mousedown', fora)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', fora); document.removeEventListener('keydown', esc) }
  }, [aberto])
  return (
    <div className="fech-menu" ref={ref}>
      <button type="button" aria-expanded={aberto} aria-haspopup="true" onClick={() => setAberto(v => !v)}
        style={{ display:'flex', alignItems:'center', gap:5, background: aberto ? 'var(--surface3)' : 'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'5px 10px', fontSize:11, color:'var(--text1)', cursor:'pointer', fontWeight:600 }}>
        <Icone size={12} /> {rotulo} <ChevronDownIcon size={12} />
      </button>
      <div className="fech-menu-caixa" hidden={!aberto}
        onClick={(e) => { if (e.target.closest('button, label')) setTimeout(() => setAberto(false), 0) }}>
        {children}
      </div>
    </div>
  )
}

function ColunaTitulo({ label, qtd, cor }) {
  return (
    <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:6,
      fontSize:10.5, fontWeight:700, color:'var(--text3)', textTransform:'uppercase', letterSpacing:'.03em' }}>
      {label}
      <span style={{ background:cor+'22', color:cor, borderRadius:99, padding:'1px 7px', fontSize:10 }}>{qtd}</span>
    </div>
  )
}

function VazioColuna({ texto }) {
  return <div style={{ textAlign:'center', color:'var(--text3)', fontSize:11, padding:'16px 0' }}>{texto}</div>
}

// Mensagem curta do que foi lido no envio de Situação Fiscal / CND.
export function resumoFiscal(salvo) {
  if (salvo.tipoDocumento?.startsWith('cnd_')) {
    const esfera = { cnd_federal: 'federal', cnd_estadual: 'estadual', cnd_municipal: 'municipal' }[salvo.tipoDocumento]
    const validade = salvo.validade ? ` · válida até ${salvo.validade.split('-').reverse().join('/')}` : ''
    return `CND ${esfera}: ${salvo.situacao === 'pendente' ? 'com pendência' : salvo.situacao === 'regular' ? 'sem pendência' : 'situação não identificada'}${validade}`
  }
  return `Situação fiscal — ${salvo.situacao_geral === 'regular' ? 'sem pendências' : salvo.situacao_geral === 'pendente' ? 'com pendências' : 'situação não identificada'}`
}

export default function Empresas({ onOpenTarefas, onOpenCadastro, onAbrirAba, clienteInicialId, onClienteInicialConsumido }) {
  const clientes        = useStore(s => s.clientes)
  const obrigacoes      = useStore(s => s.obrigacoes || [])
  const tarefas         = useStore(s => s.tarefas)
  const fetchObrigacoes = useStore(s => s.fetchObrigacoes)
  const fetchTarefas    = useStore(s => s.fetchTarefas)
  const excluirEmpresa  = useExcluirEmpresa()
  const { show }        = useToast()

  // Competência única do app (store): o Painel e esta tela mudam o mesmo valor.
  // Aqui o seletor oferece a anterior, a atual e a futura, para gerar obrigações adiantado.
  const compSel = useStore(s => s.competenciaSelecionada)
  const setCompSel = useStore(s => s.setCompetenciaSelecionada)
  const opcoesComp = (() => {
    const mes = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + n); return String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear() }
    const lista = [[mes(-1), 'Anterior'], [mes(0), 'Atual'], [mes(1), 'Futura']]
    return lista.some(([c]) => c === compSel) ? lista : [[compSel, 'Selecionada'], ...lista]
  })()
  const [busca,       setBusca]       = useState('')
  const [carteira,    setCarteira]    = useState('todas')
  // "Por obrigação": a mesma obrigação em todas as empresas, para conferir
  // em quais caiu e excluir (e tirar da geração) as erradas.
  const [verPorObrigacao, setVerPorObrigacao] = useState(false)
  // Sinalização manual "entreguei o mês desse cliente" (kanban da visão
  // Cards) — independente do % de obrigações concluídas, ver
  // supabase-schema-cliente-entrega-competencia.sql. Guarda só quem está
  // entregue na competência atual; todo o resto cai em "A entregar".
  const [entregues, setEntregues] = useState(new Set())
  // Terceiro status geral, "Aguardando cliente": o mês está parado esperando
  // algo do cliente (coluna aguardando_cliente da mesma tabela, ver
  // supabase-schema-cliente-entrega-aguardando.sql).
  const [aguardando, setAguardando] = useState(new Set())
  // Quando cada empresa teve o status geral mudado pela última vez nesta
  // competência (atualizado_em da linha) e qual competência já foi lida —
  // usados pela entrega automática abaixo.
  const [entregaEm, setEntregaEm] = useState(new Map())
  const [entregaLida, setEntregaLida] = useState(null)
  const [departamentos,setDepartamentos] = useState([])
  const [showAddDept, setShowAddDept] = useState(false)
  const [novoDept,    setNovoDept]    = useState('')
  const [drawer,      setDrawer]      = useState(null) // {c, dept}
  const [drawerTab,   setDrawerTab]   = useState('obrig')
  const [updatingId,  setUpdatingId]  = useState(null)
  const [gerando,     setGerando]     = useState(false)
  const [progressoGeracao, setProgressoGeracao] = useState("")
  // Modal nova obrigação / nova tarefa / tarefas em lote
  const [showNovaObs,     setShowNovaObs]     = useState(false)
  const [loteDept,         setLoteDept]       = useState(null) // dept aberto pro modal de tarefas em lote
  const [showLoteObs,      setShowLoteObs]    = useState(false)
  const [showSugestoes,    setShowSugestoes]  = useState(false) // sugestões do Assessor para a competência
  const [sugestaoLote,     setSugestaoLote]   = useState(null)  // sugestão escolhida -> 'Obrigações em lote' preenchido
  const [lembreteAlvo,     setLembreteAlvo]   = useState(null) // {obrigacaoId} ou {tarefaId} aberto pro modal de lembrete
  const [atribuirAlvo,     setAtribuirAlvo]   = useState(null) // {obrigacaoId} ou {tarefaId} aberto pro modal "Atribuir a"
  const [showCndManual,   setShowCndManual]   = useState(false) // modal de marcar CND estadual/municipal
  const [painelViewer,    setPainelViewer]    = useState(null) // {indiceInicial} — abre o carrossel de painéis a partir da empresa do drawer
  const [lembretesPendentes, setLembretesPendentes] = useState([]) // dos itens do drawer aberto
  const [guiasRodando, setGuiasRodando] = useState(null) // texto do andamento da busca de guias do e-mail

  const carregarDepartamentos = () => listarDepartamentos().then(setDepartamentos).catch(() => {})
  useEffect(() => { carregarDepartamentos() }, [])

  useEffect(() => {
    // '*' em vez de lista fixa: traz aguardando_cliente quando a coluna já
    // existe, sem quebrar enquanto o schema novo não foi aplicado
    supabase.from('cliente_entrega_competencia').select('*')
      .eq('competencia', compSel)
      .then(({ data }) => {
        setEntregues(new Set((data || []).filter(r => r.entregue).map(r => r.cliente_id)))
        setAguardando(new Set((data || []).filter(r => r.aguardando_cliente && !r.entregue).map(r => r.cliente_id)))
        setEntregaEm(new Map((data || []).map(r => [r.cliente_id, r.atualizado_em])))
        setEntregaLida(compSel)
      })
  }, [compSel])

  const statusGeral = (clienteId) =>
    entregues.has(clienteId) ? 'entregue' : aguardando.has(clienteId) ? 'aguardando_cliente' : 'a_entregar'

  // Arrastar um card pra outra coluna (ou soltar em cima de outro card já
  // na coluna de destino) muda a sinalização de entrega — não mexe em
  // nenhuma obrigação/tarefa, é só uma marcação manual do escritório.
  // `status`: 'a_entregar' | 'aguardando_cliente' | 'entregue' (mesmos ids das colunas).
  const handleMudarStatusGeral = async (clienteId, alvo) => {
    const anterior = statusGeral(clienteId)
    // colunas A fazer / Em andamento / Concluído → status gravado; soltar em
    // "Em andamento" mantém quem está aguardando o cliente
    if (alvo === 'em_andamento' && anterior === 'aguardando_cliente') return
    const status = { a_fazer:'a_entregar', em_andamento:'a_entregar', concluido:'entregue' }[alvo] || alvo
    if (anterior === status) return
    const aplicar = (st) => {
      const ajustar = (alvo) => (prev) => {
        const nova = new Set(prev)
        if (st === alvo) nova.add(clienteId); else nova.delete(clienteId)
        return nova
      }
      setEntregues(ajustar('entregue'))
      setAguardando(ajustar('aguardando_cliente'))
    }
    aplicar(status)
    setEntregaEm(prev => new Map(prev).set(clienteId, new Date().toISOString()))
    // aguardando_cliente só vai no payload quando entra ou sai desse status —
    // quem só usa entregue/a entregar continua funcionando sem a coluna nova
    const mexeAguardando = status === 'aguardando_cliente' || anterior === 'aguardando_cliente'
    const { error } = await supabase.from('cliente_entrega_competencia')
      .upsert({
        cliente_id: clienteId, competencia: compSel, entregue: status === 'entregue',
        ...(mexeAguardando ? { aguardando_cliente: status === 'aguardando_cliente' } : {}),
        atualizado_em: new Date().toISOString(),
      }, { onConflict: 'cliente_id,competencia' })
    if (error) {
      aplicar(anterior)
      show(/aguardando_cliente/.test(error.message || '')
        ? 'Falta criar a coluna no banco: rode supabase-schema-cliente-entrega-aguardando.sql no SQL Editor do Supabase.'
        : 'Erro ao mudar o status: ' + error.message)
    }
  }

  // Entrega automática: empresa com todas as obrigações da competência
  // concluídas vai pra "Entregue"; se aparecer obrigação nova, volta pra
  // "A entregar" (em andamento) e, quando tudo for concluído de novo, volta
  // pra "Entregue". Tarefas não contam — nem impedem nem desfazem a entrega.
  // Empresa completa sempre fica como entregue. Marcar "entregue" na mão com
  // obrigação pendente continua valendo: só volta pra "A entregar" quando
  // aparece obrigação nova depois da marcação, ou quando, com a tela aberta,
  // a empresa deixa de estar completa.
  const completoAntes = useRef(new Map())
  const jaEntregou = useRef(new Set())
  useEffect(() => {
    // espera as obrigações carregarem, senão a empresa "parece" completa
    if (entregaLida !== compSel || obrigacoes.length === 0) return
    const ts = (v) => (v ? Date.parse(v) || 0 : 0)
    const okObs = (o) => o.status === 'concluido' || o.status === 'nao_aplica'
    const anteriores = completoAntes.current
    if (anteriores.comp !== compSel) { anteriores.clear(); anteriores.comp = compSel }
    for (const c of clientes) {
      const obs = obrigacoes.filter(o => o.cliente_id === c.id && o.competencia === compSel)
      if (obs.length === 0 && !anteriores.has(c.id)) continue
      const completo = obs.length > 0 && obs.every(okObs)
      const antes = anteriores.get(c.id)
      anteriores.set(c.id, completo)
      const st = statusGeral(c.id)
      const mudouEm = ts(entregaEm.get(c.id))
      const chave = `${compSel}|${c.id}`
      if (!completo) jaEntregou.current.delete(chave)
      if (completo && st !== 'entregue') {
        // uma tentativa por empresa/competência: se a gravação falhar, não fica repetindo
        if (!jaEntregou.current.has(chave)) { jaEntregou.current.add(chave); handleMudarStatusGeral(c.id, 'entregue') }
      } else if (!completo && st === 'entregue') {
        const pendentes = obs.filter(o => !okObs(o))
        if (antes === true || pendentes.some(i => ts(i.created_at) > mudouEm)) handleMudarStatusGeral(c.id, 'a_entregar')
      }
    }
  }, [entregaLida, compSel, clientes, obrigacoes, entregues, aguardando, entregaEm])

  const carteiras = useMemo(() => {
    const s = new Set(clientes.map(c => c.carteira).filter(Boolean))
    return ['todas', ...Array.from(s).sort()]
  }, [clientes])

  const rows = useMemo(() => {
    const termo = busca.toLowerCase()
    return clientes
      .filter(c => {
        if (termo && !c.nome.toLowerCase().includes(termo) && !c.cnpj?.includes(termo)) return false
        if (carteira !== 'todas' && c.carteira !== carteira) return false
        return true
      })
      .map(c => ({ c }))
  }, [clientes, busca, carteira])

  // Drawer: leitura direta do store (sem useMemo) para refletir mudanças imediatas
  // Competência vista no modal da empresa — começa na da tela, mas dá pra
  // olhar as outras (as que a empresa tem obrigação) sem mudar a tela toda.
  const [compDrawer, setCompDrawer] = useState(compSel)
  useEffect(() => { setCompDrawer(compSel) }, [drawer?.c?.id, compSel])
  const opcoesCompDrawer = !drawer ? [] : (() => {
    const ord = (c) => { const [m, a] = String(c).split('/'); return Number(a) * 12 + Number(m) }
    const set = new Set([compSel, compDrawer])
    obrigacoes.forEach(o => { if (o.cliente_id === drawer.c.id && /^\d{2}\/\d{4}$/.test(o.competencia || '')) set.add(o.competencia) })
    return [...set].sort((a, b) => ord(b) - ord(a))
  })()

  const drawerObs = !drawer ? [] : obrigacoes.filter(o => {
    if (o.cliente_id !== drawer.c.id || o.competencia !== compDrawer) return false
    if (!drawer.dept) return true
    const tiposLegado = LEGACY_DEPT_TIPOS[drawer.dept.nome] || []
    return o.departamento_id === drawer.dept.id || tiposLegado.includes(o.tipo)
  })
  const drawerTasks = !drawer ? [] : tarefas.filter(t => {
    if (t.cliente_id !== drawer.c.id) return false
    if (!drawer.dept) return true
    return t.departamento_id === drawer.dept.id || (t.departamento||'').toLowerCase() === drawer.dept.nome.toLowerCase()
  })

  const drawerTasksPend = drawerTasks.filter(t => !t.concluida)

  // Lembretes pendentes dos itens do drawer aberto — alimenta o sino
  // preenchido nas linhas de obrigação/tarefa.
  useEffect(() => {
    if (!drawer) { setLembretesPendentes([]); return }
    listarLembretesPorItens({ obrigacaoIds: drawerObs.map(o => o.id), tarefaIds: drawerTasks.map(t => t.id) })
      .then(setLembretesPendentes)
      .catch(() => {})
  }, [drawer, drawerObs.length, drawerTasks.length])

  const lembreteDoItem = (obrigacaoId, tarefaId) =>
    lembretesPendentes.find(l => (obrigacaoId && l.obrigacao_id === obrigacaoId) || (tarefaId && l.tarefa_id === tarefaId))

  const recarregarLembretes = () =>
    listarLembretesPorItens({ obrigacaoIds: drawerObs.map(o => o.id), tarefaIds: drawerTasks.map(t => t.id) })
      .then(setLembretesPendentes).catch(() => {})

  // Anexos da empresa aberta no drawer — alimenta o 📎 de cada obrigação/tarefa
  const [anexosDrawer, setAnexosDrawer] = useState([])
  const [anexoAlvo, setAnexoAlvo] = useState(null) // { tipo: 'obrigacao' | 'tarefa', item }
  const recarregarAnexosDrawer = (clienteId) =>
    listarDocumentosPorCliente(clienteId).then(d => setAnexosDrawer(d || [])).catch(() => setAnexosDrawer([]))
  useEffect(() => {
    if (!drawer) { setAnexosDrawer([]); return }
    recarregarAnexosDrawer(drawer.c.id)
  }, [drawer?.c?.id, drawerTab]) // drawerTab: o que foi anexado na aba "Anexos" aparece no 📎 ao voltar
  const anexosDoItem = (tipo, id) => anexosDrawer.filter(d => (tipo === 'obrigacao' ? d.obrigacao_id : d.tarefa_id) === id)
  const enviarAnexoItem = async (arquivo, { darBaixa }) => {
    await anexarDocumentoAoItem({ clienteId: drawer.c.id, alvo: { tipo: anexoAlvo.tipo, id: anexoAlvo.item.id }, arquivo, darBaixa })
    await recarregarAnexosDrawer(drawer.c.id)
    if (darBaixa) await (anexoAlvo.tipo === 'obrigacao' ? fetchObrigacoes() : fetchTarefas())
    show?.(`Documento anexado${darBaixa ? ' e baixa aplicada' : ''}`)
  }

  // Observação de uma obrigação/tarefa (💬 do card)
  const [recalcAlvo, setRecalcAlvo] = useState(null) // obrigação PGDAS em aberto
  const [obsAlvo, setObsAlvo] = useState(null) // { tipo: 'obrigacao' | 'tarefa', item }
  const salvarObservacao = async (texto) => {
    const tabela = obsAlvo.tipo === 'obrigacao' ? 'obrigacoes' : 'tarefas'
    const { error } = await supabase.from(tabela)
      .update({ observacao: texto.trim() || null, updated_at: new Date().toISOString() }).eq('id', obsAlvo.item.id)
    if (error) throw error
    await (obsAlvo.tipo === 'obrigacao' ? fetchObrigacoes() : fetchTarefas())
    setObsAlvo(null)
    show?.(texto.trim() ? 'Observação salva' : 'Observação apagada')
  }

  const openDrawer = (c, dept) => { setDrawer({c, dept}); setDrawerTab('obrig') }

  // Abre o modal de uma empresa específica quando pedido de fora (ex: ao
  // clicar num cliente dentro de um card do Painel) — mesmo padrão de
  // filtroClienteTarefas no App.jsx/Tarefas.jsx.
  useEffect(() => {
    if (!clienteInicialId) return
    const c = clientes.find(cl => cl.id === clienteInicialId)
    if (c) openDrawer(c, null)
    onClienteInicialConsumido?.()
  }, [clienteInicialId, clientes])

  // Upload da Declaração do Simples — sobe pro Storage, IA extrai os
  // números gerenciais (faturamento, RBT12, alíquota, DAS) e grava em
  // dados_gerenciais_simples pra aparecer no painel compartilhável.
  const [enviandoDeclaracao, setEnviandoDeclaracao] = useState(false)
  const handleUploadDeclaracao = async (cliente, arquivo) => {
    if (!arquivo) return
    setEnviandoDeclaracao(true)
    try {
      const salvo = await uploadDeclaracaoSimples(arquivo, compDrawer, { clienteId: cliente.id })
      show?.(`Declaração processada — competência ${salvo.competencia}${salvo.faturamento_periodo ? `, faturamento R$ ${Number(salvo.faturamento_periodo).toLocaleString('pt-BR')}` : ''}${salvo.historicoPreenchido > 0 ? ` · +${salvo.historicoPreenchido} mês${salvo.historicoPreenchido !== 1 ? 'es' : ''} anterior${salvo.historicoPreenchido !== 1 ? 'es' : ''} preenchido${salvo.historicoPreenchido !== 1 ? 's' : ''}` : ''}`)
    } catch (e) {
      show?.('Erro ao processar declaração: ' + e.message)
    }
    setEnviandoDeclaracao(false)
  }

  // Upload do Relatório de Situação Fiscal (RFB) — sobe pro Storage, IA
  // extrai situação geral, débitos, parcelamentos e dívidas ativas (PGFN)
  // e grava em situacao_fiscal_rfb pra aparecer no painel compartilhável.
  // O mesmo campo aceita as certidões (CND): a IA diz se é federal, estadual
  // ou municipal, a esfera fica regular/pendente e o PDF vai pro painel.
  // Aceita vários arquivos de uma vez (relatório + CNDs).
  const [enviandoSituacaoFiscal, setEnviandoSituacaoFiscal] = useState(false)
  const handleUploadSituacaoFiscal = async (cliente, arquivos) => {
    const lista = Array.from(arquivos || [])
    if (lista.length === 0) return
    setEnviandoSituacaoFiscal(true)
    const resumos = []
    for (const arquivo of lista) {
      try {
        resumos.push(resumoFiscal(await uploadSituacaoFiscal(arquivo, compDrawer, { clienteId: cliente.id })))
      } catch (e) {
        resumos.push(`${arquivo.name}: erro — ${e.message}`)
      }
    }
    show?.(resumos.join(' · '))
    setEnviandoSituacaoFiscal(false)
  }

  // Link público do painel consolidado (PainelClientePage.jsx via main.jsx) —
  // leva o token do painel do cliente, não o id (ver docs/seguranca-rls.md)
  const linkPainel = (cliente) => urlPublica({ painel: chavePainel(cliente), competencia: compSel })

  // Abre o carrossel interno de painéis (PainelViewerModal) começando na
  // empresa clicada, na mesma ordem/filtro da visão ativa (cards respeita a
  // ordem manual arrastada; tabela usa a ordem natural) — dá pra ir
  // passando pro lado sem voltar pra lista a cada empresa.
  const handleVisualizarPainel = (cliente) => {
    const listaAtual = rows.map(r => r.c)
    const indiceInicial = listaAtual.findIndex(c => c.id === cliente.id)
    // empresa fora da lista filtrada (ex.: aberta pelo Ctrl K com filtro ativo):
    // abre nela mesma, seguida da lista — antes caía na primeira da lista
    if (indiceInicial < 0) setPainelViewer({ clientes: [cliente, ...listaAtual], indiceInicial: 0 })
    else setPainelViewer({ clientes: listaAtual, indiceInicial })
  }

  const handleCompartilharPainel = (cliente) => {
    const mensagem = `Olá! Segue o painel de ${cliente.nome} — competência ${compSel} — com obrigações, financeiro e demais informações:\n${linkPainel(cliente)}`
    window.open(`https://wa.me/?text=${encodeURIComponent(mensagem)}`, '_blank')
  }

  // Upload "às cegas" (sem empresa pré-selecionada) — manda a lista de
  // clientes pra IA identificar por nome/CNPJ dentro do documento, e ao
  // identificar já abre o modal da empresa + o painel público dela, pra
  // poupar o passo de achar a empresa manualmente antes.
  const clientesParaDetectar = clientes.map(c => ({ id: c.id, nome: c.nome, cnpj: c.cnpj }))

  const aoDetectarEmpresa = (salvo) => {
    const cliente = clientes.find(c => c.id === salvo.cliente_id)
    if (!cliente) return
    openDrawer(cliente, null)
    window.open(linkPainel(cliente), '_blank')
    return cliente
  }

  const [enviandoDeclaracaoAuto, setEnviandoDeclaracaoAuto] = useState(false)
  const handleUploadDeclaracaoAuto = async (arquivo) => {
    if (!arquivo) return
    setEnviandoDeclaracaoAuto(true)
    try {
      const salvo = await uploadDeclaracaoSimples(arquivo, compSel, { clientes: clientesParaDetectar })
      const cliente = aoDetectarEmpresa(salvo)
      const sufixoHistorico = salvo.historicoPreenchido > 0 ? ` · +${salvo.historicoPreenchido} mês${salvo.historicoPreenchido !== 1 ? 'es' : ''} anterior${salvo.historicoPreenchido !== 1 ? 'es' : ''} preenchido${salvo.historicoPreenchido !== 1 ? 's' : ''}` : ''
      show?.((cliente ? `Empresa identificada: ${cliente.nome} — declaração processada` : 'Declaração processada') + sufixoHistorico)
    } catch (e) {
      show?.('Erro: ' + e.message)
    }
    setEnviandoDeclaracaoAuto(false)
  }

  const [enviandoSituacaoFiscalAuto, setEnviandoSituacaoFiscalAuto] = useState(false)
  const handleUploadSituacaoFiscalAuto = async (arquivos) => {
    const lista = Array.from(arquivos || [])
    if (lista.length === 0) return
    setEnviandoSituacaoFiscalAuto(true)
    const resumos = []
    for (const arquivo of lista) {
      try {
        const salvo = await uploadSituacaoFiscal(arquivo, compSel, { clientes: clientesParaDetectar })
        // abre a empresa (e o painel) só uma vez, no primeiro arquivo
        const cliente = resumos.length === 0 ? aoDetectarEmpresa(salvo) : clientes.find(c => c.id === salvo.cliente_id)
        resumos.push(`${cliente ? `${cliente.nome}: ` : ''}${resumoFiscal(salvo)}`)
      } catch (e) {
        resumos.push(`${arquivo.name}: erro — ${e.message}`)
      }
    }
    show?.(resumos.join(' · '))
    setEnviandoSituacaoFiscalAuto(false)
  }

  // Soft-delete (marca ativo=false) — obrigações/tarefas/lançamentos já
  // gerados continuam existindo, só a empresa some das listagens.
  const handleDeleteCliente = async (c) => {
    if (await excluirEmpresa(c)) setDrawer(null)
  }

  // Mudar status da obrigação diretamente via supabase + refetch
  const handleStatusObs = async (obsId, novoStatus) => {
    setUpdatingId(obsId)
    await supabase.from('obrigacoes').update({ status: novoStatus, updated_at: new Date().toISOString() }).eq('id', obsId)
    await fetchObrigacoes()
    setUpdatingId(null)
  }

  // Excluir obrigação do card da empresa. Documentos ligados a ela ficam,
  // só soltam o vínculo (a FK de documentos não tem cascade).
  const handleDeleteObs = async (o) => {
    const nome = o.titulo || o.tipo
    if (!window.confirm(`Excluir a obrigação "${nome}" (${o.competencia}) de ${drawer?.c?.nome || 'esta empresa'}?\n\nSe ela for recorrente, "Gerar" cria de novo — pra não gerar mais, marque "não aplica" ou tire no cadastro da empresa.`)) return
    setUpdatingId(o.id)
    try {
      const { error: errDoc } = await supabase.from('documentos').update({ obrigacao_id: null, etapa_obrigacao_id: null }).eq('obrigacao_id', o.id)
      if (errDoc) throw errDoc
      const { error } = await supabase.from('obrigacoes').delete().eq('id', o.id)
      if (error) throw error
      await fetchObrigacoes()
      show?.(`Obrigação "${nome}" excluída`)
    } catch (e) {
      show?.('Erro ao excluir obrigação: ' + (e.message || e))
    }
    setUpdatingId(null)
  }

  const handleAddDept = async () => {
    const nome = novoDept.trim()
    if (!nome) return
    try {
      await criarDepartamento(nome)
      await carregarDepartamentos()
      show?.(`Módulo "${nome}" criado`)
    } catch (e) { show?.('Erro: ' + e.message) }
    setNovoDept(''); setShowAddDept(false)
  }

  // O que está rodando por trás dos menus (que ficam fechados): aparece ao lado deles
  const processando = gerando ? `Gerando ${compSel}… ${progressoGeracao}`.trim()
    : guiasRodando || (enviandoDeclaracaoAuto ? 'Processando a declaração…' : enviandoSituacaoFiscalAuto ? 'Processando a situação fiscal…' : null)

  const handleGerarCompetencia = async () => {
    setGerando(true)
    setProgressoGeracao('')
    try {
      const n = await gerarObrigacoesRecorrentesCompetencia(compSel, clientes.map(c => c.id),
        (feitas, total) => setProgressoGeracao(`${feitas}/${total}`))
      await fetchObrigacoes()
      show?.(n > 0 ? `${n} obrigação${n!==1?'ões':''} gerada${n!==1?'s':''} para ${compSel}` : `Nada novo pra gerar em ${compSel}`)
      // o Assessor confere no calendário oficial se falta alguma obrigação
      setShowSugestoes(true)
    } catch (e) { show?.('Erro: ' + e.message); await fetchObrigacoes() }
    setGerando(false)
    setProgressoGeracao('')
  }

  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', background:'var(--bg)', overflow:'hidden' }}>

      {/* Topbar */}
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'10px 16px', background:'var(--surface)', borderBottom:'1px solid var(--border)', flexShrink:0, flexWrap:'wrap', rowGap:6 }}>
        <div>
          <h2 style={{ fontSize:14, fontWeight:500, color:'var(--text1)', margin:0 }}>Fechamento</h2>
          <p style={{ fontSize:10, color:'var(--text3)', margin:0 }}>Andamento por empresa · {rows.length} empresas</p>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:5, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'5px 9px', marginLeft:12 }}>
          <span style={{ fontSize:12, color:'var(--text3)' }}>🔍</span>
          <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar empresa..."
            style={{ background:'none', border:'none', outline:'none', fontSize:11, color:'var(--text2)', width:160 }} />
        </div>
        {carteiras.length > 1 && (
          <select value={carteira} onChange={e => setCarteira(e.target.value)} aria-label="Carteira"
            style={{ width:'auto', background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'5px 8px', fontSize:11, color:'var(--text2)' }}>
            {carteiras.map(c => <option key={c} value={c}>{c==='todas'?'Todas as carteiras':c}</option>)}
          </select>
        )}
        <div style={{ marginLeft:'auto', display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
          <select value={compSel} onChange={e => setCompSel(e.target.value)} title="Competência da tela e da geração de obrigações" aria-label="Competência"
            style={{ width:'auto', background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'5px 8px', fontSize:11, color:'var(--text2)' }}>
            {opcoesComp.map(([c, rotulo]) => <option key={c} value={c}>{rotulo} ({c})</option>)}
          </select>
          {processando && (
            <span style={{ display:'flex', alignItems:'center', gap:5, fontSize:11, color:'var(--text2)' }}>
              <Loader2Icon size={12} style={{ animation:'spin 0.8s linear infinite' }} /> {processando}
              <style>{'@keyframes spin { to { transform: rotate(360deg); } }'}</style>
            </span>
          )}
          {verPorObrigacao && (
            <button onClick={() => setVerPorObrigacao(false)}
              style={{ display:'flex', alignItems:'center', gap:5, background:'var(--accent)', border:'1px solid var(--border)', borderRadius:8, padding:'5px 10px', fontSize:11, color:'#fff', cursor:'pointer', fontWeight:500 }}>
              <ArrowLeftIcon size={12} /> Voltar ao quadro
            </button>
          )}
          <MenuBarra rotulo="Preparar o mês" Icone={RefreshCwIcon}>
            <span className="fech-menu-titulo">Competência {compSel}</span>
            <button onClick={handleGerarCompetencia} disabled={gerando} title="Gerar obrigações recorrentes desta competência (automático, todas as empresas)">
              <RefreshCwIcon size={13} /> Gerar obrigações de {compSel}
            </button>
            <button onClick={() => setShowSugestoes(true)} title={`Obrigações de ${compSel} segundo o calendário oficial (Agenda Tributária, eSocial, SPED), para os regimes das suas empresas`}>
              <SparklesIcon size={13} /> Sugestões do Assessor
            </button>
            <button onClick={() => setShowLoteObs(true)} title="Criar uma obrigação escolhida à mão pra várias empresas">
              <ZapIcon size={13} /> Obrigações em lote
            </button>
            <button onClick={() => setVerPorObrigacao(true)} title="Ver por obrigação em quais empresas ela está e excluir as atribuídas por engano">
              <ListChecksIcon size={13} /> Conferir e excluir por obrigação
            </button>
            <div className="fech-menu-sep" />
            <span className="fech-menu-titulo">Tarefas em lote por módulo</span>
            {departamentos.map(d => (
              <button key={d.id} onClick={() => setLoteDept(d)}>{d.icone ? `${d.icone} ` : ''}{d.nome}</button>
            ))}
            <button onClick={() => setShowAddDept(true)}>+ Novo módulo</button>
          </MenuBarra>
          <MenuBarra rotulo="Importar" Icone={UploadCloudIcon}>
            <GuiasEmailOneflow onRodando={setGuiasRodando} />
            <label title="Sobe o PDF e identifica a empresa sozinho, sem precisar abrir ela antes" aria-disabled={enviandoDeclaracaoAuto}>
              <BarChart3Icon size={13} /> Declaração do Simples (detecta a empresa)
              <input type="file" accept=".pdf,application/pdf" style={{ display:'none' }} disabled={enviandoDeclaracaoAuto}
                onChange={(e) => { handleUploadDeclaracaoAuto(e.target.files?.[0]); e.target.value = '' }} />
            </label>
            <label title="Sobe o PDF e identifica a empresa sozinho, sem precisar abrir ela antes" aria-disabled={enviandoSituacaoFiscalAuto}>
              <FileTextIcon size={13} /> Situação Fiscal / CND (detecta a empresa)
              <input type="file" accept=".pdf,application/pdf" multiple style={{ display:'none' }} disabled={enviandoSituacaoFiscalAuto}
                onChange={(e) => { handleUploadSituacaoFiscalAuto(e.target.files); e.target.value = '' }} />
            </label>
          </MenuBarra>
        </div>
      </div>

      {/* Área principal */}
      <div style={{ flex:1, overflow:'hidden', position:'relative', display:'flex' }}>

        {verPorObrigacao ? (
          <ObrigacoesPorObrigacao obrigacoes={obrigacoes} clientes={clientes} compSel={compSel} onExcluidas={fetchObrigacoes} />
        ) : (
          <AndamentoFechamento rows={rows} todosClientes={clientes} carteiraAtual={carteira} obrigacoes={obrigacoes} compSel={compSel} statusGeral={statusGeral} entregaEm={entregaEm}
            onAbrir={(c) => (onAbrirAba ? onAbrirAba(c.id) : openDrawer(c, null))} onMudarStatusGeral={handleMudarStatusGeral} />
        )}

        {/* Modal da empresa (era um drawer lateral — agora abre centralizado) */}
        {drawer && (
          <>
            <div style={{ position:'fixed', inset:0, background:'var(--overlay)', zIndex:9 }} onClick={() => setDrawer(null)} />
            <div style={{ position:'fixed', top:'50%', left:'50%', transform:'translate(-50%,-50%)', width:640, maxWidth:'calc(100vw - 32px)',
              maxHeight:'85vh', zIndex:10, background:'var(--surface)', border:'1px solid var(--border)', borderRadius:'var(--r-xl)',
              display:'flex', flexDirection:'column', overflow:'hidden', boxShadow:'var(--shadow-lg)', animation:'popIn .18s ease' }}>
              <style>{`@keyframes popIn{from{opacity:0; transform:translate(-50%,-50%) scale(.96)}to{opacity:1; transform:translate(-50%,-50%) scale(1)}}`}</style>

              {/* Header drawer — navy */}
              <div style={{ padding:'12px 14px', borderBottom:'1px solid var(--navy2)', flexShrink:0,
                display:'flex', alignItems:'flex-start', gap:8, background:'var(--navy)' }}>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontSize:13, fontWeight:500, color:'#fff', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                    {drawer.c.nome}
                  </div>
                  <div style={{ fontSize:10, color:'var(--navy-text)', marginTop:2, display:'flex', alignItems:'center', gap:4 }}>
                    {drawer.dept?.nome||'Todos os módulos'} ·
                    <select value={compDrawer} onChange={e => setCompDrawer(e.target.value)} title="Ver outra competência desta empresa"
                      style={{ background:'rgba(255,255,255,.1)', border:'1px solid rgba(255,255,255,.2)', borderRadius:4, color:'#fff',
                        fontSize:10, padding:'1px 4px', cursor:'pointer', outline:'none' }}>
                      {opcoesCompDrawer.map(c => (
                        <option key={c} value={c} style={{ background:'var(--surface)', color:'var(--text1)' }}>{c}{c === compSel ? ' (tela)' : ''}</option>
                      ))}
                    </select>
                    {compDrawer !== compSel && (
                      <button onClick={() => setCompDrawer(compSel)} title={`Voltar para ${compSel}`}
                        style={{ background:'none', border:'none', color:'var(--navy-text)', cursor:'pointer', fontSize:10, textDecoration:'underline', padding:0 }}>
                        voltar
                      </button>
                    )}
                  </div>
                  <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginTop:6 }}>
                    {drawer.c.cnpj && (
                      <span style={{ fontSize:10, color:'var(--navy-text)', background:'rgba(255,255,255,.08)', border:'1px solid rgba(255,255,255,.15)', borderRadius:99, padding:'2px 8px' }}>
                        {drawer.c.cnpj}
                      </span>
                    )}
                    <span style={{ fontSize:10, color:'var(--navy-text)', background:'rgba(255,255,255,.08)', border:'1px solid rgba(255,255,255,.15)', borderRadius:99, padding:'2px 8px' }}>
                      {drawer.c.regime || 'SN'}
                    </span>
                    {drawer.c.carteira && (
                      <span style={{ fontSize:10, color:'var(--navy-text)', background:'rgba(255,255,255,.08)', border:'1px solid rgba(255,255,255,.15)', borderRadius:99, padding:'2px 8px' }}>
                        {drawer.c.carteira}
                      </span>
                    )}
                  </div>
                </div>
                {onOpenCadastro && (
                  <button onClick={() => onOpenCadastro(drawer.c.id)} title="Cadastro e configuração da empresa"
                    style={{ background:'rgba(255,255,255,.1)', border:'1px solid rgba(255,255,255,.15)', borderRadius:6, height:24, padding:'0 8px', gap:4,
                      display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:'var(--navy-text)', flexShrink:0, fontSize:11 }}>
                    <SettingsIcon size={13} /> Cadastro
                  </button>
                )}
                {onAbrirAba && (
                  <button onClick={() => { const id = drawer.c.id; setDrawer(null); onAbrirAba(id) }} title="Abrir a empresa numa aba (todos os módulos dela)"
                    style={{ background:'rgba(255,255,255,.1)', border:'1px solid rgba(255,255,255,.15)', borderRadius:6, height:24, padding:'0 8px', gap:4,
                      display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:'var(--navy-text)', flexShrink:0, fontSize:11 }}>
                    <PanelTopOpenIcon size={13} /> Abrir em aba
                  </button>
                )}
                <button onClick={() => handleDeleteCliente(drawer.c)} title="Excluir empresa"
                  style={{ background:'rgba(255,255,255,.1)', border:'1px solid rgba(255,255,255,.15)', borderRadius:6, width:24, height:24,
                    display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:'#f87171', flexShrink:0 }}>
                  <Trash2Icon size={13} />
                </button>
                <button onClick={() => setDrawer(null)}
                  style={{ background:'rgba(255,255,255,.1)', border:'1px solid rgba(255,255,255,.15)', borderRadius:6, width:24, height:24,
                    display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', color:'var(--navy-text)', flexShrink:0 }}>
                  <XIcon size={13} />
                </button>
              </div>

              {/* Tabs */}
              <div style={{ display:'flex', borderBottom:'1px solid var(--border)', flexShrink:0, background:'var(--surface)' }}>
                {[['obrig',`📋 Obrigações (${drawerObs.length})`],['tarefas',`✓ Tarefas pendentes (${drawerTasksPend.length})`],['anexos',`📎 Anexos`]].map(([id,lbl]) => (
                  <button key={id} onClick={() => setDrawerTab(id)}
                    style={{ flex:1, padding:'8px', fontSize:11, fontWeight:500, border:'none', background:'none', cursor:'pointer',
                      borderBottom:`2px solid ${drawerTab===id?'var(--accent)':'transparent'}`,
                      color:drawerTab===id?'var(--accent)':'var(--text3)' }}>
                    {lbl}
                  </button>
                ))}
              </div>

              {/* Body */}
              <div style={{ flex:1, overflowY:'auto', padding:'10px 14px', display:'flex', flexDirection:'column', gap:7, background:'var(--bg)' }}>

                {/* ── Obrigações — duas colunas: a entregar (pendente/vencido) x entregue (concluído/n.a.) ── */}
                {drawerTab === 'obrig' && (() => {
                  const aEntregar = drawerObs.filter(o => o.status === 'pendente' || o.status === 'vencido')
                  const entregues = drawerObs.filter(o => o.status === 'concluido' || o.status === 'nao_aplica')
                  const CardObs = ({ o }) => {
                    const cfg = STATUS_OBS_COLOR[o.status] || STATUS_OBS_COLOR.pendente
                    const busy = updatingId === o.id
                    const vencendo = isVencendo(o)
                    const lembrete = lembreteDoItem(o.id, null)
                    return (
                      <div style={{ background:'var(--surface)', border:'1px solid var(--border)',
                        borderLeft: vencendo ? `3px solid ${COR_VENCENDO}` : '1px solid var(--border)', borderRadius:8, padding:'10px 12px' }}>
                        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:6, marginBottom: (o.vencimento || o.responsavel) ? 6 : 0 }}>
                          <span style={{ fontSize:12, fontWeight:500, color:'var(--text1)' }}>{o.titulo || o.tipo}</span>
                          {podeRecalcular(o) && (
                            <button onClick={() => setRecalcAlvo(o)} title="Recalcular guia (Integra Contador) e enviar ao cliente"
                              style={{ background:'none', border:'none', cursor:'pointer', padding:2, flexShrink:0, marginLeft:'auto', color:'var(--text3)' }}
                              onMouseEnter={e => { e.currentTarget.style.color = 'var(--accent)' }}
                              onMouseLeave={e => { e.currentTarget.style.color = 'var(--text3)' }}>
                              <CalculatorIcon size={13} />
                            </button>
                          )}
                          <button onClick={() => setObsAlvo({ tipo: 'obrigacao', item: o })}
                            title={o.observacao ? `Observação: ${o.observacao}` : 'Escrever observação'}
                            style={{ background:'none', border:'none', cursor:'pointer', padding:2, flexShrink:0, marginLeft: podeRecalcular(o) ? 0 : 'auto',
                              color: o.observacao ? 'var(--text1)' : 'var(--text3)' }}>
                            <MessageSquareIcon size={13} />
                          </button>
                          <BotaoAnexos qtd={anexosDoItem('obrigacao', o.id).length} tamanho={13}
                            onClick={() => setAnexoAlvo({ tipo: 'obrigacao', item: o })} />
                          <button onClick={() => setLembreteAlvo({ obrigacaoId: o.id, titulo: o.titulo || o.tipo, lembrete })}
                            title={lembrete ? `Lembrete pra ${new Date(lembrete.data_hora).toLocaleString('pt-BR')}` : 'Marcar lembrete'}
                            style={{ background:'none', border:'none', cursor:'pointer', padding:2, flexShrink:0,
                              color: lembrete ? 'var(--accent)' : 'var(--text3)' }}>
                            {lembrete ? <BellRingIcon size={13} /> : <BellIcon size={13} />}
                          </button>
                          <button onClick={() => setAtribuirAlvo({ obrigacaoId: o.id, titulo: o.titulo || o.tipo, responsavel: o.responsavel })}
                            title={o.responsavel ? `Atribuída a ${o.responsavel}` : 'Atribuir a alguém'}
                            style={{ background:'none', border:'none', cursor:'pointer', padding:2, flexShrink:0,
                              color: o.responsavel ? 'var(--accent)' : 'var(--text3)' }}>
                            <UserIcon size={13} />
                          </button>
                          <button onClick={() => handleDeleteObs(o)} disabled={busy} title="Excluir obrigação"
                            style={{ background:'none', border:'none', cursor:'pointer', padding:2, flexShrink:0, color:'var(--text3)' }}
                            onMouseEnter={e => { e.currentTarget.style.color = 'var(--danger)' }}
                            onMouseLeave={e => { e.currentTarget.style.color = 'var(--text3)' }}>
                            <Trash2Icon size={13} />
                          </button>
                          <select
                            value={o.status || 'pendente'}
                            disabled={busy}
                            onChange={e => handleStatusObs(o.id, e.target.value)}
                            style={{ background:cfg.bg, border:`1px solid ${cfg.color}55`, borderRadius:99,
                              padding:'3px 8px', fontSize:9, color:cfg.color, fontWeight:600,
                              cursor:'pointer', outline:'none', opacity:busy?.6:1,
                              appearance:'none', WebkitAppearance:'none' }}>
                            {STATUS_OBS.map(s => (
                              <option key={s} value={s} style={{ background:'var(--surface)', color:'var(--text1)' }}>
                                {STATUS_OBS_LABEL[s]}
                              </option>
                            ))}
                          </select>
                        </div>
                        {o.vencimento && (
                          <div style={{ fontSize:10, color:o.status==='vencido'?'var(--danger)':vencendo?COR_VENCENDO:'var(--text3)', display:'flex', alignItems:'center', gap:4, fontWeight:vencendo?600:400 }}>
                            <CalendarIcon size={9} />
                            {o.status==='vencido'?'⚠ ':vencendo?'⏰ vence em breve · ':''}Venc. {new Date(o.vencimento+'T12:00:00').toLocaleDateString('pt-BR')}
                          </div>
                        )}
                        {o.responsavel && <div style={{ marginTop: o.vencimento ? 5 : 0 }}><ChipResponsavel item={o} /></div>}
                        {o.observacao && <ObservacaoCard texto={o.observacao} onClick={() => setObsAlvo({ tipo: 'obrigacao', item: o })} />}
                      </div>
                    )
                  }
                  return (
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
                      <div style={{ display:'flex', flexDirection:'column', gap:7, minWidth:0 }}>
                        <ColunaTitulo label="A entregar" qtd={aEntregar.length} cor="var(--warn)" />
                        {aEntregar.length === 0 && <VazioColuna texto="Nada pendente" />}
                        {aEntregar.map(o => <CardObs key={o.id} o={o} />)}
                      </div>
                      <div style={{ display:'flex', flexDirection:'column', gap:7, minWidth:0 }}>
                        <ColunaTitulo label="Entregue" qtd={entregues.length} cor="var(--ok)" />
                        {entregues.length === 0 && <VazioColuna texto="Nada entregue ainda" />}
                        {entregues.map(o => <CardObs key={o.id} o={o} />)}
                      </div>
                    </div>
                  )
                })()}

                {/* ── Tarefas pendentes — só consulta. Tarefas não contam no
                    fechamento; criar, editar, concluir e marcar lembretes fica
                    tudo na tela Tarefas. ── */}
                {drawerTab === 'tarefas' && (() => {
                  const pendentes = drawerTasksPend
                  const irParaTarefas = () => { setDrawer(null); onOpenTarefas?.(drawer.c.id) }
                  return (
                    <div style={{ display:'flex', flexDirection:'column', gap:7 }}>
                      <div style={{ display:'flex', alignItems:'center', gap:8, fontSize:11, color:'var(--text3)',
                        background:'var(--surface)', border:'1px dashed var(--border2)', borderRadius:8, padding:'8px 10px' }}>
                        <span style={{ flex:1 }}>Só para consulta: tarefas não contam no fechamento. Para criar, editar, concluir ou marcar lembretes, use a tela Tarefas.</span>
                        {onOpenTarefas && (
                          <button onClick={irParaTarefas} className="btn btn-sm" style={{ flexShrink:0 }}>
                            Abrir em Tarefas <ChevronRightIcon size={12} />
                          </button>
                        )}
                      </div>
                      {pendentes.length === 0 && <VazioColuna texto="Nenhuma tarefa pendente para esta empresa" />}
                      {pendentes.map(t => {
                        const overdue = isOverdue(t.vencimento)
                        const corStatus = overdue ? 'var(--danger)' : t.prioridade === 'alta' ? 'var(--warn)' : 'var(--border2)'
                        return (
                          <div key={t.id} onClick={irParaTarefas} title="Abrir na tela Tarefas"
                            style={{ background:'var(--surface)', border:'1px solid var(--border)', borderLeft:`3px solid ${corStatus}`,
                              borderRadius:8, padding:'9px 12px', cursor: onOpenTarefas ? 'pointer' : 'default' }}>
                            <div style={{ fontSize:12, fontWeight:500, color:'var(--text1)', lineHeight:1.4 }}>
                              <PriDot pri={t.prioridade} /> {t.titulo}
                            </div>
                            <div style={{ display:'flex', gap:6, alignItems:'center', marginTop:4, flexWrap:'wrap' }}>
                              <DeptChip dept={t.departamento} />
                              {t.vencimento && (
                                <span style={{ fontSize:10, color:overdue?'var(--danger)':'var(--text3)', fontWeight:overdue?700:400, display:'flex', alignItems:'center', gap:3 }}>
                                  <CalendarIcon size={9} />{overdue ? 'Atrasada · ' : ''}{fmtDate(t.vencimento)}
                                </span>
                              )}
                              {t.responsavel && <ChipResponsavel item={t} />}
                            </div>
                            {t.observacao && <ObservacaoCard texto={t.observacao} />}
                          </div>
                        )
                      })}
                    </div>
                  )
                })()}

                {/* ── Anexos ── */}
                {drawerTab === 'anexos' && <AbaAnexosEmpresa clienteId={drawer.c.id} />}
              </div>

              {/* Footer drawer */}
              <div style={{ padding:'10px 14px', borderTop:'1px solid var(--border)', flexShrink:0, display:'flex', flexDirection:'column', gap:7, background:'var(--surface)' }}>
                <div style={{ display:'flex', gap:7 }}>
                  <button onClick={() => { setShowNovaObs(true) }}
                    style={{ flex:1, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'7px', fontSize:11, color:'var(--text2)', fontWeight:500, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:4 }}>
                    🧾 + Obrigação
                  </button>
                </div>
                <div style={{ display:'flex', gap:7 }}>
                  <label style={{ flex:1, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'7px', fontSize:11, color:'var(--text2)', fontWeight:500, cursor:enviandoDeclaracao?'default':'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:4, opacity:enviandoDeclaracao?.6:1 }}>
                    <BarChart3Icon size={12} /> {enviandoDeclaracao ? 'Processando...' : 'Declaração do Simples'}
                    <input type="file" accept=".pdf,application/pdf" style={{ display:'none' }} disabled={enviandoDeclaracao}
                      onChange={(e) => { handleUploadDeclaracao(drawer.c, e.target.files?.[0]); e.target.value = '' }} />
                  </label>
                  <label style={{ flex:1, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'7px', fontSize:11, color:'var(--text2)', fontWeight:500, cursor:enviandoSituacaoFiscal?'default':'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:4, opacity:enviandoSituacaoFiscal?.6:1 }}>
                    <FileTextIcon size={12} /> {enviandoSituacaoFiscal ? 'Processando...' : 'Situação Fiscal / CND'}
                    <input type="file" accept=".pdf,application/pdf" multiple style={{ display:'none' }} disabled={enviandoSituacaoFiscal}
                      title="Relatório de Situação Fiscal e/ou certidões (federal, estadual, municipal) — pode escolher vários"
                      onChange={(e) => { handleUploadSituacaoFiscal(drawer.c, e.target.files); e.target.value = '' }} />
                  </label>
                </div>
                <button onClick={() => setShowCndManual(true)}
                  style={{ width:'100%', background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'7px', fontSize:11, color:'var(--text2)', fontWeight:500, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:4 }}>
                  🛡️ CND — marcar à mão
                </button>
                <div style={{ display:'flex', gap:7 }}>
                  <button onClick={() => handleVisualizarPainel(drawer.c)}
                    title="Ver o painel do cliente aqui dentro, com setas pra ir passando pelas outras empresas"
                    style={{ flex:1, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'7px', fontSize:11, color:'var(--text2)', fontWeight:500, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:4 }}>
                    <EyeIcon size={12} /> Visualizar painel
                  </button>
                  <button onClick={() => handleCompartilharPainel(drawer.c)}
                    style={{ flex:1, background:'var(--accent)', border:'none', borderRadius:8, padding:'7px', fontSize:11, color:'#fff', fontWeight:500, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', gap:4 }}>
                    <Share2Icon size={12} /> Compartilhar
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Modal novo módulo (departamento) */}
      {showAddDept && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.6)', zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center' }}
          onClick={() => setShowAddDept(false)}>
          <div style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:12, padding:20, width:300 }}
            onClick={e => e.stopPropagation()}>
            <div style={{ fontSize:13, fontWeight:500, color:'var(--text1)', marginBottom:12 }}>🏢 Novo módulo</div>
            <input value={novoDept} onChange={e => setNovoDept(e.target.value)}
              onKeyDown={e => e.key==='Enter' && handleAddDept()} autoFocus
              placeholder="Ex: Trabalhista, Pessoal..."
              style={{ width:'100%', background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'8px 10px', fontSize:13, color:'var(--text1)', marginBottom:12, outline:'none' }} />
            <div style={{ display:'flex', gap:8 }}>
              <button onClick={() => setShowAddDept(false)}
                style={{ flex:1, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'8px', fontSize:12, color:'var(--text2)', cursor:'pointer' }}>Cancelar</button>
              <button onClick={handleAddDept}
                style={{ flex:1, background:'var(--navy)', border:'none', borderRadius:8, padding:'8px', fontSize:12, color:'#fff', fontWeight:500, cursor:'pointer' }}>Adicionar</button>
            </div>
          </div>
        </div>
      )}

      {recalcAlvo && (
        <ModalRecalcularGuia obrigacao={recalcAlvo} cliente={clientes.find(c => c.id === recalcAlvo.cliente_id)}
          onClose={() => setRecalcAlvo(null)} onFeito={() => fetchObrigacoes()} />
      )}

      {/* Modal nova obrigação (modelo novo: departamentos/tipos_obrigacao) */}
      {showNovaObs && drawer && (
        <NovaObrigacaoModal
          cliente={drawer.c}
          dept={drawer.dept}
          departamentos={departamentos}
          competencia={compDrawer}
          onClose={() => setShowNovaObs(false)}
          onSaved={async () => { setShowNovaObs(false); await fetchObrigacoes() }}
        />
      )}

      {/* Modal atribuir obrigação/tarefa a alguém (ou ao cliente) */}
      {atribuirAlvo && (
        <ModalAtribuir
          alvo={atribuirAlvo}
          onClose={() => setAtribuirAlvo(null)}
          onSaved={async () => { const ehObrigacao = !!atribuirAlvo.obrigacaoId; setAtribuirAlvo(null); await (ehObrigacao ? fetchObrigacoes() : fetchTarefas()) }}
        />
      )}

      {/* Observação de uma obrigação/tarefa (💬 do card) */}
      {obsAlvo && (
        <ModalObservacao
          titulo={obsAlvo.item.titulo || obsAlvo.item.tipo}
          subtitulo={`${obsAlvo.tipo === 'obrigacao' ? 'Obrigação' : 'Tarefa'}${drawer ? ` · ${drawer.c.nome}` : ''}`}
          texto={obsAlvo.item.observacao || ''}
          onSalvar={salvarObservacao}
          onClose={() => setObsAlvo(null)}
        />
      )}

      {/* Anexos de uma obrigação/tarefa (📎 do card) */}
      {anexoAlvo && drawer && (
        <AnexosItemModal
          titulo={anexoAlvo.item.titulo || anexoAlvo.item.tipo}
          subtitulo={`${anexoAlvo.tipo === 'obrigacao' ? 'Obrigação' : 'Tarefa'} · ${drawer.c.nome}`}
          anexos={anexosDoItem(anexoAlvo.tipo, anexoAlvo.item.id)}
          concluido={anexoAlvo.tipo === 'obrigacao' ? ['concluido', 'nao_aplica'].includes(anexoAlvo.item.status) : !!anexoAlvo.item.concluida}
          onEnviar={enviarAnexoItem}
          onSubstituir={async (anexo, arquivo) => {
            await substituirAnexoDoItem({ clienteId: drawer.c.id, anexo, arquivo })
            await recarregarAnexosDrawer(drawer.c.id)
            show?.('Anexo substituído')
          }}
          onMarcarPaga={async (doc, paga, justificativa) => {
            const patch = await marcarGuiaPaga(doc.id, paga, justificativa)
            setAnexosDrawer(prev => prev.map(d => d.id === doc.id ? { ...d, ...patch } : d))
            show?.(paga ? 'Guia marcada como paga.' : 'Guia voltou a ficar em aberto.')
          }}
          onExcluir={async (doc, justificativa) => {
            await excluirDocumentoComJustificativa(doc, justificativa)
            await recarregarAnexosDrawer(drawer.c.id)
            show?.('Documento excluído (justificativa registrada).')
          }}
          onAlternarPainel={async (doc) => {
            const novo = proximaExibicaoPainel(doc)
            await definirExibicaoPainel(doc.id, novo)
            setAnexosDrawer(prev => prev.map(d => d.id === doc.id ? { ...d, painel_exibicao: novo } : d))
            show?.(novo === 'oculto' ? 'Documento tirado do painel do cliente (continua aqui no gestor).' : 'Documento vai aparecer no painel do cliente.')
          }}
          onAbrir={(doc) => abrirLinkAssinado(doc.storage_path).catch(e => show?.('Erro: ' + e.message))}
          onClose={() => setAnexoAlvo(null)}
        />
      )}

      {/* Modal marcar lembrete */}
      {lembreteAlvo && (
        <ModalLembrete
          alvo={lembreteAlvo}
          onClose={() => setLembreteAlvo(null)}
          onSaved={async () => { setLembreteAlvo(null); await recarregarLembretes() }}
        />
      )}

      {/* Modal CND estadual/municipal */}
      {showCndManual && drawer && (
        <ModalCndManual
          cliente={drawer.c}
          competencia={compDrawer}
          onClose={() => setShowCndManual(false)}
          onSaved={() => { setShowCndManual(false); show?.('CND estadual/municipal atualizada') }}
        />
      )}

      {/* Carrossel interno de painéis — "Visualizar painel" */}
      {painelViewer && (
        <PainelViewerModal
          clientes={painelViewer.clientes}
          indiceInicial={painelViewer.indiceInicial}
          competencia={compSel}
          onClose={() => setPainelViewer(null)}
        />
      )}

      {/* Modal tarefas em lote por módulo */}
      {loteDept && (
        <ModalTarefasLote
          dept={loteDept}
          clientes={clientes}
          onClose={() => setLoteDept(null)}
          onSaved={async () => { setLoteDept(null); await fetchTarefas(); show?.('Tarefas criadas') }}
        />
      )}

      {/* Sugestões do Assessor (calendário oficial) para a competência */}
      {showSugestoes && (
        <SugestoesObrigacoes
          competencia={compSel}
          clientes={clientes}
          nomesExistentes={[...new Set(obrigacoes.map(o => o.titulo || o.tipo).filter(Boolean))]}
          onClose={() => setShowSugestoes(false)}
          onProgramar={(o) => {
            // vencimento no mesmo mês da competência ou no seguinte vira regra recorrente
            const [mc, ac] = compSel.split('/').map(Number)
            const [av, mv, dv] = (o.vencimento || '').split('-').map(Number)
            const difMeses = o.vencimento ? (av * 12 + mv) - (ac * 12 + mc) : null
            setSugestaoLote({
              nome: o.nome,
              periodicidade: o.periodicidade,
              mesVencimento: difMeses === 0 ? 'mesmo' : difMeses === 1 ? 'seguinte' : null,
              diaVencimento: difMeses === 0 || difMeses === 1 ? dv : null,
              clienteIds: clientes.filter(c => !o.regimes.length || o.regimes.includes(regimeSigla(c.regime))).map(c => c.id),
            })
            setShowSugestoes(false)
            setShowLoteObs(true)
          }}
        />
      )}

      {/* Modal obrigações em lote (escolha manual de empresas + tipo) */}
      {showLoteObs && (
        <ModalObrigacoesLote
          departamentos={departamentos}
          clientes={clientes}
          competenciaInicial={compSel}
          sugestao={sugestaoLote}
          onClose={() => { setShowLoteObs(false); setSugestaoLote(null) }}
          onSaved={async (resultado) => {
            setShowLoteObs(false)
            setSugestaoLote(null)
            await fetchObrigacoes()
            show?.(`${resultado.criadas} criada${resultado.criadas!==1?'s':''}${resultado.reativadas ? `, ${resultado.reativadas} reativada${resultado.reativadas!==1?'s':''} (estava${resultado.reativadas!==1?'m':''} "não aplica")` : ''}${resultado.jaExistiam ? `, ${resultado.jaExistiam} já existia${resultado.jaExistiam!==1?'m':''}` : ''}`)
          }}
        />
      )}
    </div>
  )
}

// ── Aba Anexos (modal de empresa) ────────────────────────────────────────────
// Documentos da tabela "documentos" (upload manual + IA, ver documentosApi.js)
// filtrados pra esse cliente — reaproveita o mesmo bucket/URL assinada
// usados na aba "Concluídos" de DocumentosPage.jsx. Também é o atalho pra
// enviar um documento novo e já rodar a identificação por IA sem sair do
// card da empresa (mesmo fluxo de DocumentosPage.jsx, só que com o cliente
// já sabido — nem precisa perguntar "de qual empresa é").
// Exportada: também é o módulo Documentos da aba da empresa (EmpresaAbaPage).
export function AbaAnexosEmpresa({ clienteId }) {
  const [docs, setDocs] = useState(null) // null = carregando
  const [erro, setErro] = useState(null)
  const { show } = useToast()
  const fetchObrigacoes = useStore(s => s.fetchObrigacoes)
  const fetchTarefas = useStore(s => s.fetchTarefas)

  const [candidatos, setCandidatos] = useState([])
  const [fila, setFila] = useState([]) // [{id, arquivo, status, storagePath, sugestao, candidatoId, ignorar, erro}]
  const [arrastando, setArrastando] = useState(false)
  const [confirmando, setConfirmando] = useState(false)
  const [docTrocando, setDocTrocando] = useState(null) // id do doc com o seletor de vínculo aberto
  const [novoVinculoId, setNovoVinculoId] = useState('') // valor escolhido no seletor, até confirmar (select controlado)
  const [docExcluindo, setDocExcluindo] = useState(null) // id do doc com a confirmação de exclusão aberta
  const [processandoDocId, setProcessandoDocId] = useState(null) // id do doc em troca/exclusão (desabilita os botões dele)

  const recarregarDocs = () => listarDocumentosPorCliente(clienteId).then(setDocs).catch(e => setErro(e.message))

  // Corrige um documento vinculado errado pela IA (ou trocado à mão) sem
  // precisar excluir e reenviar o arquivo -- desfaz a baixa antiga e aplica
  // a nova (ou nenhuma, se candidatoId vier vazio).
  const trocarVinculo = async (doc, candidatoId) => {
    setProcessandoDocId(doc.id)
    try {
      const candidato = candidatoId ? candidatos.find(c => c.id === candidatoId) : null
      await reatribuirDocumento(doc.id, candidato)
      // recarrega candidatos também -- sem isso a lista ficava com o item
      // que acabou de ser concluído ainda aparecendo como "em aberto" (e o
      // que acabou de voltar a pendente pelo desfazer ainda faltando),
      // até a próxima vez que a aba fosse reaberta do zero
      await Promise.all([recarregarDocs(), fetchObrigacoes(), fetchTarefas(), listarCandidatos().then(cs => setCandidatos(cs.filter(c => c.clienteId === clienteId)))])
      setDocTrocando(null)
      show?.(candidato ? 'Vínculo atualizado — baixa aplicada no novo item.' : 'Vínculo removido — documento fica só arquivado.')
    } catch (e) {
      show?.('Erro ao trocar vínculo: ' + e.message)
    } finally {
      setProcessandoDocId(null)
    }
  }

  // desfazerVinculo=true também reverte a baixa (obrigação/tarefa volta a
  // pendente) -- pra quando o documento foi vinculado errado e a baixa não
  // devia ter acontecido; false só remove o arquivo e mantém a baixa.
  const excluirDoc = async (doc, desfazerVinculo) => {
    setProcessandoDocId(doc.id)
    try {
      await excluirDocumento(doc.id, { desfazerVinculo })
      await Promise.all([recarregarDocs(), fetchObrigacoes(), fetchTarefas()])
      setDocExcluindo(null)
      show?.(desfazerVinculo ? 'Documento excluído e baixa desfeita.' : 'Documento excluído.')
    } catch (e) {
      show?.('Erro ao excluir: ' + e.message)
    } finally {
      setProcessandoDocId(null)
    }
  }

  useEffect(() => {
    setDocs(null)
    setFila([])
    recarregarDocs()
    // só os candidatos desse cliente -- fora de reduzir ruído na IA, também
    // dispensa um seletor de empresa na revisão (já sabido pelo card aberto)
    listarCandidatos().then(cs => setCandidatos(cs.filter(c => c.clienteId === clienteId))).catch(() => {})
  }, [clienteId])

  // Documento de obrigação no painel do cliente ou só aqui no gestor: a guia
  // vai sozinha; declaração, recibo, folha... o escritório escolhe.
  const alternarPainel = async (doc) => {
    const mostrar = doc.painel_exibicao === 'oculto'
    const novo = proximaExibicaoPainel(doc)
    setProcessandoDocId(doc.id)
    try {
      await definirExibicaoPainel(doc.id, novo)
      setDocs(prev => prev.map(d => d.id === doc.id ? { ...d, painel_exibicao: novo } : d))
      show?.(mostrar ? 'Documento vai aparecer no painel do cliente.' : 'Documento tirado do painel do cliente (continua aqui no gestor).')
    } catch (e) {
      show?.('Erro: ' + e.message)
    } finally {
      setProcessandoDocId(null)
    }
  }

  const baixar = async (doc) => {
    try {
      await abrirLinkAssinado(doc.storage_path)
    } catch (e) {
      show?.('Erro ao gerar link: ' + e.message)
    }
  }

  const processarArquivo = async (arquivo) => {
    const id = crypto.randomUUID()
    setFila(prev => [...prev, { id, arquivo, status: 'enviando' }])
    try {
      const storagePath = await uploadArquivo(arquivo)
      setFila(prev => prev.map(it => it.id === id ? { ...it, status: 'processando', storagePath } : it))
      const sugestao = await identificarDocumento(arquivo, candidatos)
      setFila(prev => prev.map(it => it.id === id ? {
        ...it, status: 'pronto', sugestao, candidatoId: sugestao.candidatoId || '', ignorar: false,
      } : it))
    } catch (e) {
      setFila(prev => prev.map(it => it.id === id ? { ...it, status: 'erro', erro: e.message } : it))
    }
  }

  const adicionarArquivos = (fileList) => Array.from(fileList || []).forEach(processarArquivo)
  const onDrop = (e) => { e.preventDefault(); setArrastando(false); adicionarArquivos(e.dataTransfer.files) }

  const prontos = fila.filter(it => it.status === 'pronto' && !it.ignorar)

  const confirmar = async () => {
    if (prontos.length === 0) return
    setConfirmando(true)
    let confirmados = 0, comBaixa = 0
    const falhas = []
    const bloqueados = new Set() // documento de outra empresa: continua na fila para corrigir
    for (const it of prontos) {
      try {
        const avisoEmpresa = await travarOutraEmpresa(it.arquivo, clienteId)
        const candidato = it.candidatoId ? candidatos.find(c => c.id === it.candidatoId) : null
        const doc = await criarDocumento({
          nomeArquivo: it.arquivo.name, storagePath: it.storagePath,
          tipoMime: it.arquivo.type, tamanhoBytes: it.arquivo.size,
          sugestao: avisoEmpresa ? { ...it.sugestao, observacao: avisoEmpresa } : it.sugestao,
        })
        await confirmarDocumento(doc.id, { clienteId, candidato, conferido: true })
        confirmados++
        if (candidato) comBaixa++
      } catch (e) {
        if (e.outraEmpresa) bloqueados.add(it.id)
        falhas.push(`${it.arquivo.name}: ${e.message}`)
      }
    }
    setFila(prev => prev.filter(it => bloqueados.has(it.id) || !prontos.some(p => p.id === it.id)))
    // recarrega candidatos também -- sem isso, confirmar um documento não
    // tirava o item recém-concluído da lista de correspondências (ficava
    // selecionável de novo até reabrir a aba do zero)
    await Promise.all([recarregarDocs(), fetchObrigacoes(), fetchTarefas(), listarCandidatos().then(cs => setCandidatos(cs.filter(c => c.clienteId === clienteId)))])
    setConfirmando(false)
    show?.(
      falhas.length > 0
        ? `${confirmados} confirmado${confirmados !== 1 ? 's' : ''}, ${falhas.length} falhou/falharam: ${falhas.join('; ')}`
        : `${confirmados} documento${confirmados !== 1 ? 's' : ''} confirmado${confirmados !== 1 ? 's' : ''}${comBaixa > 0 ? `, ${comBaixa} deu baixa numa obrigação/tarefa` : ''}`
    )
  }

  return <>
    <div
      onDragOver={e => { e.preventDefault(); setArrastando(true) }}
      onDragLeave={() => setArrastando(false)}
      onDrop={onDrop}
      style={{
        border: `1.5px dashed ${arrastando ? 'var(--accent)' : 'var(--border2)'}`, borderRadius: 8,
        padding: '14px 10px', textAlign: 'center', background: arrastando ? 'var(--accent-dim)' : 'var(--surface2)',
      }}
    >
      <UploadCloudIcon size={18} color="var(--text3)" style={{ marginBottom: 4 }} />
      <div style={{ fontSize: 11.5, color: 'var(--text2)' }}>
        <SparklesIcon size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
        Solte um comprovante/guia aqui, ou{' '}
        <label style={{ color: 'var(--accent)', cursor: 'pointer', textDecoration: 'underline', fontWeight: 600 }}>
          selecione
          <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" multiple
            style={{ display: 'none' }} onChange={e => { adicionarArquivos(e.target.files); e.target.value = '' }} />
        </label>
        {' '}— a IA identifica e já sugere dar baixa na obrigação/tarefa
      </div>
    </div>

    {fila.map(it => (
      <div key={it.id} style={{ background:'var(--surface)', border:'1px solid var(--border)', borderRadius:8, padding:'9px 11px' }}>
        <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom: it.status === 'pronto' ? 7 : 0 }}>
          <FileIcon size={13} color="var(--text3)" style={{ flexShrink:0 }} />
          <span style={{ fontSize:11.5, fontWeight:600, color:'var(--text1)', flex:1, minWidth:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
            {it.arquivo.name}
          </span>
          {(it.status === 'enviando' || it.status === 'processando') && (
            <span style={{ display:'flex', alignItems:'center', gap:4, fontSize:10.5, color:'var(--text3)' }}>
              <Loader2Icon size={12} style={{ animation:'spin 0.8s linear infinite' }} />
              {it.status === 'enviando' ? 'Enviando...' : 'Identificando...'}
            </span>
          )}
          {it.status === 'erro' && <span style={{ fontSize:10.5, color:'var(--danger)' }}>{it.erro}</span>}
          {it.status === 'pronto' && (
            <span className={`badge ${CONFIANCA_BADGE_EMPRESA[it.sugestao.confianca] || 'badge-gray'}`}>{it.sugestao.confianca}</span>
          )}
        </div>
        {it.status === 'pronto' && (
          <div style={{ display:'flex', gap:8, alignItems:'end' }}>
            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ fontSize:9.5, color:'var(--text3)', marginBottom:2, textTransform:'uppercase', letterSpacing:.4 }}>Tipo (IA)</div>
              <div style={{ fontSize:11, color:'var(--text2)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{it.sugestao.tipoDocumento}</div>
            </div>
            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ fontSize:9.5, color:'var(--text3)', marginBottom:2, textTransform:'uppercase', letterSpacing:.4 }}>Dar baixa em</div>
              <select value={it.candidatoId}
                onChange={e => setFila(prev => prev.map(x => x.id === it.id ? { ...x, candidatoId: e.target.value } : x))}
                style={{ width:'100%', fontSize:11, padding:'4px 6px' }}>
                <option value="">Nenhuma correspondência</option>
                <OpcoesCandidatos candidatos={candidatos} />
              </select>
            </div>
          </div>
        )}
        {it.sugestao?.observacao && it.status === 'pronto' && (
          <div style={{ fontSize:10.5, color:'var(--text3)', marginTop:5, fontStyle:'italic' }}>"{it.sugestao.observacao}"</div>
        )}
      </div>
    ))}

    {prontos.length > 0 && (
      <button className="btn btn-accent" style={{ fontSize:12 }} onClick={confirmar} disabled={confirmando}>
        <CheckIcon size={13} />
        {confirmando ? 'Confirmando...' : `Confirmar ${prontos.length} documento${prontos.length !== 1 ? 's' : ''}`}
      </button>
    )}

    <style>{'@keyframes spin { to { transform: rotate(360deg); } }'}</style>

    {erro && <p style={{ color:'var(--danger)', fontSize:12 }}>{erro}</p>}
    {!erro && docs == null && <p style={{ color:'var(--text3)', fontSize:12 }}>Carregando...</p>}
    {!erro && docs != null && docs.length === 0 && (
      <div style={{ textAlign:'center', color:'var(--text3)', fontSize:12, padding:'24px 0' }}>Nenhum anexo pra essa empresa</div>
    )}
    {docs?.map(doc => {
      const vinculo = doc.etapas_obrigacao ? `✓ ${doc.obrigacoes?.titulo || 'Obrigação'} — deu baixa`
        : doc.tarefas ? `✓ Tarefa: ${doc.tarefas.titulo} — deu baixa`
        : doc.obrigacoes ? `✓ ${doc.obrigacoes.titulo || 'Obrigação'}`
        : 'Sem vínculo (só arquivado)'
      const processando = processandoDocId === doc.id
      return (
      <div key={doc.id} style={{ background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'10px 12px' }}>
        <div style={{ display:'flex', alignItems:'center', gap:10 }}>
          <FileIcon size={14} color="var(--text3)" style={{ flexShrink:0 }} />
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:11, fontWeight:500, color:'var(--text1)', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
              {doc.tipo_documento_sugerido || doc.nome_arquivo}
            </div>
            <div style={{ fontSize:10, color: doc.etapas_obrigacao || doc.tarefas || doc.obrigacoes ? 'var(--ok)' : 'var(--text3)', marginTop:2 }}>
              {vinculo} · {new Date(doc.created_at).toLocaleDateString('pt-BR')}
              {doc.obrigacao_id && doc.painel_exibicao === 'oculto' && <span style={{ color:'var(--text3)' }}> · fora do painel</span>}
            </div>
          </div>
          {doc.obrigacao_id && 'painel_exibicao' in doc && (
            <button onClick={() => alternarPainel(doc)} disabled={processando}
              title={doc.painel_exibicao === 'oculto' ? 'Fora do painel do cliente — clique para mostrar' : 'No painel do cliente — clique para tirar'}
              style={{ background:'none', border:'none', color: doc.painel_exibicao === 'oculto' ? 'var(--text3)' : 'var(--accent)', cursor:'pointer', padding:2, flexShrink:0 }}>
              {doc.painel_exibicao === 'oculto' ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
            </button>
          )}
          <button onClick={() => baixar(doc)} title="Baixar" disabled={processando}
            style={{ background:'none', border:'none', color:'var(--text3)', cursor:'pointer', padding:2, flexShrink:0 }}>
            <DownloadIcon size={13} />
          </button>
          <button onClick={() => {
              const abrindo = docTrocando !== doc.id
              setDocTrocando(abrindo ? doc.id : null)
              setNovoVinculoId(abrindo ? (doc.etapa_obrigacao_id || doc.tarefa_id || '') : '')
              setDocExcluindo(null)
            }}
            title="Trocar a obrigação/tarefa que esse documento resolve" disabled={processando}
            style={{ background:'none', border:'none', color: docTrocando === doc.id ? 'var(--accent)' : 'var(--text3)', cursor:'pointer', padding:2, flexShrink:0 }}>
            <RefreshCwIcon size={13} />
          </button>
          <button onClick={() => { setDocExcluindo(docExcluindo === doc.id ? null : doc.id); setDocTrocando(null) }}
            title="Excluir esse documento" disabled={processando}
            style={{ background:'none', border:'none', color: docExcluindo === doc.id ? 'var(--danger)' : 'var(--text3)', cursor:'pointer', padding:2, flexShrink:0 }}>
            <Trash2Icon size={13} />
          </button>
        </div>

        {docTrocando === doc.id && (
          <div style={{ marginTop:8, paddingTop:8, borderTop:'1px solid var(--border)', display:'flex', gap:6, alignItems:'center' }}>
            <select value={novoVinculoId} disabled={processando}
              onChange={e => setNovoVinculoId(e.target.value)}
              style={{ flex:1, minWidth:0, fontSize:11, padding:'5px 7px' }}>
              <option value="">Nenhuma correspondência (só arquivar)</option>
              <OpcoesCandidatos candidatos={candidatos} />
            </select>
            <button onClick={() => trocarVinculo(doc, novoVinculoId)} disabled={processando}
              style={{ fontSize:10.5, padding:'5px 10px', borderRadius:6, border:'none', background:'var(--accent)', color:'#fff', cursor:'pointer', flexShrink:0 }}>
              {processando ? 'Aplicando...' : 'Aplicar'}
            </button>
          </div>
        )}

        {docExcluindo === doc.id && (
          <div style={{ marginTop:8, paddingTop:8, borderTop:'1px solid var(--border)', display:'flex', flexDirection:'column', gap:6 }}>
            <div style={{ fontSize:10.5, color:'var(--text2)' }}>Excluir "{doc.nome_arquivo}"?</div>
            <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
              <button onClick={() => excluirDoc(doc, false)} disabled={processando}
                style={{ fontSize:10.5, padding:'4px 9px', borderRadius:6, border:'1px solid var(--border)', background:'var(--surface)', color:'var(--text1)', cursor:'pointer' }}>
                Só excluir o arquivo
              </button>
              {(doc.etapas_obrigacao || doc.tarefas) && (
                <button onClick={() => excluirDoc(doc, true)} disabled={processando}
                  style={{ fontSize:10.5, padding:'4px 9px', borderRadius:6, border:'1px solid var(--danger)', background:'var(--danger-dim)', color:'var(--danger)', cursor:'pointer' }}>
                  Excluir e desfazer a baixa
                </button>
              )}
              <button onClick={() => setDocExcluindo(null)} disabled={processando}
                style={{ fontSize:10.5, padding:'4px 9px', borderRadius:6, border:'none', background:'none', color:'var(--text3)', cursor:'pointer' }}>
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>
      )
    })}
  </>
}

const CONFIANCA_BADGE_EMPRESA = { alta: 'badge-ok', media: 'badge-warn', baixa: 'badge-gray' }

// ── Modal CND Estadual/Municipal ─────────────────────────────────────────────
// Marcação manual (sem upload/IA — layout de certidão varia demais entre
// estados/prefeituras) que complementa a Situação Fiscal federal (RFB) já
// automatizada. Alimenta a aba CND do painel compartilhável do cliente.
export function ModalCndManual({ cliente, competencia, onClose, onSaved }) {
  const [situacaoEstadual, setSituacaoEstadual] = useState('')
  const [situacaoMunicipal, setSituacaoMunicipal] = useState('')
  const [observacao, setObservacao] = useState('')
  const [anexoEstadualAtual, setAnexoEstadualAtual] = useState(null) // {path, nome} já salvo
  const [anexoMunicipalAtual, setAnexoMunicipalAtual] = useState(null)
  const [novoAnexoEstadual, setNovoAnexoEstadual] = useState(null) // File escolhido agora
  const [novoAnexoMunicipal, setNovoAnexoMunicipal] = useState(null)
  const [carregando, setCarregando] = useState(true)
  const [saving, setSaving] = useState(false)
  const { show } = useToast()

  useEffect(() => {
    obterCndManual(cliente.id, competencia)
      .then((atual) => {
        if (atual) {
          setSituacaoEstadual(atual.situacao_estadual || '')
          setSituacaoMunicipal(atual.situacao_municipal || '')
          setObservacao(atual.observacao || '')
          setAnexoEstadualAtual(atual.anexo_estadual_path ? { path: atual.anexo_estadual_path, nome: atual.anexo_estadual_nome } : null)
          setAnexoMunicipalAtual(atual.anexo_municipal_path ? { path: atual.anexo_municipal_path, nome: atual.anexo_municipal_nome } : null)
        }
      })
      .catch(() => {})
      .finally(() => setCarregando(false))
  }, [cliente.id, competencia])

  const handleSalvar = async () => {
    setSaving(true)
    try {
      await salvarCndManual(cliente.id, competencia, {
        situacaoEstadual, situacaoMunicipal, observacao: observacao.trim(),
        anexoEstadual: novoAnexoEstadual, anexoMunicipal: novoAnexoMunicipal,
      })
      onSaved()
    } catch (e) {
      show?.('Erro ao salvar: ' + e.message)
    }
    setSaving(false)
  }

  const baixarAnexo = async (path) => {
    try {
      await abrirLinkAssinado(path)
    } catch (e) {
      show?.('Erro ao gerar link: ' + e.message)
    }
  }

  const SeletorSituacao = ({ label, valor, onChange }) => (
    <div>
      <label style={{ fontSize:11, color:'var(--text2)', display:'block', marginBottom:4 }}>{label}</label>
      <select value={valor} onChange={e => onChange(e.target.value)}
        style={{ width:'100%', background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'8px 10px', fontSize:13, color:'var(--text1)', outline:'none' }}>
        <option value="">Não informado</option>
        <option value="regular">Regular</option>
        <option value="pendente">Pendente</option>
      </select>
    </div>
  )

  const AnexoCertidao = ({ label, anexoAtual, novoAnexo, onEscolher }) => (
    <div>
      <label style={{ fontSize:11, color:'var(--text2)', display:'block', marginBottom:4 }}>Certidão {label} (PDF, opcional)</label>
      {anexoAtual && !novoAnexo && (
        <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:5 }}>
          <FileTextIcon size={12} color="var(--text3)" />
          <span style={{ fontSize:11, color:'var(--text2)', flex:1, minWidth:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{anexoAtual.nome}</span>
          <button type="button" onClick={() => baixarAnexo(anexoAtual.path)}
            style={{ background:'none', border:'none', color:'var(--accent)', cursor:'pointer', padding:2, display:'flex' }} title="Baixar">
            <DownloadIcon size={13} />
          </button>
        </div>
      )}
      {novoAnexo && (
        <div style={{ fontSize:11, color:'var(--ok)', marginBottom:5 }}>Novo arquivo selecionado: {novoAnexo.name}</div>
      )}
      <input type="file" accept=".pdf,application/pdf" onChange={(e) => onEscolher(e.target.files?.[0] || null)}
        style={{ width:'100%', fontSize:11 }} />
    </div>
  )

  return (
    <ModalBase onClose={onClose} titulo={`🛡️ CND Estadual/Municipal — ${cliente.nome.split(' ')[0]}`}>
      {carregando ? (
        <p style={{ fontSize:12, color:'var(--text3)' }}>Carregando...</p>
      ) : (
        <div style={{ display:'flex', flexDirection:'column', gap:12 }}>
          <p style={{ fontSize:11, color:'var(--text3)' }}>Competência {competencia} — marcação manual (sem leitura automática, formato varia demais por estado/prefeitura); o PDF da certidão pode ser anexado como prova.</p>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
            <SeletorSituacao label="Estadual" valor={situacaoEstadual} onChange={setSituacaoEstadual} />
            <SeletorSituacao label="Municipal" valor={situacaoMunicipal} onChange={setSituacaoMunicipal} />
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
            <AnexoCertidao label="estadual" anexoAtual={anexoEstadualAtual} novoAnexo={novoAnexoEstadual} onEscolher={setNovoAnexoEstadual} />
            <AnexoCertidao label="municipal" anexoAtual={anexoMunicipalAtual} novoAnexo={novoAnexoMunicipal} onEscolher={setNovoAnexoMunicipal} />
          </div>
          <div>
            <label style={{ fontSize:11, color:'var(--text2)', display:'block', marginBottom:4 }}>Observação (opcional)</label>
            <textarea value={observacao} onChange={e => setObservacao(e.target.value)} rows={2}
              placeholder="Ex: certidão estadual vence dia 15..."
              style={{ width:'100%', background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'8px 10px', fontSize:13, color:'var(--text1)', outline:'none', resize:'vertical', fontFamily:'inherit' }} />
          </div>
        </div>
      )}
      <div style={{ display:'flex', gap:8, marginTop:16 }}>
        <button onClick={onClose}
          style={{ flex:1, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'9px', fontSize:12, color:'var(--text2)', cursor:'pointer' }}>Cancelar</button>
        <button onClick={handleSalvar} disabled={saving||carregando}
          style={{ flex:1, background:'var(--accent)', border:'none', borderRadius:8, padding:'9px', fontSize:12, color:'#fff', fontWeight:500, cursor:'pointer', opacity:(saving||carregando)?.6:1 }}>
          {saving?'Salvando...':'Salvar'}
        </button>
      </div>
    </ModalBase>
  )
}

