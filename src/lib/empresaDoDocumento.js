// empresaDoDocumento.js — de qual empresa é este documento?
//
// Regras puras (sem rede nem banco) da trava que evita anexar documento de uma
// empresa em outra. Só conta CNPJ/CPF que esteja no cadastro de clientes: banco,
// fornecedor e órgão público também aparecem nas guias e não dizem nada.
// Usado no navegador (lib/travaEmpresa.js) e em documento-processar-background.mjs.

// letras também: CNPJ alfanumérico
const limpar = (v) => String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, '')

// O pdf.js pode separar os blocos com espaço: "12.345.678 / 0001 - 90"
const RE_CNPJ = /(?<![0-9A-Z])[0-9A-Z]{2}\s*\.\s*[0-9A-Z]{3}\s*\.\s*[0-9A-Z]{3}\s*\/\s*[0-9A-Z]{4}\s*-\s*\d{2}(?!\d)/gi
const RE_CNPJ_SEM_PONTO = /(?<![0-9A-Z])[0-9A-Z]{12}\d{2}(?![0-9A-Z])/gi
const RE_CPF = /(?<!\d)\d{3}\s*\.\s*\d{3}\s*\.\s*\d{3}\s*-\s*\d{2}(?!\d)/g
const RE_CPF_SEM_PONTO = /(?<!\d)\d{11}(?!\d)/g
// só a raiz ("CNPJ: 12.345.678", Situação Fiscal e FGTS Digital); não é valor em reais
const RE_RAIZ = /(?<![\d.,])\d{2}\.\d{3}\.\d{3}(?!\s*\/|[\d.,])/g

// texto → { completos: CNPJs/CPFs, raizes: 8 primeiros do CNPJ }
export function inscricoesDoTexto(texto) {
  const t = String(texto || '')
  const achar = (re) => (t.match(re) || []).map(limpar)
  const completos = [...new Set([...achar(RE_CNPJ), ...achar(RE_CNPJ_SEM_PONTO), ...achar(RE_CPF), ...achar(RE_CPF_SEM_PONTO)])]
  return { completos, raizes: [...new Set(achar(RE_RAIZ))] }
}

// Cadastro → { completo, raiz }. MEI sem CNPJ preenchido costuma ter a raiz no
// começo do nome ("48.976.362 Fulana").
function inscricaoDoCliente(c) {
  const doc = limpar(c?.cnpj)
  if (doc.length === 14) return { completo: doc, raiz: doc.slice(0, 8) }
  if (doc.length === 11) return { completo: doc, raiz: null }
  const noNome = /^\s*(\d{2}\.?\d{3}\.?\d{3})(?!\d)/.exec(c?.nome || '')
  return { completo: null, raiz: noNome ? limpar(noNome[1]) : null }
}

// → { situacao: 'ok' | 'outra_empresa' | 'sem_base', empresas: [clientes achados no documento] }
//   ok: o documento traz o CNPJ/CPF da empresa escolhida (ou outro estabelecimento
//       dela: DAS e DCTFWeb saem sempre no CNPJ da matriz)
//   outra_empresa: não traz o da escolhida e traz o de outro cliente
//   sem_base: nenhum cliente reconhecido no texto; não dá para afirmar nada
export function conferirEmpresa(texto, clienteId, clientes) {
  const { completos, raizes } = inscricoesDoTexto(texto)
  const todos = new Set(completos)
  const todasRaizes = new Set([...raizes, ...completos.filter((d) => d.length === 14).map((d) => d.slice(0, 8))])
  const aparece = (c) => {
    const { completo, raiz } = inscricaoDoCliente(c)
    return (!!completo && todos.has(completo)) || (!!raiz && todasRaizes.has(raiz))
  }
  const achados = (clientes || []).filter(aparece)
  if (!achados.length) return { situacao: 'sem_base', empresas: [] }
  if (achados.some((c) => c.id === clienteId)) return { situacao: 'ok', empresas: achados }
  return { situacao: 'outra_empresa', empresas: achados }
}

export const nomesDasEmpresas = (empresas) => {
  const nomes = empresas.slice(0, 3).map((c) => c.nome)
  return nomes.join(', ') + (empresas.length > 3 ? ` e mais ${empresas.length - 3}` : '')
}
