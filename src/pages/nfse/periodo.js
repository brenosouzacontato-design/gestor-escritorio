// Visão por período da tela Emitir NFS-e: notas de todos os lotes e os PIX que ainda não viraram nota.

const DIA = /^\d{4}-\d{2}-\d{2}$/
const pad = (n) => String(n).padStart(2, '0')
const ultimoDia = (ano, mes) => new Date(Date.UTC(ano, mes, 0)).getUTCDate() // mes: 1 a 12

export const PERIODOS = [
  ['mes', 'Este mês'],
  ['anterior', 'Mês passado'],
  ['tres', 'Últimos 3 meses'],
  ['ano', 'Este ano'],
  ['tudo', 'Todo o período'],
]

// '' = sem limite daquele lado
export function intervalo(periodo, hoje) {
  const [ano, mes] = hoje.split('-').map(Number)
  const mesAtras = (n) => { const i = ano * 12 + mes - 1 - n; return [Math.floor(i / 12), (i % 12) + 1] }
  const inicio = ([a, m]) => `${a}-${pad(m)}-01`
  const fim = ([a, m]) => `${a}-${pad(m)}-${pad(ultimoDia(a, m))}`
  if (periodo === 'mes') return { de: inicio(mesAtras(0)), ate: fim(mesAtras(0)) }
  if (periodo === 'anterior') return { de: inicio(mesAtras(1)), ate: fim(mesAtras(1)) }
  if (periodo === 'tres') return { de: inicio(mesAtras(2)), ate: fim(mesAtras(0)) }
  if (periodo === 'ano') return { de: `${ano}-01-01`, ate: `${ano}-12-31` }
  return { de: '', ate: '' }
}

// Data usada no filtro. Nota sem data (falta dado) entra pelo dia em que foi importada, para não sumir.
export function dataDaNota(n, base, regra) {
  const importada = String(n.criado_em || '').slice(0, 10)
  const d = base === 'competencia'
    ? n.competencia || (regra === 'mes_da_emissao' ? importada : n.data)
    : n.data || n.competencia
  return String(d || importada).slice(0, 10)
}

export const noPeriodo = (dia, { de, ate }) => (!DIA.test(de) || dia >= de) && (!DIA.test(ate) || dia <= ate)

const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
const dig = (t) => String(t || '').replace(/\D/g, '')

// "2200", "2.200" e "2.200,00" acham R$ 2.200,00
function centavos(termo) {
  const t = termo.replace(/^r\$\s*/, '').replace(/\s/g, '')
  if (!/^(\d+|\d{1,3}(\.\d{3})+)(,\d{1,2})?$/.test(t)) return null
  return Math.round(Number(t.replace(/\./g, '').replace(',', '.')) * 100)
}

function bate(termo, { textos, documentos, numero, valor }) {
  const t = norm(termo)
  if (!t) return true
  if (textos.some((x) => norm(x).includes(t))) return true
  if (/[a-z]/.test(t.replace(/^r\$/, ''))) return false
  const d = dig(t)
  if (!d) return false
  return (d.length >= 3 && documentos.some((x) => dig(x).includes(d))) || dig(numero) === d
    || (valor !== null && valor !== undefined && centavos(t) === Math.round(Number(valor) * 100))
}

export const buscaNota = (n, termo) => bate(termo, { textos: [n.nome, n.descricao], documentos: [n.cpf, n.chave_acesso], numero: n.numero_nfse, valor: n.valor })

export function buscaPix(l, termo) {
  const r = l.pedido?.resposta || {}
  if (bate(termo, { textos: [l.descricao, l.nomeExtrato, r.nome, l.sugerido?.nome], documentos: [r.cpf, l.sugerido?.cpf], valor: l.valor })) return true
  // o banco corta o nome: "FEEDBAC" é achado por quem procura "feedback"
  const cortado = norm(l.nomeExtrato)
  return cortado.length >= 4 && norm(termo).startsWith(cortado)
}

// PIX guardado que ainda precisa virar nota (nem tratado, nem já coberto por nota, nem transferência própria)
export const pixSemNota = (l) => !l.tratado && !['ja_tem_nota', 'nao_receita'].includes(l.situacao)

// O cliente às vezes digita o rótulo junto: "Razão Social: Empresa X" → "Empresa X"
export const limparNomeResposta = (nome) => String(nome || '').replace(/^\s*(raz[ãa]o social|nome completo|nome|empresa)\s*:\s*/i, '').trim()
