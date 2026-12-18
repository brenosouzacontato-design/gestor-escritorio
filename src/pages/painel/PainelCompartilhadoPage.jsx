import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  CalendarIcon, ChevronDownIcon, DownloadIcon, CheckCircleIcon, AlertTriangleIcon, ClockIcon, TrendingUpIcon,
  ClipboardListIcon, EyeIcon, EyeOffIcon, WalletIcon, CopyIcon, FileTextIcon, FolderOpenIcon, PaperclipIcon, PinIcon, XIcon, SettingsIcon, UserIcon, MessageSquareIcon, PartyPopperIcon, BellIcon, SendIcon, BarcodeIcon, QrCodeIcon, CheckSquareIcon, CheckIcon,
} from 'lucide-react';
import { chavePainelPorId, urlPublica } from '../../lib/linksPublicos';
import { supabase } from '../../lib/supabase';
import AcessoPainel, { obterClientePagina } from './AcessoPainel';
import { listarNfseEmitidas, baixarNfse, listarNfsePendentes, completarNfse, linkPdfNfse, numeroWhatsapp } from './nfsePainelApi';
import LinhaNfsePendente from './NfsePendenteLinha';
import PixParaIdentificar, { usePixPedidos } from './PixParaIdentificar';
import { descreverAparelho } from './aparelho';
import { abrirLinkAssinado, baixarComNome, criarLinkAssinado } from '../documentos/documentosApi';
import { lerCodigosDaGuia } from './codigosGuia';
import AvisoPainelModal from '../../components/AvisoPainelModal';
import { GraficoFaturamento, ComparativoDas, ComparativoPjPf, NotasEntrada, TarefasDoCliente } from './PainelClientePage';

// Comparativo PJ x PF (carnê-leão): só para alguns clientes, ligado pelo
// escritório no modo de edição. Fica na mesma coluna das seções ocultas
// (clientes.painel_secoes_ocultas), mas ao contrário: presente = mostra.
// Assim chega ao link público sem coluna nova no banco.
const CHAVE_COMPARATIVO_PF = 'mostrar:comparativo_pf';
import { calcularAliquotaNominal } from '../../lib/simplesNacional';
import { camposLidos, faltaLer } from '../../lib/recalculo';
import {
  ehImposto, ehDas, diasParaVencer, competenciaOrdinal, somaValores, temValor,
  filtrarOutrasCompetencias, montarGuias, montarPendencias, chaveParcelamentoFiscal, montarHonorarios,
  opcoesCompetenciaPainel, competenciaPermitida, competenciasParaLiberar,
  alertaVencida, alertaUrgente, indicadoresPainel, situacaoFiscalGeral, guiaSaiDaLista,
} from './painelRegras';
import {
  obterItensConsolidados, obterGerenciaisPorCompetencia, obterDadosGerenciais, obterDocumentosPorObrigacao,
  obterDocumentosPorTarefa, obterSituacaoFiscalMaisRecente, obterCndVigente, obterHistoricoFaturamento,
  obterUltimaVisualizacaoPainel, extrairValorGuia, obterHonorariosPainel, obterDocumentosFiscais,
  definirSecoesOcultasPainel, definirCompetenciasPainel, atualizarDadosGerenciais, atualizarValorGuia, obterTarefasDoCliente,
  avisarEventoPainel, obterEventosPainel, obterRecadosPainel, salvarRecadoPainel, marcarGuiaPaga, salvarCodigosGuia,
  obterDocumentosPainel, anexarDocumentoPainel, definirDocumentoPainel,
} from './painelApi';
import { obterConfigPix } from '../honorarios/honorariosApi';
import {
  prepararPainelComoApp, situacaoNotificacoesPainel, ativarNotificacoesPainel, contarAparelhosPush, enviarNotificacaoCliente,
} from './painelPush';

// Nova versão do painel do cliente (link compartilhado, ?painel=<token do painel>&competencia=MM/YYYY
// — ver main.jsx; a versão completa antiga continua em PainelClientePage.jsx,
// acessível com &versao=1). Página única, nessa ordem:
//   1. Fiscal: números da Declaração do Simples do mês + evolução do faturamento;
//   2. cards de impostos em aberto (Relatório de Situação Fiscal), a vencer e
//      vencidos (guias anexadas);
//   3. impostos consolidados pela data de vencimento, independente da
//      competência (que aparece em cada linha só como referência): o que vence
//      no mês da competência selecionada e no seguinte, mais tudo que segue em
//      aberto de antes. Com guia anexada (valor + download) ou "aguardando
//      guia" (só o vencimento, sem entrar nos cards) — o DAS de mês com
//      faturamento zerado aparece como "Sem movimento";
//   4. pendências do Relatório de Situação Fiscal (RFB/PGFN), com nome legível
//      do tributo, competência e valor atualizado;
//   5. demais obrigações/tarefas de Fiscal e Folha — concluídas só aparecem
//      se tiverem anexo pra baixar.
// `admin` (prévia de dentro do app) mostra a última vez que o cliente abriu o
// link e libera o modo de edição (engrenagem no cabeçalho): ocultar seções
// pro cliente (clientes.painel_secoes_ocultas, mesma coluna e mesmas chaves
// do painel completo onde a seção é a mesma) e corrigir os números da
// Declaração do Simples e o valor das guias.

// Área (Fiscal/Folha) pelo departamento — o resto (Contábil, Societário...)
// fica de fora da lista de obrigações/tarefas.
function areaObrigacao(o) {
  const nome = (o.departamentos?.nome || '').toLowerCase();
  if (/folha|pessoal|dp\b/.test(nome)) return 'Folha';
  if (/fiscal/.test(nome)) return 'Fiscal';
  return null;
}
// Tarefas entram de qualquer departamento (diferente das obrigações): é o
// que o escritório fez ou está fazendo pela empresa no mês.
const AREAS_TAREFA = { folha: 'Folha', pessoal: 'Folha', fiscal: 'Fiscal', contabil: 'Contábil', societario: 'Societário', geral: 'Geral' };
function areaTarefa(t) {
  return AREAS_TAREFA[(t.departamento || '').toLowerCase()] || 'Escritório';
}

function fmt(v) {
  return Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
function fmtPct(v) {
  return v == null ? '—' : `${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
}
function fmtData(iso) {
  if (!iso) return '';
  return new Date(iso + 'T00:00:00').toLocaleDateString('pt-BR');
}
function fmtDataHora(ts) {
  const d = new Date(ts);
  return `${d.toLocaleDateString('pt-BR')} às ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
}
function fmtHaQuanto(ts) {
  const min = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
  if (min < 1) return 'agora há pouco';
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `há ${h} h`;
  const dias = Math.round(h / 24);
  return `há ${dias} dia${dias !== 1 ? 's' : ''}`;
}
function fmtDias(dias) {
  if (dias == null) return null;
  if (dias === 0) return 'vence hoje';
  if (dias > 0) return `vence em ${dias} dia${dias !== 1 ? 's' : ''}`;
  return `venceu há ${Math.abs(dias)} dia${Math.abs(dias) !== 1 ? 's' : ''}`;
}
const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
// Número digitado no modo de edição: aceita "1.234,56" e "1234.56". Vazio
// vira null (apaga o valor); texto que não é número devolve undefined.
function parseNumero(texto) {
  const t = (texto || '').replace(/[R$%\s]/g, '');
  if (t === '') return null;
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) ? n : undefined;
}

// Link público: resolve o token antes de montar a página (AcessoPainel.jsx);
// dentro do app (admin) o id já é o do cliente.
// Troca um anexo de guia em dados.anexos: o principal de cada obrigação e
// também a cópia dentro de `arquivos` (obrigação com várias guias).
function trocarAnexo(anexos, id, fn) {
  return Object.fromEntries(Object.entries(anexos).map(([k, a]) => {
    const arquivos = a.arquivos?.map((x) => (x.id === id ? fn(x) : x));
    const novo = a.id === id ? fn(a) : a;
    return [k, arquivos ? { ...novo, arquivos } : novo];
  }));
}
// Todas as guias anexadas aos impostos do painel (cada uma das guias de uma
// obrigação com várias), sem os documentos só 'visivel' (declaração, recibo).
function guiasDosImpostos(d) {
  return d.impostos.flatMap((o) => {
    const a = d.anexos[o.id];
    if (!a) return [];
    return a.arquivos?.length ? a.arquivos.filter((x) => x.painel_exibicao !== 'visivel') : [a];
  });
}

export default function PainelCompartilhadoPage(props) {
  if (props.admin) return <PainelCompartilhado {...props} />;
  return (
    <AcessoPainel valor={props.clienteId}>
      {(sessao) => <PainelCompartilhado {...props} clienteId={sessao.id} sessao={sessao} />}
    </AcessoPainel>
  );
}

// `semRegistro`: link público aberto pelo escritório (link da carteira,
// PainelCarteiraPage.jsx) — mesma página do cliente, mas download não vira
// evento do cliente e não oferece ativar as notificações dele.
// `largura`: o cliente vê no celular (720); telas de trabalho do escritório
// (link da carteira) passam uma largura maior pra usar a tela toda.
function PainelCompartilhado({ clienteId, competencia: competenciaInicial, admin = false, sessao = null, semRegistro = false, largura = 720 }) {
  const registrar = !admin && !semRegistro;
  const [competencia, setCompetencia] = useState(competenciaInicial);
  // Início do cliente no escritório: no link público vem da sessão; dentro do app, do banco
  // (sem a coluna no banco, a consulta falha e o seletor fica sem limite).
  const [inicioEscritorio, setInicioEscritorio] = useState(sessao ? sessao.inicio_escritorio || null : null);
  // Competências que o escritório liberou para o cliente (clientes.painel_competencias);
  // vazio = automático. Sem a coluna no banco, fica no automático.
  const [liberadas, setLiberadas] = useState(sessao ? sessao.painel_competencias || [] : []);
  useEffect(() => {
    if (sessao) return undefined;
    let ativo = true;
    const ler = (colunas) => supabase.from('clientes').select(colunas).eq('id', clienteId).maybeSingle();
    ler('inicio_escritorio, painel_competencias')
      .then((r) => (r.error ? ler('inicio_escritorio') : r))
      .then(({ data, error }) => {
        if (!ativo || error) return;
        setInicioEscritorio(data?.inicio_escritorio || null);
        setLiberadas(data?.painel_competencias || []);
      });
    return () => { ativo = false; };
  }, [clienteId, sessao]);
  const opcoesComp = opcoesCompetenciaPainel(competenciaInicial, { inicio: inicioEscritorio, liberadas, admin });
  const chaveOpcoes = opcoesComp.join();
  // Link com competência fora das permitidas (anterior ao início, ou não
  // liberada pelo escritório): abre na permitida mais próxima
  useEffect(() => {
    const opcoes = chaveOpcoes.split(',');
    if (!opcoes.includes(competencia)) setCompetencia(competenciaPermitida(opcoes, competencia));
  }, [chaveOpcoes, competencia]);
  const [dados, setDados] = useState(null);
  const [ultimaVisualizacao, setUltimaVisualizacao] = useState(undefined); // undefined = carregando/indisponível
  const [eventos, setEventos] = useState([]); // últimas aberturas/downloads do cliente (painel_eventos)
  const [lendoGuias, setLendoGuias] = useState(() => new Set()); // ids de documentos sendo lidos pela IA
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState(null);
  const [editandoPainel, setEditandoPainel] = useState(false);
  // aviso no WhatsApp do cliente: 'painel' (botão) ou 'edicao' (ao concluir a edição)
  const [avisoAberto, setAvisoAberto] = useState(null);
  const [erroEdicao, setErroEdicao] = useState(null);
  const [nfseEmitidas, setNfseEmitidas] = useState([]); // notas de serviço emitidas pelo gestor (módulo NFS-e)
  const [nfsePendentes, setNfsePendentes] = useState([]); // notas a emitir em que falta informação (o cliente completa)
  const [pixPedidos, responderPix] = usePixPedidos(clienteId); // PIX do extrato que o escritório pediu para identificar
  const editando = admin && editandoPainel;

  // Fora do Promise.all do painel: sem o módulo de NFS-e no banco (ou com a
  // function fora do ar) a seção só não aparece.
  useEffect(() => {
    let ativo = true;
    listarNfseEmitidas(clienteId, competencia, { recentes: true })
      .then((notas) => ativo && setNfseEmitidas(notas))
      .catch(() => ativo && setNfseEmitidas([]));
    return () => { ativo = false; };
  }, [clienteId, competencia]);

  // Pendentes não dependem da competência do painel: são tudo o que ainda falta emitir
  useEffect(() => {
    let ativo = true;
    listarNfsePendentes(clienteId)
      .then((notas) => ativo && setNfsePendentes(notas))
      .catch(() => ativo && setNfsePendentes([]));
    return () => { ativo = false; };
  }, [clienteId]);

  const completarPendente = async (nota, campos) => {
    const salva = await completarNfse(clienteId, nota.id, campos);
    // nota com ciência do cliente (já tinha sido emitida) sai da lista
    setNfsePendentes((lista) => (salva.ciente ? lista.filter((n) => n.id !== salva.id) : lista.map((n) => (n.id === salva.id ? salva : n))));
    return salva;
  };

  const enviarNotaWhatsapp = async (nota, numero) => {
    // abre a aba já no clique (antes do await) para não cair no bloqueio de pop-up
    const aba = window.open('', '_blank');
    try {
      const { url } = await linkPdfNfse(clienteId, nota.id);
      const texto = `Olá${nota.tomador ? `, ${nota.tomador.split(' ')[0]}` : ''}! Segue a nota fiscal de serviço nº ${nota.numero || ''}`
        + `${nota.valor != null ? ` (${fmt(nota.valor)})` : ''}: ${url}`;
      const destino = `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
      if (aba) aba.location.href = destino; else window.location.href = destino;
      if (registrar) avisarEventoPainel(clienteId, 'download', { descricao: `NFS-e nº ${nota.numero} enviada por WhatsApp`, competencia });
    } catch (e) {
      if (aba) aba.close();
      window.alert(e.message);
    }
  };

  const baixarNotaEmitida = (nota, formato) => {
    if (registrar) avisarEventoPainel(clienteId, 'download', { descricao: `NFS-e nº ${nota.numero} (${formato.toUpperCase()})`, competencia });
    return baixarNfse(clienteId, nota, formato).catch((e) => window.alert(e.message));
  };

  useEffect(() => {
    if (!admin) return;
    obterUltimaVisualizacaoPainel(clienteId).then(setUltimaVisualizacao).catch(() => setUltimaVisualizacao(undefined));
    // tabela nova (supabase-schema-painel-eventos.sql) — tolera ainda não existir
    obterEventosPainel(clienteId).then(setEventos).catch(() => setEventos([]));
  }, [clienteId, admin]);

  useEffect(() => {
    (async () => {
      setCarregando(true);
      setErro(null);
      try {
        const [{ data: cliente, error: errCliente }, consolidados, gerenciais, historico, situacaoFiscal, cndManual, honorarios, configPix, notasEntrada, tarefasCliente, recados, documentosPainel] = await Promise.all([
          obterClientePagina(clienteId, sessao, 'nome, cnpj, regime, painel_secoes_ocultas'),
          // impostos/obrigações/tarefas consolidados pelo vencimento (todas as competências)
          obterItensConsolidados(clienteId, competencia),
          // tabelas novas toleram ainda não existir no banco, igual ao painel completo
          obterDadosGerenciais(clienteId, competencia).catch(() => null),
          obterHistoricoFaturamento(clienteId).catch(() => []),
          obterSituacaoFiscalMaisRecente(clienteId, competencia).catch(() => null),
          // CND mais recente de cada esfera (não só a do mês)
          obterCndVigente(clienteId, competencia).catch(() => null),
          obterHonorariosPainel(clienteId, competencia).catch(() => []),
          obterConfigPix().catch(() => ({ chavePix: '', favorecido: '' })),
          obterDocumentosFiscais(clienteId, competencia, 'entrada').catch(() => []),
          obterTarefasDoCliente(clienteId).catch(() => []),
          // tabela nova (supabase-schema-painel-recados.sql) — tolera ainda não existir
          obterRecadosPainel(clienteId).catch(() => ({})),
          // null = colunas novas ainda não criadas (supabase-schema-painel-documentos.sql)
          obterDocumentosPainel(clienteId, competencia).catch(() => null),
        ]);
        if (errCliente) throw errCliente;
        const impostos = consolidados.obrigacoes.filter(ehImposto);
        const outrasObrigacoes = consolidados.obrigacoes.filter((o) => !ehImposto(o) && areaObrigacao(o));
        const tarefasArea = consolidados.tarefas.filter((t) => areaTarefa(t));
        // DAS de outras competências usam a Declaração do Simples da própria competência
        const competenciasDas = [...new Set(impostos.filter(ehDas).map((o) => o.competencia).filter((c) => c && c !== competencia))];
        const [anexos, anexosTarefa, gerenciaisOutras] = await Promise.all([
          obterDocumentosPorObrigacao([...impostos, ...outrasObrigacoes].map((o) => o.id)).catch(() => ({})),
          obterDocumentosPorTarefa(tarefasArea.map((t) => t.id)).catch(() => ({})),
          obterGerenciaisPorCompetencia(clienteId, competenciasDas).catch(() => ({})),
        ]);
        const gerenciaisPorComp = { ...gerenciaisOutras, ...(gerenciais ? { [competencia]: gerenciais } : {}) };
        const visiveis = filtrarOutrasCompetencias({ impostos, outrasObrigacoes, tarefasArea, anexos }, competencia);
        setDados({ cliente, ...visiveis, anexos, anexosTarefa, gerenciais, gerenciaisPorComp, historico, situacaoFiscal, cndManual, honorarios, configPix, notasEntrada, tarefasCliente, recados, documentosPainel });
      } catch (e) {
        setErro(e.message);
      } finally {
        setCarregando(false);
      }
    })();
  }, [clienteId, competencia]);

  const tentadas = useRef(new Set()); // uma tentativa por guia a cada abertura do painel
  // Guias anexadas que a IA ainda não leu: dispara a leitura (uma requisição
  // por guia, em paralelo) e vai preenchendo o valor conforme cada uma volta.
  // Só roda quando a coluna valor_guia_extraido_em existe — antes do schema
  // aplicado o painel segue mostrando "valor na guia".
  useEffect(() => {
    if (!dados) return;
    const obrigacaoDe = new Map(dados.impostos.map((o) => [o.id, o]));
    const pendentes = guiasDosImpostos(dados)
      .filter((a) => faltaLer(a, obrigacaoDe.get(a?.obrigacao_id)) && !tentadas.current.has(a.id));
    if (pendentes.length === 0) return;
    pendentes.forEach((a) => tentadas.current.add(a.id));
    setLendoGuias((prev) => new Set([...prev, ...pendentes.map((a) => a.id)]));
    pendentes.forEach((anexo) => {
      extrairValorGuia(anexo.id)
        .then((r) => setDados((d) => d && {
          ...d,
          anexos: trocarAnexo(d.anexos, anexo.id,
            (a) => ({ ...a, ...camposLidos(r) })),
        }))
        .catch(() => {})
        .finally(() => setLendoGuias((prev) => { const n = new Set(prev); n.delete(anexo.id); return n; }));
    });
  }, [dados]);

  // Código de barras e PIX copia e cola das guias em aberto: lidos uma vez
  // por guia no navegador de quem abrir o painel primeiro (codigosGuia.js) e
  // gravados já conferidos (painel-codigos-guia.js). Uma guia por vez, pra
  // não baixar e desenhar vários PDFs ao mesmo tempo no celular do cliente.
  // Só roda quando a coluna codigos_extraidos_em existe (schema aplicado).
  // No painel aberto pelo escritório (admin), guia já lida que ficou sem
  // nenhum código ganha uma releitura por sessão; o botão "Ler códigos de
  // novo" do modo de edição força na hora.
  const codigosEmLeitura = useRef(new Set());
  const [relendo, setRelendo] = useState(() => new Set()); // ids sendo relidos pelo botão
  const lerCodigos = async (anexo, releitura) => {
    const lidos = await lerCodigosDaGuia(await criarLinkAssinado(anexo.storage_path), anexo.tipo_mime);
    const r = await salvarCodigosGuia(anexo.id, lidos, { releitura });
    setDados((d) => d && {
      ...d,
      anexos: trocarAnexo(d.anexos, anexo.id,
        (a) => ({ ...a, linha_digitavel: r.linhaDigitavel, pix_copia_cola: r.pixCopiaCola, codigos_extraidos_em: new Date().toISOString() })),
    });
    return r;
  };
  const semCodigo = (a) => !a.linha_digitavel && !a.pix_copia_cola;
  useEffect(() => {
    if (!dados) return;
    const pendentes = guiasDosImpostos(dados)
      .filter((a) => a && 'codigos_extraidos_em' in a && !a.pago_em && !codigosEmLeitura.current.has(a.id)
        && (!a.codigos_extraidos_em || (admin && semCodigo(a))));
    if (pendentes.length === 0) return;
    pendentes.forEach((a) => codigosEmLeitura.current.add(a.id));
    (async () => {
      for (const anexo of pendentes) {
        try {
          await lerCodigos(anexo, !!anexo.codigos_extraidos_em);
        } catch {
          // falha de rede/leitura: tenta de novo na próxima vez que o painel abrir
        }
      }
    })();
  }, [dados]);
  const relerCodigos = async (anexo) => {
    setRelendo((s) => new Set(s).add(anexo.id));
    try {
      const r = await lerCodigos(anexo, true);
      setErroEdicao(r.linhaDigitavel || r.pixCopiaCola ? null
        : 'Não achei código de barras nem QR do PIX nessa guia (PDF só com imagem, ou guia sem PIX). Confira o arquivo anexado.');
    } catch (e) {
      setErroEdicao(`Não consegui ler a guia: ${e.message}`);
    }
    setRelendo((s) => { const n = new Set(s); n.delete(anexo.id); return n; });
  };

  // `descricao` diz o que é o arquivo no aviso pro escritório — só o link
  // público avisa (o download feito na prévia de dentro do app não conta)
  // copiar o PIX / código de barras da guia conta como "abriu a guia" na
  // Central de Entregas (o cliente pode pagar sem baixar o PDF)
  const copiouCodigo = (anexo, descricao) => {
    if (registrar) avisarEventoPainel(clienteId, 'download', { descricao, competencia, documentoId: anexo.id });
  };
  // com `nomeArquivo` o arquivo baixa com o nome original (anexos de
  // obrigação/tarefa); sem ele abre numa aba, como antes (declaração, relatório…)
  const baixar = (storagePath, descricao, documentoId = null, nomeArquivo = null) => {
    if (registrar) avisarEventoPainel(clienteId, 'download', { descricao, competencia, documentoId });
    const pedido = nomeArquivo ? baixarComNome(storagePath, nomeArquivo) : abrirLinkAssinado(storagePath);
    return pedido.catch(() => null);
  };

  const secoesOcultas = dados?.cliente?.painel_secoes_ocultas || [];
  const oculta = (chave) => secoesOcultas.includes(chave);
  const toggleSecao = async (chave) => {
    const proxima = oculta(chave) ? secoesOcultas.filter((s) => s !== chave) : [...secoesOcultas, chave];
    setDados((d) => ({ ...d, cliente: { ...d.cliente, painel_secoes_ocultas: proxima } }));
    try {
      await definirSecoesOcultasPainel(clienteId, proxima);
      setErroEdicao(null);
    } catch (e) {
      setDados((d) => ({ ...d, cliente: { ...d.cliente, painel_secoes_ocultas: secoesOcultas } }));
      setErroEdicao(`Não foi possível salvar: ${e.message}`);
    }
  };
  const propsOc = { secoesOcultas, editando, onToggle: toggleSecao };
  // Itens ocultos um a um (guia, obrigação, tarefa): mesma coluna das seções,
  // com a chave "item:<id>" — o id da obrigação/tarefa vale em qualquer competência
  const itemOculto = (id) => secoesOcultas.includes(`item:${id}`);
  const alternarItem = (id) => toggleSecao(`item:${id}`);

  // Correções do modo de edição: aplica na tela na hora e desfaz se o banco recusar
  const salvarGerencial = async (campo, valor) => {
    const anterior = dados.gerenciais;
    setDados((d) => ({ ...d, gerenciais: { ...d.gerenciais, [campo]: valor } }));
    try {
      await atualizarDadosGerenciais(clienteId, competencia, { [campo]: valor });
      setErroEdicao(null);
    } catch (e) {
      setDados((d) => ({ ...d, gerenciais: anterior }));
      setErroEdicao(`Não foi possível salvar: ${e.message}`);
    }
  };
  // Recado manual do escritório numa linha (guia, honorário, pendência, obrigação)
  const salvarRecado = async (chave, mensagem) => {
    const anterior = dados.recados;
    setDados((d) => ({ ...d, recados: { ...d.recados, [chave]: mensagem.trim() } }));
    try {
      await salvarRecadoPainel(clienteId, chave, mensagem);
      setErroEdicao(null);
    } catch (e) {
      setDados((d) => ({ ...d, recados: anterior }));
      setErroEdicao(/painel_recados/.test(e.message || '')
        ? 'Não foi possível salvar o recado: falta criar a tabela — rode supabase-schema-painel-recados.sql no SQL Editor do Supabase.'
        : `Não foi possível salvar o recado: ${e.message}`);
    }
  };
  const salvarGuiaPaga = async (anexo, paga) => {
    const trocar = (novo) => setDados((d) => ({
      ...d, anexos: trocarAnexo(d.anexos, anexo.id, (a) => ({ ...a, ...novo })),
    }));
    // marcar como paga na mão = baixa manual: pede a justificativa (fica no
    // histórico da tela Pagamentos)
    let justificativa = null;
    if (paga) {
      justificativa = window.prompt('Baixa manual — informe a justificativa (ex: cliente confirmou o pagamento, conferido no e-CAC):');
      if (justificativa === null) return;
      if (!justificativa.trim()) { setErroEdicao('A baixa manual precisa de justificativa.'); return; }
    }
    try {
      const patch = await marcarGuiaPaga(anexo.id, paga, justificativa);
      trocar({ ...anexo, ...patch });
      setErroEdicao(null);
    } catch (e) {
      setErroEdicao(/baixa_manual|baixa_justificativa|baixa_por|baixa_registrada_em/.test(e.message || '')
        ? 'Não foi possível marcar: faltam as colunas de baixa — rode supabase-schema-comprovantes-pagamento.sql no SQL Editor do Supabase.'
        : /pago_em|valor_pago|comprovante/.test(e.message || '')
          ? 'Não foi possível marcar: faltam as colunas de pagamento — rode supabase-schema-guia-pagamento.sql no SQL Editor do Supabase.'
          : `Não foi possível salvar: ${e.message}`);
    }
  };
  const salvarValorGuia = async (anexo, valor) => {
    const trocar = (novo) => setDados((d) => ({
      ...d, anexos: trocarAnexo(d.anexos, anexo.id, (a) => ({ ...a, ...novo })),
    }));
    trocar({ ...anexo, valor_guia: valor, valor_guia_extraido_em: new Date().toISOString() });
    try {
      await atualizarValorGuia(anexo.id, valor);
      setErroEdicao(null);
    } catch (e) {
      trocar(anexo);
      setErroEdicao(`Não foi possível salvar: ${e.message}`);
    }
  };

  const guias = dados && montarGuias(dados, competencia).map((g) => ({ ...g, lendo: g.anexo && lendoGuias.has(g.anexo.id) }));
  // INSS da empresa na competência (pró-labore/folha — guia do INSS ou da
  // DCTFWeb), pro comparativo PJ x PF. Parcelamento e recálculo não entram:
  // não são custo do mês. null = nenhuma guia de INSS com valor.
  const inssEmpresa = (() => {
    const doMes = (guias || []).filter((g) => g.competencia === competencia && g.valor != null
      && /\binss\b|dctf\s*web/i.test(g.titulo || '') && !/parcelamento|rec[aá]lculo/i.test(g.titulo || ''));
    return doMes.length ? somaValores(doMes) : null;
  })();
  // O cliente vê só as guias da competência do painel (as da 09 ficam no
  // painel da 09 — filtrarOutrasCompetencias): em aberto pra pagar e as já
  // pagas, com o comprovante. Concluída-vencida sem pagamento sai da lista
  // (guiaSaiDaLista); no modo de edição o escritório ainda vê, esmaecido. Débito que a Receita ainda cobra aparece
  // em Pendências pelo Relatório de Situação Fiscal.
  const guiaResolvida = (g) => guiaSaiDaLista(g);
  const itemResolvido = (it) => (it.status === 'concluido' || it.status === 'nao_aplica')
    // documento entregue na própria competência (ex: holerite, recibo) continua pra baixar
    && !(it.anexo && it.competencia === competencia);
  const aparece = (id, resolvido) => editando || (!resolvido && !itemOculto(id));
  // Linhas do Relatório de Situação Fiscal: o escritório escolhe quais o cliente vê
  // (olho de cada linha no modo edição; a chave é estável entre relatórios).
  const pendenciasTodas = dados && montarPendencias(dados.situacaoFiscal);
  const pendencias = pendenciasTodas && pendenciasTodas.filter((p) => !itemOculto(p.chave));
  // o que foi atribuído ao cliente já aparece em "Suas tarefas" — não repete na lista geral
  const idsDoCliente = new Set((dados?.tarefasCliente || []).map((t) => t.id));
  const itensArea = dados && montarObrigacoesTarefas(dados, competencia).filter((it) => !idsDoCliente.has(it.id));
  const honorarios = dados ? montarHonorarios(dados.honorarios) : [];
  // Cards de vencidos / a vencer e total da lista de impostos (regras em painelRegras.js)
  const {
    honorariosCard, guiasVencidas, honorariosVencidos, pendenciasVencidas, aVencer, vencidos, guiasEmAberto,
  } = indicadoresPainel({ guias, honorarios, pendencias, oculta, itemOculto });
  // Tudo quitado: toda guia com valor a pagar da competência está paga, e não
  // sobrou honorário em aberto, débito vencido na Receita nem tarefa do cliente
  const guiasAPagar = guias ? guias.filter((g) => !g.semMovimento && g.anexo) : [];
  const tudoQuitado = !!dados && guiasAPagar.length > 0 && guiasAPagar.every((g) => g.paga)
    && honorarios.every((h) => h.concluida)
    && (pendencias || []).every((p) => p.aVencer)
    && dados.tarefasCliente.length === 0;
  const proximoVencimento = aVencer.find((g) => g.vencimento && g.dias >= 0)?.vencimento;
  const datasAVencer = new Set(aVencer.filter((g) => g.vencimento).map((g) => g.vencimento));
  const semMovimento = dados?.gerenciais?.faturamento_periodo != null && Number(dados.gerenciais.faturamento_periodo) === 0;

  return (
    <RecadosContext.Provider value={{ recados: dados?.recados || {}, editando, salvar: salvarRecado, itemOculto, alternarItem }}>
    <div style={{ minHeight: '100vh', background: 'var(--bg)', padding: '24px 12px' }}>
      <div style={{ maxWidth: largura, margin: '0 auto', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-xl)', overflow: 'hidden' }}>

        {/* ── Cabeçalho ── */}
        <div style={{ padding: '20px 22px', background: 'var(--navy)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11, color: 'var(--navy-text)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.04em' }}>
                Painel fiscal
              </div>
              <div style={{ fontSize: 19, color: '#fff', fontWeight: 700, marginTop: 4 }}>{carregando && !dados ? '...' : dados?.cliente?.nome}</div>
              {dados?.cliente && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  {dados.cliente.cnpj && <ChipCabecalho>{dados.cliente.cnpj}</ChipCabecalho>}
                  <ChipCabecalho>{dados.cliente.regime || 'SN'}</ChipCabecalho>
                  <ChipSituacao situacaoFiscal={dados.situacaoFiscal} cndManual={dados.cndManual} soAVencer={pendencias.length > 0 && pendencias.every((p) => p.aVencer)} />
                </div>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select value={competencia} onChange={(e) => setCompetencia(e.target.value)}
                style={{ fontSize: 12, color: '#fff', background: 'rgba(255,255,255,.1)', border: '1px solid rgba(255,255,255,.2)',
                  borderRadius: 6, padding: '5px 8px', fontWeight: 600 }}>
                {opcoesComp.map((c) => (
                  <option key={c} value={c} style={{ color: '#000' }}>
                    Competência {c}{admin && liberadas.length > 0 && !liberadas.includes(c) ? ' (cliente não vê)' : ''}
                  </option>
                ))}
              </select>
              {admin && (
                <button type="button" onClick={() => setAvisoAberto('painel')}
                  title="Avisar o cliente no WhatsApp, com o link do painel e as guias novas"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 30, borderRadius: 8, padding: '0 10px', flexShrink: 0,
                    cursor: 'pointer', fontSize: 11, fontWeight: 600, color: '#fff', whiteSpace: 'nowrap',
                    border: '1px solid rgba(255,255,255,.2)', background: 'rgba(255,255,255,.1)' }}>
                  <SendIcon size={13} /> Notificar cliente
                </button>
              )}
              {admin && (
                <button type="button" onClick={() => {
                  // ao concluir a edição, pergunta se avisa o cliente
                  if (editandoPainel) setAvisoAberto('edicao');
                  setEditandoPainel((v) => !v);
                }}
                  title={editandoPainel ? 'Sair do modo de edição' : 'Ocultar seções e corrigir valores antes de compartilhar'}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 30, borderRadius: 8, padding: '0 10px', flexShrink: 0,
                    cursor: 'pointer', fontSize: 11, fontWeight: 600, color: '#fff', whiteSpace: 'nowrap',
                    border: `1px solid ${editandoPainel ? 'var(--accent)' : 'rgba(255,255,255,.2)'}`,
                    background: editandoPainel ? 'var(--accent)' : 'rgba(255,255,255,.1)' }}>
                  <SettingsIcon size={13} /> {editandoPainel ? 'Concluir edição' : 'Editar painel'}
                </button>
              )}
            </div>
          </div>
          {editando && (
            <div style={{ marginTop: 12, fontSize: 11, color: 'var(--navy-text)', background: 'rgba(255,255,255,.08)', borderRadius: 6, padding: '6px 10px' }}>
              Modo de edição — só você vê isso. Use o olho pra escolher o que o cliente enxerga, corrija os valores nos campos e escreva um recado em qualquer linha; tudo é salvo na hora.
              {erroEdicao && <div style={{ color: '#fff', fontWeight: 700, marginTop: 4 }}>⚠ {erroEdicao}</div>}
            </div>
          )}
          {editando && (
            <PeriodosLiberados liberadas={liberadas}
              onMudar={async (proxima) => {
                const anterior = liberadas;
                setLiberadas(proxima);
                try {
                  await definirCompetenciasPainel(clienteId, proxima);
                  setErroEdicao(null);
                } catch (e) {
                  setLiberadas(anterior);
                  setErroEdicao(`Não foi possível salvar os períodos: ${e.message}`);
                }
              }} />
          )}
          {admin && ultimaVisualizacao !== undefined && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12, fontSize: 11, color: 'var(--navy-text)',
              background: 'rgba(255,255,255,.08)', borderRadius: 6, padding: '6px 10px' }}>
              <EyeIcon size={12} />
              {ultimaVisualizacao
                ? <span>Última visualização do cliente: <b style={{ color: '#fff' }}>{fmtDataHora(ultimaVisualizacao.visualizado_em)}</b> ({fmtHaQuanto(ultimaVisualizacao.visualizado_em)}){ultimaVisualizacao.competencia ? ` · competência ${ultimaVisualizacao.competencia}` : ''}</span>
                : <span>O cliente ainda não abriu o link do painel.</span>}
            </div>
          )}
          {admin && avisoAberto && (
            <AvisoPainelModal clienteId={clienteId} motivo={avisoAberto} onClose={() => setAvisoAberto(null)} />
          )}
          {admin ? <EnviarNotificacao clienteId={clienteId} competencia={competencia} /> : registrar && <AtivarNotificacoes clienteId={clienteId} />}
          {admin && eventos.length > 0 && (
            <div style={{ marginTop: 6, fontSize: 11, color: 'var(--navy-text)', background: 'rgba(255,255,255,.08)', borderRadius: 6, padding: '6px 10px' }}>
              <div style={{ fontWeight: 700, marginBottom: 3 }}>Atividade recente do cliente</div>
              {eventos.map((ev) => (
                <div key={ev.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '1px 0' }}>
                  {ev.tipo === 'download' ? <DownloadIcon size={11} /> : <EyeIcon size={11} />}
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ev.tipo === 'download' ? `Baixou ${ev.descricao || 'um arquivo'}` : `Abriu o painel${ev.competencia ? ` (${ev.competencia})` : ''}`}
                  </span>
                  {ev.user_agent && (
                    <span style={{ whiteSpace: 'nowrap', opacity: 0.7, flexShrink: 0 }}>· {descreverAparelho(ev.user_agent).nome}</span>
                  )}
                  <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap', opacity: 0.8 }}>{fmtDataHora(ev.criado_em)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ padding: 22 }}>
          {carregando && <p style={{ color: 'var(--text2)' }}>Carregando...</p>}
          {erro && <p style={{ color: 'var(--danger)' }}>{erro}</p>}

          {!carregando && !erro && dados && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>

              {/* ── Parabéns: todas as obrigações da competência quitadas ── */}
              {tudoQuitado && (
                <Ocultavel chave="parabens" {...propsOc}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', borderRadius: 'var(--r-lg)', background: 'var(--ok)', color: '#fff' }}>
                    <PartyPopperIcon size={26} style={{ flexShrink: 0 }} />
                    <div>
                      <div style={{ fontSize: 15, fontWeight: 800 }}>Parabéns! Tudo quitado.</div>
                      <div style={{ fontSize: 12, marginTop: 2, opacity: 0.92 }}>Todas as suas obrigações com vencimento até agora estão pagas. Obrigado pelo comprometimento!</div>
                    </div>
                  </div>
                </Ocultavel>
              )}

              {/* ── Tarefas atribuídas ao cliente e ainda pendentes (qualquer competência) ── */}
              {dados.tarefasCliente.length > 0 && (
                <Ocultavel chave="tarefas_cliente" {...propsOc}>
                  <Secao titulo="Suas tarefas — o que precisamos de você" icone={<UserIcon size={14} />}>
                    <TarefasDoCliente itens={dados.tarefasCliente} />
                  </Secao>
                </Ocultavel>
              )}

              {/* ── 1. Fiscal: Declaração do Simples + evolução do faturamento ── */}
              {(() => {
                const g = dados.gerenciais;
                const temGrafico = dados.historico.length > 0;
                // Simples "cheio" (alíquota da tabela pelo RBT12/anexo) x DAS real pago — mostra a economia
                const aliquotaCheia = g ? calcularAliquotaNominal(g.anexo, g.rbt12) : null;
                const temComparativo = !semMovimento && aliquotaCheia != null && Number(g.faturamento_periodo) > 0 && g.valor_das != null;
                // PJ x PF: precisa do faturamento e do DAS do mês; aparece só se o escritório ligou pro cliente
                const temBasePf = !semMovimento && g != null && Number(g.faturamento_periodo) > 0 && g.valor_das != null;
                const comparativoPf = temBasePf && oculta(CHAVE_COMPARATIVO_PF);
                const algoVisivel = (g && !oculta('kpis')) || (temComparativo && !oculta('comparativo')) || comparativoPf || (temGrafico && !oculta('grafico'));
                if (!(g || temGrafico) || !(editando || algoVisivel)) return null;
                return (
                  <Secao titulo={`Fiscal — competência ${competencia}`} icone={<TrendingUpIcon size={14} />}
                    extra={g?.storage_path && <BotaoLink onClick={() => baixar(g.storage_path, `Declaração do Simples ${competencia}`)}>Declaração</BotaoLink>}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      {g && (
                        <Ocultavel chave="kpis" {...propsOc}>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
                            {editando ? (
                              <>
                                {[['faturamento_periodo', 'Faturamento do mês (R$)'], ['rbt12', 'RBT12 (R$)'], ['aliquota_efetiva', 'Alíquota efetiva (%)'], ['valor_das', 'DAS (R$)']].map(([campo, label]) => (
                                  <Mini key={`${competencia}-${campo}`} label={label}
                                    valor={<CampoNumero valor={g[campo]} onSalvar={(v) => salvarGerencial(campo, v)} />} />
                                ))}
                              </>
                            ) : (
                              <>
                                <Mini label="Faturamento do mês" valor={fmt(g.faturamento_periodo)} />
                                <Mini label="RBT12" valor={fmt(g.rbt12)} />
                                <Mini label="Alíquota efetiva" valor={semMovimento ? '—' : fmtPct(g.aliquota_efetiva)} cor="var(--accent)" />
                                <Mini label="DAS" valor={semMovimento ? 'Sem movimento' : fmt(g.valor_das)} cor={semMovimento ? 'var(--ok)' : undefined} />
                              </>
                            )}
                          </div>
                        </Ocultavel>
                      )}
                      {temComparativo && (
                        <Ocultavel chave="comparativo" {...propsOc}>
                          <ComparativoDas aliquotaReal={aliquotaCheia} faturamento={Number(g.faturamento_periodo)} dasPago={Number(g.valor_das)} />
                        </Ocultavel>
                      )}
                      {temBasePf && (editando || comparativoPf) && (
                        <AtivavelPorCliente ativo={comparativoPf} editando={editando} onToggle={() => toggleSecao(CHAVE_COMPARATIVO_PF)}
                          rotulo="Comparativo empresa x pessoa física (carnê-leão)">
                          <ComparativoPjPf faturamento={Number(g.faturamento_periodo)} dasPago={Number(g.valor_das)} inssEmpresa={inssEmpresa} />
                        </AtivavelPorCliente>
                      )}
                      {temGrafico && (
                        <Ocultavel chave="grafico" {...propsOc}>
                          <div>
                            <div style={{ fontSize: 10.5, color: 'var(--text3)', fontWeight: 600, marginBottom: 6 }}>Evolução do faturamento</div>
                            <GraficoFaturamento dados={dados.historico} />
                          </div>
                        </Ocultavel>
                      )}
                    </div>
                  </Secao>
                );
              })()}

              {/* ── Notas fiscais de entrada (integração Omie/OneFlow): total, abre por nota ── */}
              {dados.notasEntrada.length > 0 && (
                <Ocultavel chave="notas_entrada" {...propsOc}>
                  <Secao titulo={`Notas fiscais de entrada — ${competencia}`} icone={<FileTextIcon size={14} />}>
                    <NotasEntrada documentos={dados.notasEntrada} />
                  </Secao>
                </Ocultavel>
              )}

              {/* ── 2. Cards: vencidos / a vencer (valor total) ── */}
              <Ocultavel chave="indicadores" {...propsOc}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                <Indicador icone={<AlertTriangleIcon size={13} />} titulo="Vencidos"
                  valor={vencidos.length === 0 ? 'Nenhum' : temValor(vencidos) ? fmt(somaValores(vencidos)) : vencidos.some((v) => v.lendo) ? 'Lendo guias…' : 'Valor na guia'}
                  sub={vencidos.length === 0 ? 'Nada vencido' : [
                    pendenciasVencidas.length > 0 && plural(pendenciasVencidas.length, 'débito na Receita/PGFN', 'débitos na Receita/PGFN'),
                    guiasVencidas.length > 0 && plural(guiasVencidas.length, 'guia vencida', 'guias vencidas'),
                    honorariosVencidos.length > 0 && plural(honorariosVencidos.length, 'honorário vencido', 'honorários vencidos'),
                  ].filter(Boolean).join(' · ') + (vencidos.some((v) => v.valor == null) && temValor(vencidos) ? ' · + valores nas guias' : '')}
                  s={vencidos.length > 0 ? 'danger' : 'ok'} />
                <Indicador icone={<ClockIcon size={13} />} titulo="A vencer"
                  valor={aVencer.length === 0 ? 'Nenhum' : temValor(aVencer) ? fmt(somaValores(aVencer)) : aVencer.some((g) => g.lendo) ? 'Lendo guias…' : 'Valor na guia'}
                  sub={aVencer.length === 0 ? 'Nada a vencer' : proximoVencimento
                    ? `${datasAVencer.size > 1 ? 'Próximo vencimento' : 'Vencimento'}: ${fmtData(proximoVencimento)}${aVencer.some((g) => g.valor == null) && temValor(aVencer) ? ' · + valores nas guias' : ''}`
                    : plural(aVencer.length, 'guia', 'guias')}
                  s={aVencer.length === 0 ? 'ok' : aVencer.some(alertaUrgente) ? 'warn' : 'neutral'} />
              </div>
              </Ocultavel>

              {/* ── 3. Impostos (com guia anexada ou aguardando guia) ── */}
              <Ocultavel chave="impostos" {...propsOc}>
              <Secao titulo="Impostos e guias — por vencimento" icone={<CalendarIcon size={14} />}
                extra={temValor(guiasEmAberto) && <Total valor={somaValores(guiasEmAberto)} />}>
                {!guias.some((g) => aparece(g.id, guiaResolvida(g)))
                  ? <Vazio>Nenhum imposto em aberto nem com vencimento no período.</Vazio>
                  : <div style={LISTA}>{guias.map((g) => (
                    <ItemOcultavel key={g.id} id={g.id} resolvido={guiaResolvida(g)}>
                      <LinhaGuia g={g} onBaixar={baixar} onCopiar={copiouCodigo} editando={editando} onSalvarValor={salvarValorGuia} onMarcarPaga={salvarGuiaPaga}
                        onRelerCodigos={relerCodigos} relendo={!!g.anexo && relendo.has(g.anexo.id)} />
                    </ItemOcultavel>
                  ))}</div>}
              </Secao>
              </Ocultavel>

              {/* ── PIX do extrato que o escritório pediu para o cliente dizer quem pagou (não depende da competência) ── */}
              {pixPedidos.length > 0 && (
                <Secao titulo="PIX para identificar" icone={<QrCodeIcon size={14} />}>
                  <PixParaIdentificar pix={pixPedidos} onResponder={responderPix} />
                </Secao>
              )}

              {/* ── Notas fiscais de serviço (módulo NFS-e): totais emitido / a emitir, recolhidos;
                  abrindo, as emitidas (PDF, XML, WhatsApp) e as que faltam informação ── */}
              {(nfseEmitidas.length > 0 || nfsePendentes.length > 0) && (
                <Ocultavel chave="nfse_emitidas" {...propsOc}>
                <Secao titulo={`Notas fiscais de serviço — ${competencia}`} icone={<FileTextIcon size={14} />}>
                  <NotasServico emitidas={nfseEmitidas} pendentes={nfsePendentes} competencia={competencia}
                    onBaixar={baixarNotaEmitida} onWhatsapp={enviarNotaWhatsapp} onCompletar={completarPendente} />
                </Secao>
                </Ocultavel>
              )}

              {/* ── Honorários (módulo Honorários) + chave PIX pra copiar ── */}
              {honorarios.some((h) => aparece(h.id, h.concluida)) && (
                <Ocultavel chave="honorarios" {...propsOc}>
                <Secao titulo="Honorários" icone={<WalletIcon size={14} />}
                  extra={honorariosCard.some((h) => !h.concluida) && <Total valor={somaValores(honorariosCard.filter((h) => !h.concluida))} />}>
                  <div style={LISTA}>{honorarios.map((h) => (
                    <ItemOcultavel key={h.id} id={h.id} resolvido={h.concluida}><LinhaHonorario h={h} /></ItemOcultavel>
                  ))}</div>
                  {honorarios.some((h) => !h.concluida) && dados.configPix?.chavePix && (
                    <ChavePix chave={dados.configPix.chavePix} favorecido={dados.configPix.favorecido} />
                  )}
                </Secao>
                </Ocultavel>
              )}

              {/* ── Documentos avulsos (sem obrigação/tarefa) enviados pelo escritório ── */}
              {(editando || (dados.documentosPainel || []).some((d) => !itemOculto(d.id))) && (
                <Ocultavel chave="documentos" {...propsOc}>
                <SecaoDocumentos docs={dados.documentosPainel} editando={editando} competencia={competencia}
                  clienteId={clienteId} onBaixar={baixar} onErro={setErroEdicao}
                  onMudou={(lista) => setDados((d) => ({ ...d, documentosPainel: lista }))} />
                </Ocultavel>
              )}

              {/* ── Certidões (CND) enviadas pelo escritório, pra baixar ── */}
              {CERTIDOES.some(([esfera]) => dados.cndManual?.[`anexo_${esfera}_path`]) && (
                <Ocultavel chave="certidoes" {...propsOc}>
                <Secao titulo="Certidões negativas (CND)" icone={<FileTextIcon size={14} />}>
                  <div style={LISTA}>
                    {CERTIDOES.filter(([esfera]) => dados.cndManual[`anexo_${esfera}_path`]).map(([esfera, titulo]) => (
                      <LinhaCertidao key={esfera} cnd={dados.cndManual} esfera={esfera} titulo={titulo} onBaixar={baixar} />
                    ))}
                  </div>
                </Secao>
                </Ocultavel>
              )}

              {/* ── 4. Pendências (Relatório de Situação Fiscal) ── */}
              <Ocultavel chave="pendencias" {...propsOc}>
              <Secao titulo="Pendências — Relatório de Situação Fiscal" icone={<AlertTriangleIcon size={14} />}
                extra={pendencias.some((p) => !p.aVencer) && <Total valor={somaValores(pendencias.filter((p) => !p.aVencer))} cor="var(--danger)" />}>
                {!dados.situacaoFiscal
                  ? <Vazio>Relatório de Situação Fiscal ainda não enviado.</Vazio>
                  : (editando ? pendenciasTodas : pendencias).length === 0
                    ? <Vazio ok>Nenhuma pendência na Receita Federal nem em Dívida Ativa.</Vazio>
                    : <div style={LISTA}>{(editando ? pendenciasTodas : pendencias).map((p) => (
                      <ItemOcultavel key={p.id} id={p.chave}><LinhaPendencia p={p} /></ItemOcultavel>
                    ))}</div>}
                {editando && pendenciasTodas?.length > 0 && (
                  <p style={{ fontSize: 11, color: 'var(--text3)', margin: '8px 0 0' }}>
                    Use "Ocultar do cliente" em cada linha para escolher o que ele vê. {pendenciasTodas.length - pendencias.length > 0 ? `${pendenciasTodas.length - pendencias.length} oculta(s).` : ''}
                  </p>
                )}
                {dados.situacaoFiscal && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginTop: 10, fontSize: 11, color: 'var(--text3)' }}>
                    <span>
                      Relatório emitido em {dados.situacaoFiscal.data_emissao ? fmtData(dados.situacaoFiscal.data_emissao) : dados.situacaoFiscal.competencia}
                      {pendencias.length > 0 ? ' · saldo atualizado conforme o relatório.' : '.'}
                    </span>
                    {dados.situacaoFiscal.storage_path && (
                      <BotaoLink onClick={() => baixar(dados.situacaoFiscal.storage_path, 'Relatório de Situação Fiscal')}>Baixar relatório</BotaoLink>
                    )}
                  </div>
                )}
              </Secao>
              </Ocultavel>

              {/* ── 5. Obrigações e tarefas (Fiscal/Folha) ── */}
              {itensArea.some((it) => aparece(it.id, itemResolvido(it))) && (
                <Ocultavel chave="obrigacoes" {...propsOc}>
                <Secao titulo="Obrigações e tarefas — por vencimento" icone={<ClipboardListIcon size={14} />}>
                  <div style={LISTA}>{itensArea.map((it) => (
                    <ItemOcultavel key={it.id} id={it.id} resolvido={itemResolvido(it)}><LinhaObrigacao it={it} onBaixar={baixar} /></ItemOcultavel>
                  ))}</div>
                </Secao>
                </Ocultavel>
              )}
            </div>
          )}
        </div>

        <div style={{ padding: '12px 22px', borderTop: '1px solid var(--border)', fontSize: 11, color: 'var(--text3)' }}>
          Gerado pelo Gestor — Escritório Contábil.
        </div>
      </div>
    </div>
    </RecadosContext.Provider>
  );
}

// Itens de outras competências (atrasados ou que vencem no período): só o
// que ainda pede ação do cliente. Imposto só com a guia anexada e não paga;
// obrigação e tarefa só se ainda não foram concluídas. Os da competência de
// referência (e os sem competência) seguem como sempre.
// Obrigações (não-imposto) e tarefas de Fiscal/Folha do mês. Concluída sem
// anexo não interessa ao cliente (não há nada pra ele ver/baixar) — só
// entra concluída se tiver documento anexado; pendente entra sempre.
function montarObrigacoesTarefas({ outrasObrigacoes, tarefasArea, anexos, anexosTarefa }, competencia) {
  const obrigacoes = outrasObrigacoes
    .filter((o) => !(o.status === 'concluido' || o.status === 'nao_aplica') || anexos[o.id])
    .map((o) => ({
      id: o.id, titulo: o.titulo || o.tipo, area: areaObrigacao(o), competencia: o.competencia || competencia,
      status: o.status, vencimento: o.vencimento, anexo: anexos[o.id] || null,
    }));
  const tarefas = tarefasArea
    .filter((t) => !t.concluida || anexosTarefa[t.id])
    .map((t) => ({
      id: t.id, titulo: t.titulo, area: areaTarefa(t), competencia: t.competencia || competencia, tipo: 'tarefa', detalhe: t.observacao || null,
      status: t.concluida ? 'concluido' : t.vencimento && diasParaVencer(t.vencimento) < 0 ? 'vencido' : 'pendente',
      vencimento: t.vencimento ? String(t.vencimento).slice(0, 10) : null, concluidaEm: t.concluida_em || null,
      anexo: anexosTarefa[t.id] || null,
    }));
  // consolidado pela data de vencimento (a competência fica só como referência)
  return [...obrigacoes, ...tarefas].sort((a, b) => (a.vencimento || '9999').localeCompare(b.vencimento || '9999'));
}

const LISTA = { display: 'flex', flexDirection: 'column', gap: 6 };
const COR_S = { ok: 'var(--ok)', warn: 'var(--warn)', danger: 'var(--danger)', neutral: 'var(--text1)' };
const STATUS_LABEL = { pendente: 'Pendente', concluido: 'Concluído', nao_aplica: 'N/A', vencido: 'Vencido' };
const STATUS_COR = {
  pendente: ['var(--warn)', 'var(--warn-dim)'],
  concluido: ['var(--ok)', 'var(--ok-dim)'],
  nao_aplica: ['var(--info)', 'var(--info-dim)'],
  vencido: ['var(--danger)', 'var(--danger-dim)'],
};

function ChipCabecalho({ children }) {
  return (
    <span style={{ fontSize: 10.5, color: 'var(--navy-text)', background: 'rgba(255,255,255,.08)', border: '1px solid rgba(255,255,255,.15)', borderRadius: 99, padding: '3px 9px' }}>
      {children}
    </span>
  );
}

// Situação perante o fisco nas 3 esferas — federal vem do Relatório de
// Situação Fiscal (IA), estadual/municipal da marcação manual (cnd_manual).
// `soAVencer`: o relatório só lista débito ainda no prazo — a IA marca a
// situação geral como "pendente" mesmo assim, mas não há nada em atraso.
// Federal: CND federal válida enviada na mesma competência do relatório ou
// depois vale mais que o relatório. Certidão vencida não conta.
function ChipSituacao({ situacaoFiscal, cndManual, soAVencer }) {
  const situacao = situacaoFiscalGeral({ situacaoFiscal, cndManual, soAVencer });
  if (!situacao) return null;
  const pendente = situacao === 'pendente';
  return (
    <span style={{ fontSize: 10.5, fontWeight: 700, borderRadius: 99, padding: '3px 9px', color: '#fff',
      background: pendente ? 'var(--danger)' : 'var(--ok)' }}>
      {pendente ? 'Situação fiscal: com pendências' : 'Situação fiscal: regular'}
    </span>
  );
}

// Lado do cliente: botão pra ativar as notificações push do painel naquele
// aparelho (painelPush.js). Some quando o navegador não tem suporte; no
// iPhone explica o passo de adicionar à tela de início, sem o qual o iOS
// não libera notificações.
function AtivarNotificacoes({ clienteId }) {
  const [situacao, setSituacao] = useState(null);
  const [ativando, setAtivando] = useState(false);
  const [erro, setErro] = useState(null);
  useEffect(() => {
    prepararPainelComoApp();
    situacaoNotificacoesPainel().then(setSituacao).catch(() => setSituacao('sem_suporte'));
  }, []);
  const ativar = async () => {
    setAtivando(true);
    setErro(null);
    try {
      await ativarNotificacoesPainel(clienteId);
    } catch (e) {
      setErro(e.message);
    }
    setSituacao(await situacaoNotificacoesPainel().catch(() => 'sem_suporte'));
    setAtivando(false);
  };
  if (!situacao || situacao === 'sem_suporte') return null;
  const caixa = { marginTop: 12, fontSize: 11, color: 'var(--navy-text)', background: 'rgba(255,255,255,.08)', borderRadius: 6, padding: '7px 10px' };
  if (situacao === 'ativo') {
    return <div style={{ ...caixa, display: 'flex', alignItems: 'center', gap: 6 }}><BellIcon size={12} /> Notificações ativas neste aparelho.</div>;
  }
  if (situacao === 'ios_instalar') {
    return <div style={caixa}><b style={{ color: '#fff' }}>Quer receber avisos no iPhone?</b> Toque em Compartilhar → “Adicionar à Tela de Início”, abra o painel pelo ícone criado e ative as notificações.</div>;
  }
  if (situacao === 'bloqueado') {
    return <div style={caixa}>As notificações estão bloqueadas neste navegador. Libere nas configurações do site pra receber os avisos do escritório.</div>;
  }
  return (
    <div style={{ ...caixa, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <span style={{ flex: '1 1 180px' }}>Receba no celular os avisos do escritório (guia disponível, vencimentos, recados).</span>
      <button type="button" onClick={ativar} disabled={ativando}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: '#fff', background: 'var(--accent)',
          border: 'none', borderRadius: 8, padding: '6px 11px', cursor: 'pointer', whiteSpace: 'nowrap', opacity: ativando ? 0.6 : 1 }}>
        <BellIcon size={13} /> {ativando ? 'Ativando…' : 'Ativar notificações'}
      </button>
      {erro && <span style={{ flex: '1 1 100%', color: '#fff', fontWeight: 700 }}>⚠ {erro}</span>}
    </div>
  );
}

// Lado do escritório (prévia de dentro do app): manda uma notificação push
// pros aparelhos em que o cliente ativou as notificações do painel.
// Modo de edição: competências (períodos) que o cliente pode abrir no painel.
// Nenhuma marcada = automático (as 4 anteriores à do link, a do link e a
// seguinte). Cada clique salva na hora (clientes.painel_competencias).
function PeriodosLiberados({ liberadas, onMudar }) {
  const [aberto, setAberto] = useState(false);
  const opcoes = competenciasParaLiberar(new Date(), liberadas);
  const marcada = (c) => liberadas.includes(c);
  const alternar = (c) => onMudar((marcada(c) ? liberadas.filter((x) => x !== c) : [...liberadas, c])
    .sort((a, b) => competenciaOrdinal(a) - competenciaOrdinal(b)));
  const resumo = liberadas.length === 0 ? 'Automático (últimos meses)'
    : liberadas.length <= 4 ? liberadas.join(', ') : `${liberadas.length} competências`;
  return (
    <div style={{ marginTop: 8, fontSize: 11, color: 'var(--navy-text)', background: 'rgba(255,255,255,.08)', borderRadius: 6, padding: '6px 10px' }}>
      <button type="button" onClick={() => setAberto((v) => !v)}
        style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', background: 'none', border: 'none', padding: 0,
          color: 'inherit', font: 'inherit', cursor: 'pointer', textAlign: 'left' }}>
        <CalendarIcon size={12} />
        <span>Períodos disponíveis para o cliente: <b style={{ color: '#fff' }}>{resumo}</b></span>
        <span style={{ marginLeft: 'auto', textDecoration: 'underline' }}>{aberto ? 'fechar' : 'escolher'}</span>
      </button>
      {aberto && (
        <div style={{ marginTop: 8 }}>
          <div style={{ marginBottom: 6 }}>
            Marque uma ou mais competências: o cliente só consegue abrir as marcadas. Sem nenhuma marcada, o seletor fica no automático.
          </div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {opcoes.map((c) => (
              <button key={c} type="button" onClick={() => alternar(c)} aria-pressed={marcada(c)}
                style={{ fontSize: 11, fontWeight: 700, borderRadius: 99, padding: '4px 10px', cursor: 'pointer',
                  color: marcada(c) ? 'var(--navy)' : '#fff',
                  background: marcada(c) ? '#fff' : 'transparent',
                  border: `1px solid ${marcada(c) ? '#fff' : 'rgba(255,255,255,.3)'}` }}>
                {marcada(c) ? '✓ ' : ''}{c}
              </button>
            ))}
          </div>
          {liberadas.length > 0 && (
            <button type="button" onClick={() => onMudar([])}
              style={{ marginTop: 8, fontSize: 11, color: '#fff', background: 'none', border: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' }}>
              Voltar ao automático
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function EnviarNotificacao({ clienteId, competencia }) {
  const [aparelhos, setAparelhos] = useState(null); // null = tabela indisponível/carregando
  const [mensagem, setMensagem] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState(null);
  useEffect(() => {
    setResultado(null);
    contarAparelhosPush(clienteId).then(setAparelhos).catch(() => setAparelhos(null));
  }, [clienteId]);
  if (aparelhos == null) return null;
  const enviar = async () => {
    setEnviando(true);
    setResultado(null);
    try {
      const url = urlPublica({ painel: await chavePainelPorId(clienteId), competencia });
      const r = await enviarNotificacaoCliente(clienteId, { titulo: 'Recado do seu escritório contábil', mensagem: mensagem.trim(), url });
      setResultado(r.enviadas > 0 ? `Enviada pra ${plural(r.enviadas, 'aparelho', 'aparelhos')}.` : 'Nenhum aparelho recebeu — o cliente precisa ativar as notificações de novo.');
      if (r.enviadas > 0) setMensagem('');
      contarAparelhosPush(clienteId).then(setAparelhos).catch(() => {});
    } catch (e) {
      setResultado(`Não enviou: ${e.message}`);
    }
    setEnviando(false);
  };
  return (
    <div style={{ marginTop: 6, fontSize: 11, color: 'var(--navy-text)', background: 'rgba(255,255,255,.08)', borderRadius: 6, padding: '7px 10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
        <BellIcon size={12} /> Notificação no celular do cliente
        <span style={{ fontWeight: 400, opacity: 0.85 }}>
          {aparelhos === 0 ? '— o cliente ainda não ativou as notificações no painel' : `— ${plural(aparelhos, 'aparelho ativo', 'aparelhos ativos')}`}
        </span>
      </div>
      {aparelhos > 0 && (
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <input value={mensagem} onChange={(e) => setMensagem(e.target.value)} maxLength={300} placeholder="Ex: Sua guia do DAS já está disponível no painel."
            onKeyDown={(e) => { if (e.key === 'Enter' && mensagem.trim() && !enviando) enviar(); }}
            style={{ flex: 1, minWidth: 0, fontSize: 12, color: '#fff', background: 'rgba(255,255,255,.1)', border: '1px solid rgba(255,255,255,.2)', borderRadius: 6, padding: '6px 8px', fontFamily: 'inherit' }} />
          <button type="button" onClick={enviar} disabled={enviando || !mensagem.trim()}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: '#fff', background: 'var(--accent)', border: 'none',
              borderRadius: 6, padding: '0 11px', cursor: 'pointer', whiteSpace: 'nowrap', opacity: enviando || !mensagem.trim() ? 0.6 : 1 }}>
            <SendIcon size={12} /> {enviando ? 'Enviando…' : 'Enviar'}
          </button>
        </div>
      )}
      {resultado && <div style={{ marginTop: 5, color: '#fff' }}>{resultado}</div>}
    </div>
  );
}

// Envolve uma seção pra deixá-la ocultável pelo escritório. Fora do modo de
// edição (inclusive pro cliente, que nunca tem `editando`) a seção oculta
// simplesmente não renderiza; no modo de edição ela continua aparecendo,
// esmaecida, com o botão pra mostrar/ocultar numa faixa própria acima (não
// por cima do conteúdo, onde cobriria o total da seção).
function Ocultavel({ chave, secoesOcultas, editando, onToggle, children }) {
  const oculta = secoesOcultas.includes(chave);
  if (!editando) return oculta ? null : children;
  return (
    <div style={{ border: '1px dashed var(--border2)', borderRadius: 'var(--r-md)', padding: 10 }}>
      <button type="button" onClick={() => onToggle(chave)}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 10, fontSize: 11, fontWeight: 700, border: 'none', borderRadius: 99,
          padding: '4px 10px', cursor: 'pointer', background: oculta ? 'var(--surface3)' : 'var(--accent-dim)', color: oculta ? 'var(--text3)' : 'var(--accent)' }}>
        {oculta ? <EyeOffIcon size={12} /> : <EyeIcon size={12} />}
        {oculta ? 'Oculto pro cliente — clique pra mostrar' : 'Visível pro cliente — clique pra ocultar'}
      </button>
      <div style={{ opacity: oculta ? 0.4 : 1 }}>{children}</div>
    </div>
  );
}

// Contrário do Ocultavel: seção que só aparece para os clientes em que o
// escritório liga. Fora do modo de edição, `ativo` decide; no modo de edição
// aparece sempre (esmaecida quando desligada) com o botão de ligar/desligar.
function AtivavelPorCliente({ ativo, editando, onToggle, rotulo, children }) {
  if (!editando) return ativo ? children : null;
  return (
    <div style={{ border: '1px dashed var(--border2)', borderRadius: 'var(--r-md)', padding: 10 }}>
      <button type="button" onClick={onToggle}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 10, fontSize: 11, fontWeight: 700, border: 'none', borderRadius: 99,
          padding: '4px 10px', cursor: 'pointer', background: ativo ? 'var(--accent-dim)' : 'var(--surface3)', color: ativo ? 'var(--accent)' : 'var(--text3)' }}>
        {ativo ? <EyeIcon size={12} /> : <EyeOffIcon size={12} />}
        {ativo ? `${rotulo}: ligado pra este cliente — clique pra desligar` : `${rotulo}: desligado — clique pra mostrar a este cliente`}
      </button>
      <div style={{ opacity: ativo ? 1 : 0.4 }}>{children}</div>
    </div>
  );
}

// Campo de valor do modo de edição — salva ao sair do campo ou no Enter.
function CampoNumero({ valor, onSalvar, placeholder }) {
  const [texto, setTexto] = useState(valor == null ? '' : String(valor).replace('.', ','));
  const [invalido, setInvalido] = useState(false);
  const confirmar = () => {
    const n = parseNumero(texto);
    setInvalido(n === undefined);
    if (n === undefined || n === (valor == null ? null : Number(valor))) return;
    onSalvar(n);
  };
  return (
    <input value={texto} inputMode="decimal" placeholder={placeholder || '—'}
      onChange={(e) => setTexto(e.target.value)} onBlur={confirmar}
      onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
      style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', fontSize: 13, fontWeight: 700, color: 'var(--text1)', background: 'var(--surface)',
        border: `1px solid ${invalido ? 'var(--danger)' : 'var(--border2)'}`, borderRadius: 6, padding: '4px 7px', fontFamily: 'inherit' }} />
  );
}

function Secao({ titulo, icone, extra, children }) {
  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>
          {icone} {titulo}
        </div>
        {extra}
      </div>
      {children}
    </section>
  );
}

function Total({ valor, cor }) {
  return <span style={{ fontSize: 13, fontWeight: 800, color: cor || 'var(--text1)', whiteSpace: 'nowrap' }}>{fmt(valor)}</span>;
}

function Vazio({ children, ok }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', borderRadius: 'var(--r-md)', fontSize: 12.5,
      background: ok ? 'var(--ok-dim)' : 'var(--bg)', color: ok ? 'var(--ok)' : 'var(--text3)', border: ok ? 'none' : '1px dashed var(--border)' }}>
      {ok && <CheckCircleIcon size={15} />} {children}
    </div>
  );
}

function BotaoLink({ onClick, children }) {
  return (
    <button type="button" onClick={onClick}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--accent)',
        background: 'var(--accent-dim)', border: 'none', borderRadius: 99, padding: '4px 10px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
      <DownloadIcon size={11} /> {children}
    </button>
  );
}

function BotaoGuia({ anexo, onBaixar, label = 'Guia', descricao }) {
  return (
    <button type="button" onClick={() => onBaixar(anexo.storage_path, descricao || anexo.nome_arquivo, anexo.id, anexo.nome_arquivo)} title={`Baixar ${anexo.nome_arquivo}`}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: '#fff', background: 'var(--accent)',
        border: 'none', borderRadius: 8, padding: '6px 11px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
      <DownloadIcon size={13} /> {label}
    </button>
  );
}

// Anexos de uma obrigação/tarefa. Com mais de um (guia recalculada,
// recibo + holerite…), a obrigação vira um grupo: ela é o cabeçalho e cada
// arquivo anexado é uma linha embaixo, com o nome do arquivo — e não a
// competência do painel — na linha, no download e no aviso pro escritório.
const variosAnexos = (anexo) => (anexo?.arquivos?.length || 0) > 1;

function LinhasArquivos({ arquivos, onBaixar }) {
  return (
    <div style={{ flexBasis: '100%', width: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
      {arquivos.map((a) => (
        <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', background: 'var(--surface)',
          border: '1px solid var(--border)', borderLeft: '3px solid var(--accent)', borderRadius: 'var(--r-md)', minWidth: 0 }}>
          <FileTextIcon size={14} style={{ color: 'var(--text3)', flexShrink: 0 }} />
          <span title={a.nome_arquivo} style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, color: 'var(--text1)',
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.nome_arquivo || 'Arquivo'}</span>
          <BotaoGuia anexo={a} onBaixar={onBaixar} label="Baixar" descricao={a.nome_arquivo} />
        </div>
      ))}
    </div>
  );
}

function SeloQtdArquivos({ n, rotulo = 'arquivos' }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 700, color: 'var(--accent)', background: 'var(--accent-dim)', borderRadius: 99, padding: '1px 7px' }}>
      <PaperclipIcon size={10} /> {n} {rotulo}
    </span>
  );
}

function Mini({ label, valor, cor }) {
  return (
    <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '9px 11px' }}>
      <div style={{ fontSize: 9.5, color: 'var(--text3)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.03em' }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: cor || 'var(--text1)', marginTop: 3 }}>{valor}</div>
    </div>
  );
}

function Indicador({ icone, titulo, valor, sub, s }) {
  return (
    <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderTop: `3px solid ${s === 'neutral' ? 'var(--border2)' : COR_S[s]}`,
      borderRadius: 'var(--r-lg)', padding: '12px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: 'var(--text3)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.03em' }}>
        {icone} {titulo}
      </div>
      <div style={{ fontSize: 20, fontWeight: 800, color: COR_S[s], marginTop: 6 }}>{valor}</div>
      <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 2 }}>{sub}</div>
    </div>
  );
}

// Linha base: título com a competência ao lado ("INSS Mensal 06/2026"),
// detalhes embaixo, valor/ações à direita.
// Recados por linha: `recados` = { chave do item: mensagem }; no modo de
// edição cada linha ganha a caixa pra escrever/apagar o recado dela.
const RecadosContext = createContext({ recados: {}, editando: false, salvar: () => {}, itemOculto: () => false, alternarItem: () => {} });

// Uma guia / obrigação / tarefa ocultável pelo escritório. O cliente nunca vê
// o item oculto; no modo de edição ele continua na lista, esmaecido, com o
// botão para mostrar de novo.
function ItemOcultavel({ id, resolvido = false, children }) {
  const { editando, itemOculto, alternarItem } = useContext(RecadosContext);
  const oculto = itemOculto(id);
  if (!editando) return oculto || resolvido ? null : children;
  if (resolvido) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span title="Pago ou concluído: sai sozinho da lista do cliente"
          style={{ alignSelf: 'flex-end', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, fontWeight: 700, borderRadius: 99,
            padding: '2px 9px', background: 'var(--ok-dim)', color: 'var(--ok)' }}>
          <CheckIcon size={11} /> Pago/concluído — não aparece pro cliente
        </span>
        <div style={{ opacity: 0.4 }}>{children}</div>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <button type="button" onClick={() => alternarItem(id)}
        title={oculto ? 'O cliente não vê este item — clique para mostrar' : 'Ocultar este item do cliente'}
        style={{ alignSelf: 'flex-end', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, fontWeight: 700, border: 'none', borderRadius: 99,
          padding: '2px 9px', cursor: 'pointer', background: oculto ? 'var(--surface3)' : 'var(--accent-dim)', color: oculto ? 'var(--text3)' : 'var(--accent)' }}>
        {oculto ? <EyeOffIcon size={11} /> : <EyeIcon size={11} />}
        {oculto ? 'Oculto pro cliente — mostrar' : 'Ocultar do cliente'}
      </button>
      <div style={{ opacity: oculto ? 0.4 : 1 }}>{children}</div>
    </div>
  );
}

function RecadoLinha({ chave }) {
  const { recados, editando, salvar } = useContext(RecadosContext);
  const atual = recados[chave] || '';
  const [texto, setTexto] = useState(atual);
  if (editando) {
    return (
      <textarea value={texto} rows={1} placeholder="Recado para o cliente nesta linha (opcional)"
        onChange={(e) => setTexto(e.target.value)}
        onBlur={() => { if (texto.trim() !== atual) salvar(chave, texto); }}
        style={{ flex: '1 1 100%', minWidth: 0, boxSizing: 'border-box', fontSize: 12, color: 'var(--text1)', background: 'var(--surface)',
          border: '1px dashed var(--border2)', borderRadius: 6, padding: '6px 8px', fontFamily: 'inherit', resize: 'vertical' }} />
    );
  }
  if (!atual) return null;
  return (
    <div style={{ flex: '1 1 100%', display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, color: 'var(--text1)',
      background: 'var(--accent-dim)', borderRadius: 6, padding: '7px 9px', whiteSpace: 'pre-wrap' }}>
      <MessageSquareIcon size={13} color="var(--accent)" style={{ flexShrink: 0, marginTop: 2 }} /> {atual}
    </div>
  );
}

function Linha({ chave, corBorda, titulo, competencia, detalhes, direita, filhos = null }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: 'var(--bg)', border: '1px solid var(--border)',
      borderLeft: `3px solid ${corBorda}`, borderRadius: 'var(--r-md)', flexWrap: 'wrap' }}>
      <div style={{ flex: '1 1 200px', minWidth: 0 }}>
        <div style={{ fontSize: 13, color: 'var(--text1)', fontWeight: 700 }}>
          {titulo}{competencia && <span style={{ color: 'var(--accent)', marginLeft: 6 }}>{competencia}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2, flexWrap: 'wrap', fontSize: 10.5 }}>{detalhes}</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0 }}>{direita}</div>
      {filhos}
      {chave && <RecadoLinha key={chave} chave={chave} />}
    </div>
  );
}

function LinhaGuia({ g, onBaixar, onCopiar, editando, onSalvarValor, onMarcarPaga, onRelerCodigos, relendo = false }) {
  // só dá pra corrigir o valor de guia anexada (é gravado no documento) e
  // com a coluna valor_guia já existente no banco
  const editavel = editando && !g.semMovimento && g.anexo && 'valor_guia' in g.anexo;
  const vencida = alertaVencida(g);
  const urgente = alertaUrgente(g);
  const corBorda = g.semMovimento || g.paga ? 'var(--ok)' : vencida ? 'var(--danger)' : urgente ? 'var(--warn)' : g.aguardandoGuia ? 'var(--border)' : 'var(--accent)';
  // várias guias na obrigação: cabeçalho com o total e uma linha por guia
  const grupo = g.guiasDetalhe || null;
  const outrosArquivos = grupo ? (g.anexo?.arquivos || []).filter((a) => a.painel_exibicao === 'visivel') : [];
  // linha simples: as ações da própria guia ficam na linha
  const acoesNaLinha = !grupo;
  return (
    <Linha chave={g.id} corBorda={corBorda} titulo={g.titulo} competencia={g.referencia}
      filhos={grupo ? (
        <div style={{ flexBasis: '100%', width: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
          {grupo.map((d) => (
            <LinhaGuiaDetalhe key={d.id} d={d} g={g} onBaixar={onBaixar} onCopiar={onCopiar} editando={editando}
              onSalvarValor={onSalvarValor} onMarcarPaga={onMarcarPaga} onRelerCodigos={onRelerCodigos} relendo={relendo} />
          ))}
          {outrosArquivos.length > 0 && <LinhasArquivos arquivos={outrosArquivos} onBaixar={onBaixar} />}
        </div>
      ) : variosAnexos(g.anexo) && <LinhasArquivos arquivos={g.anexo.arquivos} onBaixar={onBaixar} />}
      detalhes={(
        <>
          {grupo ? <SeloQtdArquivos n={grupo.length} rotulo="guias" /> : variosAnexos(g.anexo) && <SeloQtdArquivos n={g.anexo.arquivos.length} />}
          {g.area && <span style={{ color: 'var(--text3)' }}>{g.area}</span>}
          {g.vencimento && !g.semMovimento && (
            <span style={{ color: vencida ? 'var(--danger)' : urgente ? 'var(--warn)' : 'var(--text3)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 3 }}>
              <CalendarIcon size={10} /> {fmtData(g.vencimento)}{g.paga || (g.concluida && g.dias < 0) ? '' : ` · ${fmtDias(g.dias)}`}
            </span>
          )}
          {g.paga && (
            <span style={{ color: 'var(--ok)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 3 }}>
              <CheckCircleIcon size={10} /> Paga em {new Date(g.pagoEm).toLocaleDateString('pt-BR')}
            </span>
          )}
          {g.paga && g.baixaManual && (
            <span title="O pagamento foi registrado pelo escritório, sem comprovante anexado"
              style={{ color: 'var(--text2)', fontStyle: 'italic' }}>
              Baixa manual pelo escritório{g.baixaJustificativa ? `: ${g.baixaJustificativa}` : ' (sem comprovante)'}
            </span>
          )}
          {!g.paga && !g.semMovimento && g.anexo && g.concluida && g.dias != null && g.dias < 0 && (
            <span style={{ color: 'var(--text3)' }}>pagamento não registrado</span>
          )}
        </>
      )}
      direita={(
        <>
          {g.semMovimento ? (
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ok)', background: 'var(--ok-dim)', borderRadius: 99, padding: '4px 10px', whiteSpace: 'nowrap' }}>
              Sem movimento
            </span>
          ) : g.aguardandoGuia ? (
            <span title="O escritório ainda vai apurar e anexar a guia deste imposto"
              style={{ fontSize: 11, fontWeight: 600, color: 'var(--text3)', background: 'var(--surface2, var(--bg))', border: '1px solid var(--border)',
                borderRadius: 99, padding: '4px 10px', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ClockIcon size={11} /> Aguardando guia
            </span>
          ) : grupo ? (
            <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.15 }}>
              <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--text1)', whiteSpace: 'nowrap' }}>
                {g.valor != null ? fmt(g.valor) : g.lendo ? 'lendo guias…' : 'valor nas guias'}
              </span>
              <span style={{ fontSize: 10, color: 'var(--text3)', whiteSpace: 'nowrap' }}>
                {g.paga ? `${grupo.length} guias pagas` : g.valorTotal != null && g.valorTotal !== g.valor ? `em aberto · total ${fmt(g.valorTotal)}` : `total de ${grupo.length} guias`}
              </span>
            </span>
          ) : editavel ? (
            <div style={{ width: 110 }} title="Valor da guia (R$)">
              <CampoNumero valor={g.anexo.valor_guia} onSalvar={(v) => onSalvarValor(g.anexo, v)}
                placeholder={g.valor != null ? String(g.valor).replace('.', ',') : 'Valor (R$)'} />
            </div>
          ) : (
            <span style={{ fontSize: g.valor != null ? 14 : 11, fontWeight: g.valor != null ? 800 : 500, color: g.valor != null ? 'var(--text1)' : 'var(--text3)', whiteSpace: 'nowrap' }}>
              {g.valor != null ? fmt(g.valor) : g.lendo ? 'lendo guia…' : 'valor na guia'}
            </span>
          )}
          {g.paga && (
            <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--ok)', background: 'var(--ok-dim)', borderRadius: 99, padding: '3px 9px', whiteSpace: 'nowrap' }}>Paga</span>
          )}
          {acoesNaLinha && g.anexo && !variosAnexos(g.anexo) && <BotaoGuia anexo={g.anexo} onBaixar={onBaixar} descricao={`Guia — ${g.titulo} ${g.referencia || ''}`.trim()} />}
          {/* pagar sem baixar a guia: código de barras e PIX copia e cola lidos da própria guia */}
          {acoesNaLinha && !g.paga && !g.semMovimento && g.anexo?.linha_digitavel && (
            <BotaoCopiar texto={g.anexo.linha_digitavel} icone={<BarcodeIcon size={13} />} label="Código de barras"
              title="Copiar a linha digitável pra colar no app do banco"
              onCopiado={() => onCopiar?.(g.anexo, `Copiou o código de barras — ${g.titulo} ${g.referencia || ''}`.trim())} />
          )}
          {acoesNaLinha && !g.paga && !g.semMovimento && g.anexo?.pix_copia_cola && (
            <BotaoCopiar texto={g.anexo.pix_copia_cola} icone={<CopyIcon size={13} />} label="PIX copia e cola"
              title="Copiar o PIX copia e cola da guia pra colar no app do banco"
              onCopiado={() => onCopiar?.(g.anexo, `Copiou o PIX — ${g.titulo} ${g.referencia || ''}`.trim())} />
          )}
          {acoesNaLinha && !g.paga && !g.semMovimento && g.anexo?.pix_copia_cola && (
            <BotaoQrPix pix={g.anexo.pix_copia_cola} titulo={`${g.titulo} ${g.referencia || ''}`.trim()} valor={g.valor}
              onAberto={() => onCopiar?.(g.anexo, `Abriu o QR Code do PIX — ${g.titulo} ${g.referencia || ''}`.trim())} />
          )}
          {acoesNaLinha && g.anexo?.comprovante_path && (
            <BotaoGuia anexo={{ storage_path: g.anexo.comprovante_path, nome_arquivo: g.anexo.comprovante_nome || 'comprovante' }} onBaixar={onBaixar}
              label="Comprovante" descricao={`Comprovante — ${g.titulo} ${g.referencia || ''}`.trim()} />
          )}
          {acoesNaLinha && editando && g.anexo && !g.semMovimento && !g.paga && !g.anexo.linha_digitavel && !g.anexo.pix_copia_cola && onRelerCodigos && (
            <button type="button" onClick={() => onRelerCodigos(g.anexo)} disabled={relendo}
              title="O painel não achou o código de barras nem o PIX desta guia. Ler o PDF de novo"
              style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent)', background: 'var(--surface)', border: '1px dashed var(--accent)',
                borderRadius: 8, padding: '5px 9px', cursor: relendo ? 'wait' : 'pointer', whiteSpace: 'nowrap', opacity: relendo ? 0.6 : 1 }}>
              {relendo ? 'Lendo a guia…' : 'Ler códigos de novo'}
            </button>
          )}
          {acoesNaLinha && editando && g.anexo && !g.semMovimento && (
            <button type="button" onClick={() => onMarcarPaga(g.anexo, !g.paga)}
              title={g.paga ? 'Voltar a guia pra "em aberto" (remove o comprovante do painel)' : 'Marcar a guia como paga, sem comprovante'}
              style={{ fontSize: 11, fontWeight: 600, color: 'var(--text2)', background: 'var(--surface)', border: '1px dashed var(--border2)',
                borderRadius: 8, padding: '5px 9px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
              {g.paga ? 'Desfazer pagamento' : 'Marcar paga'}
            </button>
          )}
        </>
      )} />
  );
}

// Uma das guias de uma obrigação com várias (parcelas do parcelamento, guia
// recalculada…). Colunas de largura fixa — guia · vencimento · valor — e as
// ações (baixar, código de barras, PIX, QR Code) quebram para a linha de baixo
// quando não cabem, em vez de estourar a linha.
function LinhaGuiaDetalhe({ d, g, onBaixar, onCopiar, editando, onSalvarValor, onMarcarPaga, onRelerCodigos, relendo }) {
  const a = d.anexo;
  const vencida = !d.paga && d.dias != null && d.dias < 0;
  const urgente = !d.paga && d.dias != null && d.dias >= 0 && d.dias <= 3;
  const cor = d.paga ? 'var(--ok)' : vencida ? 'var(--danger)' : urgente ? 'var(--warn)' : 'var(--accent)';
  const nome = d.parcela ? `Parcela ${d.parcela}` : d.nome;
  const desc = `${g.titulo} — ${nome}`;
  const editavel = editando && 'valor_guia' in a;
  return (
    <div className="painel-guia-detalhe" style={{ borderLeft: `3px solid ${cor}` }}>
      <div className="pgd-nome">
        <FileTextIcon size={14} style={{ color: 'var(--text3)', flexShrink: 0 }} />
        <span style={{ minWidth: 0 }}>
          <span title={d.nome} style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: 'var(--text1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nome}</span>
          {g.recalculo && d.dadosGuia && <span style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--accent)' }}>{d.dadosGuia}</span>}
          {d.parcela && <span title={d.nome} style={{ display: 'block', fontSize: 10, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.nome}</span>}
          {d.paga && d.baixaManual && (
            <span style={{ display: 'block', fontSize: 10, color: 'var(--text2)', fontStyle: 'italic' }}>
              Baixa manual{d.baixaJustificativa ? `: ${d.baixaJustificativa}` : ''}
            </span>
          )}
        </span>
      </div>
      <div className="pgd-venc" style={{ color: d.paga ? 'var(--ok)' : vencida ? 'var(--danger)' : urgente ? 'var(--warn)' : 'var(--text2)' }}>
        {d.paga
          ? <><CheckCircleIcon size={11} /> Paga {d.pagoEm ? new Date(d.pagoEm).toLocaleDateString('pt-BR') : ''}</>
          : d.vencimento ? <><CalendarIcon size={11} /> {fmtData(d.vencimento)}<span style={{ fontWeight: 500 }}>· {fmtDias(d.dias)}</span></> : <span style={{ color: 'var(--text3)' }}>sem vencimento</span>}
      </div>
      <div className="pgd-valor">
        {editavel ? (
          <div style={{ width: 104 }} title="Valor da guia (R$)">
            <CampoNumero valor={a.valor_guia} onSalvar={(v) => onSalvarValor(a, v)} placeholder="Valor (R$)" />
          </div>
        ) : d.valor != null ? fmt(d.valor) : <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text3)' }}>valor na guia</span>}
      </div>
      <div className="pgd-acoes">
        <BotaoGuia anexo={a} onBaixar={onBaixar} label="Guia" descricao={desc} />
        {!d.paga && a.linha_digitavel && (
          <BotaoCopiar texto={a.linha_digitavel} icone={<BarcodeIcon size={13} />} label="Código de barras"
            title="Copiar a linha digitável pra colar no app do banco" onCopiado={() => onCopiar?.(a, `Copiou o código de barras — ${desc}`)} />
        )}
        {!d.paga && a.pix_copia_cola && (
          <BotaoCopiar texto={a.pix_copia_cola} icone={<CopyIcon size={13} />} label="PIX copia e cola"
            title="Copiar o PIX copia e cola da guia pra colar no app do banco" onCopiado={() => onCopiar?.(a, `Copiou o PIX — ${desc}`)} />
        )}
        {!d.paga && a.pix_copia_cola && (
          <BotaoQrPix pix={a.pix_copia_cola} titulo={desc} valor={d.valor} onAberto={() => onCopiar?.(a, `Abriu o QR Code do PIX — ${desc}`)} />
        )}
        {a.comprovante_path && (
          <BotaoGuia anexo={{ storage_path: a.comprovante_path, nome_arquivo: a.comprovante_nome || 'comprovante' }} onBaixar={onBaixar}
            label="Comprovante" descricao={`Comprovante — ${desc}`} />
        )}
        {editando && !d.paga && !a.linha_digitavel && !a.pix_copia_cola && onRelerCodigos && (
          <button type="button" onClick={() => onRelerCodigos(a)} disabled={relendo}
            style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent)', background: 'var(--surface)', border: '1px dashed var(--accent)',
              borderRadius: 8, padding: '5px 9px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
            Ler códigos de novo
          </button>
        )}
        {editando && (
          <button type="button" onClick={() => onMarcarPaga(a, !d.paga)}
            style={{ fontSize: 11, fontWeight: 600, color: 'var(--text2)', background: 'var(--surface)', border: '1px dashed var(--border2)',
              borderRadius: 8, padding: '5px 9px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
            {d.paga ? 'Desfazer pagamento' : 'Marcar paga'}
          </button>
        )}
      </div>
    </div>
  );
}

// QR Code do PIX copia e cola da guia, para pagar apontando a câmera do app
// do banco (no computador) — gerado no navegador a partir do próprio código.
function BotaoQrPix({ pix, titulo, valor, onAberto }) {
  const [img, setImg] = useState(null);
  const [aberto, setAberto] = useState(false);
  const abrir = async () => {
    setAberto(true);
    onAberto?.();
    if (!img) {
      const QRCode = (await import('qrcode')).default;
      setImg(await QRCode.toDataURL(pix, { width: 320, margin: 2, errorCorrectionLevel: 'M' }));
    }
  };
  return (
    <>
      <button type="button" onClick={abrir} title="Mostrar o QR Code do PIX desta guia"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer',
          borderRadius: 8, padding: '5px 10px', border: '1px solid var(--accent)', color: 'var(--accent)', background: 'var(--surface)' }}>
        <QrCodeIcon size={13} /> QR Code
      </button>
      {aberto && (
        <div onClick={() => setAberto(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', zIndex: 1000,
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', padding: 18, width: '100%', maxWidth: 340,
            textAlign: 'center', boxShadow: 'var(--shadow-md)' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ flex: 1, textAlign: 'left', fontSize: 13, fontWeight: 700, color: 'var(--text1)' }}>{titulo}</div>
              <button type="button" onClick={() => setAberto(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text3)', padding: 2 }}><XIcon size={16} /></button>
            </div>
            {valor != null && <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text1)', marginTop: 4, textAlign: 'left' }}>{fmt(valor)}</div>}
            <div style={{ marginTop: 10, minHeight: 240, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {img ? <img src={img} alt="QR Code do PIX" style={{ width: 240, height: 240, imageRendering: 'pixelated' }} />
                : <span style={{ fontSize: 12, color: 'var(--text3)' }}>Gerando QR Code…</span>}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text2)', margin: '8px 0 10px' }}>Abra o app do banco, escolha pagar com PIX e aponte a câmera.</div>
            <BotaoCopiar texto={pix} icone={<CopyIcon size={13} />} label="Copiar PIX copia e cola" title="Copiar o código PIX" />
          </div>
        </div>
      )}
    </>
  );
}

function LinhaHonorario({ h }) {
  const vencido = alertaVencida(h);
  const urgente = !h.concluida && alertaUrgente(h);
  const [cor, dim] = h.concluida ? STATUS_COR.concluido : vencido ? STATUS_COR.vencido : STATUS_COR.pendente;
  return (
    <Linha corBorda={h.concluida ? 'var(--ok)' : vencido ? 'var(--danger)' : urgente ? 'var(--warn)' : 'var(--accent)'}
      chave={h.id} titulo={h.titulo} competencia={h.competencia}
      detalhes={h.concluida
        ? <span style={{ color: 'var(--text3)' }}>{h.dataPagamento ? `Pago em ${fmtData(h.dataPagamento)}` : 'Pago'}</span>
        : h.vencimento && (
          <span style={{ color: vencido ? 'var(--danger)' : urgente ? 'var(--warn)' : 'var(--text3)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 3 }}>
            <CalendarIcon size={10} /> {fmtData(h.vencimento)} · {fmtDias(h.dias)}
          </span>
        )}
      direita={(
        <>
          <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--text1)', whiteSpace: 'nowrap' }}>{h.valor != null ? fmt(h.valor) : '—'}</span>
          <span style={{ fontSize: 10, fontWeight: 700, color: cor, background: dim, borderRadius: 99, padding: '3px 9px', whiteSpace: 'nowrap' }}>
            {h.concluida ? 'Pago' : vencido ? 'Vencido' : 'A pagar'}
          </span>
        </>
      )} />
  );
}

// Mesmo formato das notas de entrada: cada grupo (Emitidas / A emitir) fechado mostra o total e a
// quantidade; "Ver por nota" abre a lista dele. Se alguma a emitir precisa de informação do
// cliente, o aviso aparece no resumo.
function NotasServico({ emitidas, pendentes, competencia, onBaixar, onWhatsapp, onCompletar }) {
  const faltando = pendentes.filter((n) => !n.pronta).length;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <GrupoNotas rotulo="Emitidas" lista={emitidas} cor="var(--ok)" vazio="Nenhuma nota emitida nesta competência.">
        <div style={LISTA}>{emitidas.map((n) => <LinhaNfseEmitida key={n.id} n={n} competencia={competencia} onBaixar={onBaixar} onWhatsapp={onWhatsapp} />)}</div>
      </GrupoNotas>
      <GrupoNotas rotulo="A emitir" lista={pendentes} cor="var(--warn)" vazio="Nenhuma nota aguardando emissão."
        aviso={faltando > 0 && `${faltando} nota${faltando !== 1 ? 's' : ''} precisa${faltando !== 1 ? 'm' : ''} de informação sua (ex.: CPF do paciente)`}
        abertoInicial={faltando > 0}>
        <div style={{ fontSize: 11.5, color: 'var(--text3)', marginBottom: 8 }}>
          Complete o que falta (normalmente o CPF do paciente). Quando a nota fica pronta, o escritório emite e ela passa para "Emitidas", com o botão para enviar pelo WhatsApp.
        </div>
        <div style={LISTA}>{pendentes.map((n) => <LinhaNfsePendente key={n.id} n={n} onSalvar={onCompletar} />)}</div>
      </GrupoNotas>
    </div>
  );
}

function GrupoNotas({ rotulo, lista, cor, vazio, aviso = null, abertoInicial = false, children }) {
  const [aberto, setAberto] = useState(abertoInicial);
  const total = lista.reduce((t, n) => t + Number(n.valor || 0), 0);
  const temNotas = lista.length > 0;
  return (
    <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderLeft: `3px solid ${temNotas ? cor : 'var(--border)'}`,
      borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
      <button type="button" onClick={() => temNotas && setAberto((v) => !v)} aria-expanded={aberto} disabled={!temNotas}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', background: 'none', border: 'none',
          cursor: temNotas ? 'pointer' : 'default', textAlign: 'left', fontFamily: 'inherit', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.03em' }}>
            {rotulo} · {lista.length} nota{lista.length !== 1 ? 's' : ''}
          </div>
          <div style={{ fontSize: 18, fontWeight: 800, color: temNotas ? 'var(--text1)' : 'var(--text3)', marginTop: 3 }}>{fmt(total)}</div>
        </div>
        {temNotas ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: 'var(--accent)',
            background: 'var(--accent-dim)', borderRadius: 99, padding: '5px 10px', whiteSpace: 'nowrap' }}>
            {aberto ? 'Ocultar notas' : 'Ver por nota'}
            <ChevronDownIcon size={13} style={{ transform: aberto ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }} />
          </span>
        ) : <span style={{ fontSize: 11, color: 'var(--text3)' }}>{vazio}</span>}
        {aviso && (
          <span style={{ flexBasis: '100%', fontSize: 11, color: 'var(--warn)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
            <AlertTriangleIcon size={12} /> {aviso}
          </span>
        )}
      </button>
      {aberto && temNotas && <div style={{ borderTop: '1px solid var(--border)', padding: '10px 14px 12px' }}>{children}</div>}
    </div>
  );
}

function LinhaNfseEmitida({ n, competencia, onBaixar, onWhatsapp }) {
  const emitida = n.emitidaEm ? fmtData(String(n.emitidaEm).slice(0, 10)) : null;
  const [enviando, setEnviando] = useState(false); // mostra o campo do número
  const [numero, setNumero] = useState('');
  const destino = numeroWhatsapp(numero);
  const enviar = () => { if (destino) { onWhatsapp(n, destino); setEnviando(false); setNumero(''); } };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
    <Linha chave={n.id} corBorda="var(--ok)" titulo={`NFS-e nº ${n.numero || '—'}${n.tomador ? ` — ${n.tomador}` : ''}`}
      detalhes={(
        <>
          {emitida && <span style={{ color: 'var(--text3)', display: 'flex', alignItems: 'center', gap: 3 }}><CalendarIcon size={10} /> Emitida em {emitida}</span>}
          {n.competencia && n.competencia !== competencia && <span style={{ color: 'var(--info)', fontWeight: 700 }}>Competência {n.competencia}</span>}
          {n.descricao && <span style={{ color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 260 }}>{n.descricao}</span>}
          {n.ambiente === 'homologacao' && <span style={{ color: 'var(--danger)', fontWeight: 700 }}>Homologação (teste)</span>}
        </>
      )}
      direita={(
        <>
          <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--text1)', whiteSpace: 'nowrap' }}>{n.valor != null ? fmt(n.valor) : '—'}</span>
          <BotaoLink onClick={() => onBaixar(n, 'pdf')}>PDF</BotaoLink>
          <BotaoLink onClick={() => onBaixar(n, 'xml')}>XML</BotaoLink>
          {onWhatsapp && n.ambiente !== 'homologacao' && (
            <button type="button" onClick={() => setEnviando((v) => !v)} title="Enviar o PDF para o paciente pelo WhatsApp"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: '#fff', background: '#25D366',
                border: 'none', borderRadius: 99, padding: '4px 10px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
              <SendIcon size={11} /> WhatsApp
            </button>
          )}
        </>
      )} />
    {enviando && (
      <form onSubmit={(e) => { e.preventDefault(); enviar(); }}
        style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', padding: '0 4px 4px' }}>
        <input autoFocus type="tel" inputMode="tel" placeholder="WhatsApp do paciente, ex: (31) 99999-9999" value={numero}
          onChange={(e) => setNumero(e.target.value)}
          style={{ flex: '1 1 220px', fontSize: 13, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface, var(--bg))', color: 'var(--text1)' }} />
        <button type="submit" disabled={!destino}
          style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: destino ? '#25D366' : 'var(--text3)', border: 'none', borderRadius: 8, padding: '7px 12px', cursor: destino ? 'pointer' : 'default' }}>
          Abrir no WhatsApp
        </button>
        <span style={{ fontSize: 10.5, color: 'var(--text3)', flexBasis: '100%' }}>
          Vai uma mensagem com o link do PDF (vale por 30 dias). Você confere e envia no WhatsApp.
        </span>
      </form>
    )}
    </div>
  );
}

// Chave PIX do escritório (Honorários → Configurar PIX) com botão de copiar
// — o cliente cola direto no app do banco.
async function copiarTexto(texto) {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    // fallback pra navegador/webview sem Clipboard API (ex: navegador interno do WhatsApp)
    const el = document.createElement('textarea');
    el.value = texto;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    el.remove();
  }
}

// Botão de copiar um código de pagamento da guia, com confirmação na hora.
function BotaoCopiar({ texto, icone, label, title, onCopiado }) {
  const [copiado, setCopiado] = useState(false);
  const copiar = async () => {
    await copiarTexto(texto);
    onCopiado?.();
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2500);
  };
  return (
    <button type="button" onClick={copiar} title={title}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer',
        borderRadius: 8, padding: '5px 10px', border: `1px solid ${copiado ? 'var(--ok)' : 'var(--accent)'}`,
        color: copiado ? '#fff' : 'var(--accent)', background: copiado ? 'var(--ok)' : 'var(--surface)' }}>
      {copiado ? <CheckCircleIcon size={13} /> : icone} {copiado ? 'Copiado!' : label}
    </button>
  );
}

function ChavePix({ chave, favorecido }) {
  const [copiado, setCopiado] = useState(false);
  const copiar = async () => {
    await copiarTexto(chave);
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2500);
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, padding: '12px 14px', borderRadius: 'var(--r-md)',
      background: 'var(--accent-dim)', flexWrap: 'wrap' }}>
      <div style={{ flex: '1 1 200px', minWidth: 0 }}>
        <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.03em' }}>
          Pague via PIX{favorecido ? ` · ${favorecido}` : ''}
        </div>
        <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text1)', marginTop: 3, wordBreak: 'break-all' }}>{chave}</div>
      </div>
      <button type="button" onClick={copiar}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: '#fff',
          background: copiado ? 'var(--ok)' : 'var(--accent)', border: 'none', borderRadius: 8, padding: '8px 14px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
        {copiado ? <CheckCircleIcon size={14} /> : <CopyIcon size={14} />} {copiado ? 'Chave copiada!' : 'Copiar chave PIX'}
      </button>
    </div>
  );
}

function LinhaPendencia({ p }) {
  return (
    <Linha corBorda={p.aVencer ? 'var(--accent)' : 'var(--danger)'} chave={p.chave} titulo={p.nome} competencia={p.competencia}
      detalhes={(
        <>
          <span style={{ color: p.aVencer ? 'var(--text3)' : 'var(--danger)', fontWeight: 600 }}>{p.origem}</span>
          {p.aVencer
            ? <span style={{ color: 'var(--accent)', fontWeight: 600 }}>A vencer</span>
            : p.situacao && <span style={{ color: 'var(--text3)' }}>{p.situacao}</span>}
          {p.vencimento && <span style={{ color: 'var(--text3)' }}>venc. {fmtData(p.vencimento)}{p.aVencer ? ` · ${fmtDias(p.dias)}` : ''}</span>}
          {p.codigo && <span style={{ color: 'var(--text3)', opacity: 0.8 }}>{p.codigo}</span>}
        </>
      )}
      direita={(
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text1)', whiteSpace: 'nowrap' }}>{p.valor != null ? fmt(p.valor) : '—'}</div>
          {p.valorOriginal != null && Number(p.valorOriginal) !== Number(p.valor) && (
            <div style={{ fontSize: 10, color: 'var(--text3)', whiteSpace: 'nowrap' }}>original {fmt(p.valorOriginal)}</div>
          )}
        </div>
      )} />
  );
}

const CERTIDOES = [['federal', 'CND Federal (Receita e PGFN)'], ['estadual', 'CND Estadual'], ['municipal', 'CND Municipal']];

// ── Seção "Documentos": arquivos avulsos do escritório para o cliente ──────
// (contrato social, alvará, recibos...). No modo edição: anexar (desta
// competência ou fixo), renomear e tirar do painel; o olho de cada item oculta
// sem tirar. docs === null: falta rodar supabase-schema-painel-documentos.sql.
const nomeDocPainel = (d) => d.painel_titulo || d.tipo_documento_sugerido || d.nome_arquivo;

function SecaoDocumentos({ docs, editando, competencia, clienteId, onBaixar, onErro, onMudou }) {
  const [form, setForm] = useState(null); // { arquivo, titulo, fixo }
  const [salvando, setSalvando] = useState(false);
  const inputRef = useRef(null);
  const lista = docs || [];

  const escolherArquivo = (e) => {
    const arquivo = e.target.files?.[0];
    e.target.value = '';
    if (!arquivo) return;
    setForm({ arquivo, titulo: arquivo.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim(), fixo: false });
  };

  const salvar = async () => {
    if (!form?.arquivo) return;
    setSalvando(true);
    try {
      const novo = await anexarDocumentoPainel(clienteId, form.arquivo, { titulo: form.titulo.trim(), competencia: form.fixo ? null : competencia });
      onMudou([novo, ...lista]);
      setForm(null);
      onErro(null);
    } catch (e) {
      onErro(`Não foi possível anexar o documento: ${e.message}`);
    }
    setSalvando(false);
  };

  const atualizar = async (d, patch) => {
    try {
      const salvo = await definirDocumentoPainel(d.id, patch);
      onMudou(patch.painel_visivel === false ? lista.filter((x) => x.id !== d.id) : lista.map((x) => (x.id === d.id ? salvo : x)));
      onErro(null);
    } catch (e) {
      onErro(`Não foi possível salvar: ${e.message}`);
    }
  };

  const renomear = (d) => {
    const nome = window.prompt('Nome do documento para o cliente:', nomeDocPainel(d));
    if (nome && nome.trim() && nome.trim() !== nomeDocPainel(d)) atualizar(d, { painel_titulo: nome.trim() });
  };

  return (
    <Secao titulo="Documentos" icone={<FolderOpenIcon size={14} />}
      extra={editando && docs !== null && (
        <button type="button" onClick={() => inputRef.current?.click()} disabled={salvando}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: 'var(--accent)', background: 'var(--accent-dim)',
            border: 'none', borderRadius: 8, padding: '5px 10px', cursor: 'pointer' }}>
          <PaperclipIcon size={13} /> Anexar documento
        </button>
      )}>
      <input ref={inputRef} type="file" hidden onChange={escolherArquivo} />
      {docs === null ? (
        <Vazio>Para anexar documentos avulsos no painel, rode o arquivo supabase-schema-painel-documentos.sql no Supabase.</Vazio>
      ) : (
        <div style={LISTA}>
          {form && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', border: '1px dashed var(--accent)', borderRadius: 'var(--r-md)', background: 'var(--bg)' }}>
              <div style={{ fontSize: 11.5, color: 'var(--text3)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <PaperclipIcon size={12} /> {form.arquivo.name}
              </div>
              <input value={form.titulo} onChange={(e) => setForm((f) => ({ ...f, titulo: e.target.value }))} placeholder="Nome para o cliente (ex.: Contrato social)"
                style={{ fontSize: 13, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text1)' }} />
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12, color: 'var(--text2)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="radio" checked={!form.fixo} onChange={() => setForm((f) => ({ ...f, fixo: false }))} /> Só na competência {competencia}
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input type="radio" checked={form.fixo} onChange={() => setForm((f) => ({ ...f, fixo: true }))} /> Fixo (aparece em todos os meses)
                </label>
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setForm(null)} disabled={salvando}
                  style={{ fontSize: 12, fontWeight: 600, background: 'transparent', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', color: 'var(--text2)' }}>
                  Cancelar
                </button>
                <button type="button" onClick={salvar} disabled={salvando || !form.titulo.trim()}
                  style={{ fontSize: 12, fontWeight: 700, background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 14px', cursor: salvando ? 'wait' : 'pointer', opacity: salvando ? 0.7 : 1 }}>
                  {salvando ? 'Anexando…' : 'Anexar ao painel'}
                </button>
              </div>
            </div>
          )}
          {lista.length === 0 && !form && <Vazio>Nenhum documento avulso. Use "Anexar documento" para mandar contrato, alvará, recibos e outros arquivos ao cliente.</Vazio>}
          {lista.map((d) => (
            <ItemOcultavel key={d.id} id={d.id}>
              <Linha chave={`doc-${d.id}`} corBorda="var(--accent)" titulo={nomeDocPainel(d)}
                detalhes={(
                  <span style={{ color: 'var(--text3)', display: 'flex', alignItems: 'center', gap: 4 }}>
                    {d.painel_competencia ? <><CalendarIcon size={10} /> Competência {d.painel_competencia}</> : <><PinIcon size={10} /> Documento fixo</>}
                    {' · enviado em '}{fmtData(String(d.created_at).slice(0, 10))}
                  </span>
                )}
                direita={(
                  <>
                    {editando && (
                      <>
                        <button type="button" onClick={() => renomear(d)} title="Mudar o nome que o cliente vê"
                          style={{ fontSize: 11, fontWeight: 600, background: 'transparent', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 9px', cursor: 'pointer', color: 'var(--text2)' }}>
                          Renomear
                        </button>
                        <button type="button" title={d.painel_competencia ? 'Deixar fixo (aparece em todos os meses)' : `Mostrar só na competência ${competencia}`}
                          onClick={() => atualizar(d, { painel_competencia: d.painel_competencia ? null : competencia })}
                          style={{ fontSize: 11, fontWeight: 600, background: 'transparent', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 9px', cursor: 'pointer', color: 'var(--text2)' }}>
                          {d.painel_competencia ? 'Deixar fixo' : 'Só neste mês'}
                        </button>
                        <button type="button" title="Tirar do painel (o arquivo continua na tela Documentos do Gestor)"
                          onClick={() => window.confirm(`Tirar "${nomeDocPainel(d)}" do painel?`) && atualizar(d, { painel_visivel: false })}
                          style={{ display: 'inline-flex', alignItems: 'center', fontSize: 11, background: 'transparent', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 7px', cursor: 'pointer', color: 'var(--danger)' }}>
                          <XIcon size={12} />
                        </button>
                      </>
                    )}
                    <BotaoGuia anexo={d} onBaixar={onBaixar} label="Baixar" descricao={nomeDocPainel(d)} />
                  </>
                )} />
            </ItemOcultavel>
          ))}
        </div>
      )}
    </Secao>
  );
}

function LinhaCertidao({ cnd, esfera, titulo, onBaixar }) {
  const situacao = cnd[`situacao_${esfera}`];
  const validade = cnd[`validade_${esfera}`];
  const vencida = cnd[`vencida_${esfera}`];
  const [rotulo, cor, dim] = vencida ? ['Vencida', 'var(--warn)', 'var(--warn-dim)']
    : situacao === 'pendente' ? ['Com pendência', 'var(--danger)', 'var(--danger-dim)']
    : ['Sem pendência', 'var(--ok)', 'var(--ok-dim)'];
  return (
    <Linha chave={`cnd-${esfera}`} corBorda={cor} titulo={titulo}
      detalhes={validade && (
        <span style={{ color: vencida ? 'var(--warn)' : 'var(--text3)', display: 'flex', alignItems: 'center', gap: 3 }}>
          <CalendarIcon size={10} /> {vencida ? 'venceu em' : 'válida até'} {fmtData(validade)}
        </span>
      )}
      direita={(
        <>
          <BotaoGuia anexo={{ storage_path: cnd[`anexo_${esfera}_path`], nome_arquivo: cnd[`anexo_${esfera}_nome`] || titulo }}
            onBaixar={onBaixar} label="Baixar" descricao={titulo} />
          <span style={{ fontSize: 10, fontWeight: 700, color: cor, background: dim, borderRadius: 99, padding: '3px 9px', whiteSpace: 'nowrap' }}>{rotulo}</span>
        </>
      )} />
  );
}

function LinhaObrigacao({ it, onBaixar }) {
  const [cor, dim] = STATUS_COR[it.status] || ['var(--text3)', 'var(--surface2)'];
  const dias = diasParaVencer(it.vencimento);
  const aberta = it.status === 'pendente' || it.status === 'vencido';
  return (
    <Linha chave={it.id} corBorda={cor} titulo={it.titulo} competencia={it.competencia}
      filhos={variosAnexos(it.anexo) && <LinhasArquivos arquivos={it.anexo.arquivos} onBaixar={onBaixar} />}
      detalhes={(
        <>
          {variosAnexos(it.anexo) && <SeloQtdArquivos n={it.anexo.arquivos.length} />}
          {it.tipo === 'tarefa' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 700, color: 'var(--info)', background: 'var(--info-dim)', borderRadius: 99, padding: '1px 7px' }}>
              <CheckSquareIcon size={10} /> Tarefa
            </span>
          )}
          {it.area && <span style={{ color: 'var(--text3)' }}>{it.area}</span>}
          {it.vencimento && (
            <span style={{ color: aberta && dias < 0 ? 'var(--danger)' : 'var(--text3)', fontWeight: aberta ? 600 : 400, display: 'flex', alignItems: 'center', gap: 3 }}>
              <CalendarIcon size={10} /> {fmtData(it.vencimento)}{aberta ? ` · ${fmtDias(dias)}` : ''}
            </span>
          )}
          {it.concluidaEm && it.status === 'concluido' && (
            <span style={{ color: 'var(--ok)', display: 'flex', alignItems: 'center', gap: 3 }}>
              <CheckIcon size={10} /> concluída em {fmtData(String(it.concluidaEm).slice(0, 10))}
            </span>
          )}
          {it.detalhe && aberta && (
            <span style={{ flexBasis: '100%', color: 'var(--text2)', whiteSpace: 'pre-wrap' }}>{it.detalhe}</span>
          )}
        </>
      )}
      direita={(
        <>
          {it.anexo && !variosAnexos(it.anexo) && <BotaoGuia anexo={it.anexo} onBaixar={onBaixar} label="Baixar" descricao={`${it.titulo} ${it.competencia || ''}`.trim()} />}
          <span style={{ fontSize: 10, fontWeight: 700, color: cor, background: dim, borderRadius: 99, padding: '3px 9px', whiteSpace: 'nowrap' }}>
            {STATUS_LABEL[it.status] || it.status}
          </span>
        </>
      )} />
  );
}

// O painel completo (PainelClientePage) importa daqui.
export { montarPendencias, chaveParcelamentoFiscal };
