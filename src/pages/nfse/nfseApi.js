import { supabase } from '../../lib/supabase'

// Escrita: sempre pela function nfse (servidor aplica estados, numeração e duplicidade).
export async function chamarNfse(acao, dados = {}) {
  const { data } = await supabase.auth.getSession()
  const token = data.session && data.session.access_token
  if (!token) throw new Error('Sessão expirada. Entre de novo no gestor.')
  const r = await fetch('/.netlify/functions/nfse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ acao, ...dados }),
  })
  const corpo = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(corpo.erro || `Erro ${r.status}`)
  return corpo
}

// Manda o PDF e o XML da nota autorizada (produção) no WhatsApp da empresa emissora.
// Devolve o texto para mostrar; não lança (a nota já está emitida).
export async function enviarNfseWhatsapp(notaId) {
  try {
    const r = await chamarNfse('enviar_whatsapp', { nota_id: notaId })
    return { ok: true, texto: `enviada no WhatsApp da empresa (${r.destino})` }
  } catch (e) {
    return { ok: false, texto: `WhatsApp não enviado: ${e.message}` }
  }
}

// Leitura: direto do Supabase (RLS libera só leitura para o usuário logado).
const CAMPOS_NOTA = 'id,lote_id,estado,status_validacao,pendencias,erros,avisos,nome,cpf,endereco,cep,data,competencia,valor,' +
  'descricao,autor,data_mensagem,texto_original,observacao_cliente,serie,n_dps,chave_acesso,numero_nfse,mensagem_sefin,copiada_para,criado_em'

export async function listarLotes(clienteId, ambiente) {
  const { data, error } = await supabase.from('nfse_lotes').select('*')
    .eq('cliente_id', clienteId).eq('ambiente', ambiente).order('criado_em', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  return data || []
}

// Notas ainda não emitidas da empresa, de qualquer lote (o aviso "Esperando o escritório" da tela
// de emissão): a tela abre no lote mais recente e as de lotes antigos ficavam escondidas.
// ciente_em: o cliente disse que a nota já tinha sido emitida — não conta.
export async function listarNotasNaoEmitidas(clienteId, ambiente) {
  const ler = (campos) => supabase.from('nfse_notas').select(campos)
    .eq('cliente_id', clienteId).eq('ambiente', ambiente).in('estado', ['importada', 'validada']).limit(1000)
  const base = 'id,lote_id,estado,status_validacao,erros,valor,observacao_cliente,atualizado_em'
  let { data, error } = await ler(`${base},ciente_em`)
  if (error && /ciente_em|column/i.test(error.message || '')) ({ data, error } = await ler(base))
  if (error) throw new Error(error.message)
  return (data || []).filter((n) => !n.ciente_em)
}

// duplicidade_liberada / ciente_em: supabase-schema-nfse-conferencia.sql (sem ele, lê sem as duas)
const PAGINA = 1000 // limite de linhas por consulta do Supabase
async function lerNotas(filtrar) {
  let campos = `${CAMPOS_NOTA},duplicidade_liberada,ciente_em`
  const todas = []
  for (let de = 0; ; de += PAGINA) {
    const ler = () => filtrar(supabase.from('nfse_notas').select(campos)).order('criado_em').order('id').range(de, de + PAGINA - 1)
    let { data, error } = await ler()
    if (error && campos !== CAMPOS_NOTA && /duplicidade_liberada|ciente_em|column/i.test(error.message || '')) {
      campos = CAMPOS_NOTA
      ;({ data, error } = await ler())
    }
    if (error) throw new Error(error.message)
    todas.push(...(data || []))
    if ((data || []).length < PAGINA) return todas
  }
}

export const listarNotas = (loteId) => lerNotas((q) => q.eq('lote_id', loteId))

// Todas as notas da empresa, de todos os lotes (visão por período)
export const listarNotasEmpresa = (clienteId, ambiente) => lerNotas((q) => q.eq('cliente_id', clienteId).eq('ambiente', ambiente))

// Cadastro de clientes do prestador (tomadores)
export async function listarTomadores(clienteId) {
  const { data, error } = await supabase.from('nfse_tomadores').select('*').eq('cliente_id', clienteId).order('nome')
  if (error) throw new Error(error.message)
  return data || []
}

export async function baixarXml(notaId, campo) {
  const { data, error } = await supabase.from('nfse_notas').select(`${campo}, chave_acesso, id_dps`).eq('id', notaId).single()
  if (error) throw new Error(error.message)
  const xml = data[campo]
  if (!xml) throw new Error('XML ainda não disponível')
  const nome = campo === 'xml_retorno' ? `${data.chave_acesso}-nfse.xml` : `${data.id_dps}-dps.xml`
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }))
  const a = document.createElement('a')
  a.href = url
  a.download = nome
  a.click()
  URL.revokeObjectURL(url)
}

export function arquivoParaBase64(arquivo) {
  return new Promise((resolve, reject) => {
    const leitor = new FileReader()
    leitor.onload = () => resolve(String(leitor.result).split(',')[1])
    leitor.onerror = () => reject(new Error('Não foi possível ler o arquivo'))
    leitor.readAsDataURL(arquivo)
  })
}

// Totais do lote: rejeitada refeita em cópia não conta duas vezes.
export function totais(notas) {
  let servico = 0
  let emitido = 0
  for (const n of notas) {
    if (n.copiada_para || n.valor === null || n.estado === 'cancelada' || n.estado === 'substituida') continue
    if ((n.erros || []).some((e) => e.startsWith('Já emitida:'))) continue // emitida antes, em outra nota
    const c = Math.round(Number(n.valor) * 100)
    servico += c
    if (n.estado === 'autorizada') emitido += c
  }
  return { servico: servico / 100, emitido: emitido / 100, faltando: (servico - emitido) / 100 }
}
