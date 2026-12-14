// netlify/functions/extrair-valor-guia.js
//
// Recebe { documentoId } de um documento já anexado (tabela documentos),
// lê valor, vencimento, imposto e competência da guia com a IA e grava no
// documento (lib/dadosGuia.js). Chamado pela nova versão do painel do cliente
// (PainelCompartilhadoPage.jsx) pras guias que ainda não têm valor — cada
// documento é lido UMA vez só (valor_guia_extraido_em marca a tentativa,
// mesmo quando a IA não acha valor; a de recálculo lida antes de existirem
// imposto/competência é lida mais uma vez), então abrir o painel de novo não gera
// nova chamada. Um documento por requisição pra caber no timeout da função.
//
// Quem pode chamar: o escritório logado ou o cliente do painel (x-painel-token),
// e o cliente só pras guias dele (ver lib/autenticacao.js).
//
// Variáveis de ambiente: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY

const { createClient } = require('@supabase/supabase-js');
const { faltaLer, lerGuia } = require('./lib/dadosGuia');
const { usuarioEscritorio, chamadaInterna, clienteDoPainel, modoEstrito, negar } = require('./lib/autenticacao');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return resposta(405, { error: 'Método não permitido, use POST.' });

  let documentoId;
  try {
    documentoId = JSON.parse(event.body).documentoId;
  } catch {
    return resposta(400, { error: 'Body inválido: esperado JSON com { documentoId }.' });
  }
  if (!documentoId) return resposta(400, { error: 'documentoId não informado.' });

  try {
    const { data: doc, error: errDoc } = await supabase
      .from('documentos')
      .select('*, obrigacoes(titulo, tipo)')
      .eq('id', documentoId)
      .maybeSingle();
    if (errDoc) throw errDoc;
    if (!doc) return resposta(404, { error: 'Documento não encontrado.' });

    const escritorio = chamadaInterna(event) || await usuarioEscritorio(event);
    if (!escritorio) {
      const cliente = await clienteDoPainel(event);
      if (cliente && cliente.id !== doc.cliente_id) return resposta(404, { error: 'Documento não encontrado.' });
      if (!cliente) {
        if (modoEstrito()) return negar('extrair-valor-guia', 'sem login e sem token do painel');
        console.warn('extrair-valor-guia: chamada sem login nem token — aceito porque EXIGIR_AUTENTICACAO não está ligado');
      }
    }

    // já lido antes — devolve o que tem, sem chamar a IA de novo
    if (!faltaLer(doc)) return resposta(200, { ...dados(doc), cache: true });

    const lido = await lerGuia(supabase, doc);
    return resposta(200, { ...dados(lido), observacao: lido.observacao });
  } catch (e) {
    return resposta(500, { error: e.message });
  }
};

const dados = (doc) => ({
  documentoId: doc.id, valor: doc.valor_guia, vencimento: doc.vencimento_guia,
  tributo: doc.guia_tributo ?? null, competencia: doc.guia_competencia ?? null,
});

function resposta(statusCode, body) {
  return { statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
