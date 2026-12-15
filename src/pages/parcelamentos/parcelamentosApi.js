// parcelamentosApi.js
// Camada de dados do módulo Parcelamentos (ParcelamentosPage.jsx).
//
// Cadastro pela guia: o escritório sobe o PDF, o navegador lê os dados
// (leitorGuiaParcelamento.js), aqui se acha a empresa, cria/atualiza o
// parcelamento (chave: origem + CPF/CNPJ do devedor + conta) e grava a guia
// em `documentos` (bucket "documentos"), ligada ao parcelamento. Quando a
// empresa tem uma obrigação de parcelamento em aberto na competência da guia,
// a guia é ligada a ela também — é isso que a faz aparecer na baixa de
// pagamentos (pagamentosApi.listarGuiasPendentes) e no painel do cliente.
// Parcelamento "avulso": devedor que não é cliente cadastrado. Fica sem
// empresa (cliente_id nulo); o robô busca a guia e manda no WhatsApp do
// mesmo jeito, só não liga a obrigação nem ao painel. Dá pra ligar a uma
// empresa depois (vincularEmpresa).
// Schema: supabase-schema-parcelamentos-guias.sql.
import { supabase } from '../../lib/supabase';
import { lerGuiaParcelamento } from './leitorGuiaParcelamento';
import { perguntarAvisoPainel } from '../../lib/avisoPainelFila';
import { travarOutraEmpresa } from '../../lib/travaEmpresa';
import {
  ORIGENS, sugerirCliente, acharOuCriarParcelamento, acharObrigacaoParcelamento, camposGuiaParcelamento, criarTarefaParcelamento,
  criarObrigacoesParcelamento, sugestaoManual, dadosGuiaManual,
} from '../../lib/guiaParcelamento';

export { ORIGENS, sugerirCliente, sugestaoManual, dadosGuiaManual };

const BUCKET = 'documentos';

// ---------- LEITURA ----------

export async function listarParcelamentos() {
  const { data, error } = await supabase
    .from('parcelamentos')
    .select('*, clientes(id, nome, cnpj, ativo)')
    .order('created_at', { ascending: false });
  if (error) throw error;

  const ativos = (data || []).filter((p) => p.clientes?.ativo !== false); // sem empresas excluídas
  const ids = ativos.map((p) => p.id);
  let guias = [];
  if (ids.length) {
    const { data: docs, error: errDocs } = await supabase
      .from('documentos')
      .select('id, parcelamento_id, nome_arquivo, storage_path, valor_guia, vencimento_guia, parcela_numero, pago_em, obrigacao_id, created_at, entregue_em, entrega_destino, entrega_erro')
      .in('parcelamento_id', ids)
      .order('vencimento_guia', { ascending: false, nullsFirst: false });
    if (errDocs) throw errDocs;
    guias = docs || [];
  }
  const porParc = {};
  for (const g of guias) (porParc[g.parcelamento_id] ||= []).push(g);
  return ativos.map((p) => ({ ...p, guias: porParc[p.id] || [] }));
}

export { enviarGuia } from '../entregas/entregasApi';

export async function urlDaGuia(storagePath) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(storagePath, 60 * 10);
  if (error) throw error;
  return data.signedUrl;
}

// Liga um parcelamento avulso (e as guias dele) a uma empresa cadastrada.
// Já cria as obrigações das parcelas que faltam (devolve quantas).
export async function vincularEmpresa(parcelamentoId, clienteId) {
  await atualizarParcelamento(parcelamentoId, { cliente_id: clienteId });
  const { error } = await supabase.from('documentos').update({ cliente_id: clienteId })
    .eq('parcelamento_id', parcelamentoId).is('cliente_id', null);
  if (error) throw error;
  const { data: parc } = await supabase.from('parcelamentos').select('*').eq('id', parcelamentoId).maybeSingle();
  return parc ? criarObrigacoesParcelamento(supabase, parc, clienteId) : { criadas: 0 };
}

export async function atualizarParcelamento(id, patch) {
  const { error } = await supabase
    .from('parcelamentos')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}

// ---------- BUSCAR AGORA (fila do robô do servidor) ----------

// O robô olha a fila a cada minuto (deploy/robo-parcelamentos/robo.py).
// Schema: supabase-schema-parcelamentos-buscar-agora.sql.
// modo 'todas': o robô tira o print da tabela de parcelas e emite todas as
// que estão em aberto até o fim do mês (vencidas e a do mês), não só a próxima.
export async function solicitarBusca(ids, modo = null) {
  const patch = { busca_solicitada_em: new Date().toISOString() };
  if (modo) patch.busca_modo = modo;
  const { error } = await supabase
    .from('parcelamentos')
    .update(patch)
    .in('id', ids);
  if (!error) return;
  if (/busca_modo/.test(error.message || '')) {
    throw new Error('rode o supabase-schema-parcelamentos-obrigacoes.sql no Supabase.');
  }
  if (/busca_solicitada_em/.test(error.message || '')) {
    throw new Error('rode o supabase-schema-parcelamentos-buscar-agora.sql no Supabase.');
  }
  throw error;
}

export async function cancelarBusca(id) {
  await atualizarParcelamento(id, { busca_solicitada_em: null });
  await atualizarParcelamento(id, { busca_modo: null }).catch(() => {});
}

// Esperando o robô pegar, ou com o robô trabalhando nele. O limite de 2h
// solta o botão se o servidor cair no meio.
export function buscaEmAndamento(p, agora = Date.now()) {
  if (p.busca_solicitada_em) return true;
  return p.ultima_busca_status === 'buscando'
    && agora - new Date(p.ultima_busca_em || 0).getTime() < 2 * 3600 * 1000;
}

// ---------- IMPORTAÇÃO (passo 1: ler e conferir, sem gravar) ----------

export async function prepararImportacao(arquivos, clientes, parcelamentos) {
  const itens = [];
  for (const arquivo of arquivos) {
    const item = { chave: crypto.randomUUID(), arquivo, dados: null, erro: null, clienteId: null, como: null, avulso: false, duplicada: false };
    try {
      item.dados = await lerGuiaParcelamento(arquivo);
      Object.assign(item, sugerirCliente(item.dados, clientes, parcelamentos));
    } catch (e) {
      item.erro = e.message;
      // PDF que não deu pra ler: dá pra digitar os dados da guia (ver sugestaoManual)
      item.podeManual = true;
    }
    itens.push(item);
  }

  // guias já importadas (mesma linha digitável)
  const linhas = itens.map((i) => i.dados?.linhaDigitavel).filter(Boolean);
  if (linhas.length) {
    const { data } = await supabase.from('documentos').select('linha_digitavel').in('linha_digitavel', linhas);
    const ja = new Set((data || []).map((d) => d.linha_digitavel));
    for (const i of itens) if (i.dados && ja.has(i.dados.linhaDigitavel)) i.duplicada = true;
  }
  return itens;
}

// ---------- IMPORTAÇÃO (passo 2: gravar) ----------

// Cadastro do parcelamento e vínculo com a obrigação: src/lib/guiaParcelamento.js
// (o grupo "Documentos" do WhatsApp usa o mesmo código).

export async function salvarGuia(item) {
  const { dados, arquivo, avulso } = item;
  const clienteId = avulso ? null : item.clienteId;
  if (!clienteId && !avulso) throw new Error('Escolha a empresa ou marque como avulso.');
  const avisoEmpresa = await travarOutraEmpresa(arquivo, clienteId);

  const parcelamento = await acharOuCriarParcelamento(supabase, dados, clienteId);
  // parcelamento novo de uma empresa: tarefa dela para acompanhar as parcelas
  const tarefa = parcelamento.criado ? await criarTarefaParcelamento(supabase, dados, clienteId) : null;
  // e as obrigações das parcelas que faltam, uma por mês (antes de ligar a guia à obrigação)
  const obrigacoes = parcelamento.criado ? await criarObrigacoesParcelamento(supabase, parcelamento, clienteId) : { criadas: 0 };

  const path = `parcelamentos/${crypto.randomUUID()}.pdf`;
  const { error: errUp } = await supabase.storage.from(BUCKET).upload(path, arquivo, { contentType: 'application/pdf' });
  if (errUp) throw errUp;

  const obrigacaoId = clienteId ? await acharObrigacaoParcelamento(supabase, clienteId, dados).catch(() => null) : null;
  const agora = new Date().toISOString();
  const { error } = await supabase.from('documentos').insert({
    cliente_id: clienteId,
    nome_arquivo: arquivo.name,
    storage_path: path,
    tipo_mime: 'application/pdf',
    tamanho_bytes: arquivo.size,
    status: 'confirmado',
    confirmado_em: agora,
    ...camposGuiaParcelamento(dados, parcelamento.id, obrigacaoId, agora),
    ...(avisoEmpresa ? { observacao_ia: avisoEmpresa } : {}),
  });
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]).catch(() => {});
    throw error;
  }
  // guia nova: pergunta se avisa o cliente no WhatsApp
  perguntarAvisoPainel(clienteId);
  return { parcelamentoId: parcelamento.id, ligadaObrigacao: !!obrigacaoId, tarefaCriada: !!tarefa, obrigacoesCriadas: obrigacoes.criadas, erroObrigacoes: obrigacoes.erro };
}
