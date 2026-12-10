// Dados da visão Andamento do Fechamento (src/pages/fechamento/AndamentoFechamento.jsx):
// uma linha por empresa com o que ainda falta fazer (obrigações pendentes) e o
// que está pronto mas falta entregar (guias anexadas ainda não enviadas pela
// Central de Entregas), as duas listas em ordem de vencimento.
import { atribuidaAoCliente } from './responsavel.js'

const DIA = 86400000

// Dias de hoje até a data ('2026-12-10'); null sem data. Negativo = já passou.
export function diasAte(data, hoje = new Date()) {
  if (!data) return null
  const alvo = new Date(String(data).slice(0, 10) + 'T00:00:00')
  if (Number.isNaN(alvo.getTime())) return null
  const base = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate())
  return Math.round((alvo - base) / DIA)
}

// Sem data vai pro fim; empate pelo nome
const porVencimento = (a, b) =>
  (a.dias ?? Infinity) - (b.dias ?? Infinity) || String(a.titulo).localeCompare(String(b.titulo))

// Tom do chip: vencida > vence em até 3 dias > com o cliente > no prazo
export function tomPendencia({ dias, vencida, cliente }) {
  if (vencida || (dias != null && dias < 0)) return 'vencida'
  if (dias != null && dias <= 3) return 'breve'
  if (cliente) return 'cliente'
  return 'prazo'
}

// Obrigações da empresa na competência que ainda pedem ação (pendente/vencido)
export function pendenciasEmpresa(obrigacoes = [], hoje = new Date()) {
  return obrigacoes
    .filter((o) => o.status === 'pendente' || o.status === 'vencido')
    .map((o) => {
      const dias = diasAte(o.vencimento, hoje)
      const item = { id: o.id, titulo: o.titulo || o.tipo || 'Obrigação', vencimento: o.vencimento || null, dias,
        vencida: o.status === 'vencido', cliente: atribuidaAoCliente(o) }
      return { ...item, tom: tomPendencia(item) }
    })
    .sort(porVencimento)
}

// Guias prontas (anexadas) que ainda não chegaram ao cliente: a entregar ou envio que falhou
export function faltaEntregarEmpresa(guias = [], hoje = new Date()) {
  return guias
    .filter((g) => !g.aberto_em && !g.entregue_em)
    .map((g) => {
      const vencimento = g.vencimento || g.vencimento_guia || g.obrigacoes?.vencimento || null
      const titulo = [g.titulo || g.obrigacoes?.titulo || 'Guia', g.arquivo_rotulo].filter(Boolean).join(' · ')
      return { id: g.id, titulo, vencimento, dias: diasAte(vencimento, hoje), falhou: !!g.entrega_erro, erro: g.entrega_erro || null }
    })
    .sort(porVencimento)
}

// '11/2026' -> '2026-11'
const mesDaCompetencia = (comp) => {
  const [m, a] = String(comp || '').split('/')
  return a && m ? `${a}-${m.padStart(2, '0')}` : ''
}

// Tarefa que entra na linha da competência: a marcada com ela; sem competência,
// a aberta (ainda é trabalho a fazer) e a concluída que vencia no mês dela.
export function tarefaDaCompetencia(t, competencia) {
  if (t.competencia) return t.competencia === competencia
  if (!t.concluida) return true
  return !!t.vencimento && String(t.vencimento).slice(0, 7) === mesDaCompetencia(competencia)
}

// Contagens da linha da empresa na visão em linha do Fechamento: [feitas, total]
// de atividades (tarefas), obrigações (concluída ou N/A conta como feita), guias
// entregues ao cliente (enviada ou já aberta) e guias que o cliente visualizou
// (abriu o painel depois da entrega ou baixou/copiou a guia).
export function contagensFechamento({ obrigacoes = [], tarefas = [], guias = [] }) {
  const obFeitas = obrigacoes.filter((o) => o.status === 'concluido' || o.status === 'nao_aplica').length
  const entregues = guias.filter((g) => g.entregue_em || g.aberto_em).length
  const vistas = guias.filter((g) => g.aberto_em || (g.entregue_em && g.visto_em)).length
  return {
    atividades: [tarefas.filter((t) => t.concluida).length, tarefas.length],
    obrigacoes: [obFeitas, obrigacoes.length],
    docsEntregues: [entregues, guias.length],
    docsVistos: [vistas, guias.length],
  }
}

// Status geral primeiro na lista: a entregar, aguardando cliente, entregue
export const ORDEM_STATUS_GERAL = { a_entregar: 0, aguardando_cliente: 1, entregue: 2 }

// Ordenações da tela. Empresa sem item na lista em questão vai pro fim.
const primeiro = (lista) => (lista.length ? lista[0].dias ?? 9999 : Infinity)
export const ORDENS_ANDAMENTO = {
  venc: { rotulo: 'Próximo vencimento', comparar: (a, b) => primeiro(a.pendencias) - primeiro(b.pendencias) || b.pendencias.length - a.pendencias.length },
  entregar: { rotulo: 'Falta entregar', comparar: (a, b) => primeiro(a.faltaEntregar) - primeiro(b.faltaEntregar) || b.faltaEntregar.length - a.faltaEntregar.length },
  pct: { rotulo: 'Menos avançadas', comparar: (a, b) => a.pct - b.pct },
  nome: { rotulo: 'Nome', comparar: () => 0 },
}

export function ordenarAndamento(linhas, ordem = 'venc') {
  const cmp = (ORDENS_ANDAMENTO[ordem] || ORDENS_ANDAMENTO.venc).comparar
  const st = (l) => ORDEM_STATUS_GERAL[l.status] ?? 0
  return [...linhas].sort((a, b) => st(a) - st(b) || cmp(a, b) || String(a.nome).localeCompare(String(b.nome)))
}
