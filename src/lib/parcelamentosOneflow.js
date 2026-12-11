// Rotina "cadastrar parcelamentos no OneFlow": cada parcelamento ativo vira uma
// tarefa do Claude no PC (tarefas_robo, tipo 'livre', executor 'claude'). O
// Claude procura o parcelamento no OneFlow; se não existir, preenche o cadastro
// e PARA antes de salvar (aguardando sua aprovação, como toda tarefa que grava).
//
// A tarefa leva na instrução uma marca [parcelamento:<chave>] para o gestor saber
// quais parcelamentos já foram mandados, sem coluna nova no banco:
//   - parcelamento cadastrado no gestor → chave = id do parcelamento
//   - achado no Integra (Simples/MEI)   → chave = integra:<cliente_id>:<sistema>
// Funções puras (testadas em __tests__/parcelamentosOneflow.test.mjs).

export const MARCA = '[parcelamento:'
export const marcaDe = (chave) => `${MARCA}${chave}]`
export const chaveIntegra = (clienteId, sistema) => `integra:${clienteId}:${sistema}`

const ORIGEM_TXT = {
  PGFN: 'PGFN (dívida ativa da União, SISPAR)',
  PARCMEI: 'Parcelamento do MEI (Receita Federal)',
}

const moeda = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null
  : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const dataBr = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : null)
const doc = (d) => {
  const s = String(d || '').replace(/\D/g, '')
  if (s.length === 14) return s.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  if (s.length === 11) return s.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  return s || null
}

// Dados do parcelamento em linhas "- Campo: valor" (só o que existe; nada inventado)
function linhasDados(campos) {
  return campos.filter(([, v]) => v != null && v !== '').map(([k, v]) => `- ${k}: ${v}`).join('\n')
}

// p: linha de `parcelamentos` (com clientes) → { chave, titulo, instrucao }
export function pedidoDoParcelamento(p) {
  const origem = p.origem || p.tipo || 'manual'
  const ident = p.conta || p.numero_processo || null
  const parcelas = p.total_parcelas
    ? `${p.parcela_atual ? `${p.parcela_atual} de ` : ''}${p.total_parcelas}`
    : p.parcela_atual ? `parcela atual ${p.parcela_atual}` : null
  const dados = linhasDados([
    ['Modalidade', ORIGEM_TXT[origem] || origem],
    ['Número / conta', ident],
    ['Descrição', p.descricao],
    ['Devedor', [p.nome_devedor, doc(p.documento_devedor)].filter(Boolean).join(' — ') || null],
    ['Parcelas', parcelas],
    ['Valor da parcela', moeda(p.valor_parcela)],
    ['Dia do vencimento', p.vencimento_dia],
    ['Vencimento da última guia', dataBr(p.ultima_guia_vencimento)],
    ['Data de início', dataBr(p.data_inicio)],
    ['Observação', p.observacao],
  ])
  const nome = `${origem}${ident ? ` ${ident}` : ''}`
  return {
    chave: p.id,
    titulo: `Cadastrar parcelamento ${nome} no OneFlow`.slice(0, 120),
    instrucao: montarInstrucao(nome, dados, p.id),
  }
}

// achado no Integra: x = { sistema, nome, parcelas: [{ parcela: 'MM/AAAA', valor }] }
export function pedidoDoIntegra(clienteId, x) {
  const lista = x.parcelas || []
  const dados = linhasDados([
    ['Modalidade', `${x.nome} (${x.sistema}, Receita Federal)`],
    ['Parcelas em aberto para emitir (Integra Contador)', lista.length ? lista.map((p) => `${p.parcela} ${moeda(p.valor) || ''}`.trim()).join('; ') : null],
  ])
  const chave = chaveIntegra(clienteId, x.sistema)
  return {
    chave,
    titulo: `Cadastrar parcelamento ${x.sistema} no OneFlow`,
    instrucao: montarInstrucao(x.sistema, dados, chave)
      + '\nO número do parcelamento, o total de parcelas e a data do pedido não vieram do Integra: use os que o OneFlow já tiver; se o cadastro exigir e não houver, pare com "erro" dizendo o que falta.',
  }
}

function montarInstrucao(nome, dados, chave) {
  return [
    `Cadastrar no OneFlow o parcelamento ${nome} desta empresa, que está ATIVO. ${marcaDe(chave)}`,
    '',
    'Dados do parcelamento (vindos do gestor):',
    dados || '- (sem detalhes além da modalidade)',
    '',
    'Como fazer:',
    '1. Procure no OneFlow se este parcelamento já está cadastrado para a empresa (pelo número/conta ou pela modalidade). Se já estiver, NÃO grave nada: termine com "ok" e, no resumo, diga que já existia e os dados que estão lá.',
    '2. Se não estiver, encontre a tela de cadastro de parcelamentos (ou de impostos parcelados) e preencha SOMENTE com os dados acima. Não invente número, datas nem valores.',
    '3. Se um campo obrigatório não tiver dado aqui, ou se o OneFlow não tiver tela de parcelamento, pare com "erro" e diga o que falta.',
    '4. Isto GRAVA no OneFlow: pare antes de salvar, com o print da tela preenchida, e espere a aprovação.',
  ].join('\n')
}

// tarefas (listar_claude) → { chave: tarefa mais recente que conta }
// Erro e cancelada não contam: o parcelamento pode ser mandado de novo.
const VALIDOS = new Set(['na_fila', 'processando', 'aguardando_pessoa', 'aguardando_aprovacao', 'ok'])
export function tarefasPorParcelamento(tarefas = []) {
  const re = /\[parcelamento:([^\]\s]+)\]/
  const mapa = {}
  for (const t of tarefas) {
    const m = re.exec(t.instrucao || '')
    if (!m || !VALIDOS.has(t.status)) continue
    const atual = mapa[m[1]]
    if (!atual || String(t.criado_em || '') > String(atual.criado_em || '')) mapa[m[1]] = t
  }
  return mapa
}

// parcelamentos ativos, com empresa, que ainda não têm tarefa válida
export function faltamNoOneflow(parcelamentos = [], porChave = {}) {
  return parcelamentos.filter((p) => p.cliente_id && (p.status || 'ativo') === 'ativo' && !porChave[p.id])
}
