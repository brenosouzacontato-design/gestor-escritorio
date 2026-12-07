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
  return [...linhas].sort((a, b) => cmp(a, b) || String(a.nome).localeCompare(String(b.nome)))
}
