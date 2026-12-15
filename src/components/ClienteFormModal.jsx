import { useState } from 'react'
import { Modal, useToast } from './shared'
import { useStore } from '../store'

const REGIMES = ['Simples Nacional', 'MEI', 'Lucro Presumido', 'Lucro Real', 'Imune/Isento']

export default function ClienteFormModal({ onClose, cliente = null }) {
  const addCliente = useStore(s => s.addCliente)
  const updateCliente = useStore(s => s.updateCliente)
  const { show } = useToast()
  const isEdit = !!cliente

  const [form, setForm] = useState({
    nome: cliente?.nome || '',
    cnpj: cliente?.cnpj || '',
    regime: cliente?.regime || 'Simples Nacional',
    email: cliente?.email || '',
    telefone: cliente?.telefone || '',
    responsavel: cliente?.responsavel || '',
    socio_nome: cliente?.socio_nome || '',
    carteira: cliente?.carteira || '',
    observacoes: cliente?.observacoes || '',
  })
  const [loading, setLoading] = useState(false)
  // "AAAA-MM" do campo mês; grava o 1º dia do mês. Vazio em cliente antigo = sem limite.
  const inicioOriginal = cliente?.inicio_escritorio ? String(cliente.inicio_escritorio).slice(0, 7) : ''
  const [inicioMes, setInicioMes] = useState(inicioOriginal)

  const clientes = useStore(s => s.clientes)
  const carteirasExistentes = [...new Set(clientes.map(c => c.carteira).filter(Boolean))].sort()

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const fmtCNPJ = (v) => {
    const d = v.replace(/\D/g, '').slice(0, 14)
    return d
      .replace(/(\d{2})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d)/, '$1.$2')
      .replace(/(\d{3})(\d)/, '$1/$2')
      .replace(/(\d{4})(\d)/, '$1-$2')
  }

  const fmtTel = (v) => {
    const d = v.replace(/\D/g, '').slice(0, 11)
    if (d.length <= 10) return d.replace(/(\d{2})(\d{4})(\d{0,4})/, '($1) $2-$3')
    return d.replace(/(\d{2})(\d{5})(\d{0,4})/, '($1) $2-$3')
  }

  const submit = async () => {
    if (!form.nome.trim()) { show('Informe o nome do cliente'); return }
    setLoading(true)
    // Só manda o campo quando mudou: assim o formulário segue funcionando no banco
    // sem supabase-schema-clientes-inicio.sql (cliente novo pega o default do banco).
    const dados = inicioMes !== inicioOriginal
      ? { ...form, inicio_escritorio: inicioMes ? `${inicioMes}-01` : null }
      : form
    const { error } = isEdit
      ? await updateCliente(cliente.id, dados)
      : await addCliente(dados)
    setLoading(false)
    if (error) {
      show(error.code === '23505' ? 'Esse CNPJ já está cadastrado. Se a empresa foi excluída, restaure em Clientes › Excluídas.' : 'Erro ao salvar cliente')
      return
    }
    show(isEdit ? 'Cliente atualizado' : 'Cliente cadastrado')
    onClose()
  }

  return (
    <Modal onClose={onClose}>
      <p className="modal-title">{isEdit ? 'Editar cliente' : 'Novo cliente'}</p>

      <div className="form-field">
        <label className="form-label">Razão social / Nome *</label>
        <input
          type="text"
          placeholder="Ex: Simple Care Odontologia Ltda"
          value={form.nome}
          onChange={e => set('nome', e.target.value)}
          autoFocus
        />
      </div>

      <div className="form-row">
        <div className="form-field">
          <label className="form-label">CNPJ / CPF</label>
          <input
            type="text"
            placeholder="00.000.000/0001-00"
            value={form.cnpj}
            onChange={e => set('cnpj', fmtCNPJ(e.target.value))}
          />
        </div>
        <div className="form-field">
          <label className="form-label">Regime tributário</label>
          <select value={form.regime} onChange={e => set('regime', e.target.value)}>
            {REGIMES.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
      </div>

      <div className="form-field">
        <label className="form-label">Responsável / Contato</label>
        <input
          type="text"
          placeholder="Quem contatar no dia a dia"
          value={form.responsavel}
          onChange={e => set('responsavel', e.target.value)}
        />
      </div>

      <div className="form-field">
        <label className="form-label">Sócio (assinatura)</label>
        <input
          type="text"
          placeholder="Nome de quem assina pelo cliente em documentos (ex: Comprovante de Faturamento)"
          value={form.socio_nome}
          onChange={e => set('socio_nome', e.target.value)}
        />
      </div>

      <div className="form-row">
        <div className="form-field">
          <label className="form-label">E-mail</label>
          <input
            type="email"
            placeholder="email@empresa.com"
            value={form.email}
            onChange={e => set('email', e.target.value)}
          />
        </div>
        <div className="form-field">
          <label className="form-label">Telefone</label>
          <input
            type="text"
            placeholder="(31) 99999-0000"
            value={form.telefone}
            onChange={e => set('telefone', fmtTel(e.target.value))}
          />
        </div>
      </div>

      <div className="form-row">
        <div className="form-field">
          <label className="form-label">Carteira</label>
          <input
            type="text"
            placeholder="Ex: Breno, Maria, Escritório A..."
            value={form.carteira}
            onChange={e => set('carteira', e.target.value)}
            list="carteiras-list"
          />
          <datalist id="carteiras-list">
            {carteirasExistentes.map(c => <option key={c} value={c} />)}
          </datalist>
        </div>
        <div className="form-field">
          <label className="form-label">Início no escritório</label>
          <input
            type="month"
            value={inicioMes}
            onChange={e => setInicioMes(e.target.value)}
            title="O painel do cliente só mostra competências a partir deste mês, e as obrigações automáticas não são geradas antes dele"
          />
        </div>
      </div>

      <div className="form-field">
        <label className="form-label">Informações complementares</label>
        <textarea
          rows={3}
          placeholder="Ex: nome fantasia, particularidades do contrato, observações do cadastro..."
          value={form.observacoes}
          onChange={e => set('observacoes', e.target.value)}
          style={{ fontFamily: 'inherit', resize: 'vertical' }}
        />
      </div>

      <div style={{ display:'flex', gap:8, justifyContent:'flex-end', marginTop:4 }}>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <button className="btn btn-accent" onClick={submit} disabled={loading}>
          {loading ? 'Salvando...' : isEdit ? 'Salvar alterações' : 'Cadastrar cliente'}
        </button>
      </div>
    </Modal>
  )
}
