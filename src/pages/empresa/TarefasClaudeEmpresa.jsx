// Aba da empresa → o que o Claude fez para ela (tela Tarefas do Claude /
// Fechamentos ERP), com os arquivos prontos para mandar ao cliente: WhatsApp
// (a mesma entrega da Central de Entregas, entregas-enviar.js), marcar como
// entregue por fora ou pôr no painel do cliente.
// Os arquivos são linhas de `documentos` em tarefas-robo/<id da tarefa>/...
// (criadas por netlify/functions/tarefas-claude-worker.js ao concluir).
// soPendentes: versão curta para o "Para fechar" (só arquivos ainda não enviados).
import { useEffect, useState } from 'react'
import { BotIcon, FileTextIcon, SendIcon, CheckIcon, MonitorIcon } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useToast } from '../../components/shared'
import { listarTarefasClaude } from '../../lib/tarefasRobo'
import { abrirLinkAssinado } from '../documentos/documentosApi'
import { enviarGuia, marcarEntregaManual, situacaoGuia } from '../entregas/entregasApi'
import { definirDocumentoPainel } from '../painel/painelApi'

const suave = { fontSize: 12, color: 'var(--text3)' }
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
const tarefaDoDoc = (d) => String(d.storage_path || '').split('/')[1] || null
const enviado = (d) => !!d.entregue_em || !!d.painel_visivel

const SITUACAO = {
  a_entregar: ['Falta enviar', 'badge-warn'],
  falhou: ['Envio falhou', 'badge-err'],
  entregue: ['Enviado', 'badge-ok'],
  vista: ['Cliente viu', 'badge-ok'],
  aberta: ['Cliente abriu', 'badge-ok'],
}

const STATUS_TAREFA = {
  na_fila: 'Na fila', processando: 'Claude trabalhando…', aguardando_pessoa: 'Esperando login no OneFlow',
  aguardando_aprovacao: 'Esperando sua aprovação', erro: 'Erro', cancelada: 'Cancelada',
}

async function carregar(clienteId) {
  const [tarefas, docs] = await Promise.all([
    listarTarefasClaude('todas', clienteId).catch(() => []),
    supabase.from('documentos').select('*').eq('cliente_id', clienteId).like('storage_path', 'tarefas-robo/%')
      .order('created_at', { ascending: false }).limit(100),
  ])
  if (docs.error) throw docs.error
  return { tarefas: tarefas.filter((t) => t.status !== 'cancelada'), docs: docs.data || [] }
}

function LinhaDoc({ d, onMudou }) {
  const { show } = useToast()
  const [ocupado, setOcupado] = useState(null)
  const [rotulo, classe] = d.painel_visivel && !d.entregue_em ? ['No painel', 'badge-ok'] : SITUACAO[situacaoGuia(d)] || SITUACAO.a_entregar

  async function rodar(qual, fn, msg) {
    setOcupado(qual)
    try { await fn(); show(msg); onMudou() } catch (e) { show(e.message) } finally { setOcupado(null) }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '4px 0' }}>
      <button type="button" className="btn btn-sm btn-ghost" style={{ flex: '1 1 160px', justifyContent: 'flex-start', minWidth: 0 }}
        onClick={() => abrirLinkAssinado(d.storage_path).catch((e) => show(e.message))} title="Abrir o arquivo">
        <FileTextIcon size={13} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.nome_arquivo}</span>
      </button>
      <span className={`badge ${classe}`} title={d.entrega_erro || (d.entrega_destino ? `Para ${d.entrega_destino}` : '')}>{rotulo}</span>
      <button type="button" className="btn btn-sm" disabled={!!ocupado} title="Manda o arquivo pelo WhatsApp de entrega da empresa"
        onClick={() => rodar('wpp', async () => { const r = await enviarGuia(d.id); return r }, 'Enviado pelo WhatsApp')}>
        <SendIcon size={13} /> {ocupado === 'wpp' ? 'Enviando…' : d.entregue_em ? 'Reenviar' : 'WhatsApp'}
      </button>
      {!d.entregue_em && (
        <button type="button" className="btn btn-sm btn-ghost" disabled={!!ocupado} title="Já mandei por fora (e-mail, em mãos…)"
          onClick={() => rodar('manual', () => marcarEntregaManual(d.id, true), 'Marcado como enviado')}>
          <CheckIcon size={13} /> Enviei
        </button>
      )}
      <button type="button" className="btn btn-sm btn-ghost" disabled={!!ocupado}
        title={d.painel_visivel ? 'Tirar do painel do cliente' : 'Deixar no painel do cliente para ele baixar'}
        onClick={() => rodar('painel', () => definirDocumentoPainel(d.id, d.painel_visivel
          ? { painel_visivel: false }
          : { painel_visivel: true, painel_titulo: d.tipo_documento_sugerido || d.nome_arquivo }), d.painel_visivel ? 'Saiu do painel' : 'No painel do cliente')}>
        <MonitorIcon size={13} /> {d.painel_visivel ? 'Tirar do painel' : 'Painel'}
      </button>
    </div>
  )
}

export default function TarefasClaudeEmpresa({ clienteId, soPendentes = false, onVerTudo }) {
  const [dados, setDados] = useState(null)
  const [erro, setErro] = useState(null)
  const [abertas, setAbertas] = useState({})

  const recarregar = () => carregar(clienteId).then(setDados).catch((e) => setErro(e.message))
  useEffect(() => { setDados(null); recarregar() }, [clienteId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (erro) return <p style={suave}>Não deu para carregar as tarefas do Claude: {erro}</p>
  if (!dados) return <p style={suave}>Carregando…</p>

  const docsPorTarefa = {}
  for (const d of dados.docs) (docsPorTarefa[tarefaDoDoc(d)] ||= []).push(d)

  if (soPendentes) {
    const pendentes = dados.docs.filter((d) => !enviado(d))
    const esperando = dados.tarefas.filter((t) => t.status === 'aguardando_aprovacao')
    if (!pendentes.length && !esperando.length) return null
    return (
      <div className="empresa-aba-bloco">
        <h4 style={{ justifyContent: 'space-between' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><BotIcon size={14} /> Do Claude, falta enviar ao cliente ({pendentes.length})</span>
          {onVerTudo && <button type="button" className="btn btn-sm btn-ghost" onClick={onVerTudo}>Ver tudo</button>}
        </h4>
        {esperando.map((t) => <p key={t.id} style={{ ...suave, color: 'var(--danger)', margin: '0 0 4px' }}>⏸ {t.titulo || 'Tarefa'}: esperando sua aprovação em Tarefas do Claude</p>)}
        {pendentes.slice(0, 6).map((d) => <LinhaDoc key={d.id} d={d} onMudou={recarregar} />)}
        {pendentes.length > 6 && <p style={suave}>+ {pendentes.length - 6} mais</p>}
      </div>
    )
  }

  // tarefas com arquivos ou resposta; arquivos de tarefas antigas (fora da lista) entram soltos
  const ids = new Set(dados.tarefas.map((t) => t.id))
  const soltos = dados.docs.filter((d) => !ids.has(tarefaDoDoc(d)))

  return (
    <div className="empresa-aba-bloco">
      <h4><BotIcon size={14} /> Feito pelo Claude</h4>
      {!dados.tarefas.length && !soltos.length && <p style={suave}>Nenhuma tarefa do Claude para esta empresa ainda (menu Mais → Tarefas do Claude).</p>}
      {dados.tarefas.slice(0, 30).map((t) => {
        const docs = docsPorTarefa[t.id] || []
        const aberta = abertas[t.id]
        return (
          <div key={t.id} style={{ borderTop: '1px solid var(--border)', padding: '8px 0' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', cursor: 'pointer' }} onClick={() => setAbertas((a) => ({ ...a, [t.id]: !aberta }))}>
              <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{t.titulo || 'Relatório da folha'}</span>
              <span style={suave}>{t.competencia ? `${t.competencia} · ` : ''}{dataHora(t.robo_em || t.criado_em)}</span>
              {t.status !== 'ok' && <span className={`badge ${t.status === 'erro' ? 'badge-err' : 'badge-warn'}`}>{STATUS_TAREFA[t.status] || t.status}</span>}
            </div>
            {t.resumo && (
              <div style={{ ...suave, whiteSpace: 'pre-wrap', margin: '4px 0', cursor: 'pointer' }} onClick={() => setAbertas((a) => ({ ...a, [t.id]: !aberta }))}>
                {aberta || t.resumo.length <= 180 ? t.resumo : `${t.resumo.slice(0, 180)}… (ver mais)`}
              </div>
            )}
            {docs.map((d) => <LinhaDoc key={d.id} d={d} onMudou={recarregar} />)}
            {t.status === 'ok' && !docs.length && <p style={{ ...suave, margin: 0 }}>Sem arquivo: a resposta está no resumo.</p>}
          </div>
        )
      })}
      {soltos.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border)', padding: '8px 0' }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>Outros arquivos do Claude</div>
          {soltos.map((d) => <LinhaDoc key={d.id} d={d} onMudou={recarregar} />)}
        </div>
      )}
    </div>
  )
}
