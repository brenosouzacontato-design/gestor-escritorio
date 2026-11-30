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

module.exports = { digitos, cpfValido, codigoValido }
