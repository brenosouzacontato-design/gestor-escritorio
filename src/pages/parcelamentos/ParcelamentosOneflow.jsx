// ParcelamentosOneflow.jsx
// Na tela Parcelamentos (geral ou na aba da empresa): pega os parcelamentos
// ATIVOS cadastrados no gestor e manda o Claude do PC cadastrar cada um no
// OneFlow. Cada um vira uma tarefa na fila (Mais → Tarefas do Claude); o Claude
// confere se já existe, preenche e para antes de salvar, esperando aprovação.
// Regras e texto da instrução: src/lib/parcelamentosOneflow.js.
import { useEffect, useMemo, useState } from 'react'
import { BotIcon, Loader2Icon, ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { useToast } from '../../components/shared'
import { listarTarefasParcelamentos, mandarCadastrarParcelamentos, rotuloStatus } from '../../lib/tarefasRobo'
import { pedidoDoParcelamento, tarefasPorParcelamento, faltamNoOneflow } from '../../lib/parcelamentosOneflow'

const COR = { ok: 'var(--ok)', aguardando_aprovacao: 'var(--warn)' }

export default function ParcelamentosOneflow({ parcelamentos, clienteFixo = null }) {
  const { show } = useToast()
  const [tarefas, setTarefas] = useState(null)
  const [erro, setErro] = useState(null)
  const [enviando, setEnviando] = useState(false)
  const [aberto, setAberto] = useState(false)

  const carregar = () => listarTarefasParcelamentos(clienteFixo || undefined)
    .then((t) => { setTarefas(t); setErro(null) })
    .catch((e) => setErro(e.message))
  useEffect(() => { carregar() }, [clienteFixo])

  const porChave = useMemo(() => tarefasPorParcelamento(tarefas || []), [tarefas])
  const ativos = useMemo(() => parcelamentos.filter((p) => p.cliente_id && p.status === 'ativo'), [parcelamentos])
  const faltam = useMemo(() => faltamNoOneflow(ativos, porChave), [ativos, porChave])
  const conta = (st) => ativos.filter((p) => porChave[p.id]?.status === st).length
  const cadastrados = conta('ok')
  const aprovar = conta('aguardando_aprovacao')
  const andamento = ativos.filter((p) => porChave[p.id] && !['ok', 'aguardando_aprovacao'].includes(porChave[p.id].status)).length

  const mandar = async (lista) => {
    if (!lista.length) return
    const nomes = lista.slice(0, 8).map((p) => `• ${p.clientes?.nome || 'empresa'} — ${p.origem || p.tipo || 'parcelamento'} ${p.conta || p.numero_processo || ''}`.trim()).join('\n')
    if (!window.confirm(`Mandar o Claude (PC do escritório) cadastrar ${lista.length} parcelamento(s) ativo(s) no OneFlow?\n\n${nomes}${lista.length > 8 ? `\n… e mais ${lista.length - 8}` : ''}\n\nEle confere se já existe e para antes de salvar: cada um fica esperando sua aprovação em Tarefas do Claude.`)) return
    setEnviando(true)
    try {
      const r = await mandarCadastrarParcelamentos(lista.map((p) => ({ clienteId: p.cliente_id, ...pedidoDoParcelamento(p) })))
      show?.(r.falhas.length
        ? `${r.criadas} mandado(s) para o Claude; ${r.falhas.length} com erro — ${r.falhas[0]}`
        : `${r.criadas} parcelamento(s) na fila do Claude. A aprovação de cada um aparece em Tarefas do Claude.`)
    } catch (e) { show?.('Erro: ' + e.message) }
    await carregar()
    setEnviando(false)
  }

  if (!ativos.length) return null

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 14, marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text1)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <BotIcon size={15} /> Parcelamentos no OneFlow
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 2 }}>
            {tarefas == null && !erro ? 'Conferindo o que já foi mandado…'
              : erro ? `Não deu para ver a fila do Claude: ${erro}`
              : `${ativos.length} ativo(s): ${cadastrados} cadastrado(s)`
                + (aprovar ? ` · ${aprovar} esperando sua aprovação` : '')
                + (andamento ? ` · ${andamento} com o Claude` : '')
                + ` · ${faltam.length} falta(m) mandar`}
          </div>
        </div>
        <button className="btn btn-accent btn-sm" onClick={() => mandar(faltam)} disabled={enviando || tarefas == null || !faltam.length}
          title="Cria uma tarefa do Claude para cada parcelamento ativo que ainda não foi mandado. Ele para antes de salvar no OneFlow.">
          {enviando ? <><Loader2Icon size={13} style={{ animation: 'spin 0.8s linear infinite' }} /> Mandando…</>
            : <><BotIcon size={13} /> Cadastrar ativos no OneFlow ({faltam.length})</>}
        </button>
      </div>

      {tarefas != null && (
        <>
          <button type="button" onClick={() => setAberto((v) => !v)}
            style={{ marginTop: 8, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 11.5, color: 'var(--text3)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            {aberto ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />} Ver um por um
          </button>
          {aberto && (
            <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {ativos.map((p) => {
                const t = porChave[p.id]
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, padding: '4px 0', borderTop: '1px solid var(--border)' }}>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={t?.robo_mensagem || ''}>
                      {!clienteFixo && <b>{p.clientes?.nome} · </b>}{p.origem || p.tipo || 'Parcelamento'} {p.conta || p.numero_processo || ''}
                    </span>
                    {t ? (
                      <span style={{ fontSize: 11.5, fontWeight: 600, color: COR[t.status] || 'var(--text2)' }} title={t.robo_mensagem || ''}>
                        {t.status === 'ok' ? 'Cadastrado' : rotuloStatus(t)}
                      </span>
                    ) : (
                      <button className="btn btn-sm" onClick={() => mandar([p])} disabled={enviando}>Mandar</button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
