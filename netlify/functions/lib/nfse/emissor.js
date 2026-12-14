// netlify/functions/lib/nfse/emissor.js
//
// Emissão de uma nota, com a máquina de estados e a regra de idempotência. Porte de app/emissor.py.
//
// validada ─reserva nDPS─▶ numero_reservado ─grava XML─▶ enviada ─POST /nfse─▶ autorizada | rejeitada | indeterminada
//
// - O nDPS é reservado e gravado ANTES de qualquer chamada HTTP; o XML assinado fica na nota e é
//   reaproveitado em qualquer reenvio (mesmo Id, mesmo dhEmi).
// - Timeout/erro de rede/5xx → indeterminada (menos E1000 com E2404 na consulta: rejeitada). Antes de reenviar, SEMPRE consulta GET /dps/{id}:
//   se a NFS-e existe, vira autorizada; só reenvia se a Sefin responder que não existe (E2404).

const { carregarGabarito, montarDps, idDps, momentoEmissao } = require('./dps')
const { assinar } = require('./assinatura')
const { serializar } = require('./xml')
const { ErroRede, descomprimir, ok } = require('./sefin')
const { resolverEnderecoTomador } = require('./enderecoTomador')

const CODIGO_DPS_INEXISTENTE = 'E2404'
const CODIGO_CALCULADORA = 'E1000'
// Procura de número livre na série (ver pularNumerosUsados)
const PRAZO_NUMERO_LIVRE_MS = 4000
const CONSULTAS_POR_VEZ = 10

// Explicações mais diretas para os códigos mais comuns. O texto original da Sefin sempre aparece junto.
const EXPLICACOES = {
  E0008: 'O relógio da Sefin está atrasado em relação ao nosso. A nota não foi emitida: tente de novo em alguns minutos.',
  E0015: 'A competência (dCompet) não pode ser posterior à data de emissão.',
  E0160: 'A opção pelo Simples Nacional na DPS não confere com o cadastro do prestador na competência.',
  E0207: 'O CPF do tomador não existe na Receita Federal.',
  E0234: 'Faltou o endereço do tomador na DPS. Informe na nota o endereço com número e CEP (ex.: "Rua Tal, 150, Centro, CEP 30100-000"), use "Copiar para corrigir" e emita a cópia.',
  E0714: 'A Sefin não validou a assinatura digital (XML alterado depois de assinado, certificado ou forma canônica divergente).',
  E1000: 'A calculadora de IBS/CBS da Sefin recusou ou falhou. A nota não foi emitida. Confira o endereço do tomador (com número e CEP) e os códigos de IBS/CBS da empresa; se estiverem certos, pode ser instabilidade: tente mais tarde.',
  E2404: 'A Sefin não tem NFS-e gerada para esta DPS.',
  RNG9999: 'Erro não catalogado na Sefin (geralmente problema de formato do envio).',
}

class EmissaoBloqueada extends Error {}

const { conferirDuplicidade, mensagemIgual, mensagemParecida } = require('./duplicidade')
const { hojeBrasilia } = require('./validador')

// Normaliza os formatos de erro da Sefin: 'erro' (objeto) ou 'erros' (lista), chaves em qualquer caixa.
function errosDaResposta(r) {
  const item = (d) => {
    const low = Object.fromEntries(Object.entries(d).map(([k, v]) => [k.toLowerCase(), v]))
    let desc = String(low.descricao || low.mensagem || '')
    if (low.complemento) desc = `${desc} (${low.complemento})`
    return [String(low.codigo || ''), desc]
  }
  let brutos = r.dados.erros || r.dados.Erros || []
  if (!Array.isArray(brutos)) brutos = [brutos]
  const unico = r.dados.erro || r.dados.Erro
  if (unico && typeof unico === 'object') brutos = [...brutos, unico]
  let erros = brutos.filter((e) => e && typeof e === 'object').map(item)
  if (!erros.length && !ok(r)) erros = [[`HTTP ${r.status}`, String(r.texto || '').slice(0, 500)]]
  return erros
}

function mensagemErros(erros) {
  return erros.map(([codigo, desc]) => {
    const extra = EXPLICACOES[codigo]
    return `${codigo} — ${desc}${extra && !desc.includes(extra) ? ` → ${extra}` : ''}`
  }).join(' | ')
}

// dhEmi da DPS (o que nós assinamos, ou a DPS de dentro da NFS-e): identifica a emissão
const emissaoDaDps = (xml) => ((xml.match(/<infDPS\b[^>]*>[\s\S]*?<dhEmi>([^<]+)<\/dhEmi>/) || [])[1]) || null
const valorDaNfse = (xml) => {
  const v = (xml.match(/<vServ>([^<]+)<\/vServ>/) || [])[1]
  return v ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : null
}
const dataBr = (iso) => iso.slice(0, 10).split('-').reverse().join('/')
const numeroDaNfse = (xml) => ((xml.match(/<infNFSe\b[^>]*>[\s\S]*?<nNFSe>(\d+)<\/nNFSe>/) || [])[1]) || null

// contexto: { repo, empresa (linha de nfse_empresas), certificado (lerPfx), cliente (criarCliente), usuario,
//             buscasEndereco? ({ buscarCep, buscarCnpj }, para testes) }
function criarEmissor({ repo, empresa, certificado, cliente, usuario = null, buscasEndereco = {} }) {
  const gabarito = carregarGabarito(empresa.gabarito_xml)
  const dadosEmpresa = {
    cnpj: empresa.cnpj, codigoMunicipio: empresa.codigo_municipio,
    regraCompetencia: empresa.regra_competencia, servicoPadrao: empresa.servico_padrao || {},
  }
  if (cliente.ambiente !== empresa.ambiente) throw new EmissaoBloqueada('Cliente Sefin e empresa em ambientes diferentes')

  const montar = (nota, nDps, serie, enderecoTomador = null) => montarDps({
    gabarito, empresa: dadosEmpresa, ambiente: empresa.ambiente, serie, nDps,
    cpfTomador: nota.cpf, nomeTomador: nota.nome, descricao: nota.descricao, valor: String(nota.valor),
    dataAtendimento: nota.data, competencia: nota.competencia || null, enderecoTomador, agora: momentoEmissao(),
    substituicao: nota.subst_chave ? { chave: nota.subst_chave, codigo: '99', motivo: nota.subst_motivo } : null,
  })
  const endereco = (nota) => resolverEnderecoTomador({ endereco: nota.endereco, cep: nota.cep, documento: nota.cpf }, buscasEndereco)

  // true: já existe NFS-e para esse número da série; false: livre; null: não deu para saber
  async function numeroUsado(numero) {
    try {
      const r = await cliente.consultarDps(idDps(empresa.codigo_municipio, empresa.cnpj, empresa.serie_dps, numero))
      if (ok(r) && r.dados.chaveAcesso) return true
      return r.status === 404 && errosDaResposta(r).some(([c]) => c === CODIGO_DPS_INEXISTENTE) ? false : null
    } catch (e) {
      if (!(e instanceof ErroRede)) throw e
      return null
    }
  }

  // Antes de reservar: se o próximo número da série já foi usado fora do gestor (Emissor Web do portal,
  // outro sistema), adianta a sequência até o primeiro livre. Sem resposta da Sefin dentro do prazo,
  // segue com o número que tem: a conferência depois do envio continua valendo.
  async function pularNumerosUsados() {
    const inicial = await repo.proximoNumero(empresa.cliente_id, empresa.ambiente, empresa.serie_dps)
    const limite = Date.now() + PRAZO_NUMERO_LIVRE_MS
    let proximo = inicial
    for (let quantos = 1; Date.now() < limite; quantos = CONSULTAS_POR_VEZ) {
      let relogio
      const usados = await Promise.race([
        Promise.all(Array.from({ length: quantos }, (_, i) => numeroUsado(proximo + i))),
        new Promise((resolve) => { relogio = setTimeout(resolve, limite - Date.now(), []) }),
      ])
      clearTimeout(relogio)
      const livre = usados.findIndex((u) => u !== true)
      proximo += livre < 0 ? usados.length : livre
      if (livre >= 0 || !usados.length) break
    }
    if (proximo > inicial) await repo.avancarSequencia(empresa.cliente_id, empresa.ambiente, empresa.serie_dps, proximo - 1)
  }

  // validada → numero_reservado → XML assinado gravado na nota
  async function preparar(nota) {
    let end
    if (nota.estado === 'validada') {
      end = await endereco(nota)
      await pularNumerosUsados()
      // Monta antes de gastar um número da série: erro de dados aparece sem queimar numeração
      montar(nota, await repo.proximoNumero(empresa.cliente_id, empresa.ambiente, empresa.serie_dps), empresa.serie_dps, end)
      await repo.reservarNumero(nota.id, usuario)
      nota = await repo.obterNota(nota.id)
    }
    if (!nota.xml_enviado) {
      if (end === undefined) end = await endereco(nota)
      const dps = assinar(montar(nota, nota.n_dps, nota.serie, end), certificado)
      const id = dps.children[0].attrs.find(([k]) => k === 'Id')[1]
      await repo.atualizarNota(nota.id, { id_dps: id, xml_enviado: serializar(dps) })
      nota = await repo.obterNota(nota.id)
    }
    return nota
  }

  // conferir: a chave veio da consulta "já existe NFS-e para esta DPS". O número
  // da DPS pode ter sido usado antes por outra emissão (ex.: o Emissor Web do
  // portal, que também usa a série 900): aí a NFS-e encontrada é a antiga, de
  // outro serviço, e não pode virar a desta nota.
  async function autorizar(nota, chave, nfseB64, detalhe, { conferir = false, recusa = '' } = {}) {
    if (!nfseB64) {
      try {
        const r = await cliente.consultarNfse(chave)
        nfseB64 = ok(r) ? r.dados.nfseXmlGZipB64 : null
      } catch { nfseB64 = null } // a nota existe; o XML pode ser baixado depois
    }
    const xml = nfseB64 ? descomprimir(nfseB64).toString('utf8') : null
    const numero = xml ? numeroDaNfse(xml) : null
    if (conferir && xml && nota.xml_enviado) {
      const nossa = emissaoDaDps(nota.xml_enviado)
      const achada = emissaoDaDps(xml)
      if (nossa && achada && nossa !== achada) {
        const msg = `O número da DPS (série ${nota.serie} nº ${nota.n_dps}) já tinha sido usado por outra NFS-e` +
          ` (nº ${numero || '?'}, emitida em ${dataBr(achada)}${valorDaNfse(xml) ? `, R$ ${valorDaNfse(xml)}` : ''}),` +
          ' provavelmente pelo Emissor Web do portal. Esta nota NÃO foi emitida. Emita de novo (ou use' +
          " 'copiar para corrigir'): o gestor pula os números já usados." +
          // o motivo da Sefin junto: a recusa pode ter outro erro além do número
          (recusa ? ` | ${recusa}` : '')
        await repo.mudarEstado(nota.id, nota.estado, 'rejeitada', msg, { mensagem_sefin: msg }, usuario)
        return { estado: 'rejeitada', mensagem: msg }
      }
    }
    await repo.mudarEstado(nota.id, nota.estado, 'autorizada', detalhe,
      { chave_acesso: chave, numero_nfse: numero, xml_retorno: xml, mensagem_sefin: detalhe || null }, usuario)
    if (nota.substitui_nota_id) await marcarSubstituida(nota, numero, chave)
    return { estado: 'autorizada', mensagem: detalhe, chave_acesso: chave, numero_nfse: numero }
  }

  // A substituta foi autorizada: a original sai de cena (painel, totais, trava). Se a original já não
  // estiver autorizada (ex.: marcada cancelada), só fica o registro na substituta.
  async function marcarSubstituida(nota, numero, chave) {
    const original = await repo.obterNota(nota.substitui_nota_id)
    if (!original || original.estado !== 'autorizada') return
    const msg = `Substituída pela NFS-e nº ${numero || '?'} (chave ${chave})`
    try {
      await repo.mudarEstado(original.id, 'autorizada', 'substituida', msg, { mensagem_sefin: msg }, usuario)
    } catch (e) { console.warn('nfse: não marcou a nota substituída:', e.message) }
  }

  // Para notas enviada/indeterminada. Devolve resultado se a situação ficou definida; null se pode reenviar.
  async function consultarAntesDeReenviar(nota) {
    let r
    try {
      r = await cliente.consultarDps(nota.id_dps)
    } catch (e) {
      if (!(e instanceof ErroRede)) throw e
      const msg = `Sem resposta da Sefin na reconsulta (${e.message}). Tente de novo.`
      if (nota.estado === 'enviada') await repo.mudarEstado(nota.id, 'enviada', 'indeterminada', msg, { mensagem_sefin: msg }, usuario)
      return { estado: 'indeterminada', mensagem: msg }
    }
    if (ok(r) && r.dados.chaveAcesso) return autorizar(nota, r.dados.chaveAcesso, null, 'NFS-e já existia (encontrada na reconsulta)', { conferir: true })
    if (r.status === 404 && errosDaResposta(r).some(([c]) => c === CODIGO_DPS_INEXISTENTE)) return null
    const msg = `Reconsulta inconclusiva: ${mensagemErros(errosDaResposta(r))}`
    if (nota.estado === 'enviada') await repo.mudarEstado(nota.id, 'enviada', 'indeterminada', msg, { mensagem_sefin: msg }, usuario)
    else await repo.atualizarNota(nota.id, { mensagem_sefin: msg })
    return { estado: 'indeterminada', mensagem: msg }
  }

  // Antes de gastar número: a mesma nota já emitida (igual) bloqueia; parecida pede confirmação
  async function travarDuplicidade(nota, confirmarRepetida) {
    if (!nota.cpf) return
    const outras = await repo.listarNotasDoTomador(empresa.cliente_id, empresa.ambiente, nota.cpf)
    const { iguais, parecidas } = conferirDuplicidade(nota, outras, { regraCompetencia: empresa.regra_competencia, hoje: hojeBrasilia() })
    if (iguais.length) throw new EmissaoBloqueada(mensagemIgual(nota, iguais))
    if (parecidas.length && !confirmarRepetida) throw new EmissaoBloqueada(mensagemParecida(nota, parecidas))
  }

  // opcoes.confirmarRepetida: o usuário viu o aviso de nota parecida e confirmou
  async function emitir(notaId, opcoes = {}) {
    let nota = await repo.obterNota(notaId)
    if (!nota) throw new Error('Nota não encontrada')
    if (nota.cliente_id !== empresa.cliente_id || nota.ambiente !== empresa.ambiente) {
      throw new EmissaoBloqueada('A nota é de outra empresa ou de outro ambiente')
    }
    if (nota.estado === 'autorizada') return { estado: 'autorizada', mensagem: 'Já autorizada', chave_acesso: nota.chave_acesso, numero_nfse: nota.numero_nfse }
    if (nota.estado === 'rejeitada') throw new EmissaoBloqueada("Nota rejeitada: o número não pode ser reutilizado. Use 'copiar para corrigir'.")
    if (nota.estado === 'importada') throw new EmissaoBloqueada('Nota não está pronta para emissão')

    if (nota.estado === 'cancelada') throw new EmissaoBloqueada('Nota cancelada no portal: não pode ser reenviada')
    if (nota.estado === 'substituida') throw new EmissaoBloqueada('Nota já substituída por outra')

    if (nota.estado === 'validada' || nota.estado === 'numero_reservado') {
      if (nota.estado === 'validada') await travarDuplicidade(nota, opcoes.confirmarRepetida === true)
      nota = await preparar(nota)
      await repo.mudarEstado(notaId, 'numero_reservado', 'enviada', 'primeiro envio', {}, usuario)
    } else { // enviada (function caiu no meio) ou indeterminada: consulta antes de qualquer reenvio
      const definido = await consultarAntesDeReenviar(nota)
      if (definido) return definido
      nota = await repo.obterNota(notaId)
      if (nota.estado === 'indeterminada') await repo.mudarEstado(notaId, 'indeterminada', 'enviada', 'reenvio após reconsulta (E2404)', {}, usuario)
    }
    nota = await repo.obterNota(notaId)

    let r
    try {
      r = await cliente.emitir(nota.xml_enviado)
    } catch (e) {
      if (!(e instanceof ErroRede)) throw e
      const msg = `Sem resposta da Sefin (${e.message}). A nota ficou indeterminada: consulte antes de reenviar.`
      await repo.mudarEstado(notaId, 'enviada', 'indeterminada', msg, { mensagem_sefin: msg }, usuario)
      return { estado: 'indeterminada', mensagem: msg }
    }

    if (ok(r) && r.dados.chaveAcesso) {
      const alertas = r.dados.alertas || []
      const detalhe = alertas.length ? mensagemErros(errosDaResposta({ status: 200, dados: { erros: alertas } })) : ''
      return autorizar(nota, r.dados.chaveAcesso, r.dados.nfseXmlGZipB64, detalhe)
    }
    if ((r.status >= 500 && !(await recusadaPelaCalculadora(r, nota))) || ok(r)) {
      const msg = `Resposta inesperada da Sefin: ${mensagemErros(errosDaResposta(r))}`
      await repo.mudarEstado(notaId, 'enviada', 'indeterminada', msg, { mensagem_sefin: msg }, usuario)
      return { estado: 'indeterminada', mensagem: msg }
    }
    // 4xx: confirma pela consulta que nada foi gerado antes de declarar rejeitada
    const msg = mensagemErros(errosDaResposta(r))
    try {
      const c = await cliente.consultarDps(nota.id_dps)
      if (ok(c) && c.dados.chaveAcesso) return autorizar(nota, c.dados.chaveAcesso, null, 'NFS-e já existia para esta DPS', { conferir: true, recusa: msg })
    } catch (e) { if (!(e instanceof ErroRede)) throw e }
    await repo.mudarEstado(notaId, 'enviada', 'rejeitada', msg, { mensagem_sefin: msg }, usuario)
    return { estado: 'rejeitada', mensagem: msg }
  }

  // E1000 vem com HTTP 5xx, mas é recusa: a calculadora de IBS/CBS para a emissão antes de gerar a NFS-e.
  // Só vale com a confirmação da Sefin de que nada foi gerado (E2404); sem ela, a nota fica indeterminada.
  async function recusadaPelaCalculadora(r, nota) {
    if (!errosDaResposta(r).some(([c]) => c === CODIGO_CALCULADORA)) return false
    try {
      const c = await cliente.consultarDps(nota.id_dps)
      return c.status === 404 && errosDaResposta(c).some(([codigo]) => codigo === CODIGO_DPS_INEXISTENTE)
    } catch (e) {
      if (!(e instanceof ErroRede)) throw e
      return false
    }
  }

  // DPS como seria enviada (próximo número da série), sem reservar nem gravar nada.
  async function previa(notaId) {
    const nota = await repo.obterNota(notaId)
    if (!nota) throw new Error('Nota não encontrada')
    if (nota.status_validacao !== 'pronto') throw new EmissaoBloqueada('Só dá para gerar a DPS de notas prontas')
    const numero = nota.n_dps || await repo.proximoNumero(empresa.cliente_id, empresa.ambiente, empresa.serie_dps)
    const dps = assinar(montar(nota, numero, nota.serie || empresa.serie_dps, await endereco(nota)), certificado)
    return { numero_previa: numero, xml: serializar(dps) }
  }

  return { emitir, previa }
}

module.exports = { criarEmissor, EmissaoBloqueada, errosDaResposta, mensagemErros, numeroDaNfse, EXPLICACOES }
