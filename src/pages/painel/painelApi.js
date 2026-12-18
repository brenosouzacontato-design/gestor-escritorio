// painelApi.js
// Camada de dados do painel consolidado do cliente (link compartilhável,
// ver PainelClientePage.jsx) — obrigações/tarefas do mês, resumo
// financeiro e upload+extração da Declaração do Simples Nacional. A
// página pública não tem store/sessão, então tudo aqui é query direta via
// supabase. No link público o cliente Supabase manda o token do painel
// (x-painel-token) e o RLS só libera as linhas daquele cliente — ver
// AcessoPainel.jsx e docs/seguranca-rls.md.
import { supabase, cabecalhosFunctions, navegadorDoEscritorio, clienteComToken } from '../../lib/supabase';
import { resolverPainel, sessaoDoToken } from './AcessoPainel';
import { idAparelho } from './aparelho';
import { calcularDREPorConta } from '../contabil/contabilApi';
import { anexosPorObrigacao } from './painelRegras';
import { travarOutraEmpresa } from '../../lib/travaEmpresa';

const BUCKET = 'documentos'; // mesmo bucket já criado pra anexos de documentos

// "MM/YYYY" -> inteiro comparável (ano*100+mes) — competencia é texto, então
// comparação de string não ordena certo entre anos (ex: "09/2025" > "01/2026"
// como string). Usado tanto pro histórico de faturamento quanto pra achar
// pendências de competências anteriores.
function competenciaOrdinal(c) {
  const [mes, ano] = c.split('/').map(Number);
  return ano * 100 + mes;
}

// ---------- Obrigações / tarefas do mês ----------

export async function obterResumoObrigacoes(clienteId, competencia) {
  const { data, error } = await supabase
    .from('obrigacoes')
    .select('id, titulo, tipo, status, vencimento, departamento_id, departamentos(nome, icone), tipos_obrigacao(eh_imposto)')
    .eq('cliente_id', clienteId)
    .eq('competencia', competencia);
  if (error) throw error;

  const ok = data.filter((o) => o.status === 'concluido' || o.status === 'nao_aplica').length;
  const vencido = data.filter((o) => o.status === 'vencido').length;
  const pendente = data.filter((o) => o.status === 'pendente').length;
  return { itens: data, total: data.length, ok, vencido, pendente };
}

// Tarefas da competência. Quase toda tarefa é criada sem competência (modal
// da empresa, grupo do WhatsApp) — essas entram quando ainda estão pendentes
// ou quando foram concluídas entre o início do mês da competência e o fim do
// mês seguinte (quando o trabalho daquela competência é feito).
function tarefaDaCompetencia(t, competencia) {
  if (t.competencia) return t.competencia === competencia;
  if (!t.concluida) return true;
  const m = /^(\d{2})\/(\d{4})$/.exec(competencia || '');
  if (!m) return false;
  const inicio = new Date(Number(m[2]), Number(m[1]) - 1, 1);
  const fim = new Date(Number(m[2]), Number(m[1]) + 1, 1);
  const quando = new Date(t.concluida_em || t.created_at || 0);
  return quando >= inicio && quando < fim;
}

export async function obterResumoTarefas(clienteId, competencia) {
  const { data: todas, error } = await supabase
    .from('tarefas')
    .select('id, titulo, prioridade, vencimento, concluida, concluida_em, created_at, departamento, competencia, observacao')
    .eq('cliente_id', clienteId)
    .or(`competencia.eq."${competencia}",competencia.is.null`);
  if (error) throw error;
  const data = (todas || []).filter((t) => tarefaDaCompetencia(t, competencia));

  const concluidas = data.filter((t) => t.concluida).length;
  return { itens: data, total: data.length, concluidas, pendentes: data.length - concluidas };
}

// ---------- Painel consolidado (por vencimento, independente da competência) ----------
// As leituras usadas pelo painel aceitam `db` (cliente Supabase) no fim: a aba
// Consolidado do painel de grupo (ConsolidadoGrupo.jsx) lê cada empresa com o
// token dela, ao mesmo tempo. Sem `db`, vale o cliente da página (`supabase`).

// Janela de vencimentos da competência de referência do painel: do 1º dia do
// mês da competência até o fim do mês seguinte (o imposto da competência
// 10/2026 vence em 11/2026). Datas 'AAAA-MM-DD'; `fimExclusivo` = dia seguinte
// ao último (tarefas.vencimento pode vir com hora).
export function janelaVencimentos(competencia) {
  const [mes, ano] = competencia.split('/').map(Number);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return {
    inicio: iso(new Date(ano, mes - 1, 1)),
    fim: iso(new Date(ano, mes + 1, 0)),
    fimExclusivo: iso(new Date(ano, mes + 1, 1)),
  };
}

// Entra no painel consolidado: o que vence dentro da janela (aberto ou já
// resolvido), tudo o que continua em aberto com vencimento anterior
// (atrasado, de qualquer competência) e o que é da própria competência de
// referência. Em aberto com vencimento depois da janela (gerado com
// antecedência) fica de fora. Sem vencimento cai na regra da competência.
function entraNaJanela({ vencimento, competencia, aberto }, ref, janela) {
  if (competencia === ref) return true;
  const venc = vencimento ? String(vencimento).slice(0, 10) : null;
  if (venc) return (venc >= janela.inicio && venc <= janela.fim) || (aberto && venc < janela.inicio);
  return aberto && !!competencia && competenciaOrdinal(competencia) < competenciaOrdinal(ref);
}

// Obrigações e tarefas do painel do cliente, consolidadas pela data de
// vencimento (a competência de cada item vem junto, como referência).
export async function obterItensConsolidados(clienteId, competencia, db = supabase) {
  const janela = janelaVencimentos(competencia);
  const filtro = (...extras) => [
    ...extras,
    `competencia.eq."${competencia}"`,
    `and(vencimento.gte.${janela.inicio},vencimento.lt.${janela.fimExclusivo})`,
  ].join(',');
  const [{ data: obrigacoes, error: errObs }, { data: tarefas, error: errTar }] = await Promise.all([
    db
      .from('obrigacoes')
      .select('id, titulo, tipo, status, vencimento, competencia, departamento_id, departamentos(nome, icone), tipos_obrigacao(eh_imposto)')
      .eq('cliente_id', clienteId)
      .or(filtro('status.in.(pendente,vencido)')),
    db
      .from('tarefas')
      .select('id, titulo, prioridade, vencimento, concluida, concluida_em, created_at, departamento, competencia, observacao')
      .eq('cliente_id', clienteId)
      .or(filtro('concluida.eq.false', 'competencia.is.null')),
  ]);
  if (errObs) throw errObs;
  if (errTar) throw errTar;
  return {
    obrigacoes: (obrigacoes || []).filter((o) => entraNaJanela(
      { ...o, aberto: o.status === 'pendente' || o.status === 'vencido' }, competencia, janela)),
    // tarefa sem competência nem vencimento (a maioria das avulsas) segue a
    // regra de sempre: pendente entra; concluída, se foi feita no período
    tarefas: (tarefas || []).filter((t) => (!t.competencia && !t.vencimento
      ? tarefaDaCompetencia(t, competencia)
      : entraNaJanela({ ...t, aberto: !t.concluida }, competencia, janela))),
  };
}

// Declaração do Simples de várias competências de uma vez (o painel
// consolidado mostra DAS de mais de uma competência): valor do DAS e
// faturamento de cada uma, pra "Sem movimento" e valor do DAS sem guia lida.
export async function obterGerenciaisPorCompetencia(clienteId, competencias, db = supabase) {
  if (!competencias || competencias.length === 0) return {};
  const { data, error } = await db
    .from('dados_gerenciais_simples')
    .select('competencia, valor_das, faturamento_periodo')
    .eq('cliente_id', clienteId)
    .in('competencia', competencias);
  if (error) throw error;
  return Object.fromEntries((data || []).map((d) => [d.competencia, d]));
}

// ---------- Financeiro ----------

// ---------- Documentos do mês ----------

// Documentos confirmados daquele cliente enviados dentro do período —
// completa o "resumo de tudo que acontece com o cliente" no painel.
export async function obterDocumentosDoMes(clienteId, { dataInicio, dataFim }) {
  const { data, error } = await supabase
    .from('documentos')
    .select('id, nome_arquivo, tipo_documento_sugerido, created_at')
    .eq('cliente_id', clienteId)
    .eq('status', 'confirmado')
    .gte('created_at', dataInicio)
    .lte('created_at', `${dataFim}T23:59:59`)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

// Documentos confirmados vinculados a essas obrigações (pra oferecer o
// "baixar anexo" direto na lista de obrigações do painel) — indexado por
// obrigacao_id pra lookup rápido no render.
export async function obterDocumentosPorObrigacao(obrigacaoIds, db = supabase) {
  if (!obrigacaoIds || obrigacaoIds.length === 0) return {};
  const { data, error } = await db
    .from('documentos')
    // '*' em vez de lista fixa: inclui valor_guia/vencimento_guia quando a
    // coluna já existe (supabase-schema-documentos-valor-guia.sql) sem
    // quebrar enquanto o schema não foi aplicado
    .select('*')
    .in('obrigacao_id', obrigacaoIds)
    .eq('status', 'confirmado')
    .order('created_at', { ascending: true });
  if (error) throw error;
  // regra (principal, arquivos e o que fica fora do painel) em painelRegras.anexosPorObrigacao
  return anexosPorObrigacao(data);
}

export async function obterResumoFinanceiro(clienteId, { dataInicio, dataFim }) {
  const [{ count: conciliados, error: errC }, { count: aConciliar, error: errA }, dre] = await Promise.all([
    supabase.from('lancamentos_contabeis').select('id', { count: 'exact', head: true })
      .eq('empresa_id', clienteId).eq('conciliado', true).gte('data', dataInicio).lte('data', dataFim),
    supabase.from('lancamentos_contabeis').select('id', { count: 'exact', head: true })
      .eq('empresa_id', clienteId).eq('conciliado', false).gte('data', dataInicio).lte('data', dataFim),
    calcularDREPorConta(clienteId, { dataInicio, dataFim }).catch(() => null),
  ]);
  if (errC) throw errC;
  if (errA) throw errA;
  return { conciliados: conciliados || 0, aConciliar: aConciliar || 0, resultado: dre?.resultado ?? null };
}

// ---------- Declaração do Simples ----------

async function arquivoParaBase64(arquivo) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
    reader.readAsDataURL(arquivo);
  });
}

// Chave do Storage só com uuid + extensão — o nome original do arquivo
// (com acento/espaço/etc, ex: "Relatório Situação Fiscal GERALDO.pdf")
// não é uma "key" válida pro Supabase Storage ("Invalid key"). O nome
// legível não é exibido em lugar nenhum pra esses dois uploads (só os
// dados extraídos aparecem no painel), então não precisa ser preservado.
function chaveStorage(arquivo) {
  const ext = arquivo.name.includes('.') ? arquivo.name.split('.').pop() : 'pdf';
  return `${crypto.randomUUID()}.${ext}`;
}

// Sobe o PDF, chama a IA (netlify/functions/extrair-declaracao-simples.js)
// e grava/atualiza dados_gerenciais_simples pra competência identificada.
// Se a IA não conseguir identificar a competência, cai na competência
// informada (a que estava selecionada no Painel no momento do upload).
//
// A empresa vem de UMA das duas formas (nunca as duas):
//   { clienteId } — já sabida de antemão (upload de dentro do modal de
//     uma empresa aberta, ver Empresas.jsx).
//   { clientes } — lista [{id, nome, cnpj}] pra IA tentar identificar de
//     qual empresa é o documento (upload "detectar empresa" da topbar).
//     Lança erro se não conseguir identificar — nunca grava adivinhando.
export async function uploadDeclaracaoSimples(arquivo, competenciaFallback, { clienteId = null, clientes = null } = {}) {
  await travarOutraEmpresa(arquivo, clienteId);
  const path = chaveStorage(arquivo);
  const { error: errUpload } = await supabase.storage.from(BUCKET).upload(path, arquivo, {
    contentType: arquivo.type || 'application/pdf',
  });
  if (errUpload) throw errUpload;

  const pdfBase64 = await arquivoParaBase64(arquivo);
  const resp = await fetch('/.netlify/functions/extrair-declaracao-simples', {
    method: 'POST',
    headers: await cabecalhosFunctions(),
    body: JSON.stringify({ pdfBase64, filename: arquivo.name, clientes: clienteId ? null : clientes }),
  });
  if (!resp.ok) {
    const erro = await resp.json().catch(() => ({}));
    throw new Error(erro.error || 'Falha ao extrair a declaração.');
  }
  const extraido = await resp.json();

  const clienteFinal = clienteId || extraido.clienteId;
  if (!clienteFinal) {
    throw new Error('Não consegui identificar a empresa no documento — abra a empresa certa em Fechamento e envie por lá.');
  }

  // empresa achada pela IA: confere também
  if (!clienteId) {
    try { await travarOutraEmpresa(arquivo, clienteFinal); } catch (e) {
      await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
      throw e;
    }
  }

  const competencia = extraido.competencia || competenciaFallback;
  const { data, error } = await supabase
    .from('dados_gerenciais_simples')
    .upsert({
      cliente_id: clienteFinal,
      competencia,
      faturamento_periodo: extraido.faturamentoPeriodo,
      rbt12: extraido.rbt12,
      aliquota_efetiva: extraido.aliquotaEfetiva,
      valor_das: extraido.valorDas,
      anexo: extraido.anexo,
      receita_por_tipo: extraido.receitaPorTipo?.length > 0 ? extraido.receitaPorTipo : null,
      storage_path: path,
      observacao_ia: extraido.observacao,
    }, { onConflict: 'cliente_id,competencia' })
    .select()
    .single();
  if (error) throw error;

  const historicoPreenchido = extraido.historicoReceita?.length > 0
    ? await backfillHistoricoFaturamento(clienteFinal, competencia, extraido.historicoReceita).catch(() => 0)
    : 0;

  if (extraido.municipio || extraido.dataAbertura) {
    await backfillDadosCadastraisCliente(clienteFinal, extraido).catch(() => {});
  }

  return { ...data, clienteDetectado: !clienteId, historicoPreenchido };
}

// Preenche município/data de abertura no cadastro do cliente a partir do
// que a IA achou na declaração — só quando o cliente ainda não tem esses
// dados (nunca sobrescreve o que já foi preenchido, seja de um upload
// anterior ou de correção manual). Alimenta o Comprovante de Faturamento
// (ComprovanteFaturamentoPage.jsx).
async function backfillDadosCadastraisCliente(clienteId, { municipio, dataAbertura }) {
  const { data: atual, error: errAtual } = await supabase
    .from('clientes')
    .select('municipio, data_abertura')
    .eq('id', clienteId)
    .maybeSingle();
  if (errAtual) throw errAtual;

  const patch = {};
  if (municipio && !atual?.municipio) patch.municipio = municipio;
  if (dataAbertura && !atual?.data_abertura) patch.data_abertura = dataAbertura;
  if (Object.keys(patch).length === 0) return;

  const { error } = await supabase.from('clientes').update(patch).eq('id', clienteId);
  if (error) throw error;
}

// Preenche automaticamente competências anteriores que ainda não têm
// registro, usando a tabela de receita mês a mês (RBT12) que já vem
// dentro da própria declaração — assim o gráfico de evolução do painel
// já nasce com histórico desde o primeiro envio, sem precisar perguntar
// se "é a primeira declaração". `ignoreDuplicates` garante que uma
// competência que já tem dados gravados (upload anterior, mais completo)
// nunca é sobrescrita por essa carga automática.
async function backfillHistoricoFaturamento(clienteId, competenciaAtual, historico) {
  const linhas = historico
    .filter((h) => h.competencia && h.competencia !== competenciaAtual && h.faturamento != null)
    .map((h) => ({
      cliente_id: clienteId,
      competencia: h.competencia,
      faturamento_periodo: h.faturamento,
      observacao_ia: `Preenchido automaticamente a partir do histórico de RBT12 da declaração de ${competenciaAtual}.`,
    }));
  if (linhas.length === 0) return 0;

  const { data, error } = await supabase
    .from('dados_gerenciais_simples')
    .upsert(linhas, { onConflict: 'cliente_id,competencia', ignoreDuplicates: true })
    .select();
  if (error) throw error;
  return data?.length || 0;
}

// Quais seções do Resumo o escritório escondeu do cliente (edição só
// aparece pra quem abre o painel de dentro do app logado — ver prop
// `admin` de PainelClientePage). Grava a lista inteira a cada mudança
// (simples de mais pra precisar de upsert por chave).
export async function definirSecoesOcultasPainel(clienteId, secoesOcultas) {
  const { error } = await supabase.from('clientes').update({ painel_secoes_ocultas: secoesOcultas }).eq('id', clienteId);
  if (error) throw error;
}

// Competências que o cliente pode abrir no painel (uma ou mais, 'MM/AAAA');
// lista vazia volta ao automático. Ver supabase-schema-painel-competencias.sql.
export async function definirCompetenciasPainel(clienteId, competencias) {
  const lista = competencias?.length ? competencias : null;
  const { error } = await supabase.from('clientes').update({ painel_competencias: lista }).eq('id', clienteId);
  if (error) {
    if (/painel_competencias/.test(error.message || '')) {
      throw new Error('falta rodar supabase-schema-painel-competencias.sql no Supabase');
    }
    throw error;
  }
}

// Correção manual, pelo escritório, dos números da Declaração do Simples
// que aparecem no painel (modo de edição de PainelCompartilhadoPage) — a
// leitura por IA às vezes erra um valor. `patch` só com as colunas alteradas.
export async function atualizarDadosGerenciais(clienteId, competencia, patch) {
  const { error } = await supabase
    .from('dados_gerenciais_simples')
    .update(patch)
    .eq('cliente_id', clienteId)
    .eq('competencia', competencia);
  if (error) throw error;
}

// Correção manual do valor de uma guia anexada. Marca o documento como já
// lido pra IA (extrair-valor-guia.js) não sobrescrever o valor digitado.
export async function atualizarValorGuia(documentoId, valor) {
  const { error } = await supabase
    .from('documentos')
    .update({ valor_guia: valor, valor_guia_extraido_em: new Date().toISOString() })
    .eq('id', documentoId);
  if (error) throw error;
}

// Marca/desmarca na mão uma guia como paga (modo de edição do painel) — o
// caminho normal é o comprovante no grupo "Pagamentos" do WhatsApp, conferido
// na tela Pagamentos (src/pages/pagamentos). Marcar na mão é baixa manual:
// exige justificativa, registrada junto (mesmas colunas da tela Pagamentos —
// supabase-schema-comprovantes-pagamento.sql). Desmarcar apaga também o
// vínculo com o comprovante. Devolve os campos alterados.
export async function marcarGuiaPaga(documentoId, paga, justificativa = null) {
  let patch;
  if (paga) {
    if (!justificativa?.trim()) throw new Error('Informe a justificativa da baixa manual.');
    const { data: u } = await supabase.auth.getUser();
    const agora = new Date().toISOString();
    patch = {
      pago_em: agora, baixa_manual: true, baixa_justificativa: justificativa.trim(),
      baixa_por: u?.user?.email || 'escritório', baixa_registrada_em: agora,
    };
  } else {
    patch = {
      pago_em: null, valor_pago: null, comprovante_path: null, comprovante_nome: null,
      baixa_manual: false, baixa_justificativa: null, baixa_por: null, baixa_registrada_em: null,
    };
  }
  const { error } = await supabase.from('documentos').update(patch).eq('id', documentoId);
  if (error) throw error;
  return patch;
}

export async function obterDadosGerenciais(clienteId, competencia, db = supabase) {
  const { data, error } = await db
    .from('dados_gerenciais_simples')
    .select('*')
    .eq('cliente_id', clienteId)
    .eq('competencia', competencia)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// Histórico do faturamento pra alimentar o gráfico de evolução no painel —
// uma competência por Declaração do Simples já enviada. "competencia" é
// texto "MM/YYYY", não dá pra ordenar direto no Postgres, então busca tudo
// e ordena no client convertendo pra ano*100+mes; mantém só os últimos 12
// pontos (mais recentes) pro gráfico não ficar espremido.
export async function obterHistoricoFaturamento(clienteId, db = supabase) {
  const { data, error } = await db
    .from('dados_gerenciais_simples')
    .select('competencia, faturamento_periodo')
    .eq('cliente_id', clienteId)
    .not('faturamento_periodo', 'is', null);
  if (error) throw error;

  return (data || [])
    .sort((a, b) => competenciaOrdinal(a.competencia) - competenciaOrdinal(b.competencia))
    .slice(-12);
}

// Obrigações e tarefas ainda pendentes/vencidas de competências ANTERIORES
// à selecionada — o painel é histórico: uma pendência não some só porque o
// mês virou, ela deve continuar visível até ser resolvida. Fica de fora do
// resumo/percentual da competência atual (obterResumoObrigacoes/Tarefas) de
// propósito, pra não distorcer o "% do mês" — mora numa seção à parte.
export async function obterPendenciasAnteriores(clienteId, competenciaAtual) {
  const ordAtual = competenciaOrdinal(competenciaAtual);
  const [{ data: obrigacoes, error: errObs }, { data: tarefas, error: errTar }] = await Promise.all([
    supabase
      .from('obrigacoes')
      .select('id, titulo, tipo, status, vencimento, competencia, departamento_id, departamentos(nome, icone), tipos_obrigacao(eh_imposto)')
      .eq('cliente_id', clienteId)
      .in('status', ['pendente', 'vencido']),
    supabase
      .from('tarefas')
      .select('id, titulo, vencimento, departamento, competencia')
      .eq('cliente_id', clienteId)
      .eq('concluida', false),
  ]);
  if (errObs) throw errObs;
  if (errTar) throw errTar;

  return {
    obrigacoes: (obrigacoes || [])
      .filter((o) => o.competencia && competenciaOrdinal(o.competencia) < ordAtual)
      .sort((a, b) => competenciaOrdinal(a.competencia) - competenciaOrdinal(b.competencia)),
    tarefas: (tarefas || [])
      .filter((t) => t.competencia && competenciaOrdinal(t.competencia) < ordAtual)
      .sort((a, b) => competenciaOrdinal(a.competencia) - competenciaOrdinal(b.competencia)),
  };
}

// ---------- Notas fiscais (entrada/saída, sincronizadas da Omie/OneFlow) ----------

// Documentos fiscais do cliente na competência do painel — mesma tabela
// alimentada pelo cron diário (netlify/functions/documentos-fiscais-cron.js)
// e usada na aba Notas Fiscais do Financeiro/visão geral.
// `tipoMovimento` ('entrada'/'saida', opcional) filtra já na consulta — quem
// só mostra as entradas não precisa baixar as milhares de saídas do varejo.
export async function obterDocumentosFiscais(clienteId, competencia, tipoMovimento = null) {
  // O Supabase/PostgREST limita a 1000 linhas por página por padrão —
  // clientes de alto volume (ex: varejo com centenas de vendas/dia) passam
  // disso numa única competência, então sem paginar o painel mostrava só
  // uma fração das notas e o valor total ficava errado.
  const TAMANHO_PAGINA = 1000;
  let todos = [];
  let pagina = 0;
  while (true) {
    let consulta = supabase
      .from('documentos_fiscais_erp')
      .select('id, modelo, tipo_movimento, numero, serie, razao_social_terceiro, valor_total, data_emissao')
      .eq('cliente_id', clienteId)
      .eq('competencia', competencia);
    if (tipoMovimento) consulta = consulta.eq('tipo_movimento', tipoMovimento);
    const { data, error } = await consulta
      .order('data_emissao', { ascending: false })
      // desempate estável — sem isso, notas com a mesma data podem repetir/sumir entre páginas
      .order('id')
      .range(pagina * TAMANHO_PAGINA, pagina * TAMANHO_PAGINA + TAMANHO_PAGINA - 1);
    if (error) throw error;
    todos = todos.concat(data || []);
    if (!data || data.length < TAMANHO_PAGINA) break;
    pagina++;
  }
  return todos;
}

// Valor do DAS das competências passadas que aparecem como pendência —
// obterPendenciasAnteriores não traz valor (obrigacoes não tem coluna de
// valor), então busca à parte em dados_gerenciais_simples pra quem já
// enviou a Declaração do Simples daquele mês. Indexado por competência
// pra lookup rápido no render; só entra quem tem valor_das preenchido.
export async function obterValoresDasPendencias(clienteId, competencias) {
  if (!competencias || competencias.length === 0) return {};
  const { data, error } = await supabase
    .from('dados_gerenciais_simples')
    .select('competencia, valor_das')
    .eq('cliente_id', clienteId)
    .in('competencia', competencias);
  if (error) throw error;
  return Object.fromEntries((data || []).filter((d) => d.valor_das != null).map((d) => [d.competencia, d.valor_das]));
}

// ---------- Situação Fiscal (RFB) ----------

// Sobe o PDF, chama a IA (netlify/functions/extrair-situacao-fiscal.js) e
// grava/atualiza situacao_fiscal_rfb pra competência selecionada no
// Painel no momento do upload (o relatório não traz "competência" própria,
// é um retrato do momento — por isso não há fallback pra extrair do PDF
// aqui, diferente da Declaração do Simples).
//
// Mesma regra de origem da empresa que uploadDeclaracaoSimples: OU
// `clienteId` (já sabido) OU `clientes` (lista, pra IA detectar) — nunca
// os dois. Lança erro se não conseguir identificar via `clientes`.
export async function uploadSituacaoFiscal(arquivo, competencia, { clienteId = null, clientes = null } = {}) {
  await travarOutraEmpresa(arquivo, clienteId);
  const path = chaveStorage(arquivo);
  const { error: errUpload } = await supabase.storage.from(BUCKET).upload(path, arquivo, {
    contentType: arquivo.type || 'application/pdf',
  });
  if (errUpload) throw errUpload;

  const pdfBase64 = await arquivoParaBase64(arquivo);
  const resp = await fetch('/.netlify/functions/extrair-situacao-fiscal', {
    method: 'POST',
    headers: await cabecalhosFunctions(),
    body: JSON.stringify({ pdfBase64, filename: arquivo.name, clientes: clienteId ? null : clientes }),
  });
  if (!resp.ok) {
    const erro = await resp.json().catch(() => ({}));
    throw new Error(erro.error || 'Falha ao extrair o relatório.');
  }
  const extraido = await resp.json();

  const clienteFinal = clienteId || extraido.clienteId;
  if (!clienteFinal || extraido.tipoDocumento === 'outro') {
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    throw new Error(extraido.tipoDocumento === 'outro'
      ? `"${arquivo.name}" não parece Relatório de Situação Fiscal nem CND.`
      : 'Não consegui identificar a empresa no documento — abra a empresa certa em Fechamento e envie por lá.');
  }

  // empresa achada pela IA: confere também
  if (!clienteId) {
    try { await travarOutraEmpresa(arquivo, clienteFinal); } catch (e) {
      await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
      throw e;
    }
  }

  // Certidão (CND): marca a esfera como regular/pendente e guarda o PDF pro
  // cliente baixar no painel (cnd_manual, mesma linha da marcação manual)
  if (extraido.tipoDocumento?.startsWith('cnd_')) {
    const salvo = await salvarCndArquivo(clienteFinal, competencia, extraido.tipoDocumento.slice(4), {
      situacao: extraido.situacaoGeral, path, nome: arquivo.name, validade: extraido.validade,
    });
    return { ...salvo, tipoDocumento: extraido.tipoDocumento, situacao: extraido.situacaoGeral, validade: extraido.validade, clienteDetectado: !clienteId };
  }

  const { data, error } = await supabase
    .from('situacao_fiscal_rfb')
    .upsert({
      cliente_id: clienteFinal,
      competencia,
      data_emissao: extraido.dataEmissao,
      situacao_geral: extraido.situacaoGeral,
      debitos: extraido.debitos,
      parcelamentos: extraido.parcelamentos,
      dividas_ativas: extraido.dividasAtivas,
      storage_path: path,
      observacao_ia: extraido.observacao,
    }, { onConflict: 'cliente_id,competencia' })
    .select()
    .single();
  if (error) throw error;
  return { ...data, tipoDocumento: 'relatorio', clienteDetectado: !clienteId };
}

// Grava a CND de uma esfera (federal/estadual/municipal). Coluna nova ainda
// não criada (supabase-schema-cnd-federal.sql): estadual/municipal tentam de
// novo sem a validade; a federal precisa do script.
const faltaColuna = (e) => ['42703', 'PGRST204'].includes(e?.code) || /column/i.test(e?.message || '');
async function salvarCndArquivo(clienteId, competencia, esfera, { situacao, path, nome, validade }) {
  const base = {
    cliente_id: clienteId, competencia, atualizado_em: new Date().toISOString(),
    [`situacao_${esfera}`]: situacao || null, [`anexo_${esfera}_path`]: path, [`anexo_${esfera}_nome`]: nome,
  };
  const gravar = (payload) => supabase.from('cnd_manual').upsert(payload, { onConflict: 'cliente_id,competencia' }).select().single();
  let { data, error } = await gravar({ ...base, [`validade_${esfera}`]: validade || null });
  if (error && faltaColuna(error) && esfera !== 'federal') ({ data, error } = await gravar(base));
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    if (faltaColuna(error)) throw new Error('Para guardar a CND federal, rode supabase-schema-cnd-federal.sql no SQL Editor do Supabase.');
    throw error;
  }
  return data;
}

// CND mais recente de cada esfera até a competência (certidão vale meses, não
// só o mês em que foi enviada) — formato da linha de cnd_manual, já mesclado,
// mais `vencida_<esfera>` quando a validade passou.
export async function obterCndVigente(clienteId, competencia, db = supabase) {
  const { data, error } = await db.from('cnd_manual').select('*').eq('cliente_id', clienteId);
  if (error) throw error;
  const ordAtual = competenciaOrdinal(competencia);
  const linhas = (data || [])
    .filter((d) => d.competencia && competenciaOrdinal(d.competencia) <= ordAtual)
    .sort((a, b) => competenciaOrdinal(b.competencia) - competenciaOrdinal(a.competencia));
  if (linhas.length === 0) return null;
  const hoje = new Date().toISOString().slice(0, 10);
  const saida = { competencia };
  for (const esfera of ['federal', 'estadual', 'municipal']) {
    const linha = linhas.find((l) => l[`situacao_${esfera}`] || l[`anexo_${esfera}_path`]);
    if (!linha) continue;
    for (const campo of [`situacao_${esfera}`, `anexo_${esfera}_path`, `anexo_${esfera}_nome`, `validade_${esfera}`]) saida[campo] = linha[campo] ?? null;
    saida[`competencia_${esfera}`] = linha.competencia;
    saida[`vencida_${esfera}`] = !!(linha[`validade_${esfera}`] && linha[`validade_${esfera}`] < hoje);
  }
  return saida;
}

export async function obterSituacaoFiscal(clienteId, competencia) {
  const { data, error } = await supabase
    .from('situacao_fiscal_rfb')
    .select('*')
    .eq('cliente_id', clienteId)
    .eq('competencia', competencia)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// Relatório de Situação Fiscal mais recente até a competência informada —
// o relatório é um retrato do momento e nem todo mês recebe um novo, então
// a página compartilhada (PainelCompartilhadoPage.jsx) usa o último
// disponível em vez de mostrar "nenhum relatório" só porque o mês virou.
export async function obterSituacaoFiscalMaisRecente(clienteId, competencia, db = supabase) {
  const { data, error } = await db
    .from('situacao_fiscal_rfb')
    .select('*')
    .eq('cliente_id', clienteId);
  if (error) throw error;
  const ordAtual = competenciaOrdinal(competencia);
  return (data || [])
    .filter((d) => d.competencia && competenciaOrdinal(d.competencia) <= ordAtual)
    .sort((a, b) => competenciaOrdinal(b.competencia) - competenciaOrdinal(a.competencia))[0] || null;
}

// ---------- CND estadual/municipal (marcação manual) ----------

export async function obterCndManual(clienteId, competencia) {
  const { data, error } = await supabase
    .from('cnd_manual')
    .select('*')
    .eq('cliente_id', clienteId)
    .eq('competencia', competencia)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// anexoEstadual/anexoMunicipal (File, opcionais) — o PDF da própria
// certidão, guardado junto da marcação manual. Só entram no payload (e só
// sobem pro Storage) quando um arquivo novo é escolhido — sem isso, o
// upsert não mexe no anexo que já estava salvo (upsert do PostgREST só
// atualiza as colunas presentes no payload).
export async function salvarCndManual(clienteId, competencia, { situacaoEstadual, situacaoMunicipal, observacao, anexoEstadual, anexoMunicipal }) {
  await travarOutraEmpresa(anexoEstadual, clienteId);
  await travarOutraEmpresa(anexoMunicipal, clienteId);
  const payload = {
    cliente_id: clienteId,
    competencia,
    situacao_estadual: situacaoEstadual || null,
    situacao_municipal: situacaoMunicipal || null,
    observacao: observacao || null,
    atualizado_em: new Date().toISOString(),
  };

  if (anexoEstadual) {
    const path = chaveStorage(anexoEstadual);
    const { error: errUpload } = await supabase.storage.from(BUCKET).upload(path, anexoEstadual, { contentType: anexoEstadual.type || 'application/pdf' });
    if (errUpload) throw errUpload;
    payload.anexo_estadual_path = path;
    payload.anexo_estadual_nome = anexoEstadual.name;
  }
  if (anexoMunicipal) {
    const path = chaveStorage(anexoMunicipal);
    const { error: errUpload } = await supabase.storage.from(BUCKET).upload(path, anexoMunicipal, { contentType: anexoMunicipal.type || 'application/pdf' });
    if (errUpload) throw errUpload;
    payload.anexo_municipal_path = path;
    payload.anexo_municipal_nome = anexoMunicipal.name;
  }

  const { data, error } = await supabase
    .from('cnd_manual')
    .upsert(payload, { onConflict: 'cliente_id,competencia' })
    .select()
    .single();
  if (error) throw error;
  return data;
}

// Documentos confirmados vinculados a tarefas (mesmo formato de
// obterDocumentosPorObrigacao) — a nova versão do painel só mostra tarefa
// concluída quando ela tem anexo pra baixar.
export async function obterDocumentosPorTarefa(tarefaIds) {
  if (!tarefaIds || tarefaIds.length === 0) return {};
  const { data, error } = await supabase
    .from('documentos')
    .select('id, tarefa_id, storage_path, nome_arquivo, created_at')
    .in('tarefa_id', tarefaIds)
    .eq('status', 'confirmado')
    .order('created_at', { ascending: true });
  if (error) throw error;
  // o mais recente é o principal; todos vão em `arquivos`
  const porTarefa = {};
  for (const d of data) {
    const arquivos = [...(porTarefa[d.tarefa_id]?.arquivos || []), d];
    porTarefa[d.tarefa_id] = { ...d, arquivos };
  }
  return porTarefa;
}

// ---------- Tarefas do cliente ----------

// Tarefas e obrigações atribuídas ao próprio cliente ("Atribuir a" →
// Cliente, ver src/lib/responsavel.js) e ainda pendentes — de qualquer
// competência: o que depende do cliente continua no painel até ser
// resolvido. Devolve já no formato único que o painel mostra.
export async function obterTarefasDoCliente(clienteId) {
  const [{ data: tarefas, error: errTar }, { data: obrigacoes, error: errObs }] = await Promise.all([
    supabase
      .from('tarefas')
      .select('id, titulo, observacao, vencimento, competencia')
      .eq('cliente_id', clienteId)
      .eq('concluida', false)
      .ilike('responsavel', 'cliente'),
    supabase
      .from('obrigacoes')
      .select('id, titulo, tipo, vencimento, competencia')
      .eq('cliente_id', clienteId)
      .in('status', ['pendente', 'vencido'])
      .ilike('responsavel', 'cliente'),
  ]);
  // As duas consultas falham separadas: tarefas.responsavel só existe depois
  // de aplicar supabase-schema-responsavel.sql, e a falta dela não pode
  // esconder as obrigações atribuídas ao cliente (coluna que já existe).
  if (errTar && errObs) throw errObs;
  return [
    ...(tarefas || []).map((t) => ({ id: t.id, titulo: t.titulo, detalhe: t.observacao || null, vencimento: t.vencimento ? t.vencimento.split('T')[0] : null, competencia: t.competencia || null })),
    ...(obrigacoes || []).map((o) => ({ id: o.id, titulo: o.titulo || o.tipo, detalhe: null, vencimento: o.vencimento || null, competencia: o.competencia || null })),
  ].sort((a, b) => (a.vencimento || '9999').localeCompare(b.vencimento || '9999'));
}

// ---------- Log de visualização do link compartilhado ----------

// Gravado só quando o link público é aberto (main.jsx) — as prévias de
// dentro do app (PaineisPage/PainelViewerModal) não contam como visita do
// cliente. Tabela em supabase-schema-painel-visualizacoes.sql.
// `valorDoLink` é o ?painel= da URL (token do painel): resolverPainel() já
// liga o modo painel, então o aviso que main.jsx manda logo em seguida
// (avisarEventoPainel) sai com o token no cabeçalho.
// Navegador com o login do gestor (escritório conferindo o link) não grava:
// senão a "última visualização do cliente" mostraria o teste do escritório.
export async function registrarVisualizacaoPainel(valorDoLink, competencia, versao) {
  const { id: clienteId } = await resolverPainel(valorDoLink);
  if (await navegadorDoEscritorio()) return;
  const linha = {
    cliente_id: clienteId,
    competencia: competencia || null,
    versao,
    user_agent: navigator.userAgent.slice(0, 300),
  };
  let { error } = await supabase.from('painel_visualizacoes').insert({ ...linha, aparelho_id: idAparelho() });
  // coluna nova (supabase-schema-painel-eventos-aparelho.sql) ainda não existe: grava sem ela
  if (error && ['42703', 'PGRST204'].includes(error.code)) ({ error } = await supabase.from('painel_visualizacoes').insert(linha));
  if (error) throw error;
}

// Link do painel de grupo mandado pelo WhatsApp do escritório: o que está no
// painel de cada empresa fica entregue pelo painel (Fechamento e Central de
// Entregas) — netlify/functions/painel-grupo-entregue.js. Devolve quantos
// documentos foram marcados no total.
export async function marcarPainelGrupoEntregue(clienteIds) {
  const resp = await fetch('/.netlify/functions/painel-grupo-entregue', {
    method: 'POST', headers: await cabecalhosFunctions(), body: JSON.stringify({ clienteIds }),
  });
  const r = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(r.error || `Falha ao marcar a entrega (${resp.status}).`);
  return (r.empresas || []).reduce((t, e) => t + (e.marcados || 0), 0);
}

// Cliente abriu o Consolidado do painel de grupo: conta como visita a cada
// empresa do grupo (ele está vendo os números e as guias de todas). Usa o
// token de cada empresa sem trocar o da página (o consolidado lê cada uma
// com o próprio token). painel-evento.js marca visto_em nas guias entregues.
export async function registrarVisualizacaoGrupo(tokens, competencia) {
  if (await navegadorDoEscritorio()) return;
  for (const token of tokens) {
    avisarEventoPainel(token, 'visualizacao', { competencia, token });
    try {
      const { id: clienteId } = await sessaoDoToken(token);
      const linha = { cliente_id: clienteId, competencia: competencia || null, versao: 'grupo', user_agent: navigator.userAgent.slice(0, 300) };
      const db = clienteComToken(token);
      let { error } = await db.from('painel_visualizacoes').insert({ ...linha, aparelho_id: idAparelho() });
      if (error && ['42703', 'PGRST204'].includes(error.code)) ({ error } = await db.from('painel_visualizacoes').insert(linha));
    } catch { /* visita não registrada: segue */ }
  }
}

// ---------- Recados por linha (escritório → cliente) ----------

// Recado manual que o escritório escreve numa linha do painel compartilhado
// (guia, honorário, pendência, obrigação) — tabela painel_recados
// (supabase-schema-painel-recados.sql). Devolve { chave do item: mensagem }.
export async function obterRecadosPainel(clienteId) {
  const { data, error } = await supabase
    .from('painel_recados')
    .select('item_chave, mensagem')
    .eq('cliente_id', clienteId);
  if (error) throw error;
  return Object.fromEntries((data || []).map((r) => [r.item_chave, r.mensagem]));
}

// Mensagem vazia apaga o recado da linha.
export async function salvarRecadoPainel(clienteId, itemChave, mensagem) {
  const texto = (mensagem || '').trim();
  const { error } = texto
    ? await supabase.from('painel_recados')
      .upsert({ cliente_id: clienteId, item_chave: itemChave, mensagem: texto, atualizado_em: new Date().toISOString() }, { onConflict: 'cliente_id,item_chave' })
    : await supabase.from('painel_recados').delete().eq('cliente_id', clienteId).eq('item_chave', itemChave);
  if (error) throw error;
}

// Avisa o escritório (WhatsApp do grupo + registro em painel_eventos, via
// netlify/functions/painel-evento.js) que o cliente abriu o painel ou baixou
// um arquivo. Só o link público chama isso — nunca as prévias de dentro do
// app. Nunca lança erro nem espera resposta: o aviso não pode atrapalhar o
// cliente abrindo o painel ou baixando a guia.
// A function identifica o cliente pelo token do painel (cabeçalho); o
// clienteId do corpo só vale pros links antigos, durante a transição.
// Vai junto o id anônimo do aparelho (aparelho.js) pro relatório de acessos,
// e `escritorio: true` quando o navegador tem o login do gestor — a function
// grava como origem "escritorio" e não manda aviso de "cliente abriu".
// `documentoId`: a guia aberta — a Central de Entregas mostra "aberta pelo cliente".
// `token`: o da empresa do evento, quando não é o da página (consolidado do grupo).
export function avisarEventoPainel(clienteId, tipo, { descricao = null, competencia = null, documentoId = null, token = null } = {}) {
  Promise.all([cabecalhosFunctions({}, token), navegadorDoEscritorio()])
    .then(([headers, escritorio]) => fetch('/.netlify/functions/painel-evento', {
      method: 'POST',
      headers,
      body: JSON.stringify({ clienteId, tipo, descricao, competencia, documentoId, aparelhoId: idAparelho(), escritorio }),
      keepalive: true, // a requisição termina mesmo se a aba mudar pro arquivo baixado
    }))
    .catch(() => {});
}

// Últimas aberturas/downloads do cliente, pro escritório ver no topo do painel.
// select('*'): aparelho_id/user_agent/origem só existem depois de
// supabase-schema-painel-eventos-aparelho.sql — pedir as colunas pelo nome
// daria erro antes disso. Acessos do próprio escritório ficam de fora.
export async function obterEventosPainel(clienteId, limite = 6) {
  const { data, error } = await supabase
    .from('painel_eventos')
    .select('*')
    .eq('cliente_id', clienteId)
    .order('criado_em', { ascending: false })
    .limit(limite * 3);
  if (error) throw error;
  return (data || []).filter((e) => e.origem !== 'escritorio').slice(0, limite);
}

// Relatório de acessos (RelatorioAcessosPainel.jsx): todos os eventos do
// período, de todas as empresas. `ate` é inclusivo (dia inteiro).
export async function obterEventosPainelPeriodo(desde, ate) {
  const fim = new Date(`${ate}T00:00:00`);
  fim.setDate(fim.getDate() + 1);
  const { data, error } = await supabase
    .from('painel_eventos')
    .select('*')
    .gte('criado_em', new Date(`${desde}T00:00:00`).toISOString())
    .lt('criado_em', fim.toISOString())
    .order('criado_em', { ascending: false })
    .limit(10000);
  if (error) throw error;
  return data || [];
}

export async function obterUltimaVisualizacaoPainel(clienteId) {
  const { data, error } = await supabase
    .from('painel_visualizacoes')
    .select('visualizado_em, competencia, versao')
    .eq('cliente_id', clienteId)
    .order('visualizado_em', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

// ---------- Honorários (módulo Honorários) ----------

// Honorários do cliente que entram no painel como obrigação a pagar: o da
// competência selecionada (mesmo se já pago, pro cliente ver que está
// quitado) + os pendentes de competências ANTERIORES (atrasado continua
// aparecendo até ser pago). Competências futuras ficam de fora — o
// honorário de 10/2026, gerado com antecedência, não aparece no painel de
// 09/2026. Mesma tabela da tela Honorários (honorariosApi.js).
// Honorário sem competência (ex: avulso antigo) segue a regra de antes:
// aparece enquanto estiver pendente.
function ordinalCompetencia(c) {
  const m = /^(\d{2})\/(\d{4})$/.exec(c || '');
  return m ? Number(m[2]) * 100 + Number(m[1]) : null;
}
export async function obterHonorariosPainel(clienteId, competencia, db = supabase) {
  const { data, error } = await db
    .from('honorarios')
    .select('*')
    .eq('cliente_id', clienteId);
  if (error) throw error;
  const atual = ordinalCompetencia(competencia);
  // consolidado pelo vencimento (mesma janela das guias): vence no período
  // da competência de referência ou continua pendente de antes
  const janela = atual != null ? janelaVencimentos(competencia) : null;
  return (data || [])
    .filter((h) => {
      if (h.competencia === competencia) return true;
      const venc = h.vencimento ? String(h.vencimento).slice(0, 10) : null;
      if (janela && venc && venc >= janela.inicio && venc <= janela.fim) return true;
      if (h.status !== 'pendente') return false;
      if (janela && venc) return venc < janela.inicio;
      const ord = ordinalCompetencia(h.competencia);
      return ord == null || atual == null || ord < atual;
    })
    .sort((a, b) => (a.vencimento || '').localeCompare(b.vencimento || ''));
}

// Grava o código de barras e o PIX copia e cola lidos da guia no navegador
// (codigosGuia.js) — netlify/functions/painel-codigos-guia.js confere os
// dígitos verificadores/CRC antes de gravar e devolve o que ficou valendo.
export async function salvarCodigosGuia(documentoId, { linhasDigitaveis, pixCopiaCola }, { releitura = false } = {}) {
  const resp = await fetch('/.netlify/functions/painel-codigos-guia', {
    method: 'POST',
    headers: await cabecalhosFunctions(),
    body: JSON.stringify({ documentoId, linhasDigitaveis, pixCopiaCola, releitura }),
  });
  if (!resp.ok) {
    const erro = await resp.json().catch(() => ({}));
    throw new Error(erro.error || 'Falha ao gravar os códigos da guia.');
  }
  return resp.json(); // { documentoId, linhaDigitavel, pixCopiaCola }
}

// Pede pra IA ler valor/vencimento de uma guia já anexada
// (netlify/functions/extrair-valor-guia.js) — a função grava em
// documentos.valor_guia e só lê cada documento uma vez.
export async function extrairValorGuia(documentoId) {
  const resp = await fetch('/.netlify/functions/extrair-valor-guia', {
    method: 'POST',
    headers: await cabecalhosFunctions(),
    body: JSON.stringify({ documentoId }),
  });
  if (!resp.ok) {
    const erro = await resp.json().catch(() => ({}));
    throw new Error(erro.error || 'Falha ao ler a guia.');
  }
  return resp.json(); // { documentoId, valor, vencimento }
}

// ── Documentos avulsos do painel (seção "Documentos") ──────────────────────
// Arquivos sem obrigação nem tarefa, marcados para o painel
// (supabase-schema-painel-documentos.sql). painel_competencia null = fixo,
// aparece em qualquer competência. Sem as colunas no banco, a consulta falha
// e o painel trata como "falta rodar o SQL".
export async function obterDocumentosPainel(clienteId, competencia) {
  const { data, error } = await supabase
    .from('documentos')
    .select('*')
    .eq('cliente_id', clienteId)
    .eq('painel_visivel', true)
    .or(`painel_competencia.is.null,painel_competencia.eq.${competencia}`)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function anexarDocumentoPainel(clienteId, arquivo, { titulo, competencia }) {
  const avisoEmpresa = await travarOutraEmpresa(arquivo, clienteId);
  const path = chaveStorage(arquivo);
  const { error: errUpload } = await supabase.storage.from(BUCKET).upload(path, arquivo, { contentType: arquivo.type || 'application/octet-stream' });
  if (errUpload) throw errUpload;
  const { data, error } = await supabase.from('documentos').insert({
    cliente_id: clienteId,
    nome_arquivo: arquivo.name,
    storage_path: path,
    tipo_mime: arquivo.type || null,
    tamanho_bytes: arquivo.size,
    tipo_documento_sugerido: titulo || null,
    observacao_ia: avisoEmpresa,
    status: 'confirmado',
    confirmado_em: new Date().toISOString(),
    painel_visivel: true,
    painel_competencia: competencia || null,
    painel_titulo: titulo || null,
  }).select().single();
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    throw error;
  }
  return data;
}

// patch: { painel_visivel?, painel_competencia?, painel_titulo? }
export async function definirDocumentoPainel(documentoId, patch) {
  const { data, error } = await supabase.from('documentos').update(patch).eq('id', documentoId).select().single();
  if (error) throw error;
  return data;
}
