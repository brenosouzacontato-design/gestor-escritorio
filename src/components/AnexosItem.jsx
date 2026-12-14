import { useRef, useState } from 'react'
import { PaperclipIcon, UploadCloudIcon, FileIcon, DownloadIcon, Loader2Icon, XIcon, RefreshCwIcon, EyeIcon, EyeOffIcon, CheckCircle2Icon, Trash2Icon } from 'lucide-react'

// Anexos de uma obrigação ou tarefa — o mesmo visual no gestor (cards do
// modal da empresa em Empresas.jsx) e no link da carteira
// (PainelCarteiraPage.jsx). Só apresentação: quem usa passa como enviar e
// abrir o arquivo (no gestor, direto no Supabase com login; no link da
// carteira, pela function carteira-acao).

// Botão 📎 com a quantidade de anexos, pra colocar no card.
export function BotaoAnexos({ qtd = 0, onClick, tamanho = 12 }) {
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick() }}
      title={qtd > 0 ? `${qtd} anexo${qtd !== 1 ? 's' : ''} — ver ou anexar outro` : 'Anexar documento'}
      style={{ background: qtd > 0 ? 'var(--accent-dim)' : 'none', border: 'none', cursor: 'pointer', padding: qtd > 0 ? '1px 6px' : 2,
        borderRadius: 99, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3,
        color: qtd > 0 ? 'var(--accent)' : 'var(--text3)', fontSize: 10.5, fontWeight: 700 }}>
      <PaperclipIcon size={tamanho} />{qtd > 0 && qtd}
    </button>
  )
}

const fmtTamanho = (b) => !b ? '' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`

// onEnviar(arquivo, { darBaixa }) → Promise; onAbrir(anexo) → abre/baixa
// onSubstituir(anexo, arquivo) → Promise (opcional): troca o arquivo de um anexo
// (ex.: guia recalculada) — sem ele, o botão "Substituir" não aparece.
// onAlternarPainel(anexo) → Promise (opcional): olho que mostra/tira o anexo
// da obrigação do painel do cliente (painel_exibicao) — sem ele, sem olho.
// onMarcarPaga(anexo, paga, justificativa) → Promise (opcional): marca/desmarca
// a guia da obrigação como paga (baixa manual, com justificativa).
// onExcluir(anexo, justificativa) → Promise (opcional): exclui com justificativa.
export function AnexosItemModal({ titulo, subtitulo, anexos, concluido, onEnviar, onAbrir, onSubstituir, onAlternarPainel, onMarcarPaga, onExcluir, onClose }) {
  // pedido de justificativa aberto embaixo de um anexo: { id, acao: 'paga' | 'excluir' }
  const [pedido, setPedido] = useState(null)
  const [justificativa, setJustificativa] = useState('')
  const [salvandoAcao, setSalvandoAcao] = useState(null) // id do anexo
  const abrirPedido = (a, acao) => { setPedido(pedido?.id === a.id && pedido.acao === acao ? null : { id: a.id, acao }); setJustificativa(''); setErro(null) }
  const confirmarPedido = async (a) => {
    if (!justificativa.trim()) { setErro('Escreva a justificativa.'); return }
    setSalvandoAcao(a.id)
    setErro(null)
    try {
      if (pedido.acao === 'paga') await onMarcarPaga(a, true, justificativa)
      else await onExcluir(a, justificativa)
      setPedido(null)
      setJustificativa('')
    } catch (e) { setErro(e.message) }
    setSalvandoAcao(null)
  }
  const desmarcarPaga = async (a) => {
    if (!window.confirm(`Desmarcar "${a.nome_arquivo}" como paga? A guia volta a ficar em aberto.`)) return
    setSalvandoAcao(a.id)
    setErro(null)
    try { await onMarcarPaga(a, false) } catch (e) { setErro(e.message) }
    setSalvandoAcao(null)
  }
  const [alternando, setAlternando] = useState(null) // id do anexo com o olho em andamento
  const alternarPainel = async (a) => {
    setAlternando(a.id)
    setErro(null)
    try { await onAlternarPainel(a) } catch (e) { setErro(`Não foi possível alterar o painel: ${e.message}`) }
    setAlternando(null)
  }
  const inputRef = useRef(null)
  const substituirRef = useRef(null)
  const [trocando, setTrocando] = useState(null) // anexo sendo substituído
  const substituir = async (arquivo) => {
    const alvo = trocando
    if (!arquivo || !alvo) return
    setErro(null)
    try { await onSubstituir(alvo, arquivo) } catch (e) { setErro(`Não foi possível substituir: ${e.message}`) }
    setTrocando(null)
  }
  const [arquivos, setArquivos] = useState([])
  const [darBaixa, setDarBaixa] = useState(!concluido)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState(null)
  const [arrastando, setArrastando] = useState(false)

  const enviar = async () => {
    if (arquivos.length === 0) return
    setEnviando(true)
    setErro(null)
    let enviados = 0
    try {
      for (let i = 0; i < arquivos.length; i++) {
        // baixa só junto com o último arquivo, uma vez
        await onEnviar(arquivos[i], { darBaixa: darBaixa && !concluido && i === arquivos.length - 1 })
        enviados++
      }
      setArquivos([])
      onClose()
    } catch (e) {
      setErro(e.message)
      setArquivos(arquivos.slice(enviados)) // os já gravados saem: tentar de novo não duplica
    }
    setEnviando(false)
  }

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1000,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 440, maxHeight: '90vh', overflowY: 'auto',
        background: 'var(--surface)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border)', padding: 18, boxShadow: 'var(--shadow-md)' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 12 }}>
          <span style={{ width: 32, height: 32, borderRadius: 8, background: 'var(--accent-dim)', color: 'var(--accent)', flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center' }}><PaperclipIcon size={16} /></span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text1)' }}>{titulo}</div>
            {subtitulo && <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 1 }}>{subtitulo}</div>}
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 2 }}><XIcon size={16} /></button>
        </div>

        {/* anexos já enviados */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 12 }}>
          {anexos.length === 0 && <div style={{ fontSize: 12, color: 'var(--text3)' }}>Nenhum documento anexado ainda.</div>}
          {onSubstituir && (
            <input ref={substituirRef} type="file" style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) substituir(f); else setTrocando(null) }} />
          )}
          {anexos.map((a) => {
            const temOlho = onAlternarPainel && a.obrigacao_id && 'painel_exibicao' in a
            const oculto = a.painel_exibicao === 'oculto'
            const ehGuia = !!a.obrigacao_id
            const paga = !!a.pago_em
            const ocupado = salvandoAcao === a.id
            const botaoIcone = { display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, width: 32, cursor: 'pointer',
              background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text3)' }
            const aberto = pedido?.id === a.id ? pedido.acao : null
            return (
            <div key={a.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'stretch', gap: 6 }}>
            {temOlho && (
              <button type="button" onClick={() => alternarPainel(a)} disabled={alternando === a.id}
                title={oculto ? 'Fora do painel do cliente — clique para mostrar' : 'Aparece no painel do cliente — clique para tirar'}
                aria-label={oculto ? 'Mostrar no painel do cliente' : 'Tirar do painel do cliente'}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, width: 32, cursor: 'pointer',
                  background: oculto ? 'var(--surface2)' : 'var(--accent-dim)', border: '1px solid var(--border)', borderRadius: 8,
                  color: oculto ? 'var(--text3)' : 'var(--accent)' }}>
                {alternando === a.id ? <Loader2Icon size={14} style={{ animation: 'spin 0.8s linear infinite' }} />
                  : oculto ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
              </button>
            )}
            <button type="button" onClick={() => onAbrir(a)} title="Abrir / baixar"
              style={{ display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left', cursor: 'pointer', flex: 1, minWidth: 0,
                background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 10px' }}>
              <FileIcon size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.nome_arquivo}</span>
                <span style={{ fontSize: 10.5, color: 'var(--text3)' }}>
                  {new Date(a.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  {a.tamanho_bytes ? ` · ${fmtTamanho(a.tamanho_bytes)}` : ''}
                  {temOlho && oculto ? ' · fora do painel' : ''}
                  {ehGuia && paga && <span style={{ color: 'var(--ok)', fontWeight: 700 }}> · paga {new Date(a.pago_em).toLocaleDateString('pt-BR')}</span>}
                </span>
              </span>
              <DownloadIcon size={13} color="var(--text3)" style={{ flexShrink: 0 }} />
            </button>
            {onSubstituir && (
              <button type="button" disabled={!!trocando} title="Substituir este arquivo por outro (o atual é apagado)" aria-label="Substituir"
                onClick={() => { setTrocando(a); substituirRef.current?.click() }}
                style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, cursor: trocando ? 'default' : 'pointer', fontSize: 11, fontWeight: 600,
                  background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: '0 9px', justifyContent: 'center', color: 'var(--text2)', opacity: trocando && trocando.id !== a.id ? 0.5 : 1 }}>
                {trocando?.id === a.id ? <Loader2Icon size={12} style={{ animation: 'spin 0.8s linear infinite' }} /> : <RefreshCwIcon size={12} />}
              </button>
            )}
            {onMarcarPaga && ehGuia && (
              <button type="button" disabled={ocupado}
                onClick={() => (paga ? desmarcarPaga(a) : abrirPedido(a, 'paga'))}
                title={paga ? `Paga em ${new Date(a.pago_em).toLocaleDateString('pt-BR')} — clique para desmarcar` : 'Marcar como paga'}
                aria-label={paga ? 'Desmarcar como paga' : 'Marcar como paga'}
                style={{ ...botaoIcone, ...(paga || aberto === 'paga' ? { background: 'var(--ok-dim, var(--accent-dim))', color: 'var(--ok)' } : {}) }}>
                {ocupado && !aberto ? <Loader2Icon size={14} style={{ animation: 'spin 0.8s linear infinite' }} /> : <CheckCircle2Icon size={14} />}
              </button>
            )}
            {onExcluir && (
              <button type="button" disabled={ocupado} onClick={() => abrirPedido(a, 'excluir')}
                title="Excluir (pede justificativa)" aria-label="Excluir"
                style={{ ...botaoIcone, ...(aberto === 'excluir' ? { background: 'var(--danger-dim, var(--surface2))', color: 'var(--danger)' } : {}) }}>
                <Trash2Icon size={14} />
              </button>
            )}
            </div>
            {aberto && (
              <div style={{ border: `1px solid ${aberto === 'excluir' ? 'var(--danger)' : 'var(--ok)'}`, borderRadius: 8, padding: 8, background: 'var(--surface2)' }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text1)', marginBottom: 4 }}>
                  {aberto === 'excluir' ? 'Por que excluir este documento?' : 'Justificativa da baixa (marcar como paga)'}
                </div>
                <textarea autoFocus rows={2} value={justificativa} onChange={(e) => setJustificativa(e.target.value)}
                  placeholder={aberto === 'excluir' ? 'Ex.: guia errada, substituída por outra, enviada em duplicidade…' : 'Ex.: cliente confirmou pagamento por telefone…'}
                  style={{ width: '100%', boxSizing: 'border-box', fontSize: 12, padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 6,
                    background: 'var(--surface)', color: 'var(--text1)', resize: 'vertical', fontFamily: 'inherit' }} />
                <div style={{ display: 'flex', gap: 6, marginTop: 6, justifyContent: 'flex-end' }}>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPedido(null)} disabled={ocupado}>Cancelar</button>
                  <button type="button" className={`btn btn-sm ${aberto === 'excluir' ? 'btn-danger' : 'btn-accent'}`} onClick={() => confirmarPedido(a)}
                    disabled={ocupado || !justificativa.trim()}>
                    {ocupado ? 'Salvando…' : aberto === 'excluir' ? 'Excluir' : 'Marcar como paga'}
                  </button>
                </div>
              </div>
            )}
            </div>
            )
          })}
        </div>

        {/* enviar novos */}
        <div onClick={() => inputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setArrastando(true) }}
          onDragLeave={() => setArrastando(false)}
          onDrop={(e) => { e.preventDefault(); setArrastando(false); setArquivos([...arquivos, ...e.dataTransfer.files]) }}
          style={{ border: `1.5px dashed ${arrastando ? 'var(--accent)' : 'var(--border2)'}`, borderRadius: 10, padding: '14px 12px', textAlign: 'center',
            cursor: 'pointer', background: arrastando ? 'var(--accent-dim)' : 'transparent' }}>
          <UploadCloudIcon size={20} color="var(--text3)" />
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text1)', marginTop: 4 }}>Anexar documento</div>
          <div style={{ fontSize: 11, color: 'var(--text3)' }}>Toque pra escolher ou arraste o arquivo aqui (até 25 MB)</div>
          <input ref={inputRef} type="file" multiple style={{ display: 'none' }}
            onChange={(e) => { setArquivos([...arquivos, ...e.target.files]); e.target.value = '' }} />
        </div>
        {arquivos.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
            {arquivos.map((f, i) => (
              <div key={`${f.name}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text2)' }}>
                <FileIcon size={12} /> <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                <span style={{ color: 'var(--text3)' }}>{fmtTamanho(f.size)}</span>
                <button type="button" onClick={() => setArquivos(arquivos.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 0 }}><XIcon size={12} /></button>
              </div>
            ))}
          </div>
        )}
        {!concluido && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: 'var(--text1)', marginTop: 12, cursor: 'pointer' }}>
            <input type="checkbox" checked={darBaixa} onChange={(e) => setDarBaixa(e.target.checked)} />
            Dar baixa ao anexar (marcar como concluída)
          </label>
        )}
        {erro && <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 8 }}>{erro}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <button type="button" className="btn btn-ghost" style={{ flex: 1, justifyContent: 'center' }} onClick={onClose}>Fechar</button>
          <button type="button" className="btn btn-accent" style={{ flex: 2, justifyContent: 'center' }} onClick={enviar} disabled={arquivos.length === 0 || enviando}>
            {enviando ? <><Loader2Icon size={13} style={{ animation: 'spin 0.8s linear infinite' }} /> Enviando...</> : `Enviar ${arquivos.length > 1 ? `${arquivos.length} arquivos` : 'arquivo'}`}
          </button>
        </div>
      </div>
    </div>
  )
}
