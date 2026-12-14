// travaEmpresa.js — trava ao anexar e ao entregar: o documento é mesmo desta empresa?
//
// Lê o texto do arquivo (PDF, XML, TXT) no navegador e compara os CNPJs/CPFs com
// o cadastro (regras em empresaDoDocumento.js). Sendo de outro cliente, nada é
// gravado nem enviado, a não ser que a pessoa digite ANEXAR (ou ENTREGAR). Foto e PDF escaneado não têm
// texto: só o nome do arquivo é conferido.
import { supabase } from './supabase'
import { conferirEmpresa, nomesDasEmpresas } from './empresaDoDocumento'
import { textoDoPdf } from '../pages/parcelamentos/leitorGuiaParcelamento'

const MAX_PAGINAS = 5
const ACOES = {
  anexar: { palavra: 'ANEXAR', em: 'Você está anexando em', feito: 'anexado' },
  entregar: { palavra: 'ENTREGAR', em: 'Você está entregando para', feito: 'entregue' },
}
const JA_CONFIRMADO = /com confirmação: o documento traz o CNPJ/

export class DocumentoDeOutraEmpresa extends Error {
  constructor(mensagem) {
    super(mensagem)
    this.outraEmpresa = true
  }
}

async function textoDoArquivo(arquivo, nome) {
  const tipo = arquivo.type || ''
  try {
    if (/pdf/i.test(tipo) || /\.pdf$/i.test(nome)) return await textoDoPdf(new Uint8Array(await arquivo.arrayBuffer()), MAX_PAGINAS)
    if (/xml|^text\//i.test(tipo) || /\.(xml|txt|csv)$/i.test(nome)) return await arquivo.text()
  } catch (e) {
    // PDF com senha ou corrompido: não impede o anexo
    console.warn('Trava de empresa: não li o arquivo', nome, e.message)
  }
  return ''
}

// Lança DocumentoDeOutraEmpresa se o arquivo for de outro cliente e a pessoa não
// confirmar. Devolve null ou, se confirmou mesmo assim, o texto para a observação.
// `clientes` (opcional): lista já carregada; sem ela, busca o cadastro inteiro.
export async function travarOutraEmpresa(arquivo, clienteId, { nome = arquivo?.name || '', clientes = null, acao = 'anexar' } = {}) {
  if (!arquivo || !clienteId) return null
  const texto = await textoDoArquivo(arquivo, nome)
  let lista = clientes
  if (!lista) {
    const { data, error } = await supabase.from('clientes').select('id, nome, cnpj')
    if (error) throw error
    lista = data || []
  }
  const { situacao, empresas } = conferirEmpresa(`${nome}\n${texto}`, clienteId, lista)
  if (situacao !== 'outra_empresa') return null

  const donas = nomesDasEmpresas(empresas)
  const escolhida = lista.find((c) => c.id === clienteId)?.nome || 'empresa escolhida'
  const { palavra, em, feito } = ACOES[acao]
  const resposta = window.prompt(
    `⛔ DOCUMENTO DE OUTRA EMPRESA?\n\nArquivo: ${nome}\nCNPJ/CPF no documento: ${donas}\n${em}: ${escolhida}\n\n`
    + `Para não ${acao}, clique em Cancelar.\nSe estiver certo mesmo assim, digite ${palavra}:`)
  if (String(resposta || '').trim().toUpperCase() !== palavra) {
    throw new DocumentoDeOutraEmpresa(`"${nome}" não foi ${feito}: o documento é de ${donas}, não de ${escolhida}.`)
  }
  return `${feito[0].toUpperCase()}${feito.slice(1)} com confirmação: o documento traz o CNPJ/CPF de ${donas}.`
}

// Mesma trava para um documento que já está no gestor (fila "A revisar").
export async function travarDocumentoSalvo(documentoId, clienteId) {
  if (!clienteId) return null
  const { data: doc, error } = await supabase.from('documentos')
    .select('storage_path, nome_arquivo, observacao_ia').eq('id', documentoId).single()
  if (error) throw error
  return conferirSalvo(doc, clienteId, 'anexar')
}

// Antes de entregar ou agendar: pega também o que foi anexado antes de a trava
// existir. Quem já confirmou uma vez (no anexo ou na entrega) não é perguntado de novo.
export async function travarEntrega(documentoId) {
  const { data: doc, error } = await supabase.from('documentos')
    .select('cliente_id, storage_path, nome_arquivo, observacao_ia').eq('id', documentoId).single()
  if (error) throw error
  if (!doc.cliente_id || JA_CONFIRMADO.test(doc.observacao_ia || '')) return
  const observacao = await conferirSalvo(doc, doc.cliente_id, 'entregar')
  if (!observacao) return
  const { error: errObs } = await supabase.from('documentos').update({ observacao_ia: observacao }).eq('id', documentoId)
  if (errObs) throw errObs
}

async function conferirSalvo(doc, clienteId, acao) {
  if (!doc.storage_path) return null
  const { data: arquivo, error: errArquivo } = await supabase.storage.from('documentos').download(doc.storage_path)
  if (errArquivo) throw new Error(`Não consegui abrir o arquivo para conferir a empresa: ${errArquivo.message}`)
  const aviso = await travarOutraEmpresa(arquivo, clienteId, { nome: doc.nome_arquivo || '', acao })
  return aviso ? [aviso, doc.observacao_ia].filter(Boolean).join(' · ').slice(0, 1000) : null
}
