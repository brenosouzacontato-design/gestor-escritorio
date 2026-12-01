// netlify/functions/lib/assistenteGuias.js
//
// Recálculo de guias pelo assistente do grupo ANALISTA JR (lib/assistenteWhatsapp.js), no mesmo
// jeito da emissão de NFS-e: listas numeradas, um passo por mensagem e uma prévia no fim.
//
//   7 Recalcular DAS  → empresa → competência → data do pagamento → prévia (1 gerar · 2 gerar e mandar p/ Documentos)
//   8 Recalcular DARF → empresa → código da receita → período → valor → vencimento → data do pagamento → prévia
//
// Quem gera é o Integra Contador do SERPRO (lib/serpro/emissao.js), pela function
// integra-whatsapp-background.js: o PDF volta no grupo. Aqui só ficam os passos, sem banco nem rede
// (testes em __tests__/assistenteGuias.test.cjs).
//
// ctx.clientes: [{ id, nome, cnpj, regime }] (ativos, com CNPJ); ctx.hoje: 'AAAA-MM-DD'.

const { parseValor } = require('./nfse/importador')
const servicos = require('./serpro/servicos')

const FLUXOS = {
  das: { titulo: '🧮 *Recalcular DAS do Simples*' },
  darf: { titulo: '🧮 *Recalcular DARF (Sicalc)*' },
}
const MAX_LISTA = 15
const RODAPE = '\n\n_*voltar* = menu · *sair* = encerrar_'

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[*_~]/g, '').trim()
const digitos = (v) => String(v || '').replace(/\D/g, '')
const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const lista = (itens) => itens.map((x, i) => `*${i + 1}* · ${x}`).join('\n')
const dataBR = (iso) => String(iso || '').split('-').reverse().join('/')
const cnpjBR = (c) => digitos(c).replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')

// Empresas do fluxo: com CNPJ; o DAS (PGDAS-D) só para o Simples Nacional (sem regime = Simples, o padrão)
function empresasDo(fluxo, clientes) {
  return (clientes || [])
    .filter((c) => c.ativo !== false && digitos(c.cnpj).length === 14)
    .filter((c) => fluxo !== 'das' || !c.regime || (norm(c.regime).includes('simples') && !norm(c.regime).includes('mei')))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome)))
}

// Empresas que batem com o que foi digitado (parte do nome ou do CNPJ)
function buscar(emps, texto) {
  const t = norm(texto)
  const d = digitos(texto)
  if (!t) return emps
  const exatas = emps.filter((e) => norm(e.nome) === t)
  if (exatas.length === 1) return exatas
  return emps.filter((e) => norm(e.nome).includes(t) || (d.length >= 4 && digitos(e.cnpj).includes(d)))
}

const mesAnterior = (hoje) => {
  const [a, m] = hoje.split('-').map(Number)
  return m === 1 ? `12/${a - 1}` : `${String(m - 1).padStart(2, '0')}/${a}`
}

// "10/12", "10/12/26", "10/12/2026" → 'AAAA-MM-DD'. Sem ano: o ano de hoje (ou, se `passado` e a data
// ficaria no futuro, o ano anterior). null se não for data válida.
function lerData(texto, hoje, { passado = false } = {}) {
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(String(texto || '').trim())
  if (!m) return null
  let ano = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : Number(hoje.slice(0, 4))
  const iso = (a) => `${a}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  if (!m[3] && passado && iso(ano) > hoje) ano -= 1
  const d = new Date(`${iso(ano)}T12:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso(ano) ? iso(ano) : null
}
const fimDeSemana = (iso) => [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay())

// Competência "MM/AAAA" (aceita "M/AAAA", "MM/AA", "MM-AAAA")
function lerCompetencia(texto) {
  const m = /^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/.exec(String(texto || '').trim())
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) return null
  return `${m[1].padStart(2, '0')}/${m[2].length === 2 ? `20${m[2]}` : m[2]}`
}

// Período do DARF: mensal "MM/AAAA", trimestral "1T/2026", "T1 2026", "1º tri 2026", anual "2026"
function lerPeriodoDarf(texto) {
  const t = norm(texto)
  const me = lerCompetencia(t)
  if (me) return { tipo_pa: 'ME', periodo: me, rotulo: me }
  let m = /^(?:([1-4])\s*(?:o|º)?\s*t(?:ri(?:m(?:estre)?)?)?|t\s*([1-4]))\s*(?:\/|-|de)?\s*(\d{4})$/.exec(t.replace(/º/g, 'o'))
  if (m) {
    const tri = m[1] || m[2]
    return { tipo_pa: 'TR', periodo: `0${tri}/${m[3]}`, rotulo: `${tri}º trimestre de ${m[3]}` }
  }
  m = /^(\d{4})$/.exec(t)
  if (m) return { tipo_pa: 'AN', periodo: m[1], rotulo: `ano de ${m[1]}` }
  return null
}

// Código da receita: "2089", "2089-01", "2089 01", "208901"
function lerCodigo(texto) {
  const m = /^(\d{4})(?:\s*[-/ ]?\s*(\d{2}))?$/.exec(String(texto || '').trim())
  return m ? `${m[1]}-${m[2] || '01'}` : null
}

function perguntaEmpresa(fluxo, emps) {
  const cab = `${FLUXOS[fluxo].titulo}\nDe qual empresa?`
  if (emps.length <= MAX_LISTA) return `${cab}\n\n${lista(emps.map((e) => e.nome))}\n_Responda com o número ou digite parte do nome_${RODAPE}`
  return `${cab} Digite parte do nome ou do CNPJ.${RODAPE}`
}

function perguntaPagamento(s, hoje) {
  const cab = s.fluxo === 'das'
    ? `📅 Competência *${s.periodo}*`
    : `📅 Vencimento original *${dataBR(s.vencimento)}*`
  return `${cab}\nQual a data do pagamento? Multa e juros vão até ela.\n*1* · hoje (${dataBR(hoje)})\n_Ou digite a data, ex.: ${dataBR(hoje).slice(0, 5)}_${RODAPE}`
}

function previa(s, empresa) {
  const linhas = [`${FLUXOS[s.fluxo].titulo} — confira:`, `🏢 ${empresa.nome} (${cnpjBR(empresa.cnpj)})`]
  if (s.fluxo === 'das') linhas.push(`📅 Competência: ${s.periodo}`)
  else {
    linhas.push(`🔢 Receita: ${s.codigo}`, `📅 Período: ${s.periodo_rotulo}`, `💰 Principal: ${brl(s.valor)}`, `⏰ Vencimento original: ${dataBR(s.vencimento)}`)
  }
  linhas.push(`💸 Pagamento em: ${dataBR(s.pagamento)}`)
  return `${linhas.join('\n')}\n\n*1* · gerar a guia\n*2* · gerar e mandar para Documentos do cliente\n_Cada guia é uma consulta cobrada pelo SERPRO._${RODAPE}`
}

// Formulário do Sicalc (servicos.dadosDarf) a partir da conversa
const formDarf = (s) => ({
  codigo_receita: s.codigo, tipo_pa: s.tipo_pa, periodo: s.periodo, valor: s.valor, vencimento: s.vencimento,
  data_consolidacao: s.pagamento,
})

// Começo do fluxo (opção escolhida no menu)
function iniciar(fluxo, ctx) {
  const emps = empresasDo(fluxo, ctx.clientes)
  if (!emps.length) {
    return { estado: { etapa: 'menu' }, mensagens: [fluxo === 'das'
      ? '⚠️ Nenhuma empresa do Simples Nacional com CNPJ no cadastro.'
      : '⚠️ Nenhuma empresa com CNPJ no cadastro.'] }
  }
  return { estado: { etapa: 'g_empresa', fluxo }, mensagens: [perguntaEmpresa(fluxo, emps)] }
}

// Um passo dos fluxos de guia (estado.etapa começa com "g_"). Mesmo contrato de assistenteWhatsapp.passo:
// devolve { estado, mensagens, acao? }; acao: { tipo: 'guia', pedido }
//   pedido: { tipo: 'das'|'darf', cliente_id, empresa_nome, documentos, periodo, data_consolidacao, form? }
function passo(s, t, ctx) {
  const hoje = ctx.hoje
  const emps = empresasDo(s.fluxo, ctx.clientes)
  const empresa = () => emps.find((e) => e.id === s.cliente_id)
  const perdeu = () => ({ estado: { etapa: 'menu' }, mensagens: ['⚠️ Não achei mais essa empresa no cadastro. Mande *oi* para recomeçar.'] })

  switch (s.etapa) {
    case 'g_empresa': {
      // número: da lista mostrada (a busca anterior, ou todas se cabem numa lista)
      const mostradas = s.busca ? buscar(emps, s.busca) : (emps.length <= MAX_LISTA ? emps : [])
      let escolhida = null
      if (/^\d{1,2}$/.test(t) && mostradas.length) {
        escolhida = mostradas[Number(t) - 1] || null
        if (!escolhida) return { estado: s, mensagens: [`Número fora da lista. Responda de 1 a ${mostradas.length}.`] }
      } else {
        if (norm(t).length < 2) return { estado: s, mensagens: ['Digite pelo menos 2 letras do nome (ou parte do CNPJ).'] }
        const achadas = buscar(emps, t)
        if (!achadas.length) return { estado: s, mensagens: [`Não achei empresa com "${t.slice(0, 40)}"${s.fluxo === 'das' ? ' no Simples Nacional' : ''}. Tente outra parte do nome.`] }
        if (achadas.length > MAX_LISTA) return { estado: { ...s, busca: null }, mensagens: [`Achei ${achadas.length} empresas. Digite mais do nome para eu filtrar.`] }
        if (achadas.length > 1) {
          return { estado: { ...s, busca: t }, mensagens: [`Qual delas?\n\n${lista(achadas.map((e) => `${e.nome} _(${cnpjBR(e.cnpj)})_`))}${RODAPE}`] }
        }
        escolhida = achadas[0]
      }
      const novo = { etapa: s.fluxo === 'das' ? 'g_periodo' : 'g_codigo', fluxo: s.fluxo, cliente_id: escolhida.id }
      const cab = `🏢 *${escolhida.nome}*\n`
      if (s.fluxo === 'das') {
        return { estado: novo, mensagens: [`${cab}Qual a competência do DAS?\n*1* · ${mesAnterior(hoje)}\n_Ou digite MM/AAAA, ex.: 08/2026_\n_A declaração do PGDAS-D precisa estar transmitida._${RODAPE}`] }
      }
      return { estado: novo, mensagens: [`${cab}Qual o código da receita?\n_Ex.: 2089-01 (IRPJ presumido), 2372-01 (CSLL presumido), 8109-02 (PIS), 2172-01 (Cofins)_${RODAPE}`] }
    }

    case 'g_codigo': {
      if (!empresa()) return perdeu()
      const codigo = lerCodigo(t)
      if (!codigo) return { estado: s, mensagens: ['Não entendi o código. Digite os 4 números e, se tiver, a extensão: *2089-01*'] }
      return { estado: { ...s, etapa: 'g_periodo', codigo }, mensagens: [`🔢 Receita *${codigo}*\nQual o período de apuração?\n*1* · ${mesAnterior(hoje)} _(mensal)_\n_Ou digite: 08/2026 (mensal) · 3T/2026 (trimestral) · 2025 (anual)_${RODAPE}`] }
    }

    case 'g_periodo': {
      if (!empresa()) return perdeu()
      if (s.fluxo === 'das') {
        const periodo = /^1$/.test(t) ? mesAnterior(hoje) : lerCompetencia(t)
        if (!periodo) return { estado: s, mensagens: ['Não entendi a competência. Digite assim: *08/2026*'] }
        if (periodo.split('/').reverse().join('-') >= hoje.slice(0, 7)) return { estado: s, mensagens: ['A competência precisa ser de um mês já encerrado.'] }
        const novo = { ...s, etapa: 'g_pagamento', periodo }
        return { estado: novo, mensagens: [perguntaPagamento(novo, hoje)] }
      }
      const p = /^1$/.test(t) ? { tipo_pa: 'ME', periodo: mesAnterior(hoje), rotulo: mesAnterior(hoje) } : lerPeriodoDarf(t)
      if (!p) return { estado: s, mensagens: ['Não entendi o período. Digite assim: *08/2026* (mensal), *3T/2026* (trimestral) ou *2025* (anual).'] }
      return {
        estado: { ...s, etapa: 'g_valor', tipo_pa: p.tipo_pa, periodo: p.periodo, periodo_rotulo: p.rotulo },
        mensagens: [`📅 Período *${p.rotulo}*\nQual o valor do imposto (principal, sem multa e juros)?\n_Ex.: 1.250,00_${RODAPE}`],
      }
    }

    case 'g_valor': {
      if (!empresa()) return perdeu()
      const valor = parseValor(t.replace(/^r\$\s*/i, ''))
      if (!valor || !(Number(valor) > 0)) return { estado: s, mensagens: ['Não entendi o valor. Digite só o número, ex.: *1.250,00*'] }
      return { estado: { ...s, etapa: 'g_vencimento', valor: Number(valor).toFixed(2) }, mensagens: [`💰 ${brl(valor)}\nQual era o vencimento original?\n_Ex.: 20/10/2026_${RODAPE}`] }
    }

    case 'g_vencimento': {
      if (!empresa()) return perdeu()
      const vencimento = lerData(t, hoje, { passado: true })
      if (!vencimento) return { estado: s, mensagens: ['Não entendi a data. Digite assim: *20/10/2026*'] }
      const novo = { ...s, etapa: 'g_pagamento', vencimento }
      return { estado: novo, mensagens: [perguntaPagamento(novo, hoje)] }
    }

    case 'g_pagamento': {
      const e = empresa()
      if (!e) return perdeu()
      const pagamento = /^(?:1|hoje)$/.test(norm(t)) ? hoje : lerData(t, hoje)
      if (!pagamento) return { estado: s, mensagens: ['Não entendi a data. Digite assim: *' + dataBR(hoje).slice(0, 5) + '* (ou *1* para hoje).'] }
      if (pagamento < hoje) return { estado: s, mensagens: ['A data do pagamento não pode ser passada.'] }
      if (fimDeSemana(pagamento)) return { estado: s, mensagens: ['A data do pagamento cai no fim de semana; precisa ser dia útil. Digite outra.'] }
      const novo = { ...s, etapa: 'g_confirmar', pagamento }
      if (s.fluxo === 'darf') {
        try { servicos.dadosDarf(formDarf(novo)) } catch (err) { return { estado: { etapa: 'menu' }, mensagens: [`⚠️ ${err.message}. Mande *oi* para recomeçar.`] } }
      }
      return { estado: novo, mensagens: [previa(novo, e)] }
    }

    case 'g_confirmar': {
      const e = empresa()
      if (!e) return perdeu()
      const n = norm(t)
      const opcao = /^(?:1|sim|s|gerar|ok)$/.test(n) ? 1 : /^2$/.test(n) ? 2 : /^(?:nao|n)$/.test(n) ? 0 : -1
      if (opcao < 0) return { estado: s, mensagens: ['Responda *1* para gerar, *2* para gerar e mandar para Documentos, ou *voltar*.'] }
      if (opcao === 0) return { estado: null, mensagens: ['🚫 Ok, não gerei a guia.'] }
      const pedido = {
        tipo: s.fluxo, cliente_id: e.id, empresa_nome: e.nome, documentos: opcao === 2,
        periodo: s.periodo, data_consolidacao: s.pagamento,
        ...(s.fluxo === 'darf' ? { form: formDarf(s), periodo_rotulo: s.periodo_rotulo } : {}),
      }
      return { estado: null, mensagens: [], acao: { tipo: 'guia', pedido } }
    }

    default:
      return { estado: { etapa: 'menu' }, mensagens: [] }
  }
}

module.exports = { FLUXOS, iniciar, passo, empresasDo, buscar, lerData, lerCompetencia, lerPeriodoDarf, lerCodigo, mesAnterior }
