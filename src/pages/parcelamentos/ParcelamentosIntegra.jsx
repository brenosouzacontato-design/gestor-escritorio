// ParcelamentosIntegra.jsx
// Na aba Parcelamentos da empresa: busca no Integra Contador (SERPRO) os
// parcelamentos do Simples/MEI que a empresa tem (PARCSN, PARCMEI, Pert,
// Relp…) e as parcelas disponíveis para emissão. "Emitir guia" gera o DAS da
// parcela com o valor atualizado para hoje (é o recálculo da parcela vencida)
// e manda o PDF para os Documentos da empresa.
// PGFN não está no Integra: continua pelo robô do SISPAR (botões da tela).
// Cada sistema consultado é uma requisição cobrada pelo SERPRO — por isso só
// no clique.
import { useState } from 'react'
import { CloudDownloadIcon, FileDownIcon, CheckCircleIcon, Loader2Icon, CalculatorIcon, BotIcon } from 'lucide-react'
import { useToast } from '../../components/shared'
import { chamarIntegra } from '../integra/integraApi'
import { listarTarefasParcelamentos, mandarCadastrarParcelamentos, rotuloStatus } from '../../lib/tarefasRobo'
import { pedidoDoIntegra, tarefasPorParcelamento, chaveIntegra } from '../../lib/parcelamentosOneflow'

const fmtMoeda = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const td = { padding: '6px 8px', borderTop: '1px solid var(--border)', fontSize: 12, verticalAlign: 'middle' }

export default function ParcelamentosIntegra({ clienteId, onGuiaSalva }) {
  const { show } = useToast()
  const [resultado, setResultado] = useState(null) // [{ sistema, nome, parcelas, erro }]
  const [progresso, setProgresso] = useState(null) // 'n/total'
  const [emitindo, setEmitindo] = useState(null) // `${sistema}|${parcela}`
  const [emitidas, setEmitidas] = useState({}) // chave → { url, documentoId, erroDoc }
  const [noOneflow, setNoOneflow] = useState({}) // chave do parcelamento → tarefa do Claude
  const [mandando, setMandando] = useState(null)

  const carregarOneflow = () => listarTarefasParcelamentos(clienteId)
    .then((t) => setNoOneflow(tarefasPorParcelamento(t))).catch(() => {})

  // o Claude do PC cadastra no OneFlow e para antes de salvar (aprovação em Tarefas do Claude)
  const mandarOneflow = async (r) => {
    if (!window.confirm(`Mandar o Claude (PC do escritório) cadastrar o ${r.sistema} desta empresa no OneFlow?\n\nEle confere se já existe e para antes de salvar, esperando sua aprovação em Tarefas do Claude.`)) return
    setMandando(r.sistema)
    try {
      const x = await mandarCadastrarParcelamentos([{ clienteId, ...pedidoDoIntegra(clienteId, r) }])
      show?.(x.falhas.length ? `Erro: ${x.falhas[0]}` : 'Na fila do Claude. A aprovação aparece em Tarefas do Claude.')
    } catch (e) { show?.('Erro: ' + e.message) }
    await carregarOneflow()
    setMandando(null)
  }

  const buscar = async () => {
    if (!window.confirm('Consultar no Integra Contador (SERPRO) os parcelamentos do Simples/MEI desta empresa?\n\nCada tipo de parcelamento consultado é uma requisição cobrada pelo SERPRO.')) return
    setResultado(null)
    setEmitidas({})
    try {
      const { parcelamentos: sistemas } = await chamarIntegra('parcelamentos')
      const lista = []
      for (let i = 0; i < sistemas.length; i++) {
        const x = sistemas[i]
        setProgresso(`${i + 1}/${sistemas.length}`)
        try {
          const r = await chamarIntegra('parcelas', { cliente_id: clienteId, sistema: x.sistema })
          lista.push({ ...x, parcelas: r.parcelas || [] })
        } catch (e) {
          lista.push({ ...x, parcelas: [], erro: e.message })
        }
      }
      setResultado(lista)
      carregarOneflow()
    } catch (e) {
      show?.('Erro no Integra Contador: ' + e.message)
    }
    setProgresso(null)
  }

  const emitir = async (sistema, p) => {
    const chave = `${sistema}|${p.parcela}`
    setEmitindo(chave)
    try {
      const r = await chamarIntegra('parcela', { cliente_id: clienteId, sistema, parcela: p.parcela, valor: p.valor })
      const emitida = { url: r.url }
      // a guia vai para os Documentos da empresa (fica no gestor e pode ir para o painel)
      // e cadastra o parcelamento no gestor, cria a tarefa e liga a guia à obrigação do fechamento
      let lig = null
      try { lig = await chamarIntegra('enviar_documentos', { id: r.guia.id }); emitida.documentoId = lig.documento_id }
      catch (e) { emitida.erroDoc = e.message }
      setEmitidas((x) => ({ ...x, [chave]: emitida }))
      window.open(r.url, '_blank', 'noopener')
      if (!emitida.documentoId) show?.(`Guia emitida (não foi para Documentos: ${emitida.erroDoc}).`)
      else {
        const partes = ['Guia emitida e salva nos Documentos da empresa']
        if (lig.obrigacao_id) partes.push('anexada à obrigação de parcelamento')
        if (lig.tarefa_criada) partes.push('parcelamento cadastrado com tarefa de acompanhamento')
        show?.(partes.join('; ') + '.' + (lig.avisos?.length ? ` Atenção: ${lig.avisos.join('; ')}.` : ''))
        onGuiaSalva?.()
      }
    } catch (e) {
      show?.('Erro ao emitir: ' + e.message)
    }
    setEmitindo(null)
  }

  const comParcelas = (resultado || []).filter((r) => r.parcelas.length)
  const semParcelamento = (resultado || []).filter((r) => !r.parcelas.length)

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 14, marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text1)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <CalculatorIcon size={15} /> Parcelamentos no Integra Contador (Simples/MEI)
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 2 }}>
            Busca os parcelamentos da empresa na Receita e emite a guia da parcela com o valor atualizado (recalculado para hoje).
          </div>
        </div>
        <button className="btn btn-accent btn-sm" onClick={buscar} disabled={!!progresso || !clienteId}>
          {progresso
            ? <><Loader2Icon size={13} style={{ animation: 'spin 0.8s linear infinite' }} /> Consultando {progresso}…</>
            : <><CloudDownloadIcon size={13} /> {resultado ? 'Buscar de novo' : 'Buscar parcelamentos no Integra'}</>}
        </button>
      </div>

      {resultado && comParcelas.length === 0 && (
        <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 12 }}>Nenhum parcelamento do Simples/MEI com parcela para emitir.</div>
      )}

      {comParcelas.map((r) => (
        <div key={r.sistema} style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text1)' }}>
            {r.sistema} <span style={{ fontWeight: 400, color: 'var(--text3)' }}>· {r.nome} · {r.parcelas.length} parcela{r.parcelas.length !== 1 ? 's' : ''} para emitir</span>
            {(() => {
              const t = noOneflow[chaveIntegra(clienteId, r.sistema)]
              return t ? (
                <span style={{ float: 'right', fontSize: 11.5, fontWeight: 600, color: t.status === 'ok' ? 'var(--ok)' : 'var(--text2)' }} title={t.robo_mensagem || ''}>
                  OneFlow: {t.status === 'ok' ? 'cadastrado' : rotuloStatus(t)}
                </span>
              ) : (
                <button className="btn btn-sm" style={{ float: 'right' }} onClick={() => mandarOneflow(r)} disabled={!!mandando}
                  title="O Claude do PC cadastra este parcelamento no OneFlow e para antes de salvar">
                  <BotIcon size={12} /> {mandando === r.sistema ? 'Mandando…' : 'Cadastrar no OneFlow'}
                </button>
              )
            })()}
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
            <thead>
              <tr>
                <th style={{ ...td, borderTop: 'none', textAlign: 'left', color: 'var(--text3)', fontWeight: 600 }}>Parcela</th>
                <th style={{ ...td, borderTop: 'none', textAlign: 'right', color: 'var(--text3)', fontWeight: 600 }}>Valor</th>
                <th style={{ ...td, borderTop: 'none' }} />
              </tr>
            </thead>
            <tbody>
              {r.parcelas.map((p) => {
                const chave = `${r.sistema}|${p.parcela}`
                const e = emitidas[chave]
                return (
                  <tr key={p.parcela}>
                    <td style={td}>{p.parcela}</td>
                    <td style={{ ...td, textAlign: 'right' }}>{fmtMoeda(p.valor)}</td>
                    <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {e ? (
                        <>
                          {e.documentoId && <span style={{ fontSize: 11, color: 'var(--ok)', marginRight: 6, display: 'inline-flex', alignItems: 'center', gap: 3 }}><CheckCircleIcon size={12} /> em Documentos</span>}
                          <a className="btn btn-sm" href={e.url} target="_blank" rel="noopener noreferrer"><FileDownIcon size={12} /> PDF</a>
                        </>
                      ) : (
                        <button className="btn btn-sm" onClick={() => emitir(r.sistema, p)} disabled={!!emitindo}
                          title="Emite o DAS desta parcela com o valor atualizado para hoje e salva nos Documentos da empresa">
                          {emitindo === chave ? 'Emitindo…' : 'Emitir guia atualizada'}
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}

      {resultado && semParcelamento.length > 0 && (
        <details style={{ marginTop: 10, fontSize: 11.5, color: 'var(--text3)' }}>
          <summary style={{ cursor: 'pointer' }}>Sem parcela para emitir: {semParcelamento.map((r) => r.sistema).join(', ')}</summary>
          {semParcelamento.map((r) => (
            <div key={r.sistema} style={{ marginTop: 3 }}>{r.sistema} — {r.erro || 'nenhuma parcela disponível'}</div>
          ))}
        </details>
      )}

      <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 10 }}>
        PGFN não está no Integra: use "Buscar guia" / "Todas em aberto" nos parcelamentos abaixo (robô do SISPAR), que emite as vencidas com valor atualizado.
      </div>
    </div>
  )
}
