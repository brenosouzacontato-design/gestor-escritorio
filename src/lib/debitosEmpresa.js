// debitosEmpresa.js
// Regras puras da aba "Débitos" da empresa (src/pages/empresa/DebitosEmpresa.jsx):
// transforma o Relatório de Situação Fiscal lido pela IA (situacao_fiscal_rfb) numa lista
// única de itens, diz qual guia dá para recalcular em cada um, casa com as guias já
// geradas no Integra Contador e monta a mensagem organizada para o cliente.
// Testes: src/lib/__tests__/debitosEmpresa.test.mjs.

export const GRUPOS = [
  { id: 'simples', rotulo: 'Simples Nacional' },
  { id: 'receita', rotulo: 'Receita Federal' },
  { id: 'mei', rotulo: 'MEI (SIMEI)' },
  { id: 'pgfn', rotulo: 'Dívida Ativa da União (PGFN)' },
  { id: 'parcelamento', rotulo: 'Parcelamentos em andamento' },
]

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
export const brl = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
export const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '')

// Que guia dá para recalcular: 'das' (PGDAS-D), 'darf' (Sicalc), 'mei' (PGMEI, ainda não) ou null
export function tipoRecalculo(tributo) {
  const t = String(tributo || '')
  if (/SIMEI|\bMEI\b|PGMEI/i.test(t)) return 'mei'
  if (/SIMPLES\s*NAC|\bDAS\b|PGDAS|\bSN\b/i.test(t)) return 'das'
  if (/^\s*\d{4}/.test(t)) return 'darf'
  return null
}

// "1099-01 - CP SEGURADOS" → "1099-01"
export function codigoReceita(tributo) {
  const m = String(tributo || '').match(/^\s*(\d{4})(?:\s*[-/]\s*(\d{2}))?/)
  return m ? `${m[1]}-${m[2] || '01'}` : ''
}

// situacao_fiscal_rfb → [{ id, grupo, tributo, competencia, vencimento, valorOriginal, saldoDevedor, valor, situacao, tipo, ... }]
export function itensDaSituacao(situacao) {
  if (!situacao) return []
  const itens = []
  ;(situacao.debitos || []).forEach((d, i) => {
    const tipo = tipoRecalculo(d.tributo)
    itens.push({
      id: `d${i}`, grupo: tipo === 'das' ? 'simples' : tipo === 'mei' ? 'mei' : 'receita', tipo,
      tributo: d.tributo || 'Débito', competencia: d.competencia || '', vencimento: d.vencimento || '',
      valorOriginal: num(d.valorOriginal), saldoDevedor: num(d.saldoDevedor), valor: num(d.valor), situacao: d.situacao || '',
    })
  })
  ;(situacao.dividas_ativas || []).forEach((d, i) => {
    itens.push({
      id: `a${i}`, grupo: 'pgfn', tipo: null, tributo: [d.tributo, d.inscricao && `inscrição ${d.inscricao}`].filter(Boolean).join(' — ') || 'Inscrição em dívida ativa',
      competencia: d.competencia || '', vencimento: '', valorOriginal: null, saldoDevedor: null, valor: num(d.valor), situacao: d.situacao || '',
    })
  })
  ;(situacao.parcelamentos || []).forEach((p, i) => {
    itens.push({
      id: `p${i}`, grupo: 'parcelamento', tipo: null, tributo: p.modalidade || 'Parcelamento',
      competencia: '', vencimento: '', valorOriginal: null, saldoDevedor: null, valor: num(p.valor), situacao: p.parcelas ? `parcelas ${p.parcelas}` : '',
    })
  })
  return itens
}

// Valor que vai para o Sicalc: o saldo sem multa e juros; sem ele, o valor original
export const valorBase = (item) => item.saldoDevedor ?? item.valorOriginal ?? null

// Chave da guia no Integra (integra_guias.referencia) para casar com o item
export function referenciaGuia(item, tipo = item.tipo) {
  if (tipo === 'das') return item.competencia
  if (tipo === 'darf') return `${codigoReceita(item.tributo)} ${item.competencia}`
  return null
}

// A guia mais nova (lista vem da mais nova para a mais velha) que ainda dá para pagar
export function guiaDoItem(item, guias, hoje, tipo = item.tipo) {
  const ref = referenciaGuia(item, tipo)
  if (!ref) return null
  return (guias || []).find((g) => g.tipo === tipo && g.referencia === ref && (!g.validade || g.validade >= hoje)) || null
}

// Mensagem do WhatsApp com os itens escolhidos, agrupados.
// itens: [{ ...item, guia? }]  (guia = guia recalculada que vai em anexo)
// cnd: { validade, situacao } quando a CND federal vai junto
export function mensagemDebitos({ cliente, dataPosicao, itens, observacao = '', comRelatorio = false, cnd = null }) {
  const linhas = [itens.length ? `*Débitos em aberto — ${cliente?.nome || ''}*` : `*Situação fiscal — ${cliente?.nome || ''}*`]
  const doc = cliente?.cnpj || cliente?.cpf
  if (doc) linhas.push(`CNPJ/CPF: ${doc}`)
  if (dataPosicao) linhas.push(`Posição da Receita Federal em ${dataBR(dataPosicao)}`)
  if (!itens.length) linhas.push('', 'Nenhum débito em aberto na Receita Federal.')
  let total = 0
  let anexos = 0
  for (const g of GRUPOS) {
    const doGrupo = itens.filter((i) => i.grupo === g.id)
    if (!doGrupo.length) continue
    linhas.push('', `*${g.rotulo}*`)
    for (const i of doGrupo) {
      const cab = [i.tributo, i.competencia && `PA ${i.competencia}`, i.vencimento && `venc. ${dataBR(i.vencimento)}`].filter(Boolean).join(' · ')
      linhas.push(`• ${cab}`)
      if (i.guia) {
        anexos++
        total += Number(i.guia.total) || 0
        linhas.push(`   ${brl(i.guia.total)} para pagar até ${dataBR(i.guia.validade || i.guia.vencimento)} (guia em anexo)`)
      } else if (i.grupo === 'parcelamento') {
        if (i.valor != null) linhas.push(`   ${i.situacao ? i.situacao + ' · ' : ''}${brl(i.valor)}`)
        else if (i.situacao) linhas.push(`   ${i.situacao}`)
      } else if (i.valor != null) {
        total += i.valor
        linhas.push(`   Valor atualizado: ${brl(i.valor)}`)
      }
    }
  }
  const pagar = itens.filter((i) => i.grupo !== 'parcelamento')
  if (pagar.length) linhas.push('', `*Total em aberto: ${brl(total)}*`)
  if (anexos) linhas.push(anexos === 1 ? 'A guia segue logo abaixo.' : `As ${anexos} guias seguem logo abaixo.`)
  if (comRelatorio) linhas.push('O relatório completo da Receita também vai em anexo.')
  if (cnd) linhas.push(`${cnd.situacao === 'pendente' ? 'A certidão federal' : 'A Certidão Negativa de Débitos federal'}${cnd.validade ? ` (válida até ${dataBR(cnd.validade)})` : ''} também vai em anexo.`)
  if (String(observacao).trim()) linhas.push('', String(observacao).trim())
  linhas.push('', 'Qualquer dúvida, estamos à disposição.')
  return linhas.join('\n')
}
