const { test } = require('node:test')
const assert = require('node:assert')
const p = require('../pgdas')
const em = require('../emissao')
const { ErroIntegra } = require('../integraContador')

const CNPJ = '11222333000181'
const AGORA = new Date('2026-12-14T15:00:00Z')
const opc = { cnpj: CNPJ, agora: AGORA }
const PDF = Buffer.from('%PDF-1.4 teste').toString('base64')
const folhas = (pa, valor = 0) => p.mesesFolha(pa).map((m) => ({ pa: m, valor }))
const form = (atividades, extra = {}) => ({ periodo: '11/2026', faturamento: 1000, folhas: folhas(202611), estabelecimentos: [{ cnpj: CNPJ, atividades }], ...extra })
const um = (id, valor = 1000, extra = {}) => ({ id, parcelas: [{ valor, ...extra }] })

test('catálogo: as 43 atividades do domínio, sem repetir', () => {
  assert.deepStrictEqual(p.ATIVIDADES.map((a) => a.id).sort((a, b) => a - b), Array.from({ length: 43 }, (_, i) => i + 1))
})

test('período: mês corrente não pode; 12 meses anteriores viram o ano', () => {
  assert.strictEqual(p.periodoApuracao('11/2026', AGORA), 202611)
  assert.throws(() => p.periodoApuracao('12/2026', AGORA), /não terminou/)
  // 01/01 02h UTC ainda é dezembro em Brasília
  assert.throws(() => p.periodoApuracao('12/2026', new Date('2027-01-01T02:00:00Z')), /não terminou/)
  const m = p.dozeAnteriores(202603)
  assert.deepStrictEqual([m[0], m[9], m[10], m[11], m.length], [202503, 202512, 202601, 202602, 12])
})

test('pedido: simula sem transmitir, receitas internas e externas, chaves do schema', () => {
  const { dados } = p.montarDeclaracao(form([um(1, 699.9), um(3, 300.1)]), opc)
  assert.strictEqual(dados.indicadorTransmissao, false)
  const d = dados.declaracao
  assert.deepStrictEqual([d.receitaPaCompetenciaInterno, d.receitaPaCompetenciaExterno, d.receitaPaCaixaInterno], [699.9, 300.1, null])
  assert.deepStrictEqual(Object.keys(d).sort(), ['estabelecimentos', 'folhasSalario', 'naoOptante', 'receitaPaCaixaExterno', 'receitaPaCaixaInterno',
    'receitaPaCompetenciaExterno', 'receitaPaCompetenciaInterno', 'receitasBrutasAnteriores', 'tipoDeclaracao', 'valorFixoIcms', 'valorFixoIss'])
  const t = p.paraTransmitir(dados, [{ codigoTributo: 1001, valor: 1 }])
  assert.deepStrictEqual([t.indicadorTransmissao, t.indicadorComparacao, t.valoresParaComparacao.length], [true, true, 1])
  assert.strictEqual(dados.indicadorTransmissao, false)
})

test('segregação: soma em centavos, atividade dividida e qualificações', () => {
  const at = { id: 2, parcelas: [{ valor: 0.1, qualificacoes: { icms: 8, piscofins: 9 } }, { valor: 0.2, qualificacoes: { icms: 8 } }] }
  const [a] = p.montarDeclaracao(form([at], { faturamento: 0.3 }), opc).dados.declaracao.estabelecimentos[0].atividades
  assert.strictEqual(a.valorAtividade, 0.3)
  assert.deepStrictEqual(a.receitasAtividade[0].qualificacoesTributarias, [{ codigoTributo: 1007, id: 8 }, { codigoTributo: 1004, id: 9 }, { codigoTributo: 1005, id: 9 }])
  assert.throws(() => p.montarDeclaracao(form([um(1, 999.99)]), opc), /soma R\$.999,99/)
  assert.throws(() => p.montarDeclaracao(form([um(2)]), opc), /qual tributo/)
  assert.throws(() => p.montarDeclaracao(form([um(1, 500), um(1, 500)]), opc), /repetida/)
  assert.throws(() => p.montarDeclaracao(form([um(12, 1000, { qualificacoes: { iss: 9 } })]), opc), /opção inválida/)
  assert.throws(() => p.montarDeclaracao(form([um(1, '1.000')], { }), opc), /valor inválido/)
})

test('ISS em outro município: exige UF e código TOM', () => {
  assert.throws(() => p.montarDeclaracao(form([um(13)]), opc), /código do município/)
  const r = p.montarDeclaracao(form([um(13, 1000, { uf: 'df', municipio: '9701' })]), opc).dados.declaracao.estabelecimentos[0].atividades[0].receitasAtividade[0]
  assert.deepStrictEqual([r.outraUf, r.codigoOutroMunicipio], ['DF', 9701])
})

test('sem movimento, caixa, filial de outra empresa', () => {
  const s = p.montarDeclaracao(form([], { faturamento: 0 }), opc).dados.declaracao
  assert.deepStrictEqual([s.receitaPaCompetenciaInterno, s.estabelecimentos], [0, [{ cnpjCompleto: CNPJ, atividades: null }]])
  const c = p.montarDeclaracao(form([um(14)], { competencia_interno: 1500 }), { ...opc, regime: 'caixa' }).dados.declaracao
  assert.deepStrictEqual([c.receitaPaCompetenciaInterno, c.receitaPaCaixaInterno, c.receitaPaCaixaExterno], [1500, 1000, 0])
  assert.throws(() => p.montarDeclaracao(form([um(14)]), { ...opc, regime: 'caixa' }), /competência/)
  const f = form([um(14)]); f.estabelecimentos.push({ cnpj: '99888777000166', atividades: [] })
  assert.throws(() => p.montarDeclaracao(f, opc), /não é desta empresa/)
})

test('folha: mês em branco não vira zero e gera aviso; zero digitado vai', () => {
  const m = p.montarDeclaracao(form([um(11)], { folhas: [{ pa: 202610, valor: 0 }, { pa: 202609, valor: '' }] }), opc)
  assert.deepStrictEqual(m.dados.declaracao.folhasSalario, [{ pa: 202610, valor: 0 }])
  assert.strictEqual(m.avisos.length, 2)
  assert.strictEqual(p.montarDeclaracao(form([um(11)]), opc).avisos.length, 0)
  // desde 11/2026 vai também a folha do próprio mês; antes disso ela não é aceita
  const doMes = p.montarDeclaracao(form([um(14)], { folhas: [{ pa: 202611, valor: 3000 }] }), opc)
  assert.deepStrictEqual([doMes.dados.declaracao.folhasSalario, doMes.avisos], [[{ pa: 202611, valor: 3000 }], []])
  assert.throws(() => p.montarDeclaracao(form([um(11)], { periodo: '10/2026', folhas: [{ pa: 202610, valor: 1 }] }), opc), /mês inválido/)
  assert.throws(() => p.resultadoConsulta(null), /não tem declaração entregue/)
})

test('respostas: transmissão, índice e tipo de erro', () => {
  const r = p.resultadoDeclaracao([{ idDeclaracao: '00000000202104001', dataHoraTransmissao: '20220803044803', valoresDevidos: [{ codigoTributo: 1001, valor: 0.1 }, { codigoTributo: 1002, valor: 0.2 }], declaracao: PDF, recibo: 'lixo', notificacaoMaed: null }])
  assert.deepStrictEqual([r.numero, r.total, r.transmitida_em, !!r.pdfs.declaracao, r.pdfs.recibo], ['00000000202104001', 0.3, '2022-08-03T04:48:03-03:00', true, null])
  const op = (n, h) => ({ indiceDeclaracao: { numeroDeclaracao: n, dataHoraTransmissao: h } })
  const periodo = { periodoApuracao: 202611, operacoes: [op('1', 20261201100000), op('2', 20261202100000), { indiceDas: {} }] }
  assert.strictEqual(p.ultimaDoIndice({ periodo }, 202611).numero, '2')
  assert.strictEqual(p.ultimaDoIndice({ periodos: [periodo] }, 202610), null)
  assert.ok(p.recusaClara(new ErroIntegra('x', { status: 400 })))
  for (const status of [null, 408, 500, 504]) assert.ok(!p.recusaClara(new ErroIntegra('x', { status })))
})

// ---------------------------------------------------------------- fluxo, com banco e SERPRO de mentira
function bancoFalso() {
  const t = { simples_empresas: [{ cliente_id: 'c', regime: 'competencia' }], simples_declaracoes: [], documentos: [], integra_guias: [], obrigacoes: [], etapas_obrigacao: [], historico_obrigacao: [], dados_gerenciais_simples: [] }
  let n = 0
  const from = (nome) => {
    const filtros = []; let op = 'select'; let corpo
    const casa = () => t[nome].filter((l) => filtros.every((f) => f(l)))
    const rodar = () => {
      if (op === 'insert') { const l = { id: `d${++n}`, status: 'simulada', arquivos: {}, documentos: {}, ...corpo }; t[nome].push(l); return [{ ...l }] }
      const ls = casa(); if (op === 'update') ls.forEach((l) => Object.assign(l, corpo)); return ls.map((l) => ({ ...l }))
    }
    const q = {
      select: () => q, order: () => q, limit: () => q, eq: (c, v) => { filtros.push((l) => l[c] === v); return q },
      neq: (c, v) => { filtros.push((l) => l[c] !== v); return q }, in: (c, v) => { filtros.push((l) => v.includes(l[c])); return q },
      is: (c, v) => { filtros.push((l) => (l[c] ?? null) === v); return q },
      insert: (v) => { op = 'insert'; corpo = v; return q }, update: (v) => { op = 'update'; corpo = v; return q },
      maybeSingle: async () => ({ data: rodar()[0] || null, error: null }),
      then: (a, b) => Promise.resolve({ data: rodar(), error: null }).then(a, b),
    }
    return q
  }
  return { t, from, storage: { from: () => ({ upload: async () => ({ error: null }), download: async () => ({ data: { arrayBuffer: async () => new ArrayBuffer(4) } }) }) } }
}

const ID = '00000000-0000-4000-8000-000000000001'
function preparar(responder) {
  const originais = { empresa: em.empresa, chamar: em.chamar }
  const chamadas = []
  em.empresa = async () => ({ id: 'c', nome: 'EMPRESA TESTE', cnpj: CNPJ })
  em.chamar = async (_sb, _id, s, _cnpj, dados) => { chamadas.push({ s: s.idServico, dados }); return responder(s.idServico, dados) }
  const { ACOES } = require('../pgdasDeclaracao')
  const sb = bancoFalso()
  return { sb, chamadas, ACOES, desfazer: () => Object.assign(em, originais) }
}
const semDecl = () => { throw new ErroIntegra('MSG_ISN_027', { status: 400 }) }
const entrada = () => form([um(14)], { periodo: '10/2026', folhas: [] })
const valores = [{ codigoTributo: 1001, valor: 60 }]

async function simulada(x) {
  const { declaracao } = await x.ACOES.pgdas_simular(x.sb, { cliente_id: 'c', form: entrada() }, 'eu')
  x.sb.t.simples_declaracoes[0].id = ID
  return declaracao
}

test('fluxo: simula, transmite o mesmo pedido uma vez só e guarda os PDFs', async () => {
  const x = preparar((s, d) => {
    if (s === 'CONSDECLARACAO13') return semDecl()
    return d.indicadorTransmissao ? { idDeclaracao: '123', valoresDevidos: valores, declaracao: PDF, recibo: PDF } : { valoresDevidos: valores }
  })
  try {
    const d = await simulada(x)
    assert.deepStrictEqual([d.status, d.tipo, d.total], ['simulada', 1, 60])
    const r = await x.ACOES.pgdas_transmitir(x.sb, { id: ID }, 'eu')
    assert.deepStrictEqual([r.declaracao.status, r.declaracao.numero_declaracao, Object.keys(r.declaracao.arquivos)], ['transmitida', '123', ['declaracao', 'recibo']])
    const [sim, tra] = x.chamadas.filter((c) => c.s === 'TRANSDECLARACAO11').map((c) => c.dados)
    assert.deepStrictEqual(tra.declaracao, sim.declaracao)
    assert.deepStrictEqual(tra.valoresParaComparacao, valores)
    await assert.rejects(x.ACOES.pgdas_transmitir(x.sb, { id: ID }, 'eu'), /já foi enviada/)
  } finally { x.desfazer() }
})

test('fluxo: recusa volta para simulada; sem resposta fica incerta até conferir', async () => {
  let falha = new ErroIntegra('diferença', { status: 400 }); let indice = semDecl
  const x = preparar((s, d) => {
    if (s === 'CONSDECLARACAO13') return indice()
    if (s === 'CONSDECREC15') return { numeroDeclaracao: '77', declaracao: { pdf: PDF }, recibo: { pdf: PDF } }
    if (d.indicadorTransmissao) throw falha
    return { valoresDevidos: valores }
  })
  try {
    await simulada(x)
    const l = x.sb.t.simples_declaracoes[0]
    const a = await x.ACOES.pgdas_transmitir(x.sb, { id: ID }, 'eu')
    assert.deepStrictEqual([a.recusada, l.status], [true, 'simulada'])
    falha = new ErroIntegra('ETIMEDOUT')
    await x.ACOES.pgdas_transmitir(x.sb, { id: ID }, 'eu')
    assert.strictEqual(l.status, 'incerta')
    await assert.rejects(x.ACOES.pgdas_transmitir(x.sb, { id: ID }, 'eu'), /já foi enviada/)
    await assert.rejects(x.ACOES.pgdas_conferir(x.sb, { id: ID }), /dois minutos/)
    l.envio_iniciado_em = '2026-01-01T00:00:00Z'
    indice = () => ({ periodo: { periodoApuracao: 202610, operacoes: [{ indiceDeclaracao: { numeroDeclaracao: '77', dataHoraTransmissao: 20261214100000 } }] } })
    const c = await x.ACOES.pgdas_conferir(x.sb, { id: ID })
    assert.deepStrictEqual([c.entregue, c.declaracao.status, c.declaracao.numero_declaracao, Object.keys(c.declaracao.arquivos).length], [true, 'transmitida', '77', 2])
  } finally { x.desfazer() }
})

test('baixa: anexa na atividade PGDAS do mês e só conclui com tudo pronto', async () => {
  const x = preparar(() => ({}))
  const enviarOriginal = em.enviarParaDocumentos
  const { t } = x.sb
  em.enviarParaDocumentos = async () => { t.documentos.push({ id: 'doc-das' }); return 'doc-das' }
  t.simples_declaracoes = [{ id: ID, cliente_id: 'c', pa: 202611, status: 'transmitida', ambiente: 'producao', total: '681.11', numero_declaracao: '9', arquivos: { declaracao: 'a', recibo: 'b' }, documentos: {}, guia_id: null }]
  t.obrigacoes = [
    { id: 'o1', cliente_id: 'c', titulo: 'PGDAS', tipo: 'PGDAS', competencia: '11/2026', status: 'pendente' },
    { id: 'o2', cliente_id: 'c', titulo: 'RECALCULO PGDAS', tipo: 'RECALCULO PGDAS', competencia: '11/2026', status: 'pendente' },
    { id: 'o3', cliente_id: 'c', titulo: 'PGDAS', tipo: 'PGDAS', competencia: '10/2026', status: 'pendente' },
  ]
  t.etapas_obrigacao = [{ id: 'e1', obrigacao_id: 'o1', status: 'em_andamento' }, { id: 'e3', obrigacao_id: 'o3', status: 'em_andamento' }]
  try {
    const sem = await x.ACOES.pgdas_baixar(x.sb, { id: ID }, 'eu')
    assert.deepStrictEqual([sem.baixada, t.obrigacoes[0].status, t.documentos.length], [false, 'pendente', 2])
    assert.match(sem.avisos.join(), /Falta gerar o DAS/)

    t.simples_declaracoes[0].guia_id = 'g'
    const r = await x.ACOES.pgdas_baixar(x.sb, { id: ID }, 'eu')
    assert.deepStrictEqual([r.baixada, r.avisos], [true, []])
    assert.deepStrictEqual(t.obrigacoes.map((o) => o.status), ['concluido', 'pendente', 'pendente'])
    assert.deepStrictEqual(t.etapas_obrigacao.map((e) => e.status), ['concluido', 'em_andamento'])
    assert.deepStrictEqual(t.documentos.map((d) => [d.obrigacao_id, d.painel_exibicao]), [['o1', 'oculto'], ['o1', 'oculto'], ['o1', 'guia']])

    const [l] = (await x.ACOES.pgdas_listar(x.sb, { cliente_id: 'c' })).declaracoes
    assert.deepStrictEqual([l.anexada, l.atividade.id, l.atividade.status], [true, 'o1', 'concluido'])
    assert.strictEqual(l.no_painel, null)
    t.dados_gerenciais_simples = [{ cliente_id: 'c', competencia: '11/2026', storage_path: 'a', rbt12: 1 }]
    assert.strictEqual((await x.ACOES.pgdas_listar(x.sb, { cliente_id: 'c' })).declaracoes[0].no_painel, 'completo')
    await x.ACOES.pgdas_baixar(x.sb, { id: ID }, 'eu') // repetir não duplica
    assert.strictEqual(t.documentos.length, 3)

    t.obrigacoes = []
    const nada = await x.ACOES.pgdas_baixar(x.sb, { id: ID }, 'eu')
    assert.deepStrictEqual([nada.baixada, nada.avisos.length], [false, 1])
  } finally { em.enviarParaDocumentos = enviarOriginal; x.desfazer() }
})

test('empresa fora da lista é recusada pelo servidor', async () => {
  const x = preparar(() => ({}))
  x.sb.t.simples_empresas = []
  try {
    await assert.rejects(x.ACOES.pgdas_simular(x.sb, { cliente_id: 'c', form: entrada() }, 'eu'), /não está liberada/)
    assert.strictEqual(x.chamadas.length, 0)
  } finally { x.desfazer() }
})
