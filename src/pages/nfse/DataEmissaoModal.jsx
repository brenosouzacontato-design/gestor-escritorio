import { useState } from 'react'
import { Modal } from '../../components/shared'

// Pergunta a data das notas antes de gerar o lote (mensagens, planilha e extrato bancário).
// onConfirmar recebe 'AAAA-MM-DD' (data única) ou 'individual' (cada nota com a sua data).
// Nada vem marcado: a pessoa sempre escolhe.

const hoje = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)
const suave = { color: 'var(--text3)', fontSize: 12 }
const opcao = { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 8, marginTop: 8, cursor: 'pointer' }

export default function DataEmissaoModal({ quantidade = null, rotuloData = 'data do atendimento', onConfirmar, onCancelar }) {
  const [modo, setModo] = useState('')
  const [data, setData] = useState(hoje())
  const futura = modo === 'unica' && data > hoje()
  const pode = modo === 'individual' || (modo === 'unica' && data && !futura)
  return (
    <Modal onClose={onCancelar}>
      <div className="modal-title">Qual a data de emissão das notas?</div>
      {quantidade !== null && <p style={{ ...suave, margin: 0 }}>{quantidade} nota{quantidade === 1 ? '' : 's'} neste lote.</p>}
      <label style={opcao}>
        <input type="radio" name="data-emissao" style={{ width: 'auto', marginTop: 3 }} checked={modo === 'unica'} onChange={() => setModo('unica')} />
        <span style={{ flex: 1 }}>
          <b>Data única</b>
          <span style={{ ...suave, display: 'block' }}>Todas as notas saem com a mesma data.</span>
          {modo === 'unica' && (
            <input type="date" aria-label="Data única das notas" value={data} max={hoje()} onChange={(e) => setData(e.target.value)} style={{ width: 160, marginTop: 6 }} />
          )}
          {futura && <span style={{ display: 'block', color: 'var(--danger)', fontSize: 12 }}>A data não pode ser futura.</span>}
        </span>
      </label>
      <label style={opcao}>
        <input type="radio" name="data-emissao" style={{ width: 'auto', marginTop: 3 }} checked={modo === 'individual'} onChange={() => setModo('individual')} />
        <span>
          <b>Cada nota com a sua data</b>
          <span style={{ ...suave, display: 'block' }}>Usa a {rotuloData} de cada linha.</span>
        </span>
      </label>
      <p style={{ ...suave, margin: '10px 0 0' }}>
        É a data que sai como competência na nota. O dia e a hora da transmissão são registrados na hora do envio.
      </p>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}>
        <button type="button" className="btn" onClick={onCancelar}>Cancelar</button>
        <button type="button" className="btn btn-accent" disabled={!pode} onClick={() => onConfirmar(modo === 'unica' ? data : 'individual')}>Gerar lote</button>
      </div>
    </Modal>
  )
}
