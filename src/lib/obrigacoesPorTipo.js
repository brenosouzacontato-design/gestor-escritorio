// Visão "Por obrigação" do Fechamento: junta a mesma obrigação de todas as
// empresas (geradas pelo "Gerar", pelo "Obrigações em lote" ou pela Grade)
// para ver em quais empresas ela está e apagar as atribuídas por engano.
//
// Obrigação do modelo novo é agrupada pelo tipo (tipo_obrigacao_id); as do
// checklist antigo, sem tipo, pelo título (sem acento e sem diferença de
// maiúsculas, como na visão "Por tarefa").
import { chaveTitulo } from './tarefasPorTitulo.js'

export function nomeObrigacao(o) {
  return String(o?.titulo || o?.tipo || '').trim()
}

export function chaveObrigacao(o) {
  if (o?.tipo_obrigacao_id) return `tipo:${o.tipo_obrigacao_id}`
  const t = chaveTitulo(nomeObrigacao(o))
  return t ? `titulo:${t}` : ''
}

function ordinalCompetencia(c) {
  const m = /^(\d{2})\/(\d{4})$/.exec(String(c || ''))
  return m ? Number(m[2]) * 12 + Number(m[1]) : -1
}

// Competências existentes, da mais recente para a mais antiga.
export function competenciasDe(obrigacoes) {
  return [...new Set((obrigacoes || []).map(o => o.competencia).filter(Boolean))]
    .sort((a, b) => ordinalCompetencia(b) - ordinalCompetencia(a))
}

// obrigacoes: linhas de "obrigacoes" com clientes(nome). competencia: 'MM/AAAA'
// para só essa competência, ou null para todas.
// Devolve [{ chave, titulo, tipoObrigacaoId, itens, qtdEmpresas, qtdAbertas }],
// os grupos com mais itens primeiro e os itens por empresa e competência
// (mais recente primeiro).
export function agruparObrigacoes(obrigacoes, competencia = null) {
  const grupos = new Map()
  for (const o of obrigacoes || []) {
    if (competencia && o.competencia !== competencia) continue
    const chave = chaveObrigacao(o)
    if (!chave) continue
    if (!grupos.has(chave)) {
      grupos.set(chave, { chave, titulo: nomeObrigacao(o), tipoObrigacaoId: o.tipo_obrigacao_id || null, itens: [] })
    }
    grupos.get(chave).itens.push(o)
  }
  return [...grupos.values()].map(g => {
    const itens = [...g.itens].sort((a, b) =>
      (a.clientes?.nome || '￿').localeCompare(b.clientes?.nome || '￿', 'pt-BR') ||
      ordinalCompetencia(b.competencia) - ordinalCompetencia(a.competencia))
    return {
      ...g,
      itens,
      qtdEmpresas: new Set(itens.map(o => o.cliente_id || 'sem')).size,
      qtdAbertas: itens.filter(o => o.status !== 'concluido' && o.status !== 'nao_aplica').length,
    }
  }).sort((a, b) => b.itens.length - a.itens.length || a.titulo.localeCompare(b.titulo, 'pt-BR'))
}

// Pares (empresa, tipo) para a lista de exceções cliente_tipos_obrigacao_excluidos,
// que faz o "Gerar" pular aquele tipo naquela empresa. Só obrigações do modelo
// novo (com tipo) entram; sem repetir par.
export function paresExclusao(obrigacoes) {
  const vistos = new Map()
  for (const o of obrigacoes || []) {
    if (!o.cliente_id || !o.tipo_obrigacao_id) continue
    const k = `${o.cliente_id}|${o.tipo_obrigacao_id}`
    if (!vistos.has(k)) vistos.set(k, { cliente_id: o.cliente_id, tipo_obrigacao_id: o.tipo_obrigacao_id })
  }
  return [...vistos.values()]
}
