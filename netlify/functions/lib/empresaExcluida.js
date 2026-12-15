// netlify/functions/lib/empresaExcluida.js
//
// Excluir empresa no gestor só marca clientes.ativo = false (o histórico fica).
// Quem age sozinho com hora marcada (notas e entregas agendadas) pergunta aqui
// antes: empresa excluída não emite nota nem recebe mensagem.

// → nome da empresa excluída, ou null quando está ativa
async function empresaExcluida(db, clienteId) {
  if (!clienteId) return null
  const { data, error } = await db.from('clientes').select('nome, ativo').eq('id', clienteId).maybeSingle()
  if (error) throw new Error(error.message)
  return data && data.ativo === false ? (data.nome || 'A empresa') : null
}

module.exports = { empresaExcluida }
