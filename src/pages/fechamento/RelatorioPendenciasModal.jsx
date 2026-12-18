// Relatórios do Fechamento: escolhe o tipo (só as pendências ou o completo,
// com todas as empresas e as datas de conclusão, entrega e visualização) e a
// carteira (uma ou todas), baixa o PDF ou manda no WhatsApp da equipe (um
// grupo ou um número). Regras e PDF em src/lib/relatorioFechamento.js e
// relatorioFechamentoCompleto.js; envio em netlify/functions/relatorio-fechamento-enviar.js.
import { useMemo, useState } from 'react'
import { DownloadIcon, FileTextIcon, SendIcon, UsersIcon } from 'lucide-react'
import { Modal, useToast } from '../../components/shared'
import EscolherGrupoModal, { nomeDoGrupo } from '../../components/EscolherGrupoModal'
import { cabecalhosFunctions } from '../../lib/supabase'
import {
  SEM_CARTEIRA, montarRelatorioFechamento, gerarRelatorioFechamentoPdf, legendaRelatorioFechamento, nomeArquivoRelatorioFechamento,
} from '../../lib/relatorioFechamento'
import {
  montarRelatorioCompleto, gerarRelatorioCompletoPdf, legendaRelatorioCompleto, nomeArquivoRelatorioCompleto,
} from '../../lib/relatorioFechamentoCompleto'

const TIPOS = {
  pendencias: {
    rotulo: 'Pendências', desc: 'só as empresas com algo em aberto e o que falta em cada uma',
    montar: montarRelatorioFechamento, pdf: gerarRelatorioFechamentoPdf, legenda: legendaRelatorioFechamento, arquivo: nomeArquivoRelatorioFechamento,
  },
  completo: {
    rotulo: 'Completo', desc: 'todas as empresas, cada obrigação com as datas de conclusão, entrega e visualização',
    montar: montarRelatorioCompleto, pdf: gerarRelatorioCompletoPdf, legenda: legendaRelatorioCompleto, arquivo: nomeArquivoRelatorioCompleto,
  },
}

// Último destino usado para cada carteira, neste navegador: { carteira: { id, nome } }
const CHAVE_DESTINOS = 'relatorio-fechamento-destinos'
function lerDestinos() {
  try { return JSON.parse(localStorage.getItem(CHAVE_DESTINOS)) || {} } catch { return {} }
}
function lembrarDestino(carteira, destino) {
  try { localStorage.setItem(CHAVE_DESTINOS, JSON.stringify({ ...lerDestinos(), [carteira]: destino })) } catch { /* sem localStorage */ }
}

function paraBase64(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export default function RelatorioPendenciasModal({ linhas, competencia, carteiraInicial = 'todas', guiasCarregadas = true, onClose }) {
  const { show } = useToast()
  const carteiras = useMemo(() => {
    const s = new Set(linhas.map((l) => l.c.carteira || SEM_CARTEIRA))
    return ['todas', ...[...s].sort((a, b) => (a === SEM_CARTEIRA) - (b === SEM_CARTEIRA) || a.localeCompare(b, 'pt-BR'))]
  }, [linhas])
  const [carteira, setCarteira] = useState(carteiras.includes(carteiraInicial) ? carteiraInicial : 'todas')
  const [destino, setDestino] = useState(() => lerDestinos()[carteiraInicial] || null) // { id, nome }
  const [numero, setNumero] = useState('')
  const [escolhendoGrupo, setEscolhendoGrupo] = useState(false)
  const [ocupado, setOcupado] = useState(null) // 'pdf' | 'wpp'
  const [erro, setErro] = useState(null)
  const [tipo, setTipo] = useState('pendencias')
  const T = TIPOS[tipo]

  const rel = useMemo(() => T.montar(linhas, { competencia, carteira }), [T, linhas, competencia, carteira])
  const t = rel.totais

  const trocarCarteira = (c) => {
    setCarteira(c)
    const lembrado = lerDestinos()[c]
    if (lembrado) { setDestino(lembrado); setNumero('') }
  }

  const gerar = async () => {
    // emitido agora (não na hora em que o modal abriu)
    const atual = T.montar(linhas, { competencia, carteira, emitidoEm: new Date() })
    return { atual, bytes: await T.pdf(atual) }
  }

  const baixar = async () => {
    setOcupado('pdf'); setErro(null)
    try {
      const { atual, bytes } = await gerar()
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
      const a = document.createElement('a')
      a.href = url
      a.download = T.arquivo(atual)
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    } catch (e) {
      setErro(`Não foi possível gerar o PDF: ${e.message}`)
    }
    setOcupado(null)
  }

  const alvo = numero.trim() ? { id: numero.trim(), nome: numero.trim() } : destino
  const enviar = async () => {
    if (!alvo) return
    setOcupado('wpp'); setErro(null)
    try {
      const { atual, bytes } = await gerar()
      const resp = await fetch('/.netlify/functions/relatorio-fechamento-enviar', {
        method: 'POST',
        headers: await cabecalhosFunctions(),
        body: JSON.stringify({
          destino: alvo.id, pdfBase64: paraBase64(bytes),
          nomeArquivo: T.arquivo(atual), legenda: T.legenda(atual),
        }),
      })
      const r = await resp.json().catch(() => ({}))
      if (!resp.ok) throw new Error(r.error || `Falha no envio (${resp.status}).`)
      lembrarDestino(carteira, alvo)
      show(`Relatório enviado para ${alvo.nome}`)
      onClose()
    } catch (e) {
      setErro(e.message)
    }
    setOcupado(null)
  }

  const resumo = tipo === 'completo' ? [
    `${t.concluidas} concluídas`, `${t.entregues} entregues`, `${t.vistas} vistas pelo cliente`,
    t.pendentes && `${t.pendentes} pendente${t.pendentes > 1 ? 's' : ''}`,
    t.vencidas && `${t.vencidas} vencida${t.vencidas > 1 ? 's' : ''}`,
  ].filter(Boolean) : [
    t.vencidas && `${t.vencidas} vencida${t.vencidas > 1 ? 's' : ''}`,
    t.falhas && `${t.falhas} envio${t.falhas > 1 ? 's' : ''} com falha`,
    t.breve && `${t.breve} vence${t.breve > 1 ? 'm' : ''} em até 3 dias`,
    t.enviar && `${t.enviar} pronta${t.enviar > 1 ? 's' : ''} p/ enviar`,
    t.cliente && `${t.cliente} com o cliente`,
    t.prazo && `${t.prazo} no prazo`,
  ].filter(Boolean)

  return (
    <Modal onClose={onClose}>
      <p className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <FileTextIcon size={18} /> Relatório do fechamento · {competencia}
      </p>

      <div className="form-field">
        <label className="form-label">Tipo</label>
        <div style={{ display: 'flex', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: 2 }} role="group" aria-label="Tipo de relatório">
          {Object.entries(TIPOS).map(([id, x]) => (
            <button key={id} type="button" onClick={() => setTipo(id)} aria-pressed={tipo === id}
              style={{ flex: 1, border: 'none', borderRadius: 6, padding: '6px 10px', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                background: tipo === id ? 'var(--navy)' : 'transparent', color: tipo === id ? '#fff' : 'var(--text2)' }}>
              {x.rotulo}
            </button>
          ))}
        </div>
        <p style={{ fontSize: 11.5, color: 'var(--text2)', margin: '6px 0 0' }}>PDF com {T.desc}, para mandar no WhatsApp da equipe.</p>
      </div>

      <div className="form-field">
        <label className="form-label">Carteira</label>
        <select value={carteira} onChange={(e) => trocarCarteira(e.target.value)}>
          {carteiras.map((c) => <option key={c} value={c}>{c === 'todas' ? 'Todas as carteiras (separadas por carteira)' : c}</option>)}
        </select>
      </div>

      <div style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: 12.5, marginBottom: 12 }}>
        {tipo === 'completo'
          ? <>
            <b style={{ color: 'var(--text1)' }}>{rel.totalEmpresas} empresas · {t.obrigacoes} obrigações</b>
            {resumo.length > 0 && <div style={{ color: 'var(--text2)', marginTop: 4 }}>{resumo.join(' · ')}</div>}
          </>
          : t.empresas === 0
          ? <span style={{ color: 'var(--ok)', fontWeight: 600 }}>Nenhuma pendência: as {rel.totalEmpresas} empresas estão com tudo entregue.</span>
          : <>
            <b style={{ color: 'var(--text1)' }}>{t.empresas} de {rel.totalEmpresas} empresas com pendência</b>
            <span style={{ color: 'var(--text2)' }}> · {t.itens} ite{t.itens === 1 ? 'm' : 'ns'}</span>
            {resumo.length > 0 && <div style={{ color: 'var(--text2)', marginTop: 4 }}>{resumo.join(' · ')}</div>}
          </>}
        {!guiasCarregadas && <div style={{ color: 'var(--warn)', marginTop: 4, fontSize: 11.5 }}>As guias ainda estão carregando: o que foi enviado ao cliente pode sair incompleto.</div>}
      </div>

      <div className="form-field">
        <label className="form-label">Enviar para (WhatsApp)</label>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn" style={{ flex: '0 0 auto' }} onClick={() => setEscolhendoGrupo(true)}>
            <UsersIcon size={13} /> {destino && !numero.trim() ? (nomeDoGrupo(destino.id) || destino.nome) : 'Escolher grupo'}
          </button>
          <input value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="ou número com DDD" style={{ flex: 1 }} />
        </div>
      </div>

      {erro && <p style={{ fontSize: 12, color: 'var(--danger)', margin: '0 0 10px' }}>{erro}</p>}

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn" style={{ flex: 1 }} onClick={baixar} disabled={!!ocupado}>
          <DownloadIcon size={14} /> {ocupado === 'pdf' ? 'Gerando...' : 'Baixar PDF'}
        </button>
        <button className="btn btn-accent" style={{ flex: 1 }} onClick={enviar} disabled={!!ocupado || !alvo}
          title={alvo ? `Manda o PDF para ${alvo.nome}` : 'Escolha um grupo ou digite um número'}>
          <SendIcon size={14} /> {ocupado === 'wpp' ? 'Enviando...' : 'Enviar no WhatsApp'}
        </button>
      </div>
      <button className="btn btn-ghost" style={{ width: '100%', marginTop: 8 }} onClick={onClose}>Fechar</button>

      {escolhendoGrupo && (
        <EscolherGrupoModal empresa="" atual={destino?.id}
          onEscolher={(g) => { setDestino({ id: g.id, nome: g.nome }); setNumero(''); setEscolhendoGrupo(false) }}
          onClose={() => setEscolhendoGrupo(false)} />
      )}
    </Modal>
  )
}
