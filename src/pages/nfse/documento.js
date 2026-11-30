// CPF (11 dígitos) ou CNPJ (14) do tomador: o campo cpf da nota e do cadastro guarda qualquer um dos dois.
// Mesmas regras do servidor (netlify/functions/lib/nfse/validador.js).

export const soDig = (v) => String(v || '').replace(/\D/g, '')

export const docFmt = (c) => {
  const d = c || ''
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`
  return d
}

export const rotuloDoc = (c) => (soDig(c).length === 14 ? 'CNPJ' : 'CPF')

export function docValido(c) {
  if (!/^(\d{11}|\d{14})$/.test(c) || /^(\d)\1+$/.test(c)) return false
  const cnpj = c.length === 14
  for (const n of cnpj ? [12, 13] : [9, 10]) {
    // CPF: pesos decrescentes a partir de 10/11; CNPJ: da direita para a esquerda, de 2 a 9 em ciclo
    const soma = c.slice(0, n).split('').reduce((s, x, i) => s + Number(x) * (cnpj ? ((n - 1 - i) % 8) + 2 : n + 1 - i), 0)
    if (((soma * 10) % 11) % 10 !== Number(c[n])) return false
  }
  return true
}
