// Fluxo de emissão contra uma Sefin simulada. Nada sai da máquina. Mesmos cenários de tests/test_emissao.py.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const { RepositorioMemoria } = require('../repositorio')
const { criarLote, copiarNota, definirCompetencia, atualizarNota, totais, NotaNaoEditavel } = require('../lotes')
const { criarEmissor, EmissaoBloqueada } = require('../emissor')
const { criarCliente, ErroRede, comprimir, descomprimir } = require('../sefin')
const { lerPfx } = require('../certificado')
const { verificar } = require('../assinatura')
const { lerElemento } = require('../xml')

const G = path.join(__dirname, 'golden')
const cert = lerPfx(fs.readFileSync(path.join(G, 'teste.pfx')), 'teste')
const GABARITO = fs.readFileSync(path.join(G, 'gabarito_dps.xml'), 'utf8')
const HOJE = '2026-10-15'
const CHAVE = '31546062247619250000178000000000001326100000000001'
const nfseXml = (n = '13') => `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${CHAVE}"><nNFSe>${n}</nNFSe></infNFSe></NFSe>`

const EMPRESA = {
  cliente_id: 'cli-1', ambiente: 'homologacao', serie_dps: '900', codigo_municipio: '3154606', cnpj: '47619250000178',
  regra_competencia: 'mes_do_atendimento', servico_padrao: { cTribNac: '041201', tribISSQN: '1', tpRetISSQN: '1', regApIBSCBSSN: '1', cAtvSN: '7', cNBS: '123012300', cIndOp: '030101', CST: '200', cClassTrib: '200028' },
  campos_obrigatorios: ['nome', 'cpf', 'data', 'valor', 'descricao', 'endereco'], gabarito_xml: GABARITO,
}

// Sefin falsa: cada item do roteiro é 'ok', 'timeout', 'timeout_depois_de_gerar' ou [status, json]
function sefinFalsa() {
  const s = { post: [], getDps: [], enviados: [], chamadas: [], emitidas: {} }
  s.transporte = async (metodo, caminho, corpo) => {
    s.chamadas.push(`${metodo} ${caminho.split('/').slice(0, 2).join('/')}`)
    if (metodo === 'POST' && caminho === '/nfse') {
      const xml = descomprimir(corpo.dpsXmlGZipB64).toString('utf8')
      s.enviados.push(xml)
      const id = xml.match(/Id="(DPS\d+)"/)[1]
      const acao = s.post.length ? s.post.shift() : 'ok'
      if (acao === 'ok' || acao === 'timeout_depois_de_gerar') s.emitidas[id] = CHAVE
      if (typeof acao === 'string' && acao.startsWith('timeout')) throw new ErroRede('ETIMEDOUT: timeout simulado')
      if (acao === 'ok') return { status: 201, dados: { chaveAcesso: CHAVE, idDps: id, nfseXmlGZipB64: comprimir(nfseXml()) }, texto: '' }
      return { status: acao[0], dados: acao[1], texto: JSON.stringify(acao[1]) }
    }
    if (metodo === 'GET' && caminho.startsWith('/dps/')) {
      if (s.getDps.length && s.getDps.shift() === 'timeout') throw new ErroRede('ECONNRESET: sem conexão')
      const id = caminho.split('/')[2]
      if (s.emitidas[id]) return { status: 200, dados: { chaveAcesso: s.emitidas[id] }, texto: '' }
      return { status: 404, dados: { erro: { codigo: 'E2404', descricao: 'Não foi gerada uma NFS-e' } }, texto: '' }
    }
    if (metodo === 'GET' && caminho.startsWith('/nfse/')) return { status: 200, dados: { nfseXmlGZipB64: comprimir(s.nfseConsultada || nfseXml()) }, texto: '' }
    return { status: 404, dados: {}, texto: '' }
  }
  return s
}

async function ambiente() {
  const repo = new RepositorioMemoria({ empresas: [EMPRESA] })
  const sefin = sefinFalsa()
  const cliente = criarCliente({ tls: null, ambiente: 'homologacao', transporte: sefin.transporte })
  const emissor = criarEmissor({ repo, empresa: EMPRESA, certificado: cert, cliente, usuario: 'teste@x' })
  const lote = await criarLote(repo, {
    empresa: EMPRESA, origem: 'colado', hoje: HOJE, registros: [
      { nome: 'Maria Silva', cpf: '52998224725', endereco: 'Rua X 1', data: '2026-04-16', valor: '650.00', descricao: 'Limpeza e restauração', avisos: [] },
      { nome: 'José Souza', cpf: '01092815945', endereco: 'Rua Y 2', data: '2026-04-02', valor: '1300.00', descricao: 'Clareamento', avisos: [] },
    ],
  })
  const [a, b] = await repo.listarNotasLote(lote)
  return { repo, sefin, emissor, a: a.id, b: b.id }
}

const contar = (s, alvo) => s.chamadas.filter((c) => c === alvo).length

test('emissão com sucesso: número reservado, XML assinado guardado, NFS-e gravada', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  const r = await emissor.emitir(a)
  assert.deepEqual([r.estado, r.chave_acesso, r.numero_nfse], ['autorizada', CHAVE, '13'])
  const n = await repo.obterNota(a)
  assert.equal(n.n_dps, 1)
  assert.equal(n.id_dps, 'DPS315460624761925000017800900000000000000001')
  verificar(lerElemento(n.xml_enviado, 'DPS'))
  assert.equal(n.xml_retorno, nfseXml())
  assert.equal(totais(await repo.listarNotasLote(n.lote_id)).emitido, '650.00')
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  assert.deepEqual(sefin.chamadas, ['GET /dps', 'POST /nfse']) // emitir de novo não reenvia
})

// Caso de 14/12/2026: relógio da Sefin ~2 s atrasado, todas as notas recusadas com E0008
test('dhEmi sai com folga em relação ao relógio, sem mudar o dia', async () => {
  const { momentoEmissao, dataHoraBrasilia } = require('../dps')
  const iso = (d) => dataHoraBrasilia(momentoEmissao(new Date(d))).iso
  assert.equal(iso('2026-12-14T16:30:00-03:00'), '2026-12-14T16:28:00-03:00')
  assert.equal(iso('2026-12-15T00:00:30-03:00'), '2026-12-15T00:00:00-03:00')
  assert.equal(iso('2026-12-14T23:59:59-03:00'), '2026-12-14T23:57:59-03:00')

  const { sefin, emissor, a } = await ambiente()
  const antes = momentoEmissao().getTime()
  await emissor.emitir(a)
  const dhEmi = Date.parse(sefin.enviados[0].match(/<dhEmi>([^<]+)</)[1])
  assert.ok(dhEmi >= antes - 1000 && dhEmi <= momentoEmissao().getTime())
})

test('timeout com nota gerada: reconsulta encontra, sem segundo envio', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  sefin.post = ['timeout_depois_de_gerar']
  assert.equal((await emissor.emitir(a)).estado, 'indeterminada')
  assert.equal((await repo.obterNota(a)).estado, 'indeterminada')
  const r = await emissor.emitir(a)
  assert.equal(r.estado, 'autorizada')
  assert.equal(contar(sefin, 'POST /nfse'), 1)
})

test('timeout sem nota: reenvia o MESMO XML depois do E2404', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  sefin.post = ['timeout']
  await emissor.emitir(a)
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  assert.deepEqual(sefin.chamadas, ['GET /dps', 'POST /nfse', 'GET /dps', 'POST /nfse'])
  assert.equal(sefin.enviados[0], sefin.enviados[1])
  assert.equal((await repo.obterNota(a)).n_dps, 1)
})

test('reconsulta sem resposta não reenvia', async () => {
  const { sefin, emissor, a } = await ambiente()
  sefin.post = ['timeout']
  sefin.getDps = ['ok', 'timeout'] // a 1ª é a procura de número livre
  await emissor.emitir(a)
  assert.equal((await emissor.emitir(a)).estado, 'indeterminada')
  assert.equal(contar(sefin, 'POST /nfse'), 1)
})

test('function caiu depois de marcar enviada: consulta antes', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  sefin.post = ['timeout_depois_de_gerar']
  await emissor.emitir(a)
  repo.notas.find((n) => n.id === a).estado = 'enviada'
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  assert.equal(contar(sefin, 'POST /nfse'), 1)
})

test('rejeição, cópia para corrigir e numeração que não volta', async () => {
  const { repo, sefin, emissor, a, b } = await ambiente()
  sefin.post = [[400, { erros: [{ Codigo: 'E0160', Descricao: 'Opção do Simples não confere' }] }]]
  const r = await emissor.emitir(a)
  assert.equal(r.estado, 'rejeitada')
  assert.match(r.mensagem, /E0160.*Simples Nacional/)
  await assert.rejects(emissor.emitir(a), EmissaoBloqueada)
  const nova = await copiarNota(repo, EMPRESA, a, HOJE)
  assert.equal((await repo.obterNota(nova)).estado, 'validada')
  await assert.rejects(copiarNota(repo, EMPRESA, a, HOJE), NotaNaoEditavel)
  assert.equal((await emissor.emitir(b)).estado, 'autorizada')
  assert.equal((await repo.obterNota(b)).n_dps, 2)
  assert.equal((await emissor.emitir(nova)).estado, 'autorizada')
  assert.equal((await repo.obterNota(nova)).n_dps, 3)
  // a rejeitada refeita sai dos totais
  assert.deepEqual(totais(await repo.listarNotasLote((await repo.obterNota(a)).lote_id)),
    { servico: '1950.00', emitido: '1950.00', faltando: '0.00' })
})

// Caso A.T.O.S (23/11/2026): a série 900 nº 1 já tinha sido usada pelo Emissor
// Web do portal em 30/12/2025. A Sefin recusa a DPS; a consulta pela DPS acha a
// NFS-e antiga — que não pode virar a desta nota.
const nfseDeOutraDps = (dhEmi, n = '1') => '<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS' + CHAVE + '">' +
  `<nNFSe>${n}</nNFSe><DPS><infDPS Id="DPS1"><dhEmi>${dhEmi}</dhEmi></infDPS></DPS><valores><vServ>1070.00</vServ></valores></infNFSe></NFSe>`

test('DPS já usada por outra emissão (portal): rejeita com aviso, não grava a NFS-e antiga', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  sefin.post = [[400, { erros: [{ Codigo: 'E0014', Descricao: 'DPS já utilizada' }] }]]
  sefin.emitidas['DPS315460624761925000017800900000000000000001'] = CHAVE // a do portal
  sefin.nfseConsultada = nfseDeOutraDps('2025-12-30T11:51:15-03:00')
  sefin.getDps = ['timeout'] // a procura de número livre não conseguiu consultar
  const r = await emissor.emitir(a)
  assert.equal(r.estado, 'rejeitada')
  assert.match(r.mensagem, / \| E0014 — DPS já utilizada/) // o motivo original da Sefin não se perde
  assert.match(r.mensagem, /série 900 nº 1.*já tinha sido usado.*nº 1.*30\/12\/2025.*R\$ 1\.070,00.*NÃO foi emitida/)
  const n = await repo.obterNota(a)
  assert.deepEqual([n.estado, n.chave_acesso, n.numero_nfse, n.xml_retorno], ['rejeitada', null, null, null])
})

// Caso RR Planejamento (11/12/2026): números da série usados no portal em 2025
test('números já usados no portal são pulados antes de reservar', async () => {
  const { repo, sefin, emissor, a, b } = await ambiente()
  for (let n = 1; n <= 14; n++) sefin.emitidas[`DPS315460624761925000017800900${String(n).padStart(15, '0')}`] = CHAVE
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  assert.equal((await repo.obterNota(a)).n_dps, 15)
  assert.equal(contar(sefin, 'POST /nfse'), 1)
  assert.equal((await emissor.emitir(b)).estado, 'autorizada')
  assert.equal((await repo.obterNota(b)).n_dps, 16)
})

test('avançar a sequência no banco: cria, adianta e nunca volta', async () => {
  const { criarSupabaseFalso } = require('./supabaseFalso.cjs')
  const { RepositorioSupabase } = require('../repositorio')
  const repo = new RepositorioSupabase(criarSupabaseFalso())
  await repo.avancarSequencia('c', 'producao', '900', 7)
  assert.equal(await repo.proximoNumero('c', 'producao', '900'), 8)
  await repo.avancarSequencia('c', 'producao', '900', 5)
  assert.equal(await repo.proximoNumero('c', 'producao', '900'), 8)
  await repo.avancarSequencia('c', 'producao', '900', 9)
  assert.equal(await repo.proximoNumero('c', 'producao', '900'), 10)
})

test('DPS que já existia e é a nossa (mesmo dhEmi): autoriza normalmente', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  sefin.post = ['timeout_depois_de_gerar']
  await emissor.emitir(a)
  const nossa = (await repo.obterNota(a)).xml_enviado.match(/<dhEmi>([^<]+)<\/dhEmi>/)[1]
  sefin.nfseConsultada = nfseDeOutraDps(nossa, '13')
  const r = await emissor.emitir(a)
  assert.deepEqual([r.estado, r.numero_nfse], ['autorizada', '13'])
})

test('erro 500 fica indeterminada e depois reconsulta e reenvia', async () => {
  const { sefin, emissor, a } = await ambiente()
  sefin.post = [[503, { erro: { codigo: 'E999', descricao: 'Indisponível' } }]]
  assert.equal((await emissor.emitir(a)).estado, 'indeterminada')
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  assert.equal(contar(sefin, 'POST /nfse'), 2)
})

// Caso L.C. Consultoria (14/12/2026): E1000 com HTTP 5xx deixava a nota presa em "sem resposta"
const E1000 = [500, { erros: [{ Codigo: 'E1000', Descricao: 'A calculadora integrada ao sistema NFS-e retornou o seguinte erro: "{0}".' }] }]

test('E1000 sem NFS-e gerada: rejeitada e pode ser corrigida', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  sefin.post = [E1000]
  const r = await emissor.emitir(a)
  assert.equal(r.estado, 'rejeitada')
  assert.match(r.mensagem, /E1000.*endereço do tomador/)
  const nova = await copiarNota(repo, EMPRESA, a, HOJE)
  assert.equal((await emissor.emitir(nova)).estado, 'autorizada')
})

test('E1000 em nota que já estava indeterminada: reconsultar libera a correção', async () => {
  const { sefin, emissor, a } = await ambiente()
  sefin.post = ['timeout', E1000]
  assert.equal((await emissor.emitir(a)).estado, 'indeterminada')
  assert.equal((await emissor.emitir(a)).estado, 'rejeitada')
})

test('E1000 sem confirmação da consulta: continua indeterminada', async () => {
  const { sefin, emissor, a } = await ambiente()
  sefin.post = [E1000]
  sefin.getDps = ['ok', 'timeout'] // a 1ª é a procura de número livre
  assert.equal((await emissor.emitir(a)).estado, 'indeterminada')
})

test('E1000 com NFS-e gerada: não rejeita; a reconsulta acha a nota', async () => {
  const { repo, sefin, emissor, a } = await ambiente()
  const id = 'DPS315460624761925000017800900000000000000001'
  sefin.post = [E1000]
  const original = sefin.emitidas
  sefin.getDps = { length: 1, shift: () => { if (sefin.enviados.length) original[id] = CHAVE } }
  assert.equal((await emissor.emitir(a)).estado, 'indeterminada')
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  assert.equal((await repo.obterNota(a)).chave_acesso, CHAVE)
  assert.equal(contar(sefin, 'POST /nfse'), 1)
})

test('dois cliques ao mesmo tempo: só um envio', async () => {
  const { sefin, emissor, a } = await ambiente()
  const resultados = await Promise.allSettled([emissor.emitir(a), emissor.emitir(a)])
  assert.equal(resultados.filter((x) => x.status === 'fulfilled' && x.value.estado === 'autorizada').length >= 1, true)
  assert.equal(contar(sefin, 'POST /nfse'), 1)
})

test('competência por nota e em massa vai para a DPS', async () => {
  const { repo, sefin, emissor, a, b } = await ambiente()
  const n = await atualizarNota(repo, EMPRESA, a, { competencia: '10/2026' }, HOJE)
  assert.equal(n.competencia, '2026-10-01')
  const fut = await atualizarNota(repo, EMPRESA, a, { competencia: '16/10/2026' }, HOJE)
  assert.equal(fut.status_validacao, 'invalido')
  await definirCompetencia(repo, EMPRESA, [a, b], '05/10/2026', HOJE)
  await emissor.emitir(a)
  assert.match(sefin.enviados[0], /<dCompet>2026-10-05<\/dCompet>/)
  await definirCompetencia(repo, EMPRESA, [b], '', HOJE)
  await emissor.emitir(b)
  assert.match(sefin.enviados[1], /<dCompet>2026-04-02<\/dCompet>/)
  await assert.rejects(definirCompetencia(repo, EMPRESA, [a], '01/10/2026', HOJE), NotaNaoEditavel)
})

test('duplicidade: no lote, com emitida e em outro lote ainda não emitido', async () => {
  const { repo, emissor, a } = await ambiente()
  await emissor.emitir(a)
  const reg = { nome: 'Maria Silva', cpf: '52998224725', endereco: 'Rua X 1', data: '2026-04-16', valor: '650.00', descricao: 'Limpeza', avisos: [] }
  const l2 = await criarLote(repo, { empresa: EMPRESA, origem: 'colado', hoje: HOJE, registros: [reg, { ...reg, data: '2026-04-20', valor: '700.00' }, { ...reg, data: '2026-04-20', valor: '700.00' }] })
  const [d1, d2, d3] = await repo.listarNotasLote(l2)
  assert.match(d1.erros[0], /^Já emitida: NFS-e nº 13/)
  assert.equal(d2.status_validacao, 'pronto')
  assert.match(d3.erros[0], /deste lote/)
  const l3 = await criarLote(repo, { empresa: EMPRESA, origem: 'colado', hoje: HOJE, registros: [{ ...reg, data: '2026-04-20', valor: '700.00' }] })
  const [e1] = await repo.listarNotasLote(l3)
  assert.equal(e1.status_validacao, 'pronto')
  assert.ok(e1.avisos.some((x) => x.startsWith('Também está no lote')))
})

test('nota de outra empresa é recusada', async () => {
  const { repo, emissor, a } = await ambiente()
  repo.notas.find((n) => n.id === a).cliente_id = 'outra'
  await assert.rejects(emissor.emitir(a), /outra empresa/)
})

// --- trava de duplicidade na hora de emitir e nota cancelada no portal ---

async function comNotaJaEmitida(extra) {
  const amb = await ambiente()
  await amb.repo.inserirNotas([{ lote_id: 'lote-antigo', cliente_id: 'cli-1', ambiente: 'homologacao', estado: 'autorizada',
    nome: 'Maria Silva', cpf: '52998224725', valor: '650.00', numero_nfse: '1', ...extra }])
  const [antiga] = await amb.repo.listarNotasLote('lote-antigo')
  return { ...amb, antiga: antiga.id }
}

test('nota parecida (mesmo CPF e valor no mesmo mês) só sai com confirmação', async () => {
  const { repo, sefin, emissor, a } = await comNotaJaEmitida({ data: '2026-04-02' })
  await assert.rejects(emissor.emitir(a), (e) => e instanceof EmissaoBloqueada && /^Possível nota repetida: Maria Silva já tem NFS-e nº 1/.test(e.message))
  assert.deepEqual(sefin.chamadas, []) // nada enviado
  assert.equal((await repo.obterNota(a)).estado, 'validada') // nem número gasto
  assert.equal((await emissor.emitir(a, { confirmarRepetida: true })).estado, 'autorizada')
})

test('nota igual (mesmo CPF, data e valor) é bloqueada mesmo confirmando', async () => {
  const { sefin, emissor, a } = await comNotaJaEmitida({ data: '2026-04-16' })
  await assert.rejects(emissor.emitir(a, { confirmarRepetida: true }), /Nota repetida: Maria Silva/)
  assert.deepEqual(sefin.chamadas, [])
})

test('competência no mesmo mês também conta como parecida (o caso da nota migrada)', async () => {
  const { emissor, a, repo } = await comNotaJaEmitida({ data: '2026-03-20', competencia: '2026-04-01' })
  await assert.rejects(emissor.emitir(a), /Possível nota repetida/)
  // outro valor ou outro mês: segue normal
  await repo.atualizarNota(a, { valor: '700.00' })
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
})

test('depois de marcar a anterior como cancelada, emite sem travar; cancelada não reenvia', async () => {
  const { repo, emissor, a, antiga } = await comNotaJaEmitida({ data: '2026-04-16' })
  await repo.mudarEstado(antiga, 'autorizada', 'cancelada', 'Cancelada no portal nacional: duplicidade')
  assert.equal((await emissor.emitir(a)).estado, 'autorizada')
  await assert.rejects(emissor.emitir(antiga), /cancelada/)
  await assert.rejects(repo.mudarEstado(antiga, 'cancelada', 'autorizada'), /cancelada → autorizada/)
})

test('revalidação avisa nota parecida antes da emissão; cancelada sai dos totais', async () => {
  const { repo, a, antiga } = await comNotaJaEmitida({ data: '2026-04-02' })
  const { revalidarLote } = require('../lotes')
  const nota = await repo.obterNota(a)
  await revalidarLote(repo, nota.lote_id, EMPRESA, HOJE)
  assert.ok((await repo.obterNota(a)).avisos.some((x) => x.startsWith('Possível nota repetida')))
  assert.equal((await repo.obterNota(a)).estado, 'validada') // aviso, não erro
  await repo.mudarEstado(antiga, 'autorizada', 'cancelada', 'teste')
  assert.equal(totais(await repo.listarNotasLote('lote-antigo')).servico, '0.00')
})

// --- já emitida / complementar (inclusive notas emitidas fora do gestor, do Ambiente Nacional) ---

test('mesmo CPF e data com outro valor: "Complementar?" trava até virar a nota da diferença', async () => {
  const { repo, emissor, a } = await ambiente()
  await emissor.emitir(a) // Maria Silva, 16/04/2026, R$ 650,00
  const reg = { nome: 'Maria Silva', cpf: '52998224725', endereco: 'Rua X 1', data: '2026-04-16', valor: '900.00', descricao: 'Limpeza', avisos: [] }
  const lote = await criarLote(repo, { empresa: EMPRESA, origem: 'colado', hoje: HOJE, registros: [reg] })
  const [n] = await repo.listarNotasLote(lote)
  assert.equal(n.status_validacao, 'invalido')
  assert.match(n.erros[0], /^Complementar\? Maria Silva já tem NFS-e nº 13 de R\$\s?650,00 \(atendimento 16\/04\/2026\)/)
  assert.match(n.erros[0], /mude o valor para R\$\s?250,00/)
  await atualizarNota(repo, EMPRESA, n.id, { valor: '250,00', descricao: 'Complementar - Limpeza' }, HOJE)
  assert.equal((await repo.obterNota(n.id)).status_validacao, 'pronto')
})

test('notas do Ambiente Nacional emitidas fora do gestor: já emitida, complementar e as que não contam', async () => {
  const PROD = { ...EMPRESA, ambiente: 'producao' }
  const repo = new RepositorioMemoria({ empresas: [PROD] })
  repo.nacionais = [
    { cliente_id: 'cli-1', chave_acesso: 'K1', numero_nfse: '12', tomador_doc: '52998224725', valor: '2500.00', emitida_em: '2026-05-30T10:00:00-03:00' },
    { cliente_id: 'cli-1', chave_acesso: 'K2', numero_nfse: '7', tomador_doc: '11144477735', valor: '300.00', emitida_em: '2026-02-01T10:00:00-03:00' },
    { cliente_id: 'cli-1', chave_acesso: 'K3', numero_nfse: '8', tomador_doc: '39053344705', valor: '100.00', emitida_em: '2026-01-10T10:00:00-03:00' },
    { cliente_id: 'outra', chave_acesso: 'K4', numero_nfse: '1', tomador_doc: '52998224725', valor: '3500.00', emitida_em: '2026-06-01T10:00:00-03:00' },
  ]
  const base = { endereco: 'Rua X 1', descricao: 'Implante', avisos: [] }
  const lote = await criarLote(repo, { empresa: PROD, origem: 'colado', hoje: HOJE, registros: [
    { ...base, nome: 'Cibele', cpf: '52998224725', data: '2026-04-01', valor: '3500.00' }, // 2.500 emitida depois: complementar
    { ...base, nome: 'Joana', cpf: '11144477735', data: '2026-01-20', valor: '300.00' },   // mesmo valor, emitida depois: já emitida
    { ...base, nome: 'Rita', cpf: '39053344705', data: '2026-03-05', valor: '100.00' },    // emitida ANTES do atendimento: outra sessão
  ] })
  const [c, j, r] = await repo.listarNotasLote(lote)
  assert.match(c.erros[0], /^Complementar\? Cibele já tem NFS-e nº 12 de R\$\s?2\.500,00 \(emitida em 30\/05\/2026 fora do gestor\)/)
  assert.match(c.erros[0], /R\$\s?1\.000,00/)
  assert.match(j.erros[0], /^Já emitida: NFS-e nº 7/)
  assert.equal(r.status_validacao, 'pronto')

  // homologação não olha o Ambiente Nacional
  const repoH = new RepositorioMemoria({ empresas: [EMPRESA] })
  repoH.nacionais = repo.nacionais
  const loteH = await criarLote(repoH, { empresa: EMPRESA, origem: 'colado', hoje: HOJE, registros: [{ ...base, nome: 'Joana', cpf: '11144477735', data: '2026-01-20', valor: '300.00' }] })
  assert.equal((await repoH.listarNotasLote(loteH))[0].status_validacao, 'pronto')
})
