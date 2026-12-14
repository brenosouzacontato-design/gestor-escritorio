// pgdasForm.js
// Regras da tela Declaração do Simples (PgdasDeclaracao.jsx), sem React.
// A conferência que vale é a do servidor (netlify/functions/lib/serpro/pgdas.js).
export const digitos = (v) => String(v ?? '').replace(/\D/g, '')
export const centavos = (v) => Math.round((Number(v) || 0) * 100)

// Campo de dinheiro: só dígitos, os dois últimos são os centavos. Vazio = null (não é zero).
export function lerDinheiro(texto) {
  const d = digitos(texto)
  return d ? Number(d.slice(0, 10)) / 100 : null
}
export const mostrarDinheiro = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))

export const parcelaVazia = () => ({ valor: null, uf: '', municipio: '', qualificacoes: {} })
export const atividadeVazia = () => ({ id: '', parcelas: [parcelaVazia()] })

// MM/AAAA → os 12 meses anteriores em AAAAMM
export function dozeAnteriores(periodo) {
  const m = String(periodo).match(/^(0[1-9]|1[0-2])\/(\d{4})$/)
  if (!m) return []
  const indice = Number(m[2]) * 12 + Number(m[1]) - 1
  return Array.from({ length: 12 }, (_, i) => { const x = indice - 12 + i; return Math.floor(x / 12) * 100 + (x % 12) + 1 })
}

// A partir de 11/2026 a Receita pede também a folha do próprio mês. → AAAAMM ou null
export function mesDaFolha(periodo) {
  const m = String(periodo).match(/^(0[1-9]|1[0-2])\/(\d{4})$/)
  const pa = m ? Number(m[2] + m[1]) : 0
  return pa >= 202611 ? pa : null
}

export const somaSegregada = (estabelecimentos) =>
  estabelecimentos.reduce((s, e) => s + e.atividades.reduce((a, at) => a + at.parcelas.reduce((p, x) => p + centavos(x.valor), 0), 0), 0) / 100

// Segregação do último mês, sem valores; a matriz sempre existe
export function doModelo(modelo, cnpj) {
  const ests = (modelo?.estabelecimentos || []).map((e) => ({
    cnpj: e.cnpj,
    atividades: e.atividades.map((a) => ({ id: a.id, parcelas: a.parcelas.map((p) => ({ ...parcelaVazia(), ...p, valor: null })) })),
  }))
  const matriz = digitos(cnpj)
  return ests.some((e) => e.cnpj === matriz) ? ests : [{ cnpj: matriz, atividades: [atividadeVazia()] }, ...ests]
}

const linhas = (ests) => ests.flatMap((e) => e.atividades.flatMap((a) => a.parcelas))
function preencher(ests, valores) {
  let i = 0
  return ests.map((e) => ({ ...e, atividades: e.atividades.map((a) => ({ ...a, parcelas: a.parcelas.map((p) => ({ ...p, valor: valores[i++] })) })) }))
}

// Uma linha só: o faturamento inteiro vai nela. Com mais linhas não mexe (quem separa é a pessoa).
export const acompanharTotal = (ests, total) => (linhas(ests).length === 1 ? preencher(ests, [total]) : ests)

export const temProporcao = (ests) => { const l = linhas(ests); return l.length > 1 && l.every((p) => p.parte > 0) }

// Divide pela proporção do último mês; a sobra dos arredondamentos fica na maior linha
export function dividirPelaProporcao(ests, total) {
  const l = linhas(ests)
  const soma = l.reduce((s, p) => s + p.parte, 0)
  const c = l.map((p) => Math.floor(centavos(total) * p.parte / soma))
  c[c.indexOf(Math.max(...c))] += centavos(total) - c.reduce((s, v) => s + v, 0)
  return preencher(ests, c.map((v) => v / 100))
}
