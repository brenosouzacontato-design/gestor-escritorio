// netlify/functions/lib/serpro/pgdas.js
//
// PGDAS-D pelo Integra Contador: catálogo de atividades e montagem/leitura da declaração mensal
// (TRANSDECLARACAO11). Só funções puras (testes em __tests__/pgdas.test.cjs).
// Documentação conferida em 14/12/2026 (entrada, dados de domínio, mensagens e schema.json):
// https://apicenter.estaleiro.serpro.gov.br/documentacao/api-integra-contador/pt/solucoes/integra-sn/pgdasd/
//
// Fora do que a tela cobre (fazer pelo portal): isenção/redução, exigibilidade suspensa, valor fixo
// de ICMS/ISS, imunidade, lançamento de ofício e empresa não optante.

const { ErroIntegra } = require('./integraContador')
const { competencia } = require('./servicos')

const servico = (operacao, idServico) => ({ operacao, idSistema: 'PGDASD', idServico, versaoSistema: '1.0' })
const SERVICOS_PGDAS = {
  declarar: servico('Declarar', 'TRANSDECLARACAO11'),
  indice: servico('Consultar', 'CONSDECLARACAO13'),
  ultima: servico('Consultar', 'CONSULTIMADECREC14'),
  porNumero: servico('Consultar', 'CONSDECREC15'),
}

const TRIBUTOS = { 1001: 'IRPJ', 1002: 'CSLL', 1004: 'COFINS', 1005: 'PIS', 1006: 'INSS/CPP', 1007: 'ICMS', 1008: 'IPI', 1010: 'ISS' }
const ST = [8, 'Substituição tributária']
const MONO = [9, 'Tributação monofásica']
const ANTEC = [10, 'Antecipação com encerramento']
const RET = [11, 'Retenção de ISS']
// PIS e COFINS andam juntos na tela; viram duas qualificações no pedido
const Q = {
  piscofins: { campo: 'piscofins', nome: 'PIS/COFINS', tributos: [1004, 1005], opcoes: [MONO, ST] },
  icms: { campo: 'icms', nome: 'ICMS', tributos: [1007], opcoes: [ST, ANTEC] },
  ipi: { campo: 'ipi', nome: 'IPI', tributos: [1008], opcoes: [ST, MONO] },
  iss: { campo: 'iss', nome: 'ISS', tributos: [1010], opcoes: [RET, ST] },
}

const ATIVIDADES = []
const grupo = (nome, itens) => itens.forEach(([id, texto, extra]) => ATIVIDADES.push({ id, grupo: nome, nome: texto, ...extra }))
const EXT = { exterior: true }
const OUTRO = 'sem retenção/ST de ISS, ISS devido a outro município'
const PROPRIO = 'sem retenção/ST de ISS, ISS devido ao próprio município'
const RETIDO = 'com retenção/ST de ISS'
const iss = (a, b, c, prefixo, extra = {}) => [
  [a, `${prefixo}${OUTRO}`, { ...extra, municipio: true }],
  [b, `${prefixo}${PROPRIO}`, extra],
  [c, `${prefixo}${RETIDO}`, { ...extra, qualificacoes: [Q.iss] }],
]

grupo('Revenda de mercadorias', [
  [1, 'Sem ST/monofásica/antecipação'],
  [2, 'Com ST/monofásica/antecipação', { qualificacoes: [Q.icms, Q.piscofins] }],
  [3, 'Para o exterior', EXT],
])
grupo('Venda de mercadorias industrializadas pelo contribuinte', [
  [4, 'Sem ST/monofásica/antecipação'],
  [5, 'Com ST/monofásica/antecipação', { qualificacoes: [Q.icms, Q.piscofins, Q.ipi] }],
  [6, 'Para o exterior', EXT],
])
grupo('Locação de bens móveis', [[7, 'Exceto para o exterior'], [8, 'Para o exterior', EXT]])
grupo('Prestação de serviços', [
  [9, 'Escritório contábil com ISS fixo em guia do município'],
  ...iss(10, 11, 12, 'Sujeito ao fator r, ', { fatorR: true }),
  ...iss(13, 14, 15, 'Anexo III, '),
  ...iss(16, 17, 18, 'Anexo IV, '),
])
grupo('Construção civil (7.02 e 7.05)', [...iss(19, 20, 21, 'Anexo III, '), ...iss(22, 23, 24, 'Anexo IV, ')])
grupo('Transporte coletivo municipal de passageiros', iss(25, 26, 27, ''))
grupo('Serviços para o exterior', [
  [28, 'Escritório contábil com ISS fixo', EXT],
  [29, 'Sujeito ao fator r', { ...EXT, fatorR: true }],
  [30, 'Anexo III', EXT], [31, 'Anexo IV', EXT],
  [32, 'Construção civil, Anexo III', EXT], [33, 'Construção civil, Anexo IV', EXT],
])
grupo('Comunicação e transporte intermunicipal/interestadual', [
  [34, 'Transporte sem ST de ICMS', { uf: true }],
  [35, 'Transporte com ST de ICMS', { uf: true, qualificacoes: [Q.icms] }],
  [36, 'Comunicação sem ST de ICMS', { uf: true }],
  [37, 'Comunicação com ST de ICMS', { uf: true, qualificacoes: [Q.icms] }],
  [38, 'Transporte para o exterior', EXT], [39, 'Comunicação para o exterior', EXT],
])
grupo('IPI e ISS simultâneos', [...iss(40, 41, 42, ''), [43, 'Para o exterior', EXT]])

const POR_ID = new Map(ATIVIDADES.map((a) => [a.id, a]))
const UFS = 'AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO'.split(' ')

const erro = (msg) => new ErroIntegra(msg, { status: 400 })
const digitos = (v) => String(v ?? '').replace(/\D/g, '')
const reais = (c) => c / 100
const brl = (c) => reais(c).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const vazio = (v) => v === null || v === undefined || v === ''

// Só aceita number (a tela manda em reais): texto "1.234" seria ambíguo. → centavos
function centavos(v, campo) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 99999999.99) throw erro(`${campo}: valor inválido`)
  const c = Math.round(v * 100)
  if (Math.abs(v * 100 - c) > 1e-4) throw erro(`${campo}: use no máximo duas casas decimais`)
  return c
}

// "11/2026" → 202611, conferindo que o mês já terminou
function periodoApuracao(periodo, agora = new Date()) {
  const c = competencia(periodo, 'Período de apuração')
  const pa = Number(`${c.ano}${c.mes}`)
  const br = new Date(agora.getTime() - 3 * 3600e3) // Brasília
  if (pa >= br.getUTCFullYear() * 100 + br.getUTCMonth() + 1) throw erro('O período de apuração ainda não terminou')
  if (pa < 201801) throw erro('O PGDAS-D do Integra Contador vale a partir de 01/2018')
  return pa
}

// 202601 → [202501 … 202512]
function dozeAnteriores(pa) {
  const indice = Math.floor(pa / 100) * 12 + (pa % 100) - 1
  return Array.from({ length: 12 }, (_, i) => { const x = indice - 12 + i; return Math.floor(x / 12) * 100 + (x % 12) + 1 })
}

// A partir de 11/2026 a Receita pede também a folha do próprio mês declarado (MSG_ISN_029 e 071)
const PA_FOLHA_DO_MES = 202611
const mesesFolha = (pa) => (pa >= PA_FOLHA_DO_MES ? [...dozeAnteriores(pa), pa] : dozeAnteriores(pa))

function montarParcela(p, at, onde) {
  const valor = centavos(p.valor, onde)
  if (valor === 0) throw erro(`${onde}: informe um valor maior que zero ou retire a linha`)
  const r = { valor: reais(valor), codigoOutroMunicipio: null, outraUf: null, isencoes: null, reducoes: null, qualificacoesTributarias: null, exigibilidadesSuspensas: null }
  const uf = String(p.uf || '').trim().toUpperCase()
  if (uf && !UFS.includes(uf)) throw erro(`${onde}: UF inválida`)
  if (at.municipio) {
    const cod = digitos(p.municipio)
    if (!/^\d{4}$/.test(cod) || !uf) throw erro(`${onde}: informe a UF e o código do município (4 dígitos, tabela TOM da Receita)`)
    r.codigoOutroMunicipio = Number(cod); r.outraUf = uf
  } else if (at.uf && uf) r.outraUf = uf
  if (at.qualificacoes) {
    const qs = []
    for (const q of at.qualificacoes) {
      const id = Number((p.qualificacoes || {})[q.campo]) || 0
      if (!id) continue
      if (!q.opcoes.some(([o]) => o === id)) throw erro(`${onde}: opção inválida para ${q.nome}`)
      for (const codigoTributo of q.tributos) qs.push({ codigoTributo, id })
    }
    if (!qs.length) throw erro(`${onde}: diga qual tributo tem ST, monofásica, antecipação ou retenção`)
    r.qualificacoesTributarias = qs
  }
  return { valor, r }
}

// Lista de meses digitados → só os preenchidos, sem mês repetido nem fora dos aceitos
function meses(lista, aceitos, nome, campos) {
  const validos = new Set(aceitos)
  const vistos = new Set()
  return (Array.isArray(lista) ? lista : []).filter((x) => campos.some((c) => !vazio(x[c]))).map((x) => {
    const m = Number(x.pa)
    if (!validos.has(m) || vistos.has(m)) throw erro(`${nome}: mês inválido (${x.pa})`)
    vistos.add(m)
    return { pa: m, ...Object.fromEntries(campos.map((c) => [c, reais(centavos(vazio(x[c]) ? 0 : x[c], `${nome} ${x.pa}`))])) }
  }).sort((a, b) => a.pa - b.pa)
}

// form: { periodo 'MM/AAAA', faturamento, competencia_interno?, competencia_externo? (só regime de caixa),
//   estabelecimentos: [{ cnpj, atividades: [{ id, parcelas: [{ valor, uf?, municipio?, qualificacoes? { icms: 8 } }] }] }],
//   receitas_anteriores?: [{ pa, interno, externo }], folhas?: [{ pa, valor }] }
// → { pa, faturamento, dados, avisos }: `dados` pronto para simular (sem transmitir)
function montarDeclaracao(form, { cnpj, regime = 'competencia', tipo = 1, agora } = {}) {
  const f = form || {}
  const pa = periodoApuracao(f.periodo, agora)
  const total = centavos(f.faturamento, 'Faturamento')
  const matriz = digitos(cnpj)
  const raiz = matriz.slice(0, 8)
  const cnpjs = new Set()
  let interno = 0; let externo = 0; let fatorR = false

  const estabelecimentos = (Array.isArray(f.estabelecimentos) ? f.estabelecimentos : []).map((e) => {
    const c = digitos(e.cnpj)
    if (c.length !== 14 || c.slice(0, 8) !== raiz) throw erro(`Estabelecimento ${e.cnpj || '(vazio)'}: o CNPJ não é desta empresa`)
    if (cnpjs.has(c)) throw erro(`Estabelecimento ${e.cnpj} repetido`)
    cnpjs.add(c)
    const ids = new Set()
    const atividades = (e.atividades || []).map((a) => {
      const at = POR_ID.get(Number(a.id))
      if (!at) throw erro('Escolha a atividade em todas as linhas')
      const onde = `${at.grupo} · ${at.nome}`
      if (ids.has(at.id)) throw erro(`${onde}: atividade repetida; use "dividir" dentro da mesma atividade`)
      ids.add(at.id)
      const partes = (a.parcelas || []).map((p) => montarParcela(p, at, onde))
      if (!partes.length) throw erro(`${onde}: sem valor`)
      const soma = partes.reduce((s, p) => s + p.valor, 0)
      if (at.exterior) externo += soma; else interno += soma
      if (at.fatorR) fatorR = true
      return { idAtividade: at.id, valorAtividade: reais(soma), receitasAtividade: partes.map((p) => p.r) }
    })
    return { cnpjCompleto: c, atividades: atividades.length ? atividades : null }
  })
  if (!cnpjs.has(matriz)) throw erro('Falta o estabelecimento da matriz')
  if (interno + externo !== total) throw erro(`A segregação soma ${brl(interno + externo)}, mas o faturamento informado é ${brl(total)}`)

  const caixa = regime === 'caixa'
  const compInterno = caixa ? centavos(f.competencia_interno, 'Receita de competência (mercado interno)') : interno
  const compExterno = caixa ? centavos(vazio(f.competencia_externo) ? 0 : f.competencia_externo, 'Receita de competência (exterior)') : externo
  const folhas = meses(f.folhas, mesesFolha(pa), 'Folha de salários', ['valor'])
  const receitas = meses(f.receitas_anteriores, dozeAnteriores(pa), 'Receita bruta anterior', ['interno', 'externo'])

  const avisos = []
  if (pa >= PA_FOLHA_DO_MES && !folhas.some((x) => x.pa === pa)) {
    avisos.push('A folha de salários do mês declarado ficou em branco e não foi enviada. Se não houve folha, digite 0,00.')
  }
  if (fatorR && folhas.filter((x) => x.pa !== pa).length < 12) {
    avisos.push('Fator r: nos meses anteriores deixados em branco, vale a folha que a Receita já tem de declarações passadas.')
  }
  return {
    pa, faturamento: reais(total), avisos,
    dados: {
      cnpjCompleto: matriz, pa, indicadorTransmissao: false, indicadorComparacao: false,
      declaracao: {
        tipoDeclaracao: tipo,
        receitaPaCompetenciaInterno: reais(compInterno), receitaPaCompetenciaExterno: reais(compExterno),
        receitaPaCaixaInterno: caixa ? reais(interno) : null, receitaPaCaixaExterno: caixa ? reais(externo) : null,
        valorFixoIcms: null, valorFixoIss: null,
        receitasBrutasAnteriores: receitas.length ? receitas.map((r) => ({ pa: r.pa, valorInterno: r.interno, valorExterno: r.externo })) : null,
        folhasSalario: folhas.length ? folhas : null,
        naoOptante: null, estabelecimentos,
      },
      valoresParaComparacao: null,
    },
  }
}

// O mesmo pedido simulado, agora para valer: a Receita só aceita se calcular os mesmos centavos.
const paraTransmitir = (pedido, valores) => ({ ...pedido, indicadorTransmissao: true, indicadorComparacao: true, valoresParaComparacao: valores || [] })

// O que se guarda para o mês seguinte: estabelecimentos e atividades, com a parte de cada um no total
function modeloDe(form) {
  return {
    estabelecimentos: (form.estabelecimentos || []).map((e) => ({
      cnpj: digitos(e.cnpj),
      atividades: (e.atividades || []).map((a) => ({
        id: Number(a.id),
        parcelas: (a.parcelas || []).map(({ valor, uf, municipio, qualificacoes }) => ({
          parte: form.faturamento > 0 ? valor / form.faturamento : 0, uf: uf || '', municipio: municipio || '', qualificacoes: qualificacoes || {},
        })),
      })),
    })),
  }
}

function pdfDe(b64) {
  if (!b64 || typeof b64 !== 'string') return null
  const buf = Buffer.from(b64, 'base64')
  return buf.subarray(0, 4).toString('latin1') === '%PDF' ? buf : null
}
// "20261214153000" (Brasília) → ISO
const dataHora = (v) => {
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}-03:00` : null
}
const primeiro = (d) => (Array.isArray(d) ? d[0] : d) || {}

// Resposta da simulação e da transmissão (PDF ausente ou ilegível vira null: dá para buscar depois)
function resultadoDeclaracao(dados) {
  const d = primeiro(dados)
  if (!Array.isArray(d.valoresDevidos) && !d.idDeclaracao) throw new ErroIntegra('O SERPRO não devolveu o cálculo da declaração.')
  const valores = (d.valoresDevidos || []).map((v) => ({ codigoTributo: Number(v.codigoTributo), valor: Number(v.valor) }))
  return {
    numero: d.idDeclaracao ? String(d.idDeclaracao) : null,
    transmitida_em: dataHora(d.dataHoraTransmissao),
    valores, total: valores.reduce((s, v) => s + Math.round(v.valor * 100), 0) / 100,
    pdfs: { declaracao: pdfDe(d.declaracao), recibo: pdfDe(d.recibo), maed: pdfDe(d.notificacaoMaed), darf_maed: pdfDe(d.darf) },
  }
}

// CONSULTIMADECREC14 e CONSDECREC15
function resultadoConsulta(dados) {
  const d = primeiro(dados)
  if (!d.numeroDeclaracao) throw new ErroIntegra('A Receita não tem declaração entregue para esse período.', { status: 404 })
  const m = d.maed || {}
  return {
    numero: String(d.numeroDeclaracao),
    pdfs: { declaracao: pdfDe((d.declaracao || {}).pdf), recibo: pdfDe((d.recibo || {}).pdf), maed: pdfDe(m.pdfNotificacao), darf_maed: pdfDe(m.pdfDarf) },
  }
}

// CONSDECLARACAO13 por período → a declaração mais recente { numero, transmitida_em } ou null
function ultimaDoIndice(dados, pa) {
  const d = primeiro(dados)
  const periodos = [...(Array.isArray(d.periodos) ? d.periodos : []), ...(d.periodo ? [d.periodo] : [])].filter((p) => Number(p.periodoApuracao) === pa)
  const decs = periodos.flatMap((p) => p.operacoes || []).map((o) => o.indiceDeclaracao).filter((i) => i && i.numeroDeclaracao)
    .sort((a, b) => String(b.dataHoraTransmissao).localeCompare(String(a.dataHoraTransmissao)))
  return decs.length ? { numero: String(decs[0].numeroDeclaracao), transmitida_em: dataHora(decs[0].dataHoraTransmissao) } : null
}

const semDeclaracao = (e) => /MSG_ISN_027/.test(JSON.stringify([e.message, e.mensagens]))
// Recusa clara da Receita (nada foi gravado) × resposta que não chegou (pode ter sido transmitida)
const recusaClara = (e) => e.status >= 400 && e.status < 500 && e.status !== 408

module.exports = {
  SERVICOS_PGDAS, TRIBUTOS, ATIVIDADES, periodoApuracao, dozeAnteriores, mesesFolha, montarDeclaracao, paraTransmitir, modeloDe,
  resultadoDeclaracao, resultadoConsulta, ultimaDoIndice, semDeclaracao, recusaClara,
}
