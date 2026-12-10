// Visão "por tarefa" da tela de Tarefas: junta as tarefas de mesmo título
// (ex.: as criadas pelo "+ Tarefas em lote", uma linha por empresa) para
// ver de uma vez em quais empresas ela caiu e apagar as erradas.
//
// O título é comparado sem acento, sem diferença de maiúsculas e com os
// espaços normalizados: "Fechar  Folha" e "fechar folha" são a mesma tarefa.

export function chaveTitulo(titulo) {
  return String(titulo || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim()
}

function semAcento(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

// tarefas: linhas da tabela tarefas com o join clientes(nome, cnpj).
// Devolve [{ chave, titulo, tarefas, qtdEmpresas, qtdAbertas }], com as
// tarefas de cada grupo em ordem de empresa (sem empresa por último) e os
// grupos com mais tarefas primeiro (depois por título).
export function agruparPorTitulo(tarefas) {
  const grupos = new Map()
  for (const t of tarefas || []) {
    const chave = chaveTitulo(t.titulo)
    if (!chave) continue
    if (!grupos.has(chave)) grupos.set(chave, { chave, titulo: String(t.titulo).trim(), tarefas: [] })
    grupos.get(chave).tarefas.push(t)
  }
  return [...grupos.values()].map(g => {
    const tarefasOrd = [...g.tarefas].sort((a, b) =>
      (a.clientes?.nome || '￿').localeCompare(b.clientes?.nome || '￿', 'pt-BR') ||
      String(a.vencimento || '').localeCompare(String(b.vencimento || '')))
    return {
      ...g,
      tarefas: tarefasOrd,
      qtdEmpresas: new Set(tarefasOrd.map(t => t.cliente_id || 'sem')).size,
      qtdAbertas: tarefasOrd.filter(t => !t.concluida).length,
    }
  }).sort((a, b) => b.tarefas.length - a.tarefas.length || a.titulo.localeCompare(b.titulo, 'pt-BR'))
}

// Busca na lista de grupos pelo título (sem acento).
export function filtrarGrupos(grupos, busca) {
  const q = semAcento(busca).trim()
  if (!q) return grupos
  return grupos.filter(g => semAcento(g.titulo).includes(q))
}

// Busca dentro de um grupo pelo nome ou CNPJ da empresa (CNPJ só com dígitos
// também acha "12.345.678/0001-90").
export function filtrarEmpresas(tarefas, busca) {
  const q = semAcento(busca).trim()
  if (!q) return tarefas
  const digitos = q.replace(/\D/g, '')
  return tarefas.filter(t => {
    const nome = semAcento(t.clientes?.nome || 'sem empresa')
    const cnpj = String(t.clientes?.cnpj || '').replace(/\D/g, '')
    return nome.includes(q) || (digitos.length >= 3 && cnpj.includes(digitos))
  })
}
