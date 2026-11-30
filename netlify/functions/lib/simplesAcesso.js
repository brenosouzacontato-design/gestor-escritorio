// Validações do código de acesso do Simples Nacional (netlify/functions/simples-acesso.js).

const digitos = (v) => String(v || '').replace(/\D/g, '')

function cpfValido(v) {
  const d = digitos(v)
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false
  const dv = (n) => {
    let s = 0
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i)
    return ((s * 10) % 11) % 10
  }
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10])
}

// O portal limita o campo a 12 dígitos numéricos.
const codigoValido = (v) => /^\d{12}$/.test(digitos(v))

function cnpjValido(v) {
  const d = digitos(v)
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false
  const dv = (n) => {
    let s = 0
    for (let i = 0; i < n; i++) s += Number(d[i]) * (((n - 1 - i) % 8) + 2)
    const r = s % 11
    return r < 2 ? 0 : 11 - r
  }
  return dv(12) === Number(d[12]) && dv(13) === Number(d[13])
}

module.exports = { digitos, cpfValido, cnpjValido, codigoValido }
