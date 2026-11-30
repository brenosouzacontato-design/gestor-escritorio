// netlify/functions/simples-acesso.js
//
// Código de acesso do Simples Nacional por empresa (supabase-schema-simples-acessos.sql).
// CPF do responsável e código entram aqui, são cifrados e nunca voltam para o navegador.
//   Escritório (Authorization: Bearer <JWT>), POST:
//     { acao: 'listar', cliente_id? }                  → { acessos: [...] }  (só situação; sem CPF nem código)
//     { acao: 'salvar', cliente_id, cpf, codigo }      → { ok }
//     { acao: 'excluir', cliente_id }                  → { ok }
//     { acao: 'testar', cliente_id }                   → { ok }  (põe na fila do robô)
//     { acao: 'cancelar_teste', cliente_id }           → { ok }
//   Robô do servidor (x-segredo-interno): { acao: 'credencial', cliente_id } → { cpf, codigo }

const { ErroHttp, responder, supabaseServico } = require('./lib/nfse/auth')
const { usuarioEscritorio, chamadaInterna } = require('./lib/autenticacao')
const { cifrar, decifrar } = require('./lib/nfse/cofre')
const { digitos, cpfValido, codigoValido } = require('./lib/simplesAcesso')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PUBLICO = 'cliente_id,cpf_final,teste_solicitado_em,status,mensagem,testado_em,atualizado_em'

async function ok(q) {
  const { data, error } = await q
  if (error) {
    if (/simples_acessos/.test(error.message || '')) throw new ErroHttp(500, 'Rode supabase-schema-simples-acessos.sql no Supabase.')
    throw new ErroHttp(500, error.message)
  }
  return data
}

exports.handler = responder(async (event) => {
  if (event.httpMethod !== 'POST') throw new ErroHttp(405, 'Use POST')
  let p
  try { p = JSON.parse(event.body || '{}') } catch { throw new ErroHttp(400, 'Corpo inválido') }

  const robo = chamadaInterna(event)
  if (!robo && !(await usuarioEscritorio(event))) throw new ErroHttp(401, 'Sessão expirada. Entre de novo no gestor.')
  // a credencial só sai para o robô; o robô só pode pedir a credencial
  if (robo !== (p.acao === 'credencial')) throw new ErroHttp(403, 'Ação não permitida')

  const sb = supabaseServico()
  if (p.acao === 'listar') {
    let q = sb.from('simples_acessos').select(PUBLICO)
    if (p.cliente_id) q = q.eq('cliente_id', p.cliente_id)
    return { acessos: await ok(q) }
  }

  if (!UUID.test(String(p.cliente_id || ''))) throw new ErroHttp(400, 'cliente_id inválido')
  const agora = new Date().toISOString()

  switch (p.acao) {
    case 'credencial': {
      const a = await ok(sb.from('simples_acessos').select('cpf_cifrado,codigo_cifrado').eq('cliente_id', p.cliente_id).maybeSingle())
      if (!a) throw new ErroHttp(404, 'Empresa sem código de acesso do Simples')
      return { cpf: decifrar(a.cpf_cifrado).toString('utf8'), codigo: decifrar(a.codigo_cifrado).toString('utf8') }
    }

    case 'salvar': {
      const c = await ok(sb.from('clientes').select('cnpj').eq('id', p.cliente_id).maybeSingle())
      if (!c) throw new ErroHttp(404, 'Empresa não encontrada')
      if (digitos(c.cnpj).length !== 14) throw new ErroHttp(400, 'A empresa precisa ter o CNPJ no cadastro.')
      const cpf = digitos(p.cpf)
      const codigo = digitos(p.codigo)
      if (!cpfValido(cpf)) throw new ErroHttp(400, 'CPF do responsável inválido.')
      if (!codigoValido(codigo)) throw new ErroHttp(400, 'O código de acesso tem 12 dígitos.')
      await ok(sb.from('simples_acessos').upsert({
        cliente_id: p.cliente_id, cpf_cifrado: cifrar(cpf), codigo_cifrado: cifrar(codigo), cpf_final: cpf.slice(-2),
        // credencial nova: o resultado do teste antigo não vale mais
        status: null, mensagem: null, testado_em: null, teste_solicitado_em: null, atualizado_em: agora,
      }))
      return { ok: true }
    }

    case 'excluir':
      await ok(sb.from('simples_acessos').delete().eq('cliente_id', p.cliente_id))
      return { ok: true }

    case 'testar': {
      const r = await ok(sb.from('simples_acessos').update({ teste_solicitado_em: agora, status: 'na_fila', mensagem: null })
        .eq('cliente_id', p.cliente_id).select('cliente_id'))
      if (!r.length) throw new ErroHttp(404, 'Cadastre antes o código de acesso desta empresa.')
      return { ok: true }
    }

    case 'cancelar_teste':
      await ok(sb.from('simples_acessos').update({ teste_solicitado_em: null, status: null, mensagem: null })
        .eq('cliente_id', p.cliente_id).eq('status', 'na_fila'))
      return { ok: true }

    default:
      throw new ErroHttp(400, 'Ação desconhecida')
  }
})
