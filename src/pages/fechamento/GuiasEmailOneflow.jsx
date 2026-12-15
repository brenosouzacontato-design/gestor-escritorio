// Botão "Guias do e-mail" do Fechamento: chama a function folha-email-buscar,
// que lê o Gmail do escritório, importa as guias/recibos que o OneFlow mandou
// (Folha, 13º, DCTF Web, FGTS, Simples...) e dá baixa nas obrigações. Mostra o
// resumo por empresa: baixado, só anexado, já importado e o que precisa de
// atenção. No painel do cliente só a guia entra sozinha; cada documento que
// não é guia (declaração, recibo, folha...) tem aqui a opção de ir para lá.
import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { MailIcon, Loader2Icon } from 'lucide-react'
import { definirExibicaoPainel } from '../documentos/documentosApi'
import { useStore } from '../../store'
import { cabecalhosFunctions } from '../../lib/supabase'
import { ModalBase } from '../andamento/modaisObrigacao'

const GRUPOS = [
  ['baixado',           'Baixa dada',            'var(--green, #16a765)'],
  ['anexado_sem_baixa', 'Só anexado',            'var(--text2)'],
  ['ja_importado',      'Já estava importado',   'var(--text3)'],
  ['atencao_grupo',     'Precisa de atenção',    'var(--red, #d93025)'],
]
const ATENCAO = new Set(['sem_cliente', 'sem_obrigacao', 'erro', 'atencao'])

const curto = (nome) => String(nome || '')
  .replace(/_\d{2}-\d{4}.*$/, '').replace(/_-_/g, ' ').replace(/_/g, ' ').trim()

async function chamar(pular) {
  const resp = await fetch('/.netlify/functions/folha-email-buscar', {
    method: 'POST',
    headers: await cabecalhosFunctions(),
    body: JSON.stringify({ pular }),
  })
  const corpo = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(corpo.error || `Falha ao buscar os e-mails (${resp.status}).`)
  return corpo
}

// onConcluido: chamado depois da busca (a aba da empresa recarrega as guias dela).
// onRodando(texto | null): avisa quem mostra o botão dentro de um menu que a busca
// está andando. O resumo abre num portal, então aparece mesmo com o menu fechado.
export default function GuiasEmailOneflow({ onConcluido, onRodando } = {}) {
  const [rodando, setRodando] = useState(false)
  const [progresso, setProgresso] = useState('')
  const [resultado, setResultado] = useState(null) // { itens, erro }
  const [exibicao, setExibicao] = useState({}) // documentoId → 'visivel' | 'oculto' trocado aqui
  const [salvando, setSalvando] = useState(null)
  const [erroPainel, setErroPainel] = useState(null)
  useEffect(() => { onRodando?.(rodando ? `Guias do e-mail… ${progresso}`.trim() : null) }, [rodando, progresso])

  const alternarPainel = async (r) => {
    const atual = exibicao[r.documentoId] || r.exibicao
    const novo = atual === 'oculto' ? 'visivel' : 'oculto'
    setSalvando(r.documentoId)
    setErroPainel(null)
    try {
      await definirExibicaoPainel(r.documentoId, novo)
      setExibicao((m) => ({ ...m, [r.documentoId]: novo }))
    } catch (e) {
      setErroPainel(e.message)
    } finally {
      setSalvando(null)
    }
  }

  const buscar = async () => {
    if (rodando) return
    setRodando(true)
    setProgresso('')
    const itens = []
    let erro = null
    try {
      // a function trabalha ~7 s por chamada; repete enquanto sobrar e-mail
      for (let volta = 0; volta < 15; volta++) {
        const r = await chamar(itens.map((i) => i.threadId))
        itens.push(...(r.itens || []))
        const lidos = itens.filter((i) => i.threadId !== 'religados').length
        setProgresso(`${lidos} e-mail${lidos !== 1 ? 's' : ''}`)
        if (!r.restantes) break
      }
    } catch (e) {
      erro = e.message
    }
    if (itens.length) {
      const s = useStore.getState()
      await Promise.all([s.fetchObrigacoes?.(), s.fetchFechamentos?.()]).catch(() => {})
    }
    setExibicao({})
    setErroPainel(null)
    setResultado({ itens, erro })
    setRodando(false)
    if (itens.length) onConcluido?.()
  }

  // e-mails lidos (sem o item da passada que religa PDFs à obrigação)
  const emails = (resultado?.itens || []).filter((i) => i.threadId !== 'religados')
  // achata por arquivo e agrupa por status → empresa
  const linhas = (resultado?.itens || []).flatMap((i) => i.resultados.map((r) => ({ ...r, assunto: i.assunto })))
    .filter((r) => r.status !== 'ignorado')
  const grupo = (st) => linhas.filter((r) => (st === 'atencao_grupo' ? ATENCAO.has(r.status) : r.status === st))
  const porEmpresa = (lista) => {
    const m = new Map()
    for (const r of lista) {
      const k = r.cliente || '(empresa não identificada)'
      if (!m.has(k)) m.set(k, [])
      m.get(k).push(r)
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }

  return (
    <>
      <button onClick={buscar} disabled={rodando}
        title="Lê o Gmail do escritório, importa as guias e recibos que o OneFlow mandou (Folha, 13º, DCTF Web, FGTS) e dá baixa nas obrigações"
        style={{ display:'flex', alignItems:'center', gap:5, background:'var(--surface2)', border:'1px solid var(--border)', borderRadius:8, padding:'5px 10px', fontSize:11, color:'var(--text2)', cursor:rodando?'default':'pointer', fontWeight:500, opacity:rodando?.6:1 }}>
        {rodando ? <Loader2Icon size={12} style={{ animation:'spin 0.8s linear infinite' }} /> : <MailIcon size={12} />}
        {rodando ? `Buscando… ${progresso}` : 'Guias do e-mail (OneFlow)'}
      </button>

      {resultado && createPortal(
        <ModalBase titulo="Guias do e-mail (OneFlow)" onClose={() => setResultado(null)}>
          {resultado.erro && (
            <div style={{ fontSize:12, color:'var(--red, #d93025)', marginBottom:10 }}>{resultado.erro}</div>
          )}
          {!resultado.erro && !linhas.length && (
            <div style={{ fontSize:12, color:'var(--text2)' }}>Nenhum e-mail novo do OneFlow.</div>
          )}
          {erroPainel && (
            <div style={{ fontSize:12, color:'var(--red, #d93025)', marginBottom:10 }}>{erroPainel}</div>
          )}
          {emails.length > 0 && (
            <div style={{ fontSize:11, color:'var(--text3)', marginBottom:10 }}>
              {emails.length} e-mail{emails.length !== 1 ? 's' : ''} lido{emails.length !== 1 ? 's' : ''} ·{' '}
              {emails.filter((i) => i.marcado).length} marcado{emails.filter((i) => i.marcado).length !== 1 ? 's' : ''} como importado no Gmail
            </div>
          )}
          {GRUPOS.map(([st, rotulo, cor]) => {
            const lista = grupo(st)
            if (!lista.length) return null
            return (
              <div key={st} style={{ marginBottom:12 }}>
                <div style={{ fontSize:12, fontWeight:600, color:cor, marginBottom:4 }}>{rotulo} ({lista.length})</div>
                {porEmpresa(lista).map(([empresa, rs]) => (
                  <div key={empresa} style={{ fontSize:11, color:'var(--text2)', marginBottom:4 }}>
                    <b style={{ color:'var(--text1)' }}>{empresa}</b>
                    {rs.map((r, k) => (
                      <div key={k} style={{ paddingLeft:8 }}>
                        · {r.obrigacao ? `${r.obrigacao} — ` : ''}{curto(r.arquivo)}
                        {r.motivo && ATENCAO.has(r.status) ? <span style={{ color:'var(--text3)' }}> ({r.motivo})</span> : null}
                        {r.painel === 'carregando' && <span style={{ color:'var(--accent)' }}> · 📊 indo para o painel (faturamento, RBT12, DAS)</span>}
                        {r.painel === 'falhou' && <span style={{ color:'var(--red, #d93025)' }}> · não foi para o painel — suba em Declaração do Simples</span>}
                        {r.documentoId && r.exibicao && r.exibicao !== 'guia' && (
                          <label style={{ marginLeft:6, color:'var(--text3)', cursor:'pointer', whiteSpace:'nowrap' }}
                            title="Guias vão sozinhas para o painel do cliente; os outros documentos, só se marcar aqui">
                            <input type="checkbox" disabled={salvando === r.documentoId}
                              checked={(exibicao[r.documentoId] || r.exibicao) === 'visivel'}
                              onChange={() => alternarPainel(r)}
                              style={{ verticalAlign:-2, marginRight:3 }} />
                            no painel
                          </label>
                        )}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )
          })}
        </ModalBase>,
        document.body,
      )}
    </>
  )
}
