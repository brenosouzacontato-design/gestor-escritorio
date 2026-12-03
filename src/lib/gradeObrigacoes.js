// gradeObrigacoes.js
// Regras puras da Grade de obrigações (empresas nas linhas, meses nas
// colunas): quais competências mostrar, quais obrigações recorrentes sugerir
// em cada célula e o que falta gerar. Sem banco: a tela (GradeObrigacoesPage)
// busca os dados e chama estas funções.

const JANELA = { mensal: 1, trimestral: 3, semestral: 6, anual: 12 }

export const ordinal = (comp) => {
  const [m, a] = comp.split('/').map(Number)
  return a * 12 + (m - 1)
}
export const deOrdinal = (n) => `${String((n % 12) + 1).padStart(2, '0')}/${Math.floor(n / 12)}`

// n competências a partir de "MM/AAAA" (inclusive)
export function competencias(inicio, n) {
  const base = ordinal(inicio)
  return Array.from({ length: n }, (_, i) => deOrdinal(base + i))
}

export const rotuloMes = (comp) => {
  const [m, a] = comp.split('/')
  const nomes = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
  return `${nomes[Number(m) - 1]}/${a.slice(2)}`
}

export const chaveCelula = (clienteId, comp) => `${clienteId}|${comp}`

// Sugestões: tipos recorrentes ativos que se aplicam à empresa (menos as
// exclusões dela), respeitando a periodicidade — trimestral só aparece se
// não houver um do mesmo tipo (já gerado ou sugerido) nos 2 meses antes; o
// mesmo critério de gerarObrigacoesRecorrentesCompetencia. Empresa que
// entrou no escritório depois da competência não recebe sugestão.
//   tipos:       [{ id, recorrente, ativo, periodicidade }]
//   existentes:  [{ cliente_id, tipo_obrigacao_id, competencia }] (inclui meses antes da grade)
//   excluidos:   Set("clienteId|tipoId")
//   inicios:     { [clienteId]: 'AAAA-MM-DD' | null }
// Devolve { [chaveCelula]: [tipoId, ...] }
export function sugerir({ clienteIds, comps, tipos, existentes, excluidos, inicios = {} }) {
  const recorrentes = tipos.filter((t) => t.recorrente && t.ativo !== false)
  const ja = new Map() // "cliente|tipo" -> [ordinais]
  for (const o of existentes) {
    if (!o.tipo_obrigacao_id || !o.competencia) continue
    const k = `${o.cliente_id}|${o.tipo_obrigacao_id}`
    if (!ja.has(k)) ja.set(k, [])
    ja.get(k).push(ordinal(o.competencia))
  }
  const saida = {}
  for (const clienteId of clienteIds) {
    const ini = inicios[clienteId]
    const ordIni = ini ? ordinal(`${ini.slice(5, 7)}/${ini.slice(0, 4)}`) : -Infinity
    for (const tipo of recorrentes) {
      const k = `${clienteId}|${tipo.id}`
      if (excluidos.has(k)) continue
      const janela = JANELA[tipo.periodicidade] ?? 1
      const marcas = [...(ja.get(k) || [])]
      for (const comp of comps) {
        const alvo = ordinal(comp)
        if (alvo < ordIni) continue
        const perto = marcas.some((m) => { const d = alvo - m; return d >= 0 && d < janela })
        if (perto) continue
        marcas.push(alvo)
        const ck = chaveCelula(clienteId, comp)
        ;(saida[ck] ||= []).push(tipo.id)
      }
    }
  }
  return saida
}

// Junta sugestões com o que a pessoa acrescentou/tirou à mão e com o que já
// existe no banco: o que sobra é o que falta gerar em cada célula.
//   sugestoes:  { [cel]: [tipoId] }
//   rascunho:   { [cel]: { add: [tipoId], del: [tipoId] } }
//   geradas:    { [cel]: Set(tipoId) }
export function pendentes(sugestoes, rascunho, geradas) {
  const cels = new Set([...Object.keys(sugestoes), ...Object.keys(rascunho)])
  const saida = {}
  for (const cel of cels) {
    const r = rascunho[cel] || {}
    const del = new Set(r.del || [])
    const ja = geradas[cel] || new Set()
    const lista = []
    for (const t of [...(sugestoes[cel] || []), ...(r.add || [])]) {
      if (del.has(t) || ja.has(t) || lista.includes(t)) continue
      lista.push(t)
    }
    if (lista.length) saida[cel] = lista
  }
  return saida
}

export const ehSugestao = (sugestoes, cel, tipoId) => (sugestoes[cel] || []).includes(tipoId)
