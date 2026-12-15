// Excluir empresa: ela some das listas, tarefas e obrigações, mas nada é apagado
// (clientes.ativo = false). Dá para trazer de volta em Clientes › Excluídas.
import { useState } from 'react'
import { Trash2Icon, RotateCcwIcon } from 'lucide-react'
import { useStore } from '../store'
import { useToast } from './shared'

// → função que pergunta, exclui e devolve true se excluiu
export function useExcluirEmpresa() {
  const deleteCliente = useStore((s) => s.deleteCliente)
  const { show } = useToast()
  return async (cliente) => {
    if (!window.confirm(`Excluir "${cliente.nome}"?\n\nEla some das listas, com as tarefas e obrigações, e as notas e entregas agendadas não saem. Honorários em aberto continuam na cobrança.\n\nNada é apagado: dá para restaurar em Clientes › Excluídas.`)) return false
    const { error } = await deleteCliente(cliente.id)
    show(error ? `Não excluiu: ${error.message}` : `"${cliente.nome}" excluída`)
    return !error
  }
}

export function BotaoExcluirEmpresa({ cliente, onExcluida }) {
  const excluir = useExcluirEmpresa()
  return (
    <button type="button" className="btn btn-sm" style={{ color: 'var(--danger)' }} title="Tirar a empresa das listas (dá para restaurar)"
      onClick={async () => { if (await excluir(cliente)) onExcluida?.() }}>
      <Trash2Icon size={14} /> Excluir empresa
    </button>
  )
}

// Rodapé da tela Clientes: só busca quando abre
export function EmpresasExcluidas() {
  const buscar = useStore((s) => s.fetchClientesExcluidos)
  const restaurar = useStore((s) => s.restaurarCliente)
  const { show } = useToast()
  const [lista, setLista] = useState(null)
  const [indo, setIndo] = useState('')

  const carregar = async () => {
    const { data, error } = await buscar()
    if (error) show(`Não carregou as excluídas: ${error.message}`)
    setLista(data)
  }
  const voltar = async (c) => {
    setIndo(c.id)
    const { error } = await restaurar(c.id)
    show(error ? `Não restaurou: ${error.message}` : `"${c.nome}" voltou para a lista`)
    if (!error) setLista((l) => l.filter((x) => x.id !== c.id))
    setIndo('')
  }

  return (
    <details style={{ marginTop: 16 }} onToggle={(e) => e.currentTarget.open && carregar()}>
      <summary style={{ fontSize: 12, color: 'var(--text2)', cursor: 'pointer' }}>Excluídas</summary>
      {lista === null ? <p style={{ fontSize: 12, color: 'var(--text3)' }}>Carregando…</p>
        : !lista.length ? <p style={{ fontSize: 12, color: 'var(--text3)' }}>Nenhuma empresa excluída.</p>
          : lista.map((c) => (
            <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.nome}</div>
                <div style={{ fontSize: 11, color: 'var(--text3)' }}>{[c.cnpj, c.regime].filter(Boolean).join(' · ')}</div>
              </div>
              <button type="button" className="btn btn-sm" disabled={!!indo} onClick={() => voltar(c)}>
                <RotateCcwIcon size={13} /> {indo === c.id ? 'Restaurando…' : 'Restaurar'}
              </button>
            </div>
          ))}
    </details>
  )
}
