// netlify/functions/nfse.js
//
// API do módulo de emissão de NFS-e (Sefin Nacional). Ver docs/nfse-emissao.md.
//
// POST /.netlify/functions/nfse   Authorization: Bearer <token da sessão do gestor>
//   { acao: 'status', cliente_id }
//   { acao: 'salvar_empresa', cliente_id, gabarito_xml, ambiente?, serie_dps?, regra_competencia?, campos_obrigatorios?, whatsapp_origem? }
//   { acao: 'salvar_certificado', cliente_id, pfx_base64, senha }
//   { acao: 'importar', cliente_id, texto }  |  { acao: 'importar', cliente_id, planilha_base64, nome_arquivo }
//        Em produção, lê antes as notas novas do Ambiente Nacional: a validação marca "Já emitida" e
//        "Complementar?" também contra as notas emitidas fora do gestor.
//   { acao: 'editar', nota_id, campos }
//   { acao: 'competencia', nota_ids, competencia }
//   { acao: 'excluir', nota_id }  |  { acao: 'copiar', nota_id }  ← copiar: nota rejeitada ou cancelada vira uma nova, editável, no mesmo lote
//   { acao: 'previa', nota_id }
//   { acao: 'emitir', nota_id, ambiente, confirmar_repetida? } ← ambiente confirmado na tela; se divergir, nada é enviado.
//        Nota igual a outra já emitida (CPF+data+valor) é bloqueada; parecida (CPF+valor no mesmo mês)
//        só vai com confirmar_repetida: true.
//   { acao: 'substituir', nota_id, campos?: { descricao?, valor?, ... }, motivo? }  ← nota autorizada: cria a
//        substituta (editável) no mesmo lote, com a chave da original; emitir como as outras. A DPS leva <subst>
//        (cMotivo 99 + motivo) e, autorizada, a original vira "substituida". Requer supabase-schema-nfse-substituicao.sql.
//   { acao: 'complementar', nota_id }  ← "Complementar?": emite só a diferença (valor e descrição ajustados)
//   { acao: 'liberar_duplicidade', nota_id, liberar? }  ← "Complementar?"/"Já emitida" conferida: é outro
//        serviço, emite pelo valor cheio (liberar: false desfaz)
//   { acao: 'marcar_cancelada', nota_id, motivo }  ← registra o cancelamento feito no portal nacional
//   { acao: 'tomador_salvar', cliente_id, tomador }  |  { acao: 'tomador_excluir', cliente_id, id }
//   { acao: 'tomadores_importar', cliente_id, planilha_base64, gravar? }  ← sem gravar: só a prévia
//   { acao: 'extrato_analisar', cliente_id, texto, arquivo }  ← extrato bancário (linhas do PDF ou OFX): cada PIX
//        recebido com quem pagou (cadastro + notas anteriores) e se já tem nota. Guarda os lançamentos (pendentes).
//   { acao: 'extrato_criar_lote', cliente_id, arquivo, itens: [{ lancamento_id, nome, cpf, data, valor, descricao_extrato,
//        nome_extrato, salvar_cadastro? }], ja_tem_nota_ids? }  ← os PIX conferidos viram um lote (conferir e emitir
//        como sempre). Os lançamentos ficam guardados (nfse_extrato_lancamentos): o que não virou nota fica pendente.
//   { acao: 'extrato_pendentes', cliente_id, so_contar? }  ← lançamentos de extratos anteriores ainda não tratados
//   { acao: 'extrato_marcar', cliente_id, ids, situacao: 'ignorado'|'pendente'|'ja_tem_nota', motivo? }
//   { acao: 'extrato_pedir_cliente', cliente_id, ids, cancelar? }  ← os PIX aparecem no painel do cliente e no
//        link "todas as notas" para ele dizer quem pagou; a resposta volta na conferência (pedido.resposta)
//   { acao: 'recorrentes_listar', cliente_id }  ← modelos de nota recorrente (semanal ou mensal) com os períodos a emitir
//   { acao: 'recorrentes_hoje' }  ← semanas a emitir de todas as empresas (tela Hoje), com o ambiente de cada uma
//   { acao: 'recorrente_salvar', cliente_id, recorrente: { id?, nome, cpf (CPF ou CNPJ), endereco?, cep?, descricao, valor?, inicio?, periodicidade? ('semanal' | 'mensal'), ativo? } }
//   { acao: 'recorrente_excluir', cliente_id, id }
//   (semana = primeiro dia do período: a segunda-feira no semanal, o dia 1º no mensal)
//   { acao: 'recorrente_pular', cliente_id, id, semana, desfazer? }  ← semana sem serviço (sai de "a emitir")
//   { acao: 'recorrente_emitir', cliente_id, id, semana, valor, ambiente, data?, descricao?, nome?, cpf?, endereco? }
//        ← cria a nota da semana com o valor e emite na hora (ver lib/nfse/recorrentes.js). Os campos opcionais
//        mudam só esta nota (o modelo fica igual); data: qualquer dia da semana até hoje. Cada semana é uma
//        nota: o aviso de "parecida" não trava.
//   { acao: 'recorrente_emitir', avulsa: true, cliente_id, id, data, valor, ambiente, ... }  ← nota avulsa com os
//        dados do modelo, fora da conta das semanas (ex.: segunda nota na mesma semana): data qualquer até hoje,
//        não marca o período como emitido. Nota igual (CPF+data+valor) continua bloqueada.
//   { acao: 'agendamento_criar', cliente_id, recorrente_id, ambiente, executar_em ('AAAA-MM-DDTHH:mm', Brasília), valor,
//        data_servico? (padrão: o dia da emissão), tipo? ('periodo' | 'avulsa'), descricao?, enviar_whatsapp? }
//        ← emissão agendada a partir de um modelo recorrente; o robô nfse-agendamentos-cron emite na hora marcada
//        (mesma ação recorrente_emitir) e manda a nota no WhatsApp da empresa. Ver lib/nfse/agendamentos.js.
//   { acao: 'agendamentos_listar', cliente_id }  |  { acao: 'agendamento_cancelar', cliente_id, id }
//   { acao: 'agendamentos_todos', dias? }  ← todas as empresas (gestor e MEI), para a tela Agendamentos NFS-e
//   { acao: 'enviar_whatsapp', nota_id, destino? }
//        ← manda o PDF (DANFSe) e o XML da nota autorizada de produção no WhatsApp da empresa emissora
//        (clientes.whatsapp_entrega ou telefone; destino troca o número). A tela chama logo depois de
//        cada nota autorizada, em outra chamada (a emissão já usa quase todo o tempo da function).
//
// Leitura de lotes/notas é feita direto pelo navegador (RLS: usuário logado só lê). Toda escrita passa
// por aqui, onde valem a máquina de estados, a reserva de número e a duplicidade.
//
// Variáveis no Netlify: SUPABASE_URL, SUPABASE_SERVICE_KEY, NFSE_CERT_KEY, NFSE_EMAILS_PERMITIDOS (opcional),
// NFSE_LEIAUTE_PRODUCAO (opcional: 1.01, padrão, ou 1.02; ver docs/nfse-emissao.md)

const { ErroHttp, exigirUsuario, responder, supabaseServico } = require('./lib/nfse/auth')
const { cifrar, decifrar } = require('./lib/nfse/cofre')
const { lerPfx, checar, testarPar, diasRestantes } = require('./lib/nfse/certificado')
const { carregarGabarito, CODIGOS_ATIVIDADE_SN, FORMATOS_IBSCBS } = require('./lib/nfse/dps')
const { filho } = require('./lib/nfse/xml')
const { criarCliente } = require('./lib/nfse/sefin')
const { RepositorioSupabase, TransicaoInvalida } = require('./lib/nfse/repositorio')
const lotes = require('./lib/nfse/lotes')
const { criarEmissor, EmissaoBloqueada } = require('./lib/nfse/emissor')
const { importarTexto, importarLinhas, parseValor, soDigitos } = require('./lib/nfse/importador')
const { completarComCadastro, lerPlanilhaTomadores, planejarImportacao } = require('./lib/nfse/tomadores')
const { documentoValido, hojeBrasilia } = require('./lib/nfse/validador')
const recorrentes = require('./lib/nfse/recorrentes')
const agendamentos = require('./lib/nfse/agendamentos')
const { criarClienteAdn, sincronizar } = require('./lib/nfse/adn')
const { lerExtrato, montarPessoas, sugerirNotas, norm, guardarLancamentos, listarGuardados, marcarGuardados, SemTabelaExtrato, pedirAoCliente } = require('./lib/nfse/extrato')
const { novoRegistro } = require('./lib/nfse/importador')
const { gerarDanfse } = require('./lib/nfse/danfse/danfse')
const { enviarDocumento, numeroWhatsapp } = require('./lib/whatsapp')

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

// Timeout da Sefin abaixo do limite da function: se estourar, a nota fica "indeterminada" e a
// próxima tentativa reconsulta antes de reenviar (nunca há envio em dobro).
const TIMEOUT_SEFIN_MS = 8000

// Dependências externas (substituídas nos testes)
const deps = {
  supabase: () => supabaseServico(),
  enviarDocumento,
  criarCliente,
  // Antes de importar, busca as notas novas no Ambiente Nacional (as emitidas fora do gestor entram
  // na conferência de "já emitida"/"complementar"). Falha aqui não impede a importação.
  atualizarAdn: async (db, empresa) => {
    if (empresa.ambiente !== 'producao') return
    try {
      const cert = await carregarCertificado(db, empresa)
      await sincronizar({ db, clienteId: empresa.cliente_id, cnpj: empresa.cnpj, cliente: criarClienteAdn({ tls: cert.tls }), prazoMs: 4000 })
    } catch (e) {
      console.warn('nfse: leitura do Ambiente Nacional antes de importar:', e.message)
    }
  },
}

const exigir = (cond, msg, status = 400) => { if (!cond) throw new ErroHttp(status, msg) }
const uuid = (v, nome) => { exigir(/^[0-9a-f-]{36}$/i.test(String(v || '')), `${nome} inválido`); return v }

async function empresaDaNota(repo, notaId) {
  const nota = await repo.obterNota(uuid(notaId, 'nota_id'))
  exigir(nota, 'Nota não encontrada', 404)
  const empresa = await repo.obterEmpresa(nota.cliente_id)
  exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
  return { nota, empresa }
}

async function carregarCertificado(db, empresa) {
  const { data, error } = await db.from('nfse_certificados').select('pfx_cifrado, senha_cifrada').eq('cliente_id', empresa.cliente_id).maybeSingle()
  if (error) throw new Error(error.message)
  exigir(data, 'Empresa sem certificado A1 cadastrado', 409)
  const cert = lerPfx(decifrar(data.pfx_cifrado), decifrar(data.senha_cifrada).toString('utf8'))
  const { bloqueios } = checar(cert, empresa.cnpj)
  exigir(!bloqueios.length, `Emissão bloqueada: ${bloqueios.join('; ')}`, 409)
  return cert
}

async function emissorDa(db, repo, empresa, usuario) {
  const certificado = await carregarCertificado(db, empresa)
  const cliente = deps.criarCliente({ tls: certificado.tls, ambiente: empresa.ambiente, timeoutMs: TIMEOUT_SEFIN_MS })
  return criarEmissor({ repo, empresa, certificado, cliente, usuario: usuario.email })
}

// Extrai da NFS-e de exemplo o que dá para pré-preencher: CNPJ, município e tributação do serviço.
function analisarGabarito(xml) {
  const dps = carregarGabarito(xml)
  const inf = filho(dps, 'infDPS')
  const txt = (c) => (filho(inf, c) || {}).text || ''
  exigir(filho(inf, 'toma/CPF') || filho(inf, 'toma/CNPJ'), 'O gabarito precisa ter tomador (toma)')
  return {
    cnpj: txt('prest/CNPJ'),
    codigo_municipio: txt('cLocEmi'),
    servico_padrao: {
      cTribNac: txt('serv/cServ/cTribNac'),
      tribISSQN: txt('valores/trib/tribMun/tribISSQN'),
      tpRetISSQN: txt('valores/trib/tribMun/tpRetISSQN'),
    },
    descricao_exemplo: txt('serv/cServ/xDescServ'),
    op_simp_nac: txt('prest/regTrib/opSimpNac'),
    serie_emissor_web: txt('serie'),
  }
}

// Campos da configuração que não vêm do gabarito (NT 009: Simples Nacional e IBS/CBS), validados;
// vazio apaga.
const VALIDOS_CONFIG = {
  regApIBSCBSSN: (v) => ['1', '2', '3'].includes(v),
  cAtvSN: (v) => CODIGOS_ATIVIDADE_SN.includes(v),
  cIndOp: (v) => FORMATOS_IBSCBS.cIndOp.test(v),
  CST: (v) => FORMATOS_IBSCBS.CST.test(v),
  cClassTrib: (v) => FORMATOS_IBSCBS.cClassTrib.test(v),
  cNBS: (v) => FORMATOS_IBSCBS.cNBS.test(v),
}
function camposSimples(sp) {
  const saida = {}
  for (const [campo, valido] of Object.entries(VALIDOS_CONFIG)) {
    if (!(campo in sp)) continue
    let v = sp[campo] == null ? '' : String(sp[campo]).trim()
    if (['cIndOp', 'CST', 'cClassTrib', 'cNBS'].includes(campo)) v = v.replace(/\D/g, '')
    exigir(v === '' || valido(v), `${campo} inválido: ${v}`)
    saida[campo] = v || undefined
  }
  return saida
}

const acoes = {
  async status({ db, repo }, { cliente_id }) {
    const empresa = await repo.obterEmpresa(uuid(cliente_id, 'cliente_id'))
    if (!empresa) return { configurada: false }
    const { gabarito_xml, ...semGabarito } = empresa
    let certificado = null
    if (empresa.cert_valido_ate) {
      const fake = { cnpj: empresa.cert_cnpj, validoDe: new Date(0), validoAte: new Date(empresa.cert_valido_ate) }
      certificado = { titular: empresa.cert_titular, cnpj: empresa.cert_cnpj, valido_ate: empresa.cert_valido_ate,
        dias_restantes: diasRestantes(fake), ...checar(fake, empresa.cnpj) }
    }
    return { configurada: true, empresa: { ...semGabarito, gabarito: analisarGabarito(gabarito_xml) }, certificado }
  },

  async salvar_empresa({ db, repo }, p) {
    const clienteId = uuid(p.cliente_id, 'cliente_id')
    const { data: cli } = await db.from('clientes').select('id, cnpj, nome').eq('id', clienteId).maybeSingle()
    exigir(cli, 'Cliente não encontrado', 404)
    const atual = await repo.obterEmpresa(clienteId)
    const gabaritoXml = p.gabarito_xml || (atual && atual.gabarito_xml)
    exigir(gabaritoXml, 'Envie o XML de uma NFS-e já emitida por esta empresa (gabarito)')
    const g = analisarGabarito(gabaritoXml)
    const cnpjCliente = String(cli.cnpj || '').replace(/\D/g, '')
    exigir(!cnpjCliente || cnpjCliente === g.cnpj, `O gabarito é do CNPJ ${g.cnpj}, mas o cliente ${cli.nome} tem CNPJ ${cnpjCliente}`)
    const ambiente = p.ambiente || (atual && atual.ambiente) || 'homologacao'
    exigir(['homologacao', 'producao'].includes(ambiente), 'Ambiente inválido')
    const serie = String(p.serie_dps || (atual && atual.serie_dps) || '900')
    exigir(/^\d{1,5}$/.test(serie), 'Série inválida')
    exigir(serie !== g.serie_emissor_web, `A série ${serie} é a mesma do Emissor Web (gabarito); use outra para não colidir a numeração`)
    const registro = {
      cliente_id: clienteId, ambiente, serie_dps: serie, codigo_municipio: g.codigo_municipio, cnpj: g.cnpj,
      regra_competencia: p.regra_competencia || (atual && atual.regra_competencia) || 'mes_do_atendimento',
      // regApIBSCBSSN e cAtvSN (Simples Nacional, NT 009) não vêm do gabarito: ficam os já salvos
      servico_padrao: {
        ...g.servico_padrao,
        ...camposSimples((atual && atual.servico_padrao) || {}),
        ...camposSimples(p.servico_padrao || {}),
      },
      campos_obrigatorios: p.campos_obrigatorios || (atual && atual.campos_obrigatorios) || ['nome', 'cpf', 'data', 'valor', 'descricao', 'endereco'],
      gabarito_xml: gabaritoXml,
      whatsapp_origem: p.whatsapp_origem !== undefined ? p.whatsapp_origem || null : (atual && atual.whatsapp_origem) || null,
      descricao_padrao: p.descricao_padrao !== undefined ? String(p.descricao_padrao || '').trim().slice(0, 2000) : (atual && atual.descricao_padrao) || '',
      updated_at: new Date().toISOString(),
    }
    const { error } = await db.from('nfse_empresas').upsert(registro, { onConflict: 'cliente_id' })
    if (error) throw new Error(error.message)
    // Regras novas (campos obrigatórios, descrição padrão, competência) valem já para os lotes em aberto
    const empresaSalva = await repo.obterEmpresa(clienteId)
    for (const loteId of await repo.listarLotesEmAberto(clienteId, empresaSalva.ambiente)) {
      await lotes.revalidarLote(repo, loteId, empresaSalva)
    }
    return acoes.status({ db, repo }, { cliente_id: clienteId })
  },

  async salvar_certificado({ db, repo }, p) {
    const clienteId = uuid(p.cliente_id, 'cliente_id')
    const empresa = await repo.obterEmpresa(clienteId)
    exigir(empresa, 'Configure a empresa (gabarito) antes do certificado', 409)
    exigir(p.pfx_base64 && p.senha, 'Envie o arquivo .pfx e a senha')
    const pfx = Buffer.from(p.pfx_base64, 'base64')
    let cert
    try { cert = lerPfx(pfx, p.senha) } catch (e) { throw new ErroHttp(400, e.message) }
    exigir(testarPar(cert), 'A chave privada não corresponde ao certificado')
    const { bloqueios } = checar(cert, empresa.cnpj)
    exigir(!bloqueios.length, bloqueios.join('; '))
    const { error } = await db.from('nfse_certificados').upsert({
      cliente_id: clienteId, pfx_cifrado: cifrar(pfx), senha_cifrada: cifrar(p.senha), enviado_em: new Date().toISOString(),
    }, { onConflict: 'cliente_id' })
    if (error) throw new Error(error.message)
    const { error: e2 } = await db.from('nfse_empresas').update({
      cert_titular: cert.titular, cert_cnpj: cert.cnpj, cert_valido_ate: cert.validoAte.toISOString(),
    }).eq('cliente_id', clienteId)
    if (e2) throw new Error(e2.message)
    return acoes.status({ db, repo }, { cliente_id: clienteId })
  },

  async importar({ db, repo }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    await deps.atualizarAdn(db, empresa)
    let registros
    let origem
    let descricao = ''
    if (p.planilha_base64) {
      const XLSX = require('xlsx')
      const wb = XLSX.read(Buffer.from(p.planilha_base64, 'base64'), { type: 'buffer', cellDates: true, UTC: true })
      const linhas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' })
      try { registros = importarLinhas(linhas) } catch (e) { throw new ErroHttp(400, e.message) }
      origem = 'planilha'
      descricao = String(p.nome_arquivo || '').slice(0, 200)
    } else {
      exigir(String(p.texto || '').trim(), 'Cole o texto das mensagens')
      registros = importarTexto(p.texto)
      origem = 'colado'
    }
    exigir(registros.length, 'Nenhum atendimento encontrado')
    // CPF, endereço e descrição que faltarem vêm do cadastro de clientes (só quando o nome bate sem dúvida)
    registros = completarComCadastro(registros, await repo.listarTomadores(empresa.cliente_id), { descricaoPadrao: empresa.descricao_padrao || '' })
    registros = comDataEmissao(registros, p.data_emissao, empresa)
    const loteId = await lotes.criarLote(repo, { empresa, origem, descricao, registros })
    return { lote_id: loteId }
  },

  async editar({ repo }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    await lotes.atualizarNota(repo, empresa, nota.id, p.campos || {})
    return { lote_id: nota.lote_id }
  },

  async competencia({ repo }, p) {
    const ids = (p.nota_ids || []).map((i) => uuid(i, 'nota_id'))
    exigir(ids.length, 'Selecione ao menos uma nota')
    const { nota, empresa } = await empresaDaNota(repo, ids[0])
    await lotes.definirCompetencia(repo, empresa, ids, p.competencia)
    return { lote_id: nota.lote_id }
  },

  async excluir({ repo }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    await lotes.excluirNota(repo, empresa, nota.id)
    return { lote_id: nota.lote_id }
  },

  async complementar({ repo }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    await lotes.confirmarComplementar(repo, empresa, nota.id)
    return { lote_id: nota.lote_id }
  },

  async liberar_duplicidade({ repo }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    await lotes.liberarDuplicidade(repo, empresa, nota.id, p.liberar !== false)
    return { lote_id: nota.lote_id }
  },

  async copiar({ repo }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    const nova = await lotes.copiarNota(repo, empresa, nota.id)
    return { lote_id: nota.lote_id, nota_id: nova }
  },

  async substituir({ repo }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    try {
      const nova = await lotes.substituirNota(repo, empresa, nota.id, { campos: p.campos || {}, motivo: p.motivo || '' })
      return { lote_id: nota.lote_id, nota_id: nova }
    } catch (e) {
      if (/substitui_nota_id|subst_chave|subst_motivo|schema cache/i.test(e.message)) {
        throw new ErroHttp(409, 'O banco ainda não aceita substituição: aplique supabase-schema-nfse-substituicao.sql no Supabase.')
      }
      throw e
    }
  },

  async previa({ db, repo, usuario }, p) {
    const { empresa } = await empresaDaNota(repo, p.nota_id)
    return (await emissorDa(db, repo, empresa, usuario)).previa(p.nota_id)
  },

  async emitir({ db, repo, usuario }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    exigir(p.ambiente === empresa.ambiente && p.ambiente === nota.ambiente,
      `Ambiente confirmado (${p.ambiente}) difere do configurado (${empresa.ambiente}). Nada foi enviado.`, 409)
    const resultado = await (await emissorDa(db, repo, empresa, usuario)).emitir(nota.id, { confirmarRepetida: p.confirmar_repetida === true })
    return { resultado, nota: await repo.obterNota(nota.id) }
  },

  async enviar_whatsapp({ db, repo }, p) {
    const { nota, empresa } = await empresaDaNota(repo, p.nota_id)
    exigir(nota.estado === 'autorizada' && nota.xml_retorno, 'Só nota autorizada (com o XML da Sefin) pode ser enviada', 409)
    exigir(nota.ambiente === 'producao', 'Nota de homologação (teste): não é enviada ao cliente', 409)
    const { data: c, error } = await db.from('clientes').select('nome, telefone, whatsapp_entrega').eq('id', empresa.cliente_id).maybeSingle()
    if (error) throw new Error(error.message)
    const destino = numeroWhatsapp(p.destino || (c && (c.whatsapp_entrega || c.telefone)))
    exigir(destino, 'Empresa sem WhatsApp no cadastro (WhatsApp de entrega ou telefone)', 422)
    const pdf = Buffer.from(await gerarDanfse(nota.xml_retorno))
    const nome = `NFS-e ${nota.numero_nfse || ''} ${String(nota.nome || '').slice(0, 60)}`.trim().replace(/[\/:*?"<>|]/g, '')
    const legenda = `✅ NFS-e nº ${nota.numero_nfse || '—'} emitida${nota.nome ? ` — ${nota.nome}` : ''}
Valor: ${brl(nota.valor)}`
    for (const [conteudo, ext, mime, caption] of [[pdf, 'pdf', 'application/pdf', legenda], [Buffer.from(nota.xml_retorno, 'utf8'), 'xml', 'application/xml', '']]) {
      const r = await deps.enviarDocumento(destino, { media: conteudo.toString('base64'), fileName: `${nome}.${ext}`, caption, mimetype: mime })
      exigir(r.sucesso, `WhatsApp não enviado: ${r.erro || 'falha no envio'}`, 502)
    }
    return { ok: true, destino }
  },

  // A NFS-e foi cancelada no portal nacional: tira do painel do cliente, dos totais e da trava de
  // duplicidade (assim a nota certa pode ser emitida de novo, se for o caso).
  async marcar_cancelada({ repo, usuario }, p) {
    const { nota } = await empresaDaNota(repo, p.nota_id)
    exigir(nota.estado === 'autorizada', 'Só nota autorizada pode ser marcada como cancelada', 409)
    const motivo = String(p.motivo || '').split(/\s+/).filter(Boolean).join(' ').slice(0, 300)
    exigir(motivo, 'Informe o motivo do cancelamento')
    try {
      await repo.mudarEstado(nota.id, 'autorizada', 'cancelada', `Cancelada no portal nacional: ${motivo}`,
        { mensagem_sefin: `Cancelada no portal nacional: ${motivo}` }, usuario.email)
    } catch (e) {
      if (/check constraint|estado_check/i.test(e.message)) {
        throw new ErroHttp(409, 'O banco ainda não aceita notas canceladas: aplique supabase-schema-nfse-cancelamento.sql no Supabase.')
      }
      throw e
    }
    return { nota: await repo.obterNota(nota.id) }
  },

  // ---------------------------------------------------------------- emissão por extrato bancário

  // ------------------------------------------------------------------ notas recorrentes (semanal ou mensal)
  async recorrentes_listar({ db, repo }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    const modelos = await listarModelos(db, empresa.cliente_id)
    if (modelos === null) return { recorrentes: [], aviso: AVISO_RECORRENTES }
    const ids = modelos.map((m) => m.id)
    let notas = []
    if (ids.length) {
      const { data, error } = await db.from('nfse_notas')
        .select('id, lote_id, recorrente_id, estado, data, valor, numero_nfse, mensagem_sefin, erros')
        .in('recorrente_id', ids).eq('ambiente', empresa.ambiente)
      if (error) throw new Error(error.message)
      notas = data || []
    }
    const hoje = hojeBrasilia()
    // emissões agendadas de cada modelo (banco sem a tabela: só o aviso)
    const { agendamentos: ags, aviso: avisoAgendamento } = await listarAgendamentos(db, empresa.cliente_id)
    return {
      aviso_agendamento: avisoAgendamento || null,
      recorrentes: modelos.map((m) => ({
        id: m.id, nome: m.nome, cpf: m.cpf, endereco: m.endereco || '', cep: m.cep || '', descricao: m.descricao, valor: m.valor === null ? null : Number(m.valor),
        inicio: m.inicio, ativo: m.ativo, periodicidade: m.periodicidade || 'semanal',
        semanas: m.inicio ? comAgendamento(recorrentes.semanasDoModelo(m, notas.filter((x) => x.recorrente_id === m.id), hoje), ags.filter((a) => a.recorrente_id === m.id)) : [],
        agendamentos: ags.filter((a) => a.recorrente_id === m.id),
      })),
    }
  },

  // Tela "Hoje": todas as semanas a emitir, de todas as empresas (modelos ativos)
  async recorrentes_hoje({ db }) {
    const { data, error } = await db.from('nfse_recorrentes').select('*').in('periodicidade', recorrentes.PERIODICIDADES).eq('ativo', true)
    if (semColunasRecorrentes(error) || /nfse_recorrentes/i.test(error?.message || '')) return { semanas: [] }
    if (error) throw new Error(error.message)
    const modelos = (data || []).filter((m) => m.inicio)
    if (!modelos.length) return { semanas: [] }
    const clienteIds = [...new Set(modelos.map((m) => m.cliente_id))]
    const [empresas, clientes, notas] = await Promise.all([
      db.from('nfse_empresas').select('cliente_id, ambiente').in('cliente_id', clienteIds),
      db.from('clientes').select('id, nome').in('id', clienteIds),
      db.from('nfse_notas').select('id, lote_id, recorrente_id, ambiente, estado, data, valor, numero_nfse, mensagem_sefin, erros')
        .in('recorrente_id', modelos.map((m) => m.id)),
    ])
    for (const r of [empresas, clientes, notas]) if (r.error) throw new Error(r.error.message)
    const ambiente = new Map((empresas.data || []).map((e) => [e.cliente_id, e.ambiente]))
    const nome = new Map((clientes.data || []).map((c) => [c.id, c.nome]))
    // emissões agendadas (a semana aparece com "agendada para …"); sem a tabela, nada muda
    const { data: agsData, error: agsErro } = await db.from('nfse_agendamentos').select('*').eq('situacao', 'agendada')
    if (agsErro && !agendamentos.semTabela(agsErro)) throw new Error(agsErro.message)
    const ags = (agsErro ? [] : agsData || []).map(agendamentos.resumo)
    const hoje = hojeBrasilia()
    const semanas = []
    for (const m of modelos) {
      const amb = ambiente.get(m.cliente_id)
      if (!amb) continue // empresa sem configuração de NFS-e
      const daEmpresa = (notas.data || []).filter((x) => x.recorrente_id === m.id && x.ambiente === amb)
      for (const s of comAgendamento(recorrentes.semanasDoModelo(m, daEmpresa, hoje), ags.filter((a) => a.recorrente_id === m.id))) {
        if (s.situacao !== 'a_emitir') continue
        semanas.push({
          cliente_id: m.cliente_id, empresa: nome.get(m.cliente_id) || '', ambiente: amb,
          modelo: { id: m.id, nome: m.nome, cpf: m.cpf, endereco: m.endereco || '', valor: m.valor === null ? null : Number(m.valor), periodicidade: m.periodicidade },
          inicio: s.inicio, fim: s.fim, emAndamento: s.emAndamento, data: s.data, descricao: s.descricao, nota: s.nota,
          agendamento: s.agendamento || null,
        })
      }
    }
    semanas.sort((a, b) => a.fim.localeCompare(b.fim) || a.empresa.localeCompare(b.empresa))
    return { semanas }
  },

  async recorrente_salvar({ db, repo }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    const { campos, erro } = recorrentes.validarModelo(p.recorrente || {}, hojeBrasilia())
    exigir(!erro, erro)
    const id = p.recorrente?.id
    let q
    if (id) {
      await modeloDaEmpresa(db, empresa, id)
      q = db.from('nfse_recorrentes').update(campos).eq('id', id).eq('cliente_id', empresa.cliente_id).select('id')
    } else {
      q = db.from('nfse_recorrentes').insert({ ...campos, cliente_id: empresa.cliente_id }).select('id')
    }
    const { data, error } = await q
    if (error) throw new ErroHttp(semColunasRecorrentes(error) ? 409 : 500, semColunasRecorrentes(error) ? AVISO_RECORRENTES : error.message)
    return { id: id || data?.[0]?.id }
  },

  async recorrente_excluir({ db, repo }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    await modeloDaEmpresa(db, empresa, p.id)
    const { error } = await db.from('nfse_recorrentes').delete().eq('id', p.id).eq('cliente_id', empresa.cliente_id)
    if (error) throw new Error(error.message)
    return { ok: true }
  },

  async recorrente_pular({ db, repo }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    const modelo = await modeloDaEmpresa(db, empresa, p.id)
    const semana = semanaDoModelo(modelo, p.semana)
    const puladas = new Set(modelo.puladas || [])
    if (p.desfazer) puladas.delete(semana.inicio); else puladas.add(semana.inicio)
    const { error } = await db.from('nfse_recorrentes').update({ puladas: [...puladas].sort() }).eq('id', modelo.id)
    if (error) throw new Error(error.message)
    return { ok: true }
  },

  async recorrente_emitir({ db, repo, usuario }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    exigir(p.ambiente === empresa.ambiente, `Ambiente confirmado (${p.ambiente}) difere do configurado (${empresa.ambiente}). Nada foi enviado.`, 409)
    const modelo = await modeloDaEmpresa(db, empresa, p.id)
    exigir(modelo.ativo, 'Modelo desativado')
    if (p.avulsa) return emitirAvulsa({ db, repo, usuario }, empresa, modelo, p)
    const semana = semanaDoModelo(modelo, p.semana)
    const valor = parseValor(String(p.valor ?? '').trim())
    const mensal = recorrentes.ehMensal(modelo)
    exigir(valor !== null && Number(valor) > 0, `Informe o valor ${mensal ? 'do mês' : 'da semana'}`)
    const hoje = hojeBrasilia()
    const data = String(p.data || '').trim() || recorrentes.dataSugerida(semana, hoje)
    exigir(/^\d{4}-\d{2}-\d{2}$/.test(data) && recorrentes.naSemana(data, semana) && data <= hoje,
      `A data precisa ser um dia ${mensal ? 'do mês' : 'da semana'} de ${semana.inicio.split('-').reverse().join('/')} a ${semana.fim.split('-').reverse().join('/')}, até hoje`)
    // ajustes só desta nota (o modelo fica igual)
    const texto = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
    const nome = texto(p.nome, 150) || modelo.nome
    const cpf = String(p.cpf ?? '').replace(/\D/g, '') || modelo.cpf
    exigir(recorrentes.docValido(cpf), `${cpf.length === 14 ? 'CNPJ' : 'CPF'} do tomador inválido`)
    // descrição só desta nota (tela, WhatsApp, agendamento): {inicio}/{fim}/{mes} viram as datas, como no modelo
    const descricao = recorrentes.descricaoDa({ descricao: String(p.descricao ?? '').trim().slice(0, 2000) || modelo.descricao }, semana)
    const endereco = p.endereco === undefined ? (modelo.endereco || '') : texto(p.endereco, 300)

    const { data: doModelo, error } = await db.from('nfse_notas').select('id, estado, data')
      .eq('recorrente_id', modelo.id).eq('ambiente', empresa.ambiente)
    if (error) throw new Error(error.message)
    const daSemana = (doModelo || []).filter((x) => recorrentes.naSemana(x.data, semana))
    exigir(!daSemana.some((x) => recorrentes.FEITAS.includes(x.estado)), `${mensal ? 'Este mês' : 'Esta semana'} já tem nota emitida (ou em emissão)`, 409)

    const campos = { nome, cpf, endereco, cep: modelo.cep || '', data, valor, descricao }
    const aberta = daSemana.find((x) => recorrentes.ABERTAS.includes(x.estado))
    let notaId
    if (aberta) {
      // tentativa anterior que não saiu (ex.: faltou dado): reaproveita a mesma nota
      await lotes.atualizarNota(repo, empresa, aberta.id, { ...campos, data: data.split('-').reverse().join('/'), valor: valor.replace('.', ',') })
      notaId = aberta.id
    } else {
      const loteId = await lotes.criarLote(repo, {
        empresa, origem: 'recorrente', recorrenteId: modelo.id,
        descricao: mensal
          ? `${modelo.nome} · mês ${semana.inicio.slice(5, 7)}/${semana.inicio.slice(0, 4)}`
          : `${modelo.nome} · semana ${semana.inicio.split('-').reverse().join('/')} a ${semana.fim.split('-').reverse().join('/')}`,
        registros: [novoRegistro({ ...campos, origem: 'recorrente' })],
      })
      notaId = (await repo.listarNotasLote(loteId))[0].id
    }
    const nota = await repo.obterNota(notaId)
    if (nota.status_validacao !== 'pronto') {
      throw new ErroHttp(422, `A nota não foi emitida: ${[...(nota.erros || []), ...(nota.pendencias || []).map((x) => `falta ${x}`)].join('; ')}. Ela ficou no lote para conferir.`)
    }
    const resultado = await (await emissorDa(db, repo, empresa, usuario)).emitir(notaId, { confirmarRepetida: true })
    return { resultado, nota: await repo.obterNota(notaId) }
  },

  // ------------------------------------------------------------------ emissão agendada (lib/nfse/agendamentos.js)
  async agendamento_criar({ db, repo, usuario }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    exigir(p.ambiente === empresa.ambiente, `Ambiente confirmado (${p.ambiente}) difere do configurado (${empresa.ambiente}). Nada foi agendado.`, 409)
    const modelo = await modeloDaEmpresa(db, empresa, p.recorrente_id)
    const ag = await agendamentos.criarAgendamento(db, { empresa, modelo, p, criadoPor: usuario.email })
    return { id: ag.id, executar_em: ag.executar_em }
  },

  // Agendamentos da empresa: os que vão sair e os executados/cancelados nos últimos 30 dias
  async agendamentos_listar({ db, repo }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    return listarAgendamentos(db, empresa.cliente_id)
  },

  // Tela "Agendamentos NFS-e": de todas as empresas (gestor e MEI), com o nome da empresa e do
  // tomador. dias: quantos dias para trás entram os já executados/cancelados (padrão 30, máx. 365).
  async agendamentos_todos({ db }, p) {
    const dias = Math.min(365, Math.max(1, Number(p.dias) || 30))
    const { data, error } = await db.from('nfse_agendamentos').select('*')
    if (agendamentos.semTabela(error)) return { agendamentos: [], aviso: agendamentos.SEM_TABELA }
    if (error) throw new Error(error.message)
    const corte = new Date(Date.now() - dias * 86400000).toISOString()
    const lista = (data || [])
      .filter((a) => ['agendada', 'processando'].includes(a.situacao) || String(a.executado_em || a.criado_em) >= corte)
    const ids = (campo) => [...new Set(lista.map((a) => a[campo]).filter(Boolean))]
    const busca = async (tabela, colunas, campo) => {
      const v = ids(campo)
      if (!v.length) return {}
      const { data: linhas, error: e } = await db.from(tabela).select(colunas).in('id', v)
      if (e) throw new Error(e.message)
      return Object.fromEntries((linhas || []).map((x) => [x.id, x]))
    }
    const [clientes, recs, meis] = await Promise.all([
      busca('clientes', 'id, nome', 'cliente_id'),
      busca('nfse_recorrentes', 'id, nome, cpf', 'recorrente_id'),
      busca('nfse_mei_modelos', 'id, tomador_nome, tomador_doc', 'mei_modelo_id'),
    ])
    return {
      agendamentos: lista
        .sort((a, b) => String(a.executar_em).localeCompare(String(b.executar_em)))
        .map((a) => {
          const rec = recs[a.recorrente_id]
          const mei = meis[a.mei_modelo_id]
          return {
            ...agendamentos.resumo(a), cliente_id: a.cliente_id, criado_em: a.criado_em,
            empresa_nome: clientes[a.cliente_id]?.nome || '—',
            tomador_nome: rec ? rec.nome : mei ? (mei.tomador_nome || 'Tomador não identificado') : '—',
          }
        }),
    }
  },

  async agendamento_cancelar({ db, repo, usuario }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    const { data, error } = await db.from('nfse_agendamentos')
      .update({ situacao: 'cancelada', mensagem: `Cancelado por ${usuario.email}`, executado_em: new Date().toISOString() })
      .eq('id', uuid(p.id, 'id')).eq('cliente_id', empresa.cliente_id).eq('situacao', 'agendada').select('id')
    if (agendamentos.semTabela(error)) throw new ErroHttp(409, agendamentos.SEM_TABELA)
    if (error) throw new Error(error.message)
    exigir(data && data.length, 'Esse agendamento não está mais aguardando (já saiu ou foi cancelado)', 409)
    return { ok: true }
  },

  async extrato_analisar({ db, repo }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    exigir(String(p.texto || '').trim(), 'Envie o extrato')
    const lancamentos = lerExtrato(String(p.texto).slice(0, 2000000))
    exigir(lancamentos.length, 'Não encontrei créditos no extrato. Envie o PDF do extrato de conta corrente (com data, lançamento e valor) ou o arquivo OFX.', 422)
    await deps.atualizarAdn(db, empresa)
    let aviso = null
    let guardados
    try {
      guardados = await guardarLancamentos(db, empresa.cliente_id, lancamentos, String(p.arquivo || '').slice(0, 120))
    } catch (e) {
      if (!(e instanceof SemTabelaExtrato)) throw e
      aviso = e.message
      guardados = lancamentos
    }
    return { ...(await conferirExtrato(repo, empresa, guardados)), aviso }
  },

  // Lançamentos de extratos anteriores ainda não tratados (pendentes), conferidos com o cadastro de hoje
  async extrato_pendentes({ repo, db }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    let guardados
    try { guardados = await listarGuardados(db, empresa.cliente_id) } catch (e) {
      if (e instanceof SemTabelaExtrato) return { lancamentos: [], pessoas: [], total: 0, valor: 0, aviso: e.message }
      throw e
    }
    if (p.so_contar) {
      // respondidos: PIX que o cliente identificou no painel e esperam o escritório criar a nota
      const respondidos = guardados.filter((l) => l.guardado.respondido_em && l.guardado.resposta_cliente)
      return {
        total: guardados.length,
        valor: guardados.reduce((s, l) => s + Number(l.valor), 0),
        respondidos: respondidos.length,
        valorRespondidos: respondidos.reduce((s, l) => s + Number(l.valor), 0),
      }
    }
    return conferirExtrato(repo, empresa, guardados)
  },

  // { ids, situacao: 'ignorado' | 'pendente' | 'ja_tem_nota', motivo? }
  async extrato_marcar({ repo, db }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    const ids = (Array.isArray(p.ids) ? p.ids : []).slice(0, 500).map((i) => uuid(i, 'id'))
    exigir(ids.length, 'Escolha ao menos um lançamento')
    exigir(['ignorado', 'pendente', 'ja_tem_nota'].includes(p.situacao), 'Situação inválida')
    const motivo = String(p.motivo || '').replace(/\s+/g, ' ').trim().slice(0, 300)
    exigir(p.situacao !== 'ignorado' || motivo, 'Diga por que não é nota (ex.: transferência entre contas, reembolso)')
    const campos = p.situacao === 'pendente' ? { situacao: 'pendente', motivo: null, lote_id: null } : { situacao: p.situacao, motivo: motivo || null }
    try {
      await marcarGuardados(db, empresa.cliente_id, ids, campos)
    } catch (e) {
      if (e instanceof SemTabelaExtrato) throw new ErroHttp(409, e.message)
      throw e
    }
    return { ok: true }
  },

  // { ids, cancelar? } → pede (ou desfaz o pedido) ao cliente que diga quem pagou cada PIX
  async extrato_pedir_cliente({ repo, db }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    const ids = (Array.isArray(p.ids) ? p.ids : []).slice(0, 500).map((i) => uuid(i, 'id'))
    exigir(ids.length, 'Escolha ao menos um lançamento')
    try {
      return { pedidos: await pedirAoCliente(db, empresa.cliente_id, ids, !p.cancelar) }
    } catch (e) {
      if (e instanceof SemTabelaExtrato) throw new ErroHttp(409, e.message)
      throw e
    }
  },

  async extrato_criar_lote({ repo, db }, p) {
    const empresa = await repo.obterEmpresa(uuid(p.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    const itens = Array.isArray(p.itens) ? p.itens.slice(0, 500) : []
    exigir(itens.length, 'Marque ao menos um PIX para emitir')
    const tomadores = await repo.listarTomadores(empresa.cliente_id)
    const cpfsCadastro = new Set(tomadores.map((t) => t.cpf).filter(Boolean))
    comDataEmissao([], p.data_emissao, empresa) // data inválida: recusa antes de gravar qualquer coisa
    let registros = itens.map((it) => {
      const valor = parseValor(String(it.valor ?? ''))
      exigir(valor && Number(valor) > 0, 'Valor inválido em um dos PIX')
      exigir(/^\d{4}-\d{2}-\d{2}$/.test(String(it.data || '')), 'Data inválida em um dos PIX')
      const cpf = soDigitos(it.cpf || '')
      const reg = novoRegistro({
        origem: 'extrato', nome: String(it.nome || '').replace(/\s+/g, ' ').trim().slice(0, 150), cpf, data: it.data, valor,
        dataMensagem: `extrato ${it.data.split('-').reverse().join('/')}`,
        textoOriginal: `Extrato: ${String(it.descricao_extrato || '').slice(0, 300)} — R$ ${valor.replace('.', ',')}`,
      })
      if (!cpf) reg.avisos.push(`PIX de "${it.nome_extrato || '?'}" sem CPF/CNPJ: complete antes de emitir`)
      return { reg, nomeExtrato: String(it.nome_extrato || '').trim().slice(0, 60),
        salvar: it.salvar_cadastro && documentoValido(cpf) && reg.nome && !cpfsCadastro.has(cpf) }
    })
    // Quem não estava no cadastro e foi identificado na conferência entra nele (na próxima vez já sai sugerido)
    let salvos = 0
    // O nome como o banco mostra ("ZEZINHO") fica de apelido quando o nome completo não começa por ele
    for (const { reg, salvar, nomeExtrato } of registros) {
      if (!salvar || cpfsCadastro.has(reg.cpf)) continue
      const apelidos = nomeExtrato && !norm(reg.nome).startsWith(norm(nomeExtrato)) ? [nomeExtrato] : []
      try {
        await gravarTomador(repo, normalizarTomador({ nome: reg.nome, cpf: reg.cpf, apelidos }, empresa.cliente_id))
        cpfsCadastro.add(reg.cpf)
        salvos += 1
      } catch (e) { reg.avisos.push(`Não entrou no cadastro de clientes: ${e.message}`) }
    }
    registros = completarComCadastro(registros.map((x) => x.reg), await repo.listarTomadores(empresa.cliente_id), { descricaoPadrao: empresa.descricao_padrao || '' })
    registros = comDataEmissao(registros, p.data_emissao, empresa)
    const arquivo = String(p.arquivo || '').slice(0, 120)
    // nfse_lotes.origem ainda não tem 'extrato': o lote entra como planilha, com a descrição dizendo de onde veio
    const loteId = await lotes.criarLote(repo, { empresa, origem: 'planilha', descricao: `Extrato bancário${arquivo ? ` · ${arquivo}` : ''}`, registros })
    // O que foi feito com cada lançamento fica guardado; o resto continua pendente
    const ids = (lista) => (Array.isArray(lista) ? lista : []).filter((i) => /^[0-9a-f-]{36}$/i.test(String(i || ''))).slice(0, 500)
    try {
      for (const it of itens) {
        const [id] = ids([it.lancamento_id])
        if (id) await marcarGuardados(db, empresa.cliente_id, [id], { situacao: 'em_lote', lote_id: loteId, nome: String(it.nome || '').slice(0, 150), cpf: soDigitos(it.cpf || '') || null, motivo: null })
      }
      await marcarGuardados(db, empresa.cliente_id, ids(p.ja_tem_nota_ids), { situacao: 'ja_tem_nota', motivo: 'Já havia nota (conferido no extrato)' })
    } catch (e) { if (!(e instanceof SemTabelaExtrato)) throw e }
    return { lote_id: loteId, salvos }
  },

  // ---------------------------------------------------------------- cadastro de clientes (tomadores)

  async tomador_salvar({ db, repo }, p) {
    const clienteId = await clienteExistente(db, p.cliente_id)
    return { tomador: await gravarTomador(repo, normalizarTomador(p.tomador || {}, clienteId)) }
  },

  async tomador_excluir({ db, repo }, p) {
    const clienteId = await clienteExistente(db, p.cliente_id)
    await repo.excluirTomador(uuidOuId(p.id), clienteId)
    return { ok: true }
  },

  async tomadores_importar({ db, repo }, p) {
    const clienteId = await clienteExistente(db, p.cliente_id)
    exigir(p.planilha_base64, 'Envie a planilha de clientes')
    const XLSX = require('xlsx')
    const wb = XLSX.read(Buffer.from(p.planilha_base64, 'base64'), { type: 'buffer', cellDates: true, UTC: true })
    const linhas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' })
    let lidos
    try { lidos = lerPlanilhaTomadores(linhas) } catch (e) { throw new ErroHttp(400, e.message) }
    const plano = planejarImportacao(lidos, await repo.listarTomadores(clienteId))
    if (!p.gravar) return { plano }
    // Uma linha com problema não derruba as outras: o erro volta na própria linha do plano
    let gravados = 0
    for (const item of plano) {
      if (item.acao === 'conflito') continue
      const { acao, avisos, ...t } = item
      try {
        await gravarTomador(repo, normalizarTomador(t, clienteId, { aceitarCpfInvalido: true }))
        gravados += 1
      } catch (e) {
        item.acao = 'erro'
        item.avisos = [...avisos, e.message]
      }
    }
    return { plano, gravados }
  },
}

// Sugestão de quem pagou cada lançamento + o que já foi feito com ele (quando guardado)
async function conferirExtrato(repo, empresa, lancamentos) {
  const [tomadores, notasGestor, notasNacionais] = await Promise.all([
    repo.listarTomadores(empresa.cliente_id),
    repo.listarNotasEmpresa(empresa.cliente_id, empresa.ambiente),
    empresa.ambiente === 'producao' ? repo.listarNotasNacionais(empresa.cliente_id) : [],
  ])
  const pessoas = montarPessoas({ tomadores, notasGestor, notasNacionais })
  const sugestoes = sugerirNotas(lancamentos, pessoas).map(({ guardado, ...s }) => {
    const tratado = guardado && guardado.situacao !== 'pendente'
    return {
      ...s,
      lancamentoId: guardado ? guardado.id : null,
      tratado: tratado ? { situacao: guardado.situacao, motivo: guardado.motivo || '', loteId: guardado.lote_id || null, nome: guardado.nome || '', em: guardado.tratado_em } : null,
      emitir: tratado ? false : s.emitir,
      pedido: guardado && guardado.pedido_cliente_em
        ? { em: guardado.pedido_cliente_em, resposta: guardado.resposta_cliente || null, respondidoEm: guardado.respondido_em || null }
        : null,
    }
  })
  return { lancamentos: sugestoes, pessoas: pessoas.map((x) => ({ cpf: x.cpf, nome: x.nome })).sort((a, b) => a.nome.localeCompare(b.nome)) }
}

// ---------------------------------------------------------------------- notas recorrentes
const AVISO_RECORRENTES = 'Para usar notas recorrentes, falta rodar supabase-schema-nfse-recorrentes-semanal.sql no SQL Editor do Supabase.'
const semColunasRecorrentes = (error) => error && /periodicidade|inicio|puladas|nfse_recorrentes_cpf_check|nfse_recorrentes_valor_check|42703/i.test(`${error.code || ''} ${error.message || ''}`)

// Modelos (semanais e mensais) da empresa; null se o banco ainda não tiver as colunas novas.
// Mensais sem início são da versão antiga da tabela (nunca usada) e ficam de fora.
async function listarModelos(db, clienteId) {
  const { data, error } = await db.from('nfse_recorrentes').select('*').eq('cliente_id', clienteId).in('periodicidade', recorrentes.PERIODICIDADES)
  if (semColunasRecorrentes(error)) return null
  if (error) throw new Error(error.message)
  return (data || []).filter((m) => m.periodicidade === 'semanal' || m.inicio).sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em)))
}

async function modeloDaEmpresa(db, empresa, id) {
  uuid(id, 'id')
  const { data, error } = await db.from('nfse_recorrentes').select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  exigir(data && data.cliente_id === empresa.cliente_id && recorrentes.PERIODICIDADES.includes(data.periodicidade) && (data.periodicidade === 'semanal' || data.inicio), 'Modelo não encontrado', 404)
  return data
}

function semanaDoModelo(modelo, inicio) {
  const semana = recorrentes.periodosAte(modelo, hojeBrasilia()).find((s) => s.inicio === inicio)
  exigir(semana, recorrentes.ehMensal(modelo)
    ? 'Mês inválido (desde o início do modelo até o mês atual)'
    : 'Semana inválida (desde o início do modelo até a semana atual)')
  return semana
}

// Nota avulsa com os dados de um modelo recorrente (ex.: segunda nota na mesma semana, ou fora da
// agenda). Não conta como a nota do período: o lote não leva o recorrente_id. Data qualquer até hoje;
// {inicio}/{fim}/{mes} da descrição viram o período em que a data cai. A trava de nota igual
// (CPF + data + valor) continua; a de "parecida" não, porque a pessoa já confirmou na tela.
async function emitirAvulsa({ db, repo, usuario }, empresa, modelo, p) {
  const valor = parseValor(String(p.valor ?? '').trim())
  exigir(valor !== null && Number(valor) > 0, 'Informe o valor da nota')
  const hoje = hojeBrasilia()
  const data = String(p.data || '').trim() || hoje
  exigir(/^\d{4}-\d{2}-\d{2}$/.test(data) && data <= hoje, 'A data do serviço precisa ser uma data até hoje')
  const periodo = recorrentes.periodoDaData(modelo, data)
  const texto = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
  const cpf = String(p.cpf ?? '').replace(/\D/g, '') || modelo.cpf
  exigir(recorrentes.docValido(cpf), `${cpf.length === 14 ? 'CNPJ' : 'CPF'} do tomador inválido`)
  const campos = {
    nome: texto(p.nome, 150) || modelo.nome,
    cpf,
    endereco: p.endereco === undefined ? (modelo.endereco || '') : texto(p.endereco, 300),
    cep: modelo.cep || '',
    data,
    valor,
    descricao: String(p.descricao ?? '').trim().slice(0, 2000) || recorrentes.descricaoDa(modelo, periodo),
  }
  const loteId = await lotes.criarLote(repo, {
    empresa, origem: 'recorrente',
    descricao: `${modelo.nome} · nota avulsa de ${data.split('-').reverse().join('/')}`,
    registros: [novoRegistro({ ...campos, origem: 'recorrente' })],
  })
  const notaId = (await repo.listarNotasLote(loteId))[0].id
  const nota = await repo.obterNota(notaId)
  if (nota.status_validacao !== 'pronto') {
    throw new ErroHttp(422, `A nota não foi emitida: ${[...(nota.erros || []), ...(nota.pendencias || []).map((x) => `falta ${x}`)].join('; ')}. Ela ficou no lote para conferir.`)
  }
  const resultado = await (await emissorDa(db, repo, empresa, usuario)).emitir(notaId, { confirmarRepetida: true })
  return { resultado, nota: await repo.obterNota(notaId) }
}

// ---------------------------------------------------------------------- emissão agendada
const DIAS_HISTORICO_AGENDAMENTOS = 30

// { agendamentos: [resumo], aviso? } — banco sem a tabela: lista vazia com o aviso
async function listarAgendamentos(db, clienteId) {
  const { data, error } = await db.from('nfse_agendamentos').select('*').eq('cliente_id', clienteId)
  if (agendamentos.semTabela(error)) return { agendamentos: [], aviso: agendamentos.SEM_TABELA }
  if (error) throw new Error(error.message)
  const corte = new Date(Date.now() - DIAS_HISTORICO_AGENDAMENTOS * 86400000).toISOString()
  const lista = (data || [])
    .filter((a) => ['agendada', 'processando'].includes(a.situacao) || String(a.executado_em || a.criado_em) >= corte)
    .sort((a, b) => String(a.executar_em).localeCompare(String(b.executar_em)))
    .map(agendamentos.resumo)
  return { agendamentos: lista }
}

// Período "a emitir" com emissão agendada (nota do período) ganha agendamento: { id, executar_em, valor }
function comAgendamento(semanas, ags) {
  return semanas.map((s) => {
    const a = ags.find((x) => x.situacao === 'agendada' && x.tipo === 'periodo' && x.periodo === s.inicio)
    return a ? { ...s, agendamento: { id: a.id, executar_em: a.executar_em, valor: a.valor } } : s
  })
}

// Robô nfse-agendamentos-cron: emite os agendamentos vencidos com a mesma ação da tela
// (recorrente_emitir) e manda a nota no WhatsApp da empresa, se marcado.
//   avisar(ag, fim): opcional, avisa no grupo quem agendou pelo WhatsApp
async function executarAgendamentos({ avisar, prazoMs } = {}) {
  const db = deps.supabase()
  const repo = new RepositorioSupabase(db)
  return agendamentos.executarPendentes({
    db, avisar, prazoMs,
    emitir: async (ag) => {
      const usuario = { email: `Agendamento${ag.criado_por ? ` (${String(ag.criado_por).slice(0, 80)})` : ''}` }
      return acoes.recorrente_emitir({ db, repo, usuario }, {
        cliente_id: ag.cliente_id, id: ag.recorrente_id, avulsa: ag.tipo === 'avulsa', semana: ag.periodo,
        valor: Number(ag.valor).toFixed(2), ambiente: ag.ambiente, data: ag.data_servico, descricao: ag.descricao || '',
      })
    },
    enviar: (notaId) => acoes.enviar_whatsapp({ db, repo }, { nota_id: notaId }),
  })
}

async function clienteExistente(db, id) {
  const clienteId = uuid(id, 'cliente_id')
  const { data } = await db.from('clientes').select('id').eq('id', clienteId).maybeSingle()
  exigir(data, 'Cliente não encontrado', 404)
  return clienteId
}

const uuidOuId = (v) => { exigir(/^[\w-]{1,64}$/.test(String(v || '')), 'id inválido'); return v }

// Data das notas escolhida na tela antes de gerar o lote ('AAAA-MM-DD' ou 'individual')
function comDataEmissao(registros, dataEmissao, empresa) {
  try { return lotes.aplicarDataEmissao(registros, dataEmissao, empresa) } catch (e) { throw new ErroHttp(400, e.message) }
}

// O banco só aceita CNPJ no cadastro depois de supabase-schema-nfse-tomadores-cnpj.sql
async function gravarTomador(repo, tomador) {
  try { return await repo.salvarTomador(tomador) } catch (e) {
    if (/nfse_tomadores_cpf_check/.test(e.message)) {
      throw new ErroHttp(409, 'Para guardar CNPJ no cadastro de clientes, falta rodar supabase-schema-nfse-tomadores-cnpj.sql no SQL Editor do Supabase.')
    }
    throw e
  }
}

// Valida e limpa um tomador vindo da tela ou da planilha.
function normalizarTomador(t, clienteId, { aceitarCpfInvalido = false } = {}) {
  const nome = String(t.nome || '').replace(/\s+/g, ' ').trim()
  exigir(nome, 'Informe o nome do cliente')
  const cpf = soDigitos(t.cpf || '')
  exigir(!cpf || [11, 14].includes(cpf.length), `CPF/CNPJ de ${nome} precisa ter 11 (CPF) ou 14 (CNPJ) dígitos`)
  // Da planilha, CPF com dígito errado entra para conferência (aparece com aviso); pela tela, não
  exigir(!cpf || aceitarCpfInvalido || documentoValido(cpf), `${cpf.length === 14 ? 'CNPJ' : 'CPF'} de ${nome} com dígito verificador errado`)
  const apelidos = (Array.isArray(t.apelidos) ? t.apelidos : String(t.apelidos || '').split(/[;,]/))
    .map((a) => String(a).replace(/\s+/g, ' ').trim()).filter(Boolean)
  const valor = t.valor_padrao === null || t.valor_padrao === undefined || t.valor_padrao === '' ? null : parseValor(String(t.valor_padrao))
  exigir(valor === null || Number(valor) > 0, 'Valor padrão inválido')
  const saida = {
    cliente_id: clienteId, nome, cpf: cpf || null, apelidos: [...new Set(apelidos)],
    endereco: String(t.endereco || '').trim(), cep: soDigitos(t.cep || ''), email: String(t.email || '').trim(),
    telefone: String(t.telefone || '').trim(), descricao_padrao: String(t.descricao_padrao || '').trim().slice(0, 2000),
    valor_padrao: valor, observacao: String(t.observacao || '').trim(), ativo: t.ativo !== false,
  }
  if (t.id) saida.id = uuidOuId(t.id)
  return saida
}

exports.handler = responder(async (event) => {
  if (event.httpMethod !== 'POST') throw new ErroHttp(405, 'Use POST')
  const db = deps.supabase()
  const usuario = await exigirUsuario(event, { supabase: db })
  let corpo
  try { corpo = JSON.parse(event.body || '{}') } catch { throw new ErroHttp(400, 'JSON inválido') }
  const acao = acoes[corpo.acao]
  exigir(acao, `Ação desconhecida: ${corpo.acao}`)
  const repo = new RepositorioSupabase(db)
  try {
    return await acao({ db, repo, usuario }, corpo)
  } catch (e) {
    if (e instanceof EmissaoBloqueada || e instanceof lotes.NotaNaoEditavel || e instanceof TransicaoInvalida) throw new ErroHttp(409, e.message)
    if (e instanceof agendamentos.ErroAgendamento) throw new ErroHttp(e.message === agendamentos.SEM_TABELA ? 409 : 400, e.message)
    if (/^(Data|Valor|Competência) inválid/.test(e.message)) throw new ErroHttp(400, e.message)
    throw e
  }
})

// Emissão pedida no grupo "Documentos" do WhatsApp (nfse-whatsapp-background.js), para tomador
// já cadastrado. Mesmas regras da tela: validação, duplicidade e reserva de número. Não passa pelo
// login (quem chama é a própria aplicação); o "usuário" do histórico é "WhatsApp (quem pediu)".
//   dados: { tipo: 'recorrente'|'tomador', cliente_id, ref_id, ambiente, nome, cpf, endereco, cep,
//            data (AAAA-MM-DD), valor ("1250.00"), descricao, semana? (segunda-feira), texto_original? }
// Devolve { resultado, nota }; lança Error com a mensagem para o grupo.
async function emitirPedidoWhatsapp(dados, { remetente = null } = {}) {
  const db = deps.supabase()
  const repo = new RepositorioSupabase(db)
  const usuario = { email: `WhatsApp${remetente ? ` (${String(remetente).slice(0, 60)})` : ''}` }
  try {
    if (dados.tipo === 'recorrente') {
      return await acoes.recorrente_emitir({ db, repo, usuario }, {
        cliente_id: dados.cliente_id, id: dados.ref_id, semana: dados.semana, valor: dados.valor,
        ambiente: dados.ambiente, data: dados.data, descricao: dados.descricao || null,
      })
    }
    const empresa = await repo.obterEmpresa(uuid(dados.cliente_id, 'cliente_id'))
    exigir(empresa, 'Empresa sem configuração de NFS-e', 409)
    exigir(dados.ambiente === empresa.ambiente, `O ambiente da empresa mudou para ${empresa.ambiente} depois da prévia. Nada foi enviado; peça a nota de novo.`, 409)
    const loteId = await lotes.criarLote(repo, {
      empresa, origem: 'whatsapp', descricao: `WhatsApp · ${dados.nome}`.slice(0, 200),
      registros: [novoRegistro({
        nome: dados.nome, cpf: dados.cpf || '', endereco: dados.endereco || '', cep: dados.cep || '', data: dados.data,
        valor: dados.valor, descricao: dados.descricao || '', origem: 'whatsapp', autor: remetente || '',
        textoOriginal: String(dados.texto_original || '').slice(0, 2000),
      })],
    })
    const notaId = (await repo.listarNotasLote(loteId))[0].id
    const nota = await repo.obterNota(notaId)
    if (nota.status_validacao !== 'pronto') {
      throw new ErroHttp(422, `A nota não foi emitida: ${[...(nota.erros || []), ...(nota.pendencias || []).map((x) => `falta ${x}`)].join('; ')}. Ela ficou em Emitir NFS-e para conferir.`)
    }
    const resultado = await (await emissorDa(db, repo, empresa, usuario)).emitir(notaId, { confirmarRepetida: false })
    return { resultado, nota: await repo.obterNota(notaId) }
  } catch (e) {
    if (e instanceof EmissaoBloqueada || e instanceof lotes.NotaNaoEditavel || e instanceof TransicaoInvalida) throw new ErroHttp(409, e.message)
    throw e
  }
}

// Manda o PDF e o XML da nota autorizada de produção no WhatsApp da empresa (mesmo envio da tela).
async function enviarNotaWhatsappEmpresa(notaId) {
  const db = deps.supabase()
  return acoes.enviar_whatsapp({ db, repo: new RepositorioSupabase(db) }, { nota_id: notaId })
}

exports.emitirPedidoWhatsapp = emitirPedidoWhatsapp
exports.enviarNotaWhatsappEmpresa = enviarNotaWhatsappEmpresa
exports.executarAgendamentos = executarAgendamentos
exports._deps = deps // testes
exports._analisarGabarito = analisarGabarito
