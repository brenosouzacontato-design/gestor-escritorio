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
    .filter((g) => !g.aberto_em && !g.entregue_em && g.painel_exibicao !== 'oculto')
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
export function contagensFechamento({ obrigacoes = [], tarefas = [], guias: todas = [] }) {
  const guias = todas.filter((g) => g.painel_exibicao !== 'oculto' || g.entregue_em || g.aberto_em)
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

// ─── Régua única do fechamento ───────────────────────────────────────────────
// Uma empresa anda por cinco etapas, calculadas das obrigações da competência e
// das guias ligadas a elas (Central de Entregas):
//   A fazer → Em produção → Pronto (tudo feito, falta enviar) → Entregue → Visto
// "Aguardando cliente" não é etapa: é um sinal de bloqueio que vale em qualquer
// uma. A marcação manual de entregue (cliente_entrega_competencia) não muda a
// etapa: empresa marcada como entregue com algo em aberto continua na etapa
// calculada, com o aviso "marcada como entregue".

export const ETAPAS_FECHAMENTO = [
  { id: 'a_fazer', rotulo: 'A fazer', desc: 'nada concluído ainda' },
  { id: 'producao', rotulo: 'Em produção', desc: 'obrigações em andamento' },
  { id: 'pronto', rotulo: 'Pronto', desc: 'tudo feito, falta enviar' },
  { id: 'entregue', rotulo: 'Entregue', desc: 'guias enviadas ao cliente' },
  { id: 'visto', rotulo: 'Visto', desc: 'cliente abriu todas as guias' },
]
const IDX_ETAPA = Object.fromEntries(ETAPAS_FECHAMENTO.map((e, i) => [e.id, i]))
export const indiceEtapa = (id) => IDX_ETAPA[id] ?? -1

// Situação de uma guia na Central de Entregas. 'vista': o cliente baixou/copiou
// a guia ou abriu o painel depois da entrega (visto_em).
function situacaoGuia(g) {
  if (g.aberto_em) return 'aberta'
  if (g.entregue_em) return g.visto_em ? 'aberta' : 'entregue'
  if (g.entrega_erro) return 'falhou'
  return 'a_entregar'
}

// Arquivo tirado do painel (declaração, recibo… 'oculto') e nunca mandado ao
// cliente não é envio pendente: não segura a obrigação em "Pronta".
const paraOCliente = (g) => g.painel_exibicao !== 'oculto' || !!g.entregue_em || !!g.aberto_em

const maisRecente = (datas) => datas.filter(Boolean).sort().pop() || null

// Estado de uma obrigação juntando as guias ligadas a ela:
//   na · pendente · vencida · concluida (feita, sem guia pra enviar) ·
//   pronta (guia anexada, falta enviar) · falhou · enviada · vista
// Enviada/vista trazem também como chegou: viaPainel (todas as entregues
// foram pelo painel), entregueEm e vistaEm (a última de cada).
export function estadoObrigacao(o, guiasDela = [], hoje = new Date()) {
  const dias = diasAte(o.vencimento, hoje)
  if (o.status === 'nao_aplica') return { estado: 'na', dias }
  if (o.status !== 'concluido') {
    return { estado: o.status === 'vencido' || (dias != null && dias < 0) ? 'vencida' : 'pendente', dias }
  }
  const guias = guiasDela.filter(paraOCliente)
  if (guias.length === 0) return { estado: 'concluida', dias }
  const sit = guias.map(situacaoGuia)
  const entrega = () => {
    const entregues = guias.filter((g) => g.entregue_em)
    return {
      viaPainel: entregues.length > 0 && entregues.every((g) => g.entrega_canal === 'painel'),
      entregueEm: maisRecente(entregues.map((g) => g.entregue_em)),
      vistaEm: maisRecente(guias.map((g) => g.aberto_em || g.visto_em)),
    }
  }
  if (sit.every((s) => s === 'aberta')) return { estado: 'vista', dias, ...entrega() }
  if (sit.every((s) => s === 'aberta' || s === 'entregue')) return { estado: 'enviada', dias, ...entrega() }
  if (sit.includes('falhou')) return { estado: 'falhou', dias }
  return { estado: 'pronta', dias }
}

const FEITAS = new Set(['concluida', 'pronta', 'falhou', 'enviada', 'vista'])
const ENVIADAS = new Set(['concluida', 'enviada', 'vista'])

const ddmm = (data) => { const [, m, d] = String(data).slice(0, 10).split('-'); return `${d}/${m}` }
export function textoPrazo(dias, vencimento) {
  if (dias == null) return ''
  if (dias < 0) return `venceu ${ddmm(vencimento)}`
  if (dias === 0) return 'vence hoje'
  if (dias === 1) return 'vence amanhã'
  return `vence ${ddmm(vencimento)}`
}

// Ordem dos avisos "o que falta" na linha da empresa
const ORDEM_TOM = { vencida: 0, falhou: 1, breve: 2, enviar: 3, cliente: 4, prazo: 5 }

// Resumo de uma empresa na competência: etapa, contagens, o que falta e as
// células da matriz (por título de obrigação).
// obrigacoes: as da empresa NA competência; guias: as da empresa (listarGuias)
export function resumoEmpresa({ obrigacoes = [], guias = [], marcadoEntregue = false, hoje = new Date() }) {
  const porObrigacao = {}
  for (const g of guias) if (g.obrigacao_id) (porObrigacao[g.obrigacao_id] ||= []).push(g)
  const itens = obrigacoes.map((o) => ({
    id: o.id, titulo: o.titulo || o.tipo || 'Obrigação', vencimento: o.vencimento || null,
    cliente: atribuidaAoCliente(o), ...estadoObrigacao(o, porObrigacao[o.id], hoje),
  }))
  const validos = itens.filter((i) => i.estado !== 'na')
  const conta = (set) => validos.filter((i) => set.has(i.estado)).length
  const total = validos.length
  const prontas = conta(FEITAS)
  const entregues = conta(ENVIADAS)
  const vistas = validos.filter((i) => i.estado === 'vista').length
  const comGuia = validos.filter((i) => i.estado === 'vista' || i.estado === 'enviada').length
  const vencidas = validos.filter((i) => i.estado === 'vencida').length
  const breve = validos.filter((i) => i.estado === 'pendente' && i.dias != null && i.dias <= 3).length
  const falhas = validos.filter((i) => i.estado === 'falhou').length

  let etapa = null // null = sem obrigação na competência
  if (total > 0) {
    if (prontas < total) etapa = prontas === 0 ? 'a_fazer' : 'producao'
    else if (entregues < total) etapa = 'pronto'
    else etapa = comGuia > 0 && vistas === comGuia ? 'visto' : 'entregue'
  }
  // Marcada como entregue à mão com algo ainda em aberto: a etapa continua a
  // calculada (é o que de fato falta) e a linha mostra o aviso da marcação.
  const manual = !!marcadoEntregue && (etapa == null || indiceEtapa(etapa) < indiceEtapa('entregue'))

  // O que falta: pendências e envios, no tom de cada um
  const faltam = []
  for (const i of validos) {
    const prazo = textoPrazo(i.dias, i.vencimento)
    // titulo/prazo separados: o relatório de pendências (relatorioFechamento.js) monta a própria linha
    const base = { id: i.id, titulo: i.titulo, prazo, cliente: i.cliente, dias: i.dias }
    if (i.estado === 'vencida') faltam.push({ ...base, tom: 'vencida', texto: [i.titulo, prazo || 'vencida'].join(' · ') })
    else if (i.estado === 'falhou') faltam.push({ ...base, tom: 'falhou', texto: `${i.titulo} · envio falhou` })
    else if (i.estado === 'pronta') faltam.push({ ...base, tom: 'enviar', texto: `${i.titulo} · pronta, enviar` })
    else if (i.estado === 'pendente') {
      const tom = i.dias != null && i.dias <= 3 ? 'breve' : i.cliente ? 'cliente' : 'prazo'
      faltam.push({ ...base, tom, texto: [i.titulo, prazo, i.cliente ? 'com o cliente' : ''].filter(Boolean).join(' · ') })
    }
  }
  faltam.sort((a, b) => ORDEM_TOM[a.tom] - ORDEM_TOM[b.tom] || (a.dias ?? Infinity) - (b.dias ?? Infinity) || a.texto.localeCompare(b.texto))

  const celulas = {}
  for (const i of itens) {
    // mesma obrigação duas vezes na competência: fica a mais atrasada
    const atual = celulas[i.titulo]
    if (!atual || ORDEM_CELULA[i.estado] < ORDEM_CELULA[atual.estado]) celulas[i.titulo] = i
  }

  return { etapa, manual, total, prontas, entregues, vistas, vencidas, breve, falhas, faltam, celulas,
    urgencia: vencidas * 100 + falhas * 10 + breve }
}
const ORDEM_CELULA = { vencida: 0, falhou: 1, pendente: 2, pronta: 3, concluida: 4, enviada: 5, vista: 6, na: 7 }

// Última coisa que aconteceu na empresa na competência: { quando (ISO), texto }
export function ultimaMudanca({ obrigacoes = [], guias = [], statusEm = null }) {
  const cand = []
  for (const o of obrigacoes) {
    if (o.status === 'concluido' && o.updated_at) cand.push({ quando: o.updated_at, texto: `${o.titulo || o.tipo} concluída` })
  }
  for (const g of guias) {
    const nome = g.titulo || g.obrigacoes?.titulo || 'Guia'
    if (g.aberto_em) cand.push({ quando: g.aberto_em, texto: `Cliente abriu ${nome}` })
    else if (g.entregue_em && g.visto_em) cand.push({ quando: g.visto_em, texto: `Cliente viu ${nome} no painel` })
    if (g.entregue_em) cand.push({ quando: g.entregue_em, texto: `${nome} ${g.entrega_canal === 'painel' ? 'entregue pelo painel' : 'enviada'}` })
  }
  if (statusEm) cand.push({ quando: statusEm, texto: 'Status mudado' })
  const ts = (x) => Date.parse(x.quando) || 0
  return cand.sort((a, b) => ts(b) - ts(a))[0] || null
}

// Dias úteis (seg–sex) do mês de `hoje`: [até hoje, no mês]. Sem feriados.
export function diasUteisDoMes(hoje = new Date()) {
  const ano = hoje.getFullYear(), mes = hoje.getMonth()
  const ultimo = new Date(ano, mes + 1, 0).getDate()
  let ate = 0, total = 0
  for (let d = 1; d <= ultimo; d++) {
    const sem = new Date(ano, mes, d).getDay()
    if (sem === 0 || sem === 6) continue
    total++
    if (d <= hoje.getDate()) ate++
  }
  return [ate, total]
}

// Obrigações concluídas hoje e nos últimos 7 dias (pela última alteração da linha)
export function concluidasRecentes(obrigacoes = [], hoje = new Date()) {
  const inicioHoje = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()).getTime()
  const inicioSemana = inicioHoje - 6 * DIA
  let dia = 0, semana = 0
  for (const o of obrigacoes) {
    if (o.status !== 'concluido' || !o.updated_at) continue
    const t = Date.parse(o.updated_at)
    if (t >= inicioHoje) dia++
    if (t >= inicioSemana) semana++
  }
  return { hoje: dia, semana }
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
