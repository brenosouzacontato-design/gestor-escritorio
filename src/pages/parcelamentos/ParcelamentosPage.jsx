// ParcelamentosPage.jsx
// Parcelamentos cadastrados pela própria guia: solte os PDFs (PARCMEI ou
// PGFN-SISPAR), confira empresa e dados lidos, importe. Cada parcelamento
// guarda a conta e o CPF/CNPJ do devedor — o que o robô do servidor vai usar
// pra buscar a guia do mês sozinho (busca_automatica).
import { useEffect, useMemo, useState } from 'react'
import {
  LayersIcon, UploadCloudIcon, FileIcon, XIcon, ChevronDownIcon, ChevronUpIcon,
  AlertTriangleIcon, CheckCircleIcon, ExternalLinkIcon, SearchIcon, RefreshCwIcon, UserIcon, DownloadIcon, SendIcon, ListChecksIcon, ImageIcon,
} from 'lucide-react'
import { useStore } from '../../store'
import { useToast } from '../../components/shared'
import EmpresaCombobox from '../../components/EmpresaCombobox'
import CodigosAcessoSimples from './CodigosAcessoSimples'
import ParcelamentosIntegra from './ParcelamentosIntegra'
import ParcelamentosOneflow from './ParcelamentosOneflow'
import {
  ORIGENS, listarParcelamentos, prepararImportacao, salvarGuia, urlDaGuia, atualizarParcelamento, vincularEmpresa,
  solicitarBusca, cancelarBusca, buscaEmAndamento, enviarGuia, sugestaoManual, dadosGuiaManual,
} from './parcelamentosApi'

const fmtMoeda = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const fmtData = (iso) => (iso ? new Date(iso.slice(0, 10) + 'T00:00:00').toLocaleDateString('pt-BR') : '—')
const fmtDoc = (d) => {
  const s = (d || '').replace(/\D/g, '')
  if (s.length === 14) return s.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (s.length === 11) return s.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return d || '—'
}
const hojeISO = () => new Date().toISOString().slice(0, 10)
const mesAtual = () => hojeISO().slice(0, 7)

const CORES_ORIGEM = {
  PARCMEI: { color: 'var(--info)', bg: 'var(--info-dim)' },
  PGFN:    { color: 'var(--warn)', bg: 'var(--warn-dim)' },
}

const STATUS_BUSCA = {
  ok:                  { label: 'Guia buscada', color: 'var(--ok)' },
  erro:                { label: 'Erro na busca', color: 'var(--danger)' },
  nao_permite_emissao: { label: 'Situação não permite emissão', color: 'var(--danger)' },
  buscando:            { label: 'Robô buscando', color: 'var(--info)' },
  aguardando_captcha:  { label: 'Aguardando captcha', color: 'var(--warn)' },
}

function Selo({ origem }) {
  const c = CORES_ORIGEM[origem] || { color: 'var(--text2)', bg: 'var(--surface2)' }
  return (
    <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 99, color: c.color, background: c.bg }}>
      {ORIGENS[origem]?.label || origem || 'Manual'}
    </span>
  )
}

// clienteFixo: aberta dentro da aba da empresa (EmpresaAbaPage), só com os parcelamentos dela
export default function ParcelamentosPage({ clienteFixo = null } = {}) {
  const clientes = useStore((s) => s.clientes)
  const { show } = useToast()

  const [parcelamentos, setParcelamentos] = useState([])
  const [carregando, setCarregando] = useState(true)
  const [itens, setItens] = useState([])
  const [lendo, setLendo] = useState(false)
  const [importando, setImportando] = useState(false)
  const [arrastando, setArrastando] = useState(false)
  const [busca, setBusca] = useState('')
  const [filtroOrigem, setFiltroOrigem] = useState('todos')
  const [aberto, setAberto] = useState(null)

  const [solicitando, setSolicitando] = useState(false)

  // silencioso: atualiza sem trocar a lista pelo "carregando"
  const carregar = async ({ silencioso = false } = {}) => {
    if (!silencioso) setCarregando(true)
    try { setParcelamentos(await listarParcelamentos()) }
    catch (e) { if (!silencioso) show?.('Erro ao carregar parcelamentos: ' + e.message) }
    if (!silencioso) setCarregando(false)
  }
  useEffect(() => { carregar() }, [])

  // ---------- importação ----------
  const adicionarArquivos = async (fileList) => {
    const pdfs = Array.from(fileList || []).filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf')
    if (!pdfs.length) { show?.('Só PDF de guia.'); return }
    setLendo(true)
    try {
      const novos = await prepararImportacao(pdfs, clientes, parcelamentos)
      setItens((prev) => [...prev, ...novos.map((i) => ({
        ...i,
        // aberta dentro da empresa: guia sem empresa achada fica nela
        ...(clienteFixo && !i.clienteId && !i.avulso ? { clienteId: clienteFixo, como: 'empresa aberta' } : {}),
        ignorar: i.duplicada || !!i.erro,
      }))])
    } catch (e) { show?.('Erro ao ler: ' + e.message) }
    setLendo(false)
  }

  const atualizarItem = (chave, patch) => setItens((prev) => prev.map((i) => (i.chave === chave ? { ...i, ...patch } : i)))

  // ---------- guia preenchida à mão (PDF sem texto) ----------
  const comManual = (it, manual, clienteId = it.clienteId) => {
    const cli = clientes.find((c) => c.id === clienteId)
    const r = dadosGuiaManual(manual, cli?.nome || null)
    return { manual, dados: r.dados || null, faltando: r.faltando || [], ignorar: !r.dados }
  }
  const abrirManual = (it) => {
    const cli = clientes.find((c) => c.id === it.clienteId)
    atualizarItem(it.chave, comManual(it, sugestaoManual(it.arquivo.name, cli?.cnpj)))
  }
  const mudarManual = (it, patch) => atualizarItem(it.chave, comManual(it, { ...it.manual, ...patch }))
  const escolherEmpresa = (it, id) => {
    if (!it.manual) { atualizarItem(it.chave, { clienteId: id, como: 'manual' }); return }
    const cli = clientes.find((c) => c.id === id)
    const manual = it.manual.documento ? it.manual : { ...it.manual, documento: (cli?.cnpj || '').replace(/\D/g, '') }
    atualizarItem(it.chave, { clienteId: id, como: 'manual', ...comManual(it, manual, id) })
  }
  const prontos = itens.filter((i) => i.dados && !i.ignorar)
  const semEmpresa = prontos.filter((i) => !i.clienteId && !i.avulso).length

  const importar = async () => {
    setImportando(true)
    let ok = 0, ligadas = 0, tarefas = 0, obrigs = 0
    const falhas = [], avisos = []
    // mais antigas primeiro: o parcelamento termina com os dados da guia mais nova
    const ordem = [...prontos].sort((a, b) => (a.dados.vencimento || '').localeCompare(b.dados.vencimento || ''))
    for (const it of ordem) {
      try {
        const r = await salvarGuia(it)
        ok++
        if (r.ligadaObrigacao) ligadas++
        if (r.tarefaCriada) tarefas++
        obrigs += r.obrigacoesCriadas || 0
        if (r.erroObrigacoes) avisos.push(r.erroObrigacoes)
        setItens((prev) => prev.filter((p) => p.chave !== it.chave))
      } catch (e) {
        falhas.push(`${it.arquivo.name}: ${e.message}`)
      }
    }
    setImportando(false)
    await carregar()
    if (tarefas) useStore.getState().fetchTarefas?.()
    const sufixoTarefas = (tarefas ? `; ${tarefas} tarefa(s) criada(s) para acompanhar o parcelamento` : '')
      + (obrigs ? `; ${obrigs} obrigação(ões) das parcelas criada(s)` : '')
      + (avisos.length ? `; obrigações não criadas: ${avisos[0]}` : '')
    show?.(falhas.length
      ? `${ok} importada(s); ${falhas.length} com erro — ${falhas.join('; ')}`
      : `${ok} guia(s) importada(s)${ligadas ? `, ${ligadas} ligada(s) à obrigação do mês` : ''}${sufixoTarefas}`)
  }

  // ---------- lista ----------
  // na aba da empresa, lista e números só dela (a importação continua vendo todos, pra achar repetidos)
  const daEmpresa = useMemo(() => (clienteFixo ? parcelamentos.filter((p) => p.cliente_id === clienteFixo) : parcelamentos), [parcelamentos, clienteFixo])
  const filtrados = useMemo(() => {
    const t = busca.trim().toLowerCase()
    return daEmpresa.filter((p) => {
      if (filtroOrigem === 'avulso') { if (p.cliente_id) return false }
      else if (filtroOrigem !== 'todos' && (p.origem || 'manual') !== filtroOrigem) return false
      if (!t) return true
      return [p.clientes?.nome, p.nome_devedor, p.conta, p.documento_devedor].some((v) => (v || '').toLowerCase().includes(t))
    })
  }, [daEmpresa, busca, filtroOrigem])

  const stats = useMemo(() => {
    const ativos = daEmpresa.filter((p) => p.status === 'ativo')
    const mes = mesAtual()
    return {
      ativos: ativos.length,
      comGuiaDoMes: ativos.filter((p) => (p.ultima_guia_vencimento || '').startsWith(mes)).length,
      alertas: daEmpresa.filter((p) => ['erro', 'nao_permite_emissao'].includes(p.ultima_busca_status)).length,
      mensal: ativos.reduce((s, p) => s + Number(p.valor_parcela || 0), 0),
    }
  }, [daEmpresa])

  // ---------- buscar agora ----------
  // só PGFN: o robô ainda não emite PARCMEI. Com a guia do mês já anexada,
  // emitir de novo traria a parcela seguinte.
  const podeBuscar = (p) => p.origem === 'PGFN' && p.status === 'ativo' && !!p.documento_devedor && !!p.conta
    && !(p.ultima_guia_vencimento || '').startsWith(mesAtual())
  const pendentes = daEmpresa.filter((p) => podeBuscar(p) && p.busca_automatica && !buscaEmAndamento(p))
  // "todas em aberto": vale mesmo com a guia do mês já no gestor
  const podeBuscarTodas = (p) => p.origem === 'PGFN' && p.status === 'ativo' && !!p.documento_devedor && !!p.conta
  const ativosPgfn = daEmpresa.filter((p) => podeBuscarTodas(p) && !buscaEmAndamento(p))
  // "aguardando captcha" também muda sozinho: acompanha enquanto for recente
  const acompanhar = daEmpresa.some((p) => buscaEmAndamento(p)
    || (p.ultima_busca_status === 'aguardando_captcha' && Date.now() - new Date(p.ultima_busca_em || 0).getTime() < 40 * 60 * 1000))

  useEffect(() => {
    if (!acompanhar) return undefined
    const t = setInterval(() => carregar({ silencioso: true }), 15000)
    return () => clearInterval(t)
  }, [acompanhar]) // eslint-disable-line react-hooks/exhaustive-deps

  const buscarAgora = async (lista, modo = null) => {
    const nomes = lista.map((p) => p.clientes?.nome || p.nome_devedor || p.conta).join(', ')
    const oque = modo === 'todas'
      ? `Buscar TODAS as guias em aberto (vencidas e do mês) de ${lista.length} parcelamento(s)?\n\n${nomes}\n\nO robô tira um print da tabela de parcelas e manda no WhatsApp junto com as guias.`
      : `Buscar ${lista.length} guia(s) agora?\n\n${nomes}`
    if (!window.confirm(`${oque}\n\nO robô começa em cerca de 1 minuto (ou quando terminar o que estiver fazendo) e manda o link no WhatsApp: cada parcelamento pede um captcha.`)) return
    setSolicitando(true)
    try {
      await solicitarBusca(lista.map((p) => p.id), modo)
      show?.('Pedido enviado. O robô avisa no WhatsApp quando precisar do captcha.')
      await carregar({ silencioso: true })
    } catch (e) { show?.('Não consegui pedir a busca: ' + e.message) }
    setSolicitando(false)
  }

  const cancelarPedido = async (p) => {
    try { await cancelarBusca(p.id); await carregar({ silencioso: true }) }
    catch (e) { show?.('Erro: ' + e.message) }
  }

  const abrirGuia = async (g) => {
    try { window.open(await urlDaGuia(g.storage_path), '_blank', 'noopener') }
    catch (e) { show?.('Não consegui abrir a guia: ' + e.message) }
  }

  const alternarBusca = async (p) => {
    try { await atualizarParcelamento(p.id, { busca_automatica: !p.busca_automatica }); await carregar() }
    catch (e) { show?.('Erro: ' + e.message) }
  }

  const vincular = async (p, clienteId) => {
    if (!clienteId) return
    try {
      const r = await vincularEmpresa(p.id, clienteId); await carregar()
      show?.(`Parcelamento ligado à empresa${r?.criadas ? `; ${r.criadas} obrigação(ões) das parcelas criada(s)` : ''}${r?.erro ? `; obrigações não criadas: ${r.erro}` : ''}.`)
    }
    catch (e) { show?.('Erro: ' + e.message) }
  }

  // envio da guia no WhatsApp: { guiaId, numero, enviando }
  const [envio, setEnvio] = useState(null)
  const numeroPadrao = (p) => {
    if (!p.cliente_id) return p.whatsapp_envio || ''
    const c = clientes.find((x) => x.id === p.cliente_id)
    return c?.whatsapp_entrega || c?.telefone || ''
  }
  const enviarNoWhats = async (p) => {
    if (!envio?.numero?.trim()) { show?.('Informe o número de WhatsApp.'); return }
    setEnvio((e) => ({ ...e, enviando: true }))
    try {
      const r = await enviarGuia(envio.guiaId, envio.numero.trim(), { incluirPrint: !!envio.print })
      // avulso: guarda o número para as próximas guias (e para o robô)
      if (!p.cliente_id && envio.numero.trim() !== (p.whatsapp_envio || '')) await atualizarParcelamento(p.id, { whatsapp_envio: envio.numero.trim() })
      show?.(`Guia enviada no WhatsApp ${r.destino}${r.print ? (r.print.ok ? ', com o print das parcelas' : ` (print não foi: ${r.print.erro})`) : ''}.`)
      setEnvio(null)
      await carregar()
    } catch (e) {
      show?.('Erro no envio: ' + e.message)
      setEnvio((x) => ({ ...x, enviando: false }))
    }
  }
  const salvarWhatsAvulso = async (p, numero) => {
    if ((numero || '') === (p.whatsapp_envio || '')) return
    try { await atualizarParcelamento(p.id, { whatsapp_envio: numero || null }); await carregar(); show?.('WhatsApp do avulso salvo.') }
    catch (e) { show?.(/whatsapp_envio/.test(e.message) ? 'Rode supabase-schema-parcelamentos-obrigacoes.sql no Supabase.' : 'Erro: ' + e.message) }
  }

  const mudarStatus = async (p, status) => {
    try { await atualizarParcelamento(p.id, { status }); await carregar() }
    catch (e) { show?.('Erro: ' + e.message) }
  }

  return (
    <div className="page">
      <div className="section-hdr">
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text1)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <LayersIcon size={18} /> Parcelamentos
          </h2>
          <p style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>
            Solte as guias (PARCMEI ou PGFN) — o parcelamento é cadastrado e atualizado pela própria guia.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn btn-accent btn-sm" onClick={() => buscarAgora(pendentes)} disabled={carregando || solicitando || !pendentes.length}
            title={pendentes.length ? 'O robô busca as guias PGFN que faltam neste mês' : 'Nenhuma guia PGFN pendente neste mês'}>
            <DownloadIcon size={13} /> Buscar guias agora{pendentes.length ? ` (${pendentes.length})` : ''}
          </button>
          <button className="btn btn-sm" onClick={() => buscarAgora(ativosPgfn, 'todas')} disabled={carregando || solicitando || !ativosPgfn.length}
            title="O robô emite todas as parcelas em aberto (vencidas e do mês) dos parcelamentos PGFN e manda o print da tabela">
            <ListChecksIcon size={13} /> Todas em aberto{ativosPgfn.length ? ` (${ativosPgfn.length})` : ''}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => carregar()} title="Atualizar"><RefreshCwIcon size={13} /></button>
        </div>
      </div>

      <div className="metrics-grid" style={{ gridTemplateColumns: 'repeat(4,1fr)', marginBottom: 16 }}>
        <div className="metric"><div className="metric-label">Ativos</div><div className="metric-value">{stats.ativos}</div></div>
        <div className="metric"><div className="metric-label">Com guia deste mês</div><div className="metric-value ok">{stats.comGuiaDoMes}/{stats.ativos}</div></div>
        <div className="metric"><div className="metric-label">Total mensal</div><div className="metric-value">{fmtMoeda(stats.mensal)}</div></div>
        <div className="metric"><div className="metric-label">Alertas</div><div className={`metric-value ${stats.alertas ? 'danger' : ''}`}>{stats.alertas}</div></div>
      </div>

      <CodigosAcessoSimples clientes={clientes} clienteFixo={clienteFixo} parcelamentos={parcelamentos} />

      {/* empresa aberta: parcelamentos do Simples/MEI direto do Integra Contador */}
      {clienteFixo && <ParcelamentosIntegra clienteId={clienteFixo} onGuiaSalva={() => carregar({ silencioso: true })} />}

      {/* parcelamentos ativos → Claude cadastra no OneFlow (para antes de salvar) */}
      {!carregando && <ParcelamentosOneflow parcelamentos={daEmpresa} clienteFixo={clienteFixo} />}

      {/* Upload */}
      <div
        onDragOver={(e) => { e.preventDefault(); setArrastando(true) }}
        onDragLeave={() => setArrastando(false)}
        onDrop={(e) => { e.preventDefault(); setArrastando(false); adicionarArquivos(e.dataTransfer.files) }}
        style={{
          border: `2px dashed ${arrastando ? 'var(--accent)' : 'var(--border2)'}`, borderRadius: 'var(--r-lg)',
          padding: '22px 16px', textAlign: 'center', marginBottom: 16, transition: 'all .15s',
          background: arrastando ? 'var(--accent-dim)' : 'var(--surface)',
        }}
      >
        <UploadCloudIcon size={24} color="var(--text3)" style={{ marginBottom: 6 }} />
        <div style={{ fontSize: 13, color: 'var(--text2)' }}>
          {lendo ? 'Lendo guias…' : <>Arraste guias de parcelamento aqui, ou{' '}
            <label style={{ color: 'var(--accent)', cursor: 'pointer', textDecoration: 'underline', fontWeight: 600 }}>
              selecione
              <input type="file" accept="application/pdf,.pdf" multiple style={{ display: 'none' }}
                onChange={(e) => { adicionarArquivos(e.target.files); e.target.value = '' }} />
            </label></>}
        </div>
        <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>DAS do PARCMEI ou DAS/DARF da PGFN (SISPAR) — PDF. Guia escaneada/só imagem: dá pra preencher os dados à mão.</div>
      </div>

      {itens.length > 0 && (
        <div className="card" style={{ marginBottom: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text1)' }}>Conferir antes de importar ({itens.length})</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setItens([])} disabled={importando}>Limpar</button>
              <button className="btn btn-accent btn-sm" onClick={importar} disabled={importando || !prontos.length || semEmpresa > 0}
                title={semEmpresa ? 'Escolha a empresa ou marque "Sem empresa (avulso)" nas guias sem empresa' : ''}>
                {importando ? 'Importando…' : `Importar ${prontos.length} guia${prontos.length !== 1 ? 's' : ''}`}
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {itens.map((it) => (
              <div key={it.chave} style={{
                border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '10px 12px',
                background: it.ignorar ? 'var(--surface2)' : 'var(--surface)', opacity: it.ignorar ? 0.65 : 1,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <FileIcon size={14} color="var(--text3)" />
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text1)', flex: 1, minWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {it.arquivo.name}
                  </span>
                  {it.dados && <Selo origem={it.dados.origem} />}
                  {it.duplicada && <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--warn)' }}>já importada</span>}
                  {it.dados && (
                    <label style={{ fontSize: 11, color: 'var(--text3)', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input type="checkbox" checked={it.ignorar} onChange={(e) => atualizarItem(it.chave, { ignorar: e.target.checked })} /> ignorar
                    </label>
                  )}
                  <button className="btn btn-icon btn-ghost" onClick={() => setItens((p) => p.filter((x) => x.chave !== it.chave))}><XIcon size={13} /></button>
                </div>

                {it.erro && (
                  <div style={{ fontSize: 12, color: it.manual ? 'var(--text3)' : 'var(--danger)', marginTop: 6, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <AlertTriangleIcon size={13} /> {it.erro}
                    {it.podeManual && !it.manual && (
                      <button className="btn btn-ghost btn-sm" onClick={() => abrirManual(it)}>Preencher à mão</button>
                    )}
                  </div>
                )}

                {it.manual && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8, marginTop: 8 }}>
                    <label className="form-field" style={{ marginBottom: 0 }}><span className="form-label">Origem</span>
                      <select value={it.manual.origem} onChange={(e) => mudarManual(it, { origem: e.target.value })}>
                        <option value="PGFN">PGFN (SISPAR)</option>
                        <option value="PARCMEI">PARCMEI</option>
                      </select>
                    </label>
                    <label className="form-field" style={{ marginBottom: 0 }}><span className="form-label">Nº do parcelamento</span>
                      <input value={it.manual.conta} onChange={(e) => mudarManual(it, { conta: e.target.value })} placeholder="018049498" />
                    </label>
                    <label className="form-field" style={{ marginBottom: 0 }}><span className="form-label">CPF/CNPJ do devedor</span>
                      <input value={it.manual.documento} onChange={(e) => mudarManual(it, { documento: e.target.value })} />
                    </label>
                    <label className="form-field" style={{ marginBottom: 0 }}><span className="form-label">Parcela desta guia</span>
                      <input type="number" min="1" value={it.manual.parcela} onChange={(e) => mudarManual(it, { parcela: e.target.value })} />
                    </label>
                    <label className="form-field" style={{ marginBottom: 0 }}><span className="form-label">Total de parcelas</span>
                      <input type="number" min="1" value={it.manual.totalParcelas} onChange={(e) => mudarManual(it, { totalParcelas: e.target.value })} />
                    </label>
                    <label className="form-field" style={{ marginBottom: 0 }}><span className="form-label">Valor (R$)</span>
                      <input inputMode="decimal" value={it.manual.valor} onChange={(e) => mudarManual(it, { valor: e.target.value })} placeholder="0,00" />
                    </label>
                    <label className="form-field" style={{ marginBottom: 0 }}><span className="form-label">Vencimento</span>
                      <input type="date" value={it.manual.vencimento} onChange={(e) => mudarManual(it, { vencimento: e.target.value })} />
                    </label>
                  </div>
                )}

                {(it.dados || it.manual) && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1.4fr) 2fr', gap: 10, marginTop: 8, alignItems: 'center' }}>
                    {!it.dados ? (
                      <div style={{ fontSize: 11.5, color: 'var(--danger)', lineHeight: 1.6 }}>
                        Falta: {(it.faltando || []).join(', ')}
                      </div>
                    ) : (
                    <div style={{ fontSize: 11.5, color: 'var(--text2)', lineHeight: 1.6 }}>
                      <div><b>{it.dados.nome || 'Devedor'}</b> · {fmtDoc(it.dados.documento)}</div>
                      <div>
                        Conta {it.dados.conta}
                        {it.dados.parcela ? ` · parcela ${it.dados.parcela}/${it.dados.totalParcelas}` : it.dados.competencia ? ` · competência ${it.dados.competencia}` : ''}
                      </div>
                      <div>{fmtMoeda(it.dados.valor)} · vence {fmtData(it.dados.vencimento)}</div>
                      {it.manual && (
                        <div style={{ color: 'var(--text3)' }}>
                          Dados digitados. Cria as obrigações mensais até a parcela {it.dados.totalParcelas}
                          {it.dados.origem === 'PGFN' ? '; as próximas guias o robô busca no Regularize.' : '.'}
                        </div>
                      )}
                    </div>
                    )}
                    <div>
                      {!it.avulso && (
                        <EmpresaCombobox empresas={clientes} value={it.clienteId || ''} onChange={(id) => escolherEmpresa(it, id)} />
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 3 }}>
                        {!it.avulso && (
                          <span style={{ fontSize: 10.5, color: it.clienteId ? 'var(--text3)' : 'var(--danger)' }}>
                            {it.clienteId ? `Empresa achada por ${it.como}` : 'Empresa não encontrada — escolha acima ou marque avulso'}
                          </span>
                        )}
                        {!it.clienteId && (
                          <label style={{ fontSize: 11.5, color: 'var(--text2)', display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                            <input type="checkbox" checked={!!it.avulso} onChange={(e) => atualizarItem(it.chave, { avulso: e.target.checked })} />
                            Sem empresa (avulso)
                          </label>
                        )}
                      </div>
                      {it.avulso && (
                        <div style={{ fontSize: 10.5, color: 'var(--text3)', marginTop: 3 }}>
                          Fica no nome de <b>{it.dados?.nome || 'devedor'}</b>. O robô busca a guia e manda no WhatsApp; não aparece em obrigações nem no painel de cliente. Dá pra ligar a uma empresa depois.
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filtros */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="tabs" style={{ marginBottom: 0 }}>
          {[['todos', 'Todos'], ['PARCMEI', 'PARCMEI'], ['PGFN', 'PGFN'], ['manual', 'Manuais'], ['avulso', 'Avulsos']].map(([k, l]) => (
            <button key={k} className={`tab-btn ${filtroOrigem === k ? 'active' : ''}`} onClick={() => setFiltroOrigem(k)}>{l}</button>
          ))}
        </div>
        <div style={{ position: 'relative', flex: 1, minWidth: 200, maxWidth: 320 }}>
          <SearchIcon size={13} style={{ position: 'absolute', left: 9, top: 9, color: 'var(--text3)' }} />
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Empresa, conta ou CPF/CNPJ" style={{ paddingLeft: 28 }} />
        </div>
      </div>

      {carregando && <div className="center"><div className="spinner" /></div>}
      {!carregando && filtrados.length === 0 && (
        <div className="empty"><p>📋</p><p>Nenhum parcelamento ainda — solte uma guia acima.</p></div>
      )}

      {!carregando && filtrados.map((p) => {
        const progresso = p.total_parcelas && p.parcela_atual ? Math.min(100, Math.round((p.parcela_atual / p.total_parcelas) * 100)) : null
        const statusBusca = STATUS_BUSCA[p.ultima_busca_status]
        const guiaDoMes = (p.ultima_guia_vencimento || '').startsWith(mesAtual())
        return (
          <div key={p.id} className="card" style={{ marginBottom: 8 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text1)' }}>{p.clientes?.nome || p.nome_devedor || '—'}</span>
                  <Selo origem={p.origem} />
                  {!p.cliente_id && (
                    <span title="Devedor sem empresa cadastrada" style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 99, color: 'var(--text2)', background: 'var(--surface2)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <UserIcon size={10} /> avulso
                    </span>
                  )}
                  {p.status !== 'ativo' && <span style={{ fontSize: 10.5, color: 'var(--text3)' }}>{p.status}</span>}
                  {guiaDoMes && <span style={{ fontSize: 10.5, color: 'var(--ok)', display: 'flex', gap: 3, alignItems: 'center' }}><CheckCircleIcon size={11} /> guia do mês</span>}
                  {p.busca_solicitada_em && <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--info)' }}>Na fila do robô{p.busca_modo === 'todas' ? ' (todas em aberto)' : ''}</span>}
                  {statusBusca && !p.busca_solicitada_em && <span style={{ fontSize: 10.5, fontWeight: 700, color: statusBusca.color }} title={p.ultima_busca_msg || ''}>{statusBusca.label}</span>}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 3 }}>
                  {p.conta ? `Conta ${p.conta}` : p.numero_processo || ''}
                  {p.documento_devedor ? ` · ${fmtDoc(p.documento_devedor)}` : ''}
                  {p.valor_parcela ? ` · ${fmtMoeda(p.valor_parcela)}/mês` : ''}
                  {p.ultima_guia_vencimento ? ` · última guia vence ${fmtData(p.ultima_guia_vencimento)}` : ''}
                </div>
                {progresso != null && (
                  <div style={{ marginTop: 7 }}>
                    <div style={{ fontSize: 10, color: 'var(--text3)', marginBottom: 3 }}>
                      Parcela {p.parcela_atual} de {p.total_parcelas} · faltam {p.total_parcelas - p.parcela_atual}
                    </div>
                    <div style={{ height: 4, background: 'var(--surface2)', borderRadius: 99 }}>
                      <div style={{ height: '100%', width: `${progresso}%`, background: 'var(--ok)', borderRadius: 99 }} />
                    </div>
                  </div>
                )}
              </div>
              {podeBuscar(p) && !buscaEmAndamento(p) && (
                <button className="btn btn-ghost btn-sm" disabled={solicitando} onClick={() => buscarAgora([p])} title="O robô busca a guia deste parcelamento agora">
                  <DownloadIcon size={13} /> Buscar guia
                </button>
              )}
              {podeBuscarTodas(p) && !buscaEmAndamento(p) && (
                <button className="btn btn-ghost btn-sm" disabled={solicitando} onClick={() => buscarAgora([p], 'todas')}
                  title="Emite todas as parcelas em aberto (vencidas e do mês) e manda o print da tabela de parcelas">
                  <ListChecksIcon size={13} /> Todas em aberto
                </button>
              )}
              {p.ultimo_print_path && (
                <button className="btn btn-icon btn-ghost" title={`Print da tabela de parcelas (${fmtData(p.ultimo_print_em)})`}
                  onClick={() => abrirGuia({ storage_path: p.ultimo_print_path })}><ImageIcon size={14} /></button>
              )}
              {p.busca_solicitada_em && (
                <button className="btn btn-ghost btn-sm" onClick={() => cancelarPedido(p)} title="Tirar da fila antes de o robô pegar">
                  <XIcon size={13} /> Cancelar busca
                </button>
              )}
              <button className="btn btn-icon btn-ghost" onClick={() => setAberto(aberto === p.id ? null : p.id)}>
                {aberto === p.id ? <ChevronUpIcon size={16} /> : <ChevronDownIcon size={16} />}
              </button>
            </div>

            {aberto === p.id && (
              <div style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                  {p.origem && (
                    <label style={{ fontSize: 12, color: 'var(--text2)', display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="checkbox" checked={!!p.busca_automatica} onChange={() => alternarBusca(p)} />
                      Buscar a guia automaticamente todo mês
                    </label>
                  )}
                  <select value={p.status} onChange={(e) => mudarStatus(p, e.target.value)} style={{ width: 'auto', fontSize: 12, padding: '4px 8px' }}>
                    {['ativo', 'quitado', 'inadimplente', 'cancelado'].map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  {p.ultima_busca_msg && <span style={{ fontSize: 11, color: 'var(--text3)' }}>{p.ultima_busca_msg}</span>}
                </div>
                {!p.cliente_id && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text2)' }}>WhatsApp para envio das guias:</span>
                    <input key={p.whatsapp_envio || ''} defaultValue={p.whatsapp_envio || ''} placeholder="(11) 98888-7777"
                      onBlur={(e) => salvarWhatsAvulso(p, e.target.value.trim())} style={{ width: 180, fontSize: 12, padding: '4px 8px' }} />
                    <span style={{ fontSize: 10.5, color: 'var(--text3)' }}>o robô também manda a guia gerada para este número</span>
                  </div>
                )}
                {!p.cliente_id && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text2)' }}>Ligar a uma empresa:</span>
                    <div style={{ flex: 1, minWidth: 220, maxWidth: 380 }}>
                      <EmpresaCombobox empresas={clientes} value="" onChange={(id) => vincular(p, id)} />
                    </div>
                  </div>
                )}

                {p.guias.length === 0 && <div style={{ fontSize: 12, color: 'var(--text3)' }}>Nenhuma guia anexada.</div>}
                <div style={{ display: 'grid', gap: 5 }}>
                  {p.guias.map((g) => {
                    const vencida = !g.pago_em && g.vencimento_guia && g.vencimento_guia < hojeISO()
                    const abertoEnvio = envio?.guiaId === g.id
                    return (
                      <div key={g.id}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', borderRadius: 'var(--r-sm)', background: 'var(--surface2)', fontSize: 11.5 }}>
                        <span style={{ width: 54, color: 'var(--text3)', fontWeight: 700 }}>{g.parcela_numero ? `#${g.parcela_numero}` : '—'}</span>
                        <span style={{ flex: 1, color: 'var(--text2)' }}>
                          Vence {fmtData(g.vencimento_guia)} · {fmtMoeda(g.valor_guia)}
                          {!g.obrigacao_id && <span style={{ color: 'var(--text3)' }}> · sem obrigação</span>}
                        </span>
                        <span style={{ fontWeight: 700, color: g.pago_em ? 'var(--ok)' : vencida ? 'var(--danger)' : 'var(--warn)' }}>
                          {g.pago_em ? `Paga ${fmtData(g.pago_em)}` : vencida ? 'Vencida' : 'Em aberto'}
                        </span>
                        {g.entregue_em && <span title={`Enviada para ${g.entrega_destino || ''}`} style={{ color: 'var(--ok)', fontSize: 10.5 }}>enviada {fmtData(g.entregue_em)}</span>}
                        <button className="btn btn-icon btn-ghost" title="Enviar no WhatsApp" onClick={() => setEnvio(abertoEnvio ? null : { guiaId: g.id, numero: numeroPadrao(p), print: !!p.ultimo_print_path })}><SendIcon size={13} /></button>
                        <button className="btn btn-icon btn-ghost" title="Abrir guia" onClick={() => abrirGuia(g)}><ExternalLinkIcon size={13} /></button>
                      </div>
                      {abertoEnvio && (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '6px 10px 2px 64px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 11.5, color: 'var(--text2)' }}>WhatsApp:</span>
                          <input autoFocus value={envio.numero} onChange={(e) => setEnvio((x) => ({ ...x, numero: e.target.value }))}
                            onKeyDown={(e) => { if (e.key === 'Enter') enviarNoWhats(p) }}
                            placeholder="(11) 98888-7777 ou grupo" style={{ width: 200, fontSize: 12, padding: '4px 8px' }} />
                          {p.ultimo_print_path && (
                            <label style={{ fontSize: 11.5, color: 'var(--text2)', display: 'flex', alignItems: 'center', gap: 4 }}
                              title={`Print da tabela de parcelas de ${fmtData(p.ultimo_print_em)}`}>
                              <input type="checkbox" checked={!!envio.print} onChange={(e) => setEnvio((x) => ({ ...x, print: e.target.checked }))} />
                              com o print das parcelas
                            </label>
                          )}
                          <button className="btn btn-accent btn-sm" disabled={envio.enviando} onClick={() => enviarNoWhats(p)}>
                            <SendIcon size={12} /> {envio.enviando ? 'Enviando…' : 'Enviar'}
                          </button>
                          <button className="btn btn-ghost btn-sm" onClick={() => setEnvio(null)}>Cancelar</button>
                        </div>
                      )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
