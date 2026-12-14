// AgendarEntrega.jsx — peças do agendamento de entrega, usadas na Central de
// Entregas e na janela de aviso do painel (AvisoPainelModal.jsx).
import { useState } from 'react'
import { CalendarClockIcon, XIcon } from 'lucide-react'
import { agoraBrasilia, fmtAgendada, horarioSugerido } from '../lib/entregasAgendadas'

// Campo de dia e hora + botão. onAgendar(quando) pode ser assíncrono.
export function CampoAgendar({ onAgendar, onVoltar, ocupado = false, rotulo = 'Agendar entrega' }) {
  const [quando, setQuando] = useState(horarioSugerido)
  return (
    <div style={{ background: 'var(--surface2)', borderRadius: 8, padding: '10px 12px' }}>
      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text2)' }}>
        Dia e hora da entrega (Brasília)
        <input type="datetime-local" className="input" value={quando} min={agoraBrasilia()} disabled={ocupado}
          onChange={(e) => setQuando(e.target.value)} style={{ display: 'block', marginTop: 4, width: '100%' }} />
      </label>
      <div style={{ fontSize: 11, color: 'var(--text3)', margin: '6px 0 10px' }}>Sai em até 5 minutos depois da hora marcada.</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn btn-ghost btn-sm" onClick={onVoltar} disabled={ocupado}>Voltar</button>
        <button className="btn btn-accent btn-sm" onClick={() => onAgendar(quando)} disabled={ocupado || !quando}>
          <CalendarClockIcon size={13} /> {ocupado ? 'Agendando…' : rotulo}
        </button>
      </div>
    </div>
  )
}

// Selo "agendada para…" (ou a falha), com o X para cancelar
export function SeloAgendada({ agendada, prefixo = 'Agendada', onCancelar }) {
  if (!agendada) return null
  const erro = agendada.situacao === 'erro'
  const enviando = agendada.situacao === 'processando'
  return (
    <span title={agendada.mensagem || ''} style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, borderRadius: 99, padding: '2px 8px',
      color: erro ? 'var(--danger)' : 'var(--info)', background: erro ? 'var(--danger-dim)' : 'var(--info-dim)',
    }}>
      <CalendarClockIcon size={11} />
      {enviando ? `${prefixo}: enviando…` : erro ? `${prefixo}: falhou. ${agendada.mensagem || ''}` : `${prefixo} para ${fmtAgendada(agendada.executar_em)}`}
      {!enviando && (
        <button type="button" onClick={onCancelar} title={erro ? 'Dispensar' : 'Cancelar o agendamento'} aria-label={erro ? 'Dispensar' : 'Cancelar o agendamento'}
          style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'inline-flex' }}><XIcon size={12} /></button>
      )}
    </span>
  )
}

// Janela da Central. guias: quantas irão em PDF; empresas: quantas podem receber o painel.
// onAgendar(tipo, quando)
export function AgendarEntregaModal({ titulo, guias, empresas = 0, ocupado, erro, onAgendar, onClose }) {
  const [tipo, setTipo] = useState('guia')
  const opcoes = [
    ['guia', `Guia${guias > 1 ? 's' : ''} em PDF (${guias})`],
    ...(empresas ? [['painel', `Link do painel (${empresas} empresa${empresas > 1 ? 's' : ''})`]] : []),
  ]
  return (
    <div className="modal-backdrop" style={{ zIndex: 3000 }} onClick={() => !ocupado && onClose()}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
        <p className="modal-title" style={{ margin: '0 0 2px' }}>Agendar entrega</p>
        <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 12 }}>{titulo}</div>
        {opcoes.length > 1 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 12 }}>
            {opcoes.map(([id, label]) => (
              <label key={id} style={{ fontSize: 13, color: 'var(--text1)', display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="radio" name="tipo-entrega" checked={tipo === id} onChange={() => setTipo(id)} disabled={ocupado} /> {label}
              </label>
            ))}
          </div>
        )}
        {erro && <div style={{ fontSize: 12.5, color: 'var(--danger)', marginBottom: 10 }}>{erro}</div>}
        <CampoAgendar ocupado={ocupado} onVoltar={onClose} onAgendar={(quando) => onAgendar(tipo, quando)} />
      </div>
    </div>
  )
}
