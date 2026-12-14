import { useState, useEffect, useMemo } from 'react'
import { PaperclipIcon, CameraIcon, UploadCloudIcon, CheckCircle2Icon, Loader2Icon, FileIcon, Share2Icon, DownloadIcon, MessageCircleIcon, ExternalLinkIcon, SearchCheckIcon, Trash2Icon, ArchiveIcon, ListPlusIcon, MonitorIcon } from 'lucide-react'
import { definirDocumentoPainel } from '../painel/painelApi'
import { useStore } from '../../store'
import { useToast } from '../../components/shared'
import { travarOutraEmpresa } from '../../lib/travaEmpresa'
import OpcoesCandidatos from '../../components/OpcoesCandidatos'
import NovaTarefaModal from '../../components/NovaTarefaModal'
import {
  uploadArquivo, listarCandidatos, identificarDocumento, criarDocumento, confirmarDocumento,
  listarDocumentosConfirmados, listarDocumentosPendentes, excluirDocumento,
  abrirLinkAssinado, itemResolvido, listarUploadsWhatsapp, listarGuiasEmAberto, pagarGuiaComComprovante, criarTarefaDeDocumento, vincularDocumentoAObrigacao,
} from './documentosApi'

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp'

const CONFIANCA_BADGE = { alta: 'badge-ok', media: 'badge-warn', baixa: 'badge-gray' }

// Fila de anexos: cada item passa por enviando -> processando -> pronto|erro.
// "pronto" já traz a sugestão da IA (empresa/tipo/candidato) pronta pra
// revisão manual antes de confirmar de fato (nunca aplica a baixa sozinho).
export default function DocumentosPage({ arquivosIniciais = null, onArquivosIniciaisConsumidos }) {
  const clientes = useStore((s) => s.clientes)
  const fetchObrigacoes = useStore((s) => s.fetchObrigacoes)
  const fetchTarefas = useStore((s) => s.fetchTarefas)
  const { show } = useToast()

  const [aba, setAba] = useState('enviar') // enviar | concluidos
  const [candidatos, setCandidatos] = useState([])
  const [itens, setItens] = useState([]) // [{id, arquivo, status, storagePath, sugestao, clienteId, candidatoId, ignorar, erro}]
  const [arrastando, setArrastando] = useState(false)
  const [confirmando, setConfirmando] = useState(false)

  const [candidatosProntos, setCandidatosProntos] = useState(false)
  useEffect(() => {
    listarCandidatos().then(setCandidatos).catch(() => {}).finally(() => setCandidatosProntos(true))
  }, [])

  const clientePorId = useMemo(() => Object.fromEntries(clientes.map((c) => [c.id, c])), [clientes])

  const processarArquivo = async (arquivo) => {
    const id = crypto.randomUUID()
    setItens((prev) => [...prev, { id, arquivo, status: 'enviando' }])
    try {
      const storagePath = await uploadArquivo(arquivo)
      setItens((prev) => prev.map((it) => (it.id === id ? { ...it, status: 'processando', storagePath } : it)))
      const sugestao = await identificarDocumento(arquivo, candidatos)
      setItens((prev) => prev.map((it) => (it.id === id ? {
        ...it, status: 'pronto', sugestao,
        clienteId: sugestao.clienteId || '',
        candidatoId: sugestao.candidatoId || '',
        ignorar: false,
      } : it)))
    } catch (e) {
      setItens((prev) => prev.map((it) => (it.id === id ? { ...it, status: 'erro', erro: e.message } : it)))
    }
  }

  const adicionarArquivos = (fileList) => {
    const arquivos = Array.from(fileList || [])
    arquivos.forEach(processarArquivo)
  }

  // fotos tiradas na tela Hoje: entram na fila assim que os candidatos
  // carregarem (a IA precisa deles pra sugerir a obrigação/tarefa)
  useEffect(() => {
    if (!candidatosProntos || !arquivosIniciais?.length) return
    setAba('enviar')
    adicionarArquivos(arquivosIniciais)
    onArquivosIniciaisConsumidos?.()
  }, [candidatosProntos, arquivosIniciais])

  const onDrop = (e) => {
    e.preventDefault()
    setArrastando(false)
    adicionarArquivos(e.dataTransfer.files)
  }

  const atualizarItem = (id, campo, valor) => {
    setItens((prev) => prev.map((it) => {
      if (it.id !== id) return it
      // trocar de empresa invalida o candidato escolhido (candidatos são por empresa)
      if (campo === 'clienteId') return { ...it, clienteId: valor, candidatoId: '' }
      return { ...it, [campo]: valor }
    }))
  }

  const prontosParaConfirmar = itens.filter((it) => it.status === 'pronto' && !it.ignorar)

  const handleConfirmar = async () => {
    if (prontosParaConfirmar.length === 0) return
    setConfirmando(true)
    let confirmados = 0
    let comBaixa = 0
    const falhas = []
    const bloqueados = new Set() // documento de outra empresa: continua na fila para corrigir
    for (const it of prontosParaConfirmar) {
      try {
        const avisoEmpresa = await travarOutraEmpresa(it.arquivo, it.clienteId || null)
        const candidato = it.candidatoId ? candidatos.find((c) => c.id === it.candidatoId) : null
        const doc = await criarDocumento({
          nomeArquivo: it.arquivo.name,
          storagePath: it.storagePath,
          tipoMime: it.arquivo.type,
          tamanhoBytes: it.arquivo.size,
          sugestao: avisoEmpresa ? { ...it.sugestao, observacao: avisoEmpresa } : it.sugestao,
        })
        await confirmarDocumento(doc.id, { clienteId: it.clienteId || null, candidato, conferido: true })
        confirmados++
        if (candidato) comBaixa++
      } catch (e) {
        if (e.outraEmpresa) bloqueados.add(it.id)
        falhas.push(`${it.arquivo.name}: ${e.message}`)
      }
    }
    setItens((prev) => prev.filter((it) => bloqueados.has(it.id) || !prontosParaConfirmar.some((p) => p.id === it.id)))
    await Promise.all([fetchObrigacoes(), fetchTarefas(), listarCandidatos().then(setCandidatos)])
    setConfirmando(false)
    show?.(
      falhas.length > 0
        ? `${confirmados} confirmado${confirmados !== 1 ? 's' : ''}, ${falhas.length} falhou/falharam: ${falhas.join('; ')}`
        : `${confirmados} documento${confirmados !== 1 ? 's' : ''} confirmado${confirmados !== 1 ? 's' : ''}${comBaixa > 0 ? `, ${comBaixa} deu baixa numa obrigação/tarefa` : ''}`
    )
  }

  return (
    <div className="page">
      <div className="section-hdr">
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text1)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <PaperclipIcon size={18} /> Documentos
          </h2>
          <p style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>
            Solte comprovantes, guias ou certidões — a IA sugere de qual empresa é e qual obrigação/tarefa ele resolve.
          </p>
        </div>
      </div>

      <div className="tabs" style={{ maxWidth: 560 }}>
        <button className={`tab-btn ${aba === 'enviar' ? 'active' : ''}`} onClick={() => setAba('enviar')}>Enviar</button>
        <button className={`tab-btn ${aba === 'revisar' ? 'active' : ''}`} onClick={() => setAba('revisar')}>A revisar</button>
        <button className={`tab-btn ${aba === 'concluidos' ? 'active' : ''}`} onClick={() => setAba('concluidos')}>Concluídos</button>
        <button className={`tab-btn ${aba === 'whatsapp' ? 'active' : ''}`} onClick={() => setAba('whatsapp')}>WhatsApp → Drive</button>
      </div>

      {aba === 'revisar' && <AbaRevisar />}
      {aba === 'concluidos' && <AbaConcluidos />}
      {aba === 'whatsapp' && <AbaWhatsapp />}

      {aba === 'enviar' && <>
      <div
        onDragOver={(e) => { e.preventDefault(); setArrastando(true) }}
        onDragLeave={() => setArrastando(false)}
        onDrop={onDrop}
        style={{
          border: `2px dashed ${arrastando ? 'var(--accent)' : 'var(--border2)'}`,
          borderRadius: 'var(--r-lg)', padding: '28px 16px', textAlign: 'center',
          background: arrastando ? 'var(--accent-dim)' : 'var(--surface)', transition: 'all .15s', marginBottom: 16,
        }}
      >
        <UploadCloudIcon size={26} color="var(--text3)" style={{ marginBottom: 8 }} />
        <div style={{ fontSize: 13, color: 'var(--text2)' }}>
          Arraste um ou mais arquivos aqui, ou{' '}
          <label style={{ color: 'var(--accent)', cursor: 'pointer', textDecoration: 'underline', fontWeight: 600 }}>
            selecione
            <input type="file" accept={ACCEPT} multiple style={{ display: 'none' }}
              onChange={(e) => { adicionarArquivos(e.target.files); e.target.value = '' }} />
          </label>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>PDF, JPG, PNG ou WEBP</div>
        {/* tablet/celular: abre direto a câmera traseira */}
        <label className="btn btn-accent so-toque" style={{ marginTop: 12, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <CameraIcon size={18} /> Fotografar documento
          <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }}
            onChange={(e) => { adicionarArquivos(e.target.files); e.target.value = '' }} />
        </label>
      </div>

      {itens.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {itens.map((it) => (
            <div key={it.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-lg)', padding: '12px 14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: it.status === 'pronto' ? 10 : 0 }}>
                <FileIcon size={16} color="var(--text3)" style={{ flexShrink: 0 }} />
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text1)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {it.arquivo.name}
                </span>

                {(it.status === 'enviando' || it.status === 'processando') && (
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text3)' }}>
                    <Loader2Icon size={13} style={{ animation: 'spin 0.8s linear infinite' }} />
                    {it.status === 'enviando' ? 'Enviando...' : 'Identificando...'}
                  </span>
                )}
                {it.status === 'erro' && (
                  <span style={{ fontSize: 11, color: 'var(--danger)' }}>{it.erro}</span>
                )}
                {it.status === 'pronto' && (
                  <>
                    <span className={`badge ${CONFIANCA_BADGE[it.sugestao.confianca] || 'badge-gray'}`}>{it.sugestao.confianca}</span>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text3)' }}>
                      <input type="checkbox" checked={!!it.ignorar} onChange={(e) => atualizarItem(it.id, 'ignorar', e.target.checked)} />
                      Ignorar
                    </label>
                  </>
                )}
              </div>

              {it.status === 'pronto' && !it.ignorar && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr 1.6fr', gap: 8, alignItems: 'end' }}>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--text3)', marginBottom: 3, textTransform: 'uppercase', letterSpacing: .4 }}>Empresa</div>
                    <select value={it.clienteId} onChange={(e) => atualizarItem(it.id, 'clienteId', e.target.value)}
                      style={{ width: '100%', fontSize: 12, padding: '6px 8px' }}>
                      <option value="">Não identificada</option>
                      {clientes.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                    </select>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--text3)', marginBottom: 3, textTransform: 'uppercase', letterSpacing: .4 }}>Tipo (sugerido pela IA)</div>
                    <div style={{ fontSize: 12, color: 'var(--text2)', padding: '6px 0' }}>{it.sugestao.tipoDocumento}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--text3)', marginBottom: 3, textTransform: 'uppercase', letterSpacing: .4 }}>Dar baixa em</div>
                    <select value={it.candidatoId} onChange={(e) => atualizarItem(it.id, 'candidatoId', e.target.value)} disabled={!it.clienteId}
                      style={{ width: '100%', fontSize: 12, padding: '6px 8px', opacity: it.clienteId ? 1 : .6 }}>
                      <option value="">Nenhuma correspondência</option>
                      <OpcoesCandidatos candidatos={candidatos.filter((c) => c.clienteId === it.clienteId)} />
                    </select>
                  </div>
                </div>
              )}
              {it.sugestao?.observacao && it.status === 'pronto' && (
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6, fontStyle: 'italic' }}>"{it.sugestao.observacao}"</div>
              )}
            </div>
          ))}
        </div>
      )}

      {prontosParaConfirmar.length > 0 && (
        <button className="btn btn-accent" style={{ marginTop: 16 }} onClick={handleConfirmar} disabled={confirmando}>
          <CheckCircle2Icon size={14} />
          {confirmando ? 'Confirmando...' : `Confirmar ${prontosParaConfirmar.length} documento${prontosParaConfirmar.length !== 1 ? 's' : ''}`}
        </button>
      )}

      {itens.length === 0 && (
        <div className="empty">
          <p>📎</p>
          Nenhum documento enviado ainda.
        </div>
      )}
      </>}

      <style>{'@keyframes spin { to { transform: rotate(360deg); } }'}</style>
    </div>
  )
}

// ── Aba A revisar ────────────────────────────────────────────────────────────
// Documentos com status pendente_analise/identificado/sem_match — fila que
// sobrevive além da sessão de upload (diferente dos itens da aba Enviar,
// que só existem em estado local do browser). Alimentada tanto pelo upload
// manual (se alguém sair antes de confirmar) quanto, principalmente, pelos
// documentos que chegam pelo grupo "Documentos" do WhatsApp
// (whatsapp-webhook.js), que não têm ninguém na tela pra confirmar na hora.
function AbaRevisar() {
  const clientes = useStore((s) => s.clientes)
  const obrigacoes = useStore((s) => s.obrigacoes)
  const fetchObrigacoes = useStore((s) => s.fetchObrigacoes)
  const fetchTarefas = useStore((s) => s.fetchTarefas)
  const { show } = useToast()

  const [docs, setDocs] = useState(null) // null = carregando
  const [candidatos, setCandidatos] = useState([])
  // guias de imposto em aberto — escolher uma no "Dar baixa em" trata o
  // documento como comprovante de pagamento dela (candidatoId "guia:<id>")
  const [guias, setGuias] = useState([])
  const [erro, setErro] = useState(null)
  const [selecoes, setSelecoes] = useState({}) // { [docId]: { clienteId, candidatoId } }
  const [processando, setProcessando] = useState(null) // id do doc em confirmação/exclusão
  const [docTarefa, setDocTarefa] = useState(null) // doc com o modal "Criar tarefa" aberto

  const carregar = () => {
    Promise.all([listarDocumentosPendentes(), listarCandidatos()])
      .then(([pendentes, cands]) => {
        setDocs(pendentes)
        setCandidatos(cands)
        setSelecoes(Object.fromEntries(pendentes.map((d) => [d.id, {
          clienteId: d.cliente_id || '',
          candidatoId: d.candidato_sugerido_id || '',
        }])))
      })
      .catch((e) => setErro(e.message))
    // colunas de pagamento (supabase-schema-guia-pagamento.sql) — tolera ainda não existirem
    listarGuiasEmAberto().then(setGuias).catch(() => setGuias([]))
  }
  useEffect(() => { carregar() }, [])

  const atualizarSelecao = (docId, campo, valor) => {
    setSelecoes((prev) => ({
      ...prev,
      [docId]: { ...prev[docId], [campo]: valor, ...(campo === 'clienteId' ? { candidatoId: '' } : {}) },
    }))
  }

  const baixar = async (doc) => {
    try {
      await abrirLinkAssinado(doc.storage_path)
    } catch (e) {
      show?.('Erro ao gerar link: ' + e.message)
    }
  }

  const confirmar = async (doc) => {
    const sel = selecoes[doc.id] || {}
    setProcessando(doc.id)
    try {
      if ((sel.candidatoId || '').startsWith('obrig:')) {
        await vincularDocumentoAObrigacao(doc.id, { clienteId: sel.clienteId || null, obrigacaoId: sel.candidatoId.slice(6) })
        setDocs((prev) => prev.filter((d) => d.id !== doc.id))
        show?.('Documento vinculado à obrigação, sem dar baixa.')
        return
      }
      if ((sel.candidatoId || '').startsWith('guia:')) {
        const guiaId = sel.candidatoId.slice(5)
        await pagarGuiaComComprovante(doc.id, guiaId)
        setDocs((prev) => prev.filter((d) => d.id !== doc.id))
        setGuias((prev) => prev.filter((g) => g.id !== guiaId))
        show?.('Guia marcada como paga — comprovante disponível no painel do cliente.')
        return
      }
      const candidato = sel.candidatoId ? candidatos.find((c) => c.id === sel.candidatoId) : null
      await confirmarDocumento(doc.id, { clienteId: sel.clienteId || null, candidato })
      setDocs((prev) => prev.filter((d) => d.id !== doc.id))
      await Promise.all([fetchObrigacoes(), fetchTarefas(), listarCandidatos().then(setCandidatos)])
      show?.(candidato ? 'Documento confirmado — baixa aplicada.' : 'Documento confirmado, sem baixa (arquivado).')
    } catch (e) {
      show?.('Erro ao confirmar: ' + e.message)
    } finally {
      setProcessando(null)
    }
  }

  // Cria uma tarefa em aberto a partir do documento (além da baixa, se houver
  // "Dar baixa em" escolhido) e tira o documento da fila.
  const tarefaCriada = async (doc, tarefa) => {
    const sel = selecoes[doc.id] || {}
    const guiaId = (sel.candidatoId || '').startsWith('guia:') ? sel.candidatoId.slice(5) : null
    const obrigacaoId = (sel.candidatoId || '').startsWith('obrig:') ? sel.candidatoId.slice(6) : null
    const candidato = !guiaId && !obrigacaoId && sel.candidatoId ? candidatos.find((c) => c.id === sel.candidatoId) : null
    await criarTarefaDeDocumento(doc.id, { clienteId: sel.clienteId || tarefa.cliente_id || null, candidato, guiaId, tarefaId: tarefa.id, obrigacaoId })
    setDocs((prev) => prev.filter((d) => d.id !== doc.id))
    if (guiaId) setGuias((prev) => prev.filter((g) => g.id !== guiaId))
    await Promise.all([fetchObrigacoes(), fetchTarefas(), listarCandidatos().then(setCandidatos)])
    show?.(guiaId ? 'Tarefa criada e guia marcada como paga.'
      : candidato ? 'Tarefa criada e baixa aplicada.'
      : obrigacaoId ? 'Tarefa criada e documento vinculado à obrigação.'
      : 'Tarefa criada com o documento anexado.')
  }

  const excluir = async (doc) => {
    if (!window.confirm(`Excluir "${doc.nome_arquivo}"? Essa ação não pode ser desfeita.`)) return
    setProcessando(doc.id)
    try {
      await excluirDocumento(doc.id)
      setDocs((prev) => prev.filter((d) => d.id !== doc.id))
      show?.('Documento excluído.')
    } catch (e) {
      show?.('Erro ao excluir: ' + e.message)
    } finally {
      setProcessando(null)
    }
  }

  if (erro) return <p style={{ color: 'var(--danger)', fontSize: 13 }}>{erro}</p>
  if (!docs) return <p style={{ color: 'var(--text3)', fontSize: 13 }}>Carregando...</p>
  if (docs.length === 0) return (
    <div className="empty">
      <p>🔎</p>
      Nenhum documento aguardando revisão.
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <p style={{ fontSize: 12, color: 'var(--text3)' }}>
        Documentos identificados automaticamente (upload manual não confirmado, chegados pelo grupo "Documentos" do WhatsApp ou PDFs do e-mail do OneFlow que não acharam a obrigação) — confira a sugestão e confirme pra dar baixa, ou escolha "Só vincular à obrigação" para anexar sem concluir.
      </p>
      {docs.map((doc) => {
        const sel = selecoes[doc.id] || { clienteId: '', candidatoId: '' }
        const guiasCliente = guias.filter((g) => g.clienteId === sel.clienteId)
        const ehPagamento = (sel.candidatoId || '').startsWith('guia:')
        const ehVinculo = (sel.candidatoId || '').startsWith('obrig:')
        const obrigacoesCliente = sel.clienteId ? obrigacoes.filter((o) => o.cliente_id === sel.clienteId) : []
        return (
          <div key={doc.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-lg)', padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <FileIcon size={16} color="var(--text3)" style={{ flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {doc.tipo_documento_sugerido || doc.nome_arquivo}
                </div>
                {/* nome do arquivo sempre visível: ajuda a classificar (o do OneFlow traz tipo, competência e CNPJ) */}
                {doc.tipo_documento_sugerido && doc.nome_arquivo && (
                  <div title={doc.nome_arquivo} style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2, wordBreak: 'break-all', userSelect: 'text' }}>
                    {doc.nome_arquivo}
                  </div>
                )}
              </div>
              {doc.confianca && <span className={`badge ${CONFIANCA_BADGE[doc.confianca] || 'badge-gray'}`}>{doc.confianca}</span>}
              <button className="btn btn-ghost btn-sm" onClick={() => baixar(doc)} title="Baixar arquivo original">
                <DownloadIcon size={13} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: 8, alignItems: 'end', marginBottom: 8 }}>
              <div>
                <div style={{ fontSize: 10, color: 'var(--text3)', marginBottom: 3, textTransform: 'uppercase', letterSpacing: .4 }}>Empresa</div>
                <select value={sel.clienteId} onChange={(e) => atualizarSelecao(doc.id, 'clienteId', e.target.value)}
                  style={{ width: '100%', fontSize: 12, padding: '6px 8px' }}>
                  <option value="">Não identificada</option>
                  {clientes.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
              </div>
              <div>
                <div style={{ fontSize: 10, color: 'var(--text3)', marginBottom: 3, textTransform: 'uppercase', letterSpacing: .4 }}>Dar baixa ou vincular em</div>
                <select value={sel.candidatoId} onChange={(e) => atualizarSelecao(doc.id, 'candidatoId', e.target.value)} disabled={!sel.clienteId}
                  style={{ width: '100%', fontSize: 12, padding: '6px 8px', opacity: sel.clienteId ? 1 : .6 }}>
                  <option value="">Nenhuma correspondência</option>
                  <OpcoesCandidatos candidatos={candidatos.filter((c) => c.clienteId === sel.clienteId)} guias={guiasCliente} obrigacoesVincular={obrigacoesCliente} />
                </select>
              </div>
            </div>

            {doc.observacao_ia && (
              <div style={{ fontSize: 11, color: 'var(--text3)', marginBottom: 8, fontStyle: 'italic' }}>"{doc.observacao_ia}"</div>
            )}

            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => excluir(doc)} disabled={processando === doc.id} title="Excluir sem arquivar">
                <Trash2Icon size={13} color="var(--danger)" /> Excluir
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => setDocTarefa(doc)} disabled={processando === doc.id}
                title={ehVinculo ? 'Cria uma tarefa nova e vincula o documento à obrigação escolhida' : sel.candidatoId ? 'Cria uma tarefa nova e também aplica a baixa escolhida' : 'Cria uma tarefa nova com este documento anexado'}>
                <ListPlusIcon size={13} /> {ehVinculo ? 'Vincular + tarefa' : sel.candidatoId ? 'Baixa + tarefa' : 'Criar tarefa'}
              </button>
              <button className="btn btn-accent btn-sm" onClick={() => confirmar(doc)} disabled={processando === doc.id}>
                {sel.candidatoId ? <SearchCheckIcon size={13} /> : <ArchiveIcon size={13} />}
                {processando === doc.id ? 'Confirmando...' : ehPagamento ? 'Confirmar pagamento da guia' : ehVinculo ? 'Vincular à obrigação' : sel.candidatoId ? 'Confirmar e dar baixa' : 'Confirmar (arquivar)'}
              </button>
            </div>
          </div>
        )
      })}

      {docTarefa && (
        <NovaTarefaModal
          titulo="Criar tarefa a partir do documento"
          onClose={() => setDocTarefa(null)}
          clienteIdInicial={selecoes[docTarefa.id]?.clienteId || ''}
          inicial={{
            titulo: docTarefa.tipo_documento_sugerido || docTarefa.nome_arquivo || '',
            descricao: [`Documento: ${docTarefa.nome_arquivo}`, docTarefa.observacao_ia].filter(Boolean).join('\n'),
          }}
          onCriada={(tarefa) => tarefaCriada(docTarefa, tarefa)}
        />
      )}
    </div>
  )
}

// ── Aba Concluídos ───────────────────────────────────────────────────────────
// Documentos já confirmados (deram baixa ou foram arquivados), com o item
// que cada um resolveu e ações de baixar/compartilhar o arquivo original.
function AbaConcluidos() {
  const [docs, setDocs] = useState(null) // null = carregando
  const [erro, setErro] = useState(null)
  const [painelForm, setPainelForm] = useState(null) // { id, titulo, competencia ('' = fixo) }
  const { show } = useToast()

  useEffect(() => {
    listarDocumentosConfirmados().then(setDocs).catch((e) => setErro(e.message))
  }, [])

  // Seção "Documentos" do painel do cliente (supabase-schema-painel-documentos.sql)
  const competencias = useMemo(() => {
    const lista = []
    const d = new Date()
    for (let i = 0; i < 4; i++) {
      d.setDate(1); d.setMonth(d.getMonth() - 1) // do mês anterior para trás
      lista.push(`${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`)
    }
    return lista
  }, [])
  const salvarPainel = async (doc, patch, msg) => {
    try {
      const salvo = await definirDocumentoPainel(doc.id, patch)
      setDocs((l) => l.map((x) => (x.id === doc.id ? { ...x, ...salvo } : x)))
      setPainelForm(null)
      show?.(msg)
    } catch (e) {
      show?.('Erro: ' + e.message)
    }
  }
  const alternarPainel = (doc) => {
    if (!('painel_visivel' in doc)) { show?.('Falta rodar supabase-schema-painel-documentos.sql no Supabase.'); return }
    if (doc.painel_visivel) {
      if (window.confirm('Tirar este documento do painel do cliente?')) salvarPainel(doc, { painel_visivel: false }, 'Documento tirado do painel.')
      return
    }
    setPainelForm({ id: doc.id, titulo: doc.painel_titulo || doc.tipo_documento_sugerido || doc.nome_arquivo.replace(/\.[^.]+$/, ''), competencia: competencias[0] })
  }

  const baixar = async (doc) => {
    try {
      await abrirLinkAssinado(doc.storage_path)
    } catch (e) {
      show?.('Erro ao gerar link: ' + e.message)
    }
  }

  const compartilhar = (doc) => {
    const url = `${window.location.origin}${window.location.pathname}?doc=${doc.id}`
    const label = doc.tipo_documento_sugerido || doc.nome_arquivo
    const mensagem = `Olá! Segue ${label}${doc.clientes?.nome ? ` de ${doc.clientes.nome}` : ''} pra conferência:\n${url}`
    window.open(`https://wa.me/?text=${encodeURIComponent(mensagem)}`, '_blank')
  }

  if (erro) return <p style={{ color: 'var(--danger)', fontSize: 13 }}>{erro}</p>
  if (!docs) return <p style={{ color: 'var(--text3)', fontSize: 13 }}>Carregando...</p>
  if (docs.length === 0) return (
    <div className="empty">
      <p>✅</p>
      Nenhum documento confirmado ainda.
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {docs.map((doc) => (
        <div key={doc.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-lg)', padding: '12px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <FileIcon size={16} color="var(--text3)" style={{ flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text1)' }}>{doc.tipo_documento_sugerido || doc.nome_arquivo}</div>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
              {doc.clientes?.nome || '—'}
              {itemResolvido(doc) && <> · {itemResolvido(doc)}</>}
            </div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => baixar(doc)} title="Baixar arquivo original">
            <DownloadIcon size={13} /> Baixar
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => compartilhar(doc)} title="Compartilhar via WhatsApp">
            <Share2Icon size={13} /> Compartilhar
          </button>
          {doc.cliente_id && (
            <button className={`btn btn-sm ${doc.painel_visivel ? 'btn-accent' : 'btn-ghost'}`} onClick={() => alternarPainel(doc)}
              title={doc.painel_visivel ? `No painel do cliente (${doc.painel_competencia ? 'competência ' + doc.painel_competencia : 'fixo'}) — clique para tirar` : 'Mostrar este arquivo na seção Documentos do painel do cliente'}>
              <MonitorIcon size={13} /> {doc.painel_visivel ? 'No painel' : 'Mostrar no painel'}
            </button>
          )}
          </div>
          {painelForm?.id === doc.id && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--border)' }}>
              <input className="input" style={{ flex: '1 1 220px' }} value={painelForm.titulo} placeholder="Nome para o cliente"
                onChange={(e) => setPainelForm((f) => ({ ...f, titulo: e.target.value }))} />
              <select className="input" style={{ width: 'auto' }} value={painelForm.competencia}
                onChange={(e) => setPainelForm((f) => ({ ...f, competencia: e.target.value }))}>
                {competencias.map((c) => <option key={c} value={c}>Só na competência {c}</option>)}
                <option value="">Fixo (todos os meses)</option>
              </select>
              <button className="btn btn-ghost btn-sm" onClick={() => setPainelForm(null)}>Cancelar</button>
              <button className="btn btn-accent btn-sm" disabled={!painelForm.titulo.trim()}
                onClick={() => salvarPainel(doc, { painel_visivel: true, painel_titulo: painelForm.titulo.trim(), painel_competencia: painelForm.competencia || null },
                  `Documento no painel de ${doc.clientes?.nome || 'cliente'}.`)}>
                <MonitorIcon size={13} /> Mostrar no painel
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

// ── Aba WhatsApp → Drive ─────────────────────────────────────────────────────
// Histórico dos arquivos enviados no grupo "Documentos" do WhatsApp e
// subidos automaticamente pro Google Drive (netlify/functions/whatsapp-webhook.js).
// Sistema separado do fluxo de upload manual acima — só consulta, sem ações.
function AbaWhatsapp() {
  const [uploads, setUploads] = useState(null) // null = carregando
  const [erro, setErro] = useState(null)

  useEffect(() => {
    listarUploadsWhatsapp().then(setUploads).catch((e) => setErro(e.message))
  }, [])

  const formatarData = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

  if (erro) return <p style={{ color: 'var(--danger)', fontSize: 13 }}>{erro}</p>
  if (!uploads) return <p style={{ color: 'var(--text3)', fontSize: 13 }}>Carregando...</p>
  if (uploads.length === 0) return (
    <div className="empty">
      <p>💬</p>
      Nenhum arquivo enviado pelo grupo "Documentos" do WhatsApp ainda.
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <p style={{ fontSize: 12, color: 'var(--text3)' }}>
        Todo arquivo enviado no grupo "Documentos" do WhatsApp sobe automaticamente pro Google Drive. Aqui é só o histórico — não tem vínculo com empresas/obrigações.
      </p>
      {uploads.map((up) => (
        <div key={up.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-lg)', padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 12 }}>
          <MessageCircleIcon size={16} color="var(--text3)" style={{ flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {up.nome_arquivo}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
              {formatarData(up.created_at)}{up.remetente && <> · {up.remetente}</>}
            </div>
          </div>
          {up.drive_link && (
            <a className="btn btn-ghost btn-sm" href={up.drive_link} target="_blank" rel="noreferrer" title="Abrir no Google Drive">
              <ExternalLinkIcon size={13} /> Abrir no Drive
            </a>
          )}
        </div>
      ))}
    </div>
  )
}
