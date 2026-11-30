// CodigosAcessoSimples.jsx
// Código de acesso do Simples Nacional por empresa (CPF do responsável + código), para o robô
// entrar no portal. Fica cifrado no servidor (netlify/functions/simples-acesso.js) e não volta
// para a tela. "Testar acesso" põe na fila do robô; o captcha é resolvido pela tela remota.
import { useCallback, useEffect, useState } from 'react'
import { KeyRoundIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useToast } from '../../components/shared'
import EmpresaCombobox from '../../components/EmpresaCombobox'

async function chamar(acao, dados = {}) {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Sessão expirada. Entre de novo no gestor.')
  const r = await fetch('/.netlify/functions/simples-acesso', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ acao, ...dados }),
  })
  const corpo = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(corpo.erro || `Erro ${r.status}`)
  return corpo
}

const dig = (v) => String(v || '').replace(/\D/g, '')
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '')
const STATUS = {
  na_fila:  ['Na fila do robô', 'var(--info)'],
  testando: ['Robô testando', 'var(--info)'],
  ok:       ['Acesso confirmado', 'var(--ok)'],
  recusado: ['Portal recusou', 'var(--danger)'],
  erro:     ['Teste não concluído', 'var(--warn)'],
}
const suave = { fontSize: 11.5, color: 'var(--text3)' }

export default function CodigosAcessoSimples({ clientes, clienteFixo = null }) {
  const { show } = useToast()
  const [aberto, setAberto] = useState(false)
  const [acessos, setAcessos] = useState(null)
  const [form, setForm] = useState(null) // { clienteId, cpf, codigo, troca }
  const [ocupado, setOcupado] = useState(false)

  const carregar = useCallback(async (silencioso = false) => {
    try { setAcessos((await chamar('listar', clienteFixo ? { cliente_id: clienteFixo } : {})).acessos) }
    catch (e) { if (!silencioso) { show?.(e.message); setAcessos([]) } }
  }, [clienteFixo]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (aberto) carregar() }, [aberto, carregar])

  const emTeste = aberto && (acessos || []).some((a) => ['na_fila', 'testando'].includes(a.status))
  useEffect(() => {
    if (!emTeste) return undefined
    const t = setInterval(() => carregar(true), 15000)
    return () => clearInterval(t)
  }, [emTeste, carregar])

  const agir = async (acao, dados, msg) => {
    setOcupado(true)
    try { await chamar(acao, dados); show?.(msg); await carregar(true); return true }
    catch (e) { show?.(e.message); return false }
    finally { setOcupado(false) }
  }
  const salvar = async (ev) => {
    ev.preventDefault()
    if (await agir('salvar', { cliente_id: form.clienteId, cpf: dig(form.cpf), codigo: dig(form.codigo) }, 'Código salvo (cifrado).')) setForm(null)
  }

  const porId = new Map(clientes.map((c) => [c.id, c]))
  const linhas = (acessos || []).filter((a) => porId.has(a.cliente_id))
    .sort((a, b) => porId.get(a.cliente_id).nome.localeCompare(porId.get(b.cliente_id).nome))
  const semCodigo = clientes.filter((c) => dig(c.cnpj).length === 14 && c.ativo !== false && !linhas.some((a) => a.cliente_id === c.id))
  const podeCadastrar = clienteFixo ? semCodigo.some((c) => c.id === clienteFixo) : semCodigo.length > 0
  const formOk = form?.clienteId && dig(form.cpf).length === 11 && dig(form.codigo).length === 12

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <button type="button" onClick={() => { setAberto(!aberto); setForm(null) }} aria-expanded={aberto}
        style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'var(--text1)', fontWeight: 700, fontSize: 13, textAlign: 'left' }}>
        <KeyRoundIcon size={15} /> <span style={{ flex: 1 }}>{clienteFixo ? 'Código de acesso do Simples' : 'Códigos de acesso do Simples'}</span>
        {aberto ? <ChevronUpIcon size={16} /> : <ChevronDownIcon size={16} />}
      </button>

      {aberto && (
        <div style={{ marginTop: 10 }}>
          <div style={{ ...suave, marginBottom: 10 }}>
            O robô usa para entrar no portal do Simples Nacional e do MEI. Fica cifrado e não aparece de novo na tela. O captcha do login é resolvido por você, pelo link que chega no WhatsApp.
          </div>

          {acessos === null && <div style={suave}>Carregando…</div>}
          {linhas.map((a) => {
            const [rotulo, cor] = STATUS[a.status] || ['Não testado', 'var(--text3)']
            const id = { cliente_id: a.cliente_id }
            return (
              <div key={a.cliente_id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '7px 0', borderTop: '1px solid var(--border)' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text1)' }}>{porId.get(a.cliente_id).nome}</div>
                  <div style={suave}>
                    CPF ***.***.***-{a.cpf_final} · <b style={{ color: cor }}>{rotulo}</b>
                    {a.testado_em && a.status !== 'na_fila' ? ` em ${dataHora(a.testado_em)}` : ''}
                    {a.mensagem && a.status !== 'ok' ? ` · ${a.mensagem}` : ''}
                  </div>
                </div>
                {a.status === 'na_fila'
                  ? <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => agir('cancelar_teste', id, 'Teste cancelado.')}>Cancelar teste</button>
                  : <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => agir('testar', id, 'Pedido enviado. O robô manda o link no WhatsApp.')}>Testar acesso</button>}
                <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => setForm({ clienteId: a.cliente_id, cpf: '', codigo: '', troca: true })}>Trocar</button>
                <button className="btn btn-ghost btn-sm" disabled={ocupado}
                  onClick={() => window.confirm(`Excluir o código de acesso de ${porId.get(a.cliente_id).nome}?`) && agir('excluir', id, 'Código excluído.')}>Excluir</button>
              </div>
            )
          })}
          {acessos !== null && !linhas.length && !form && <div style={suave}>Nenhum código cadastrado.</div>}

          {!form && podeCadastrar && acessos !== null && (
            <button className="btn btn-accent btn-sm" style={{ marginTop: 10 }} onClick={() => setForm({ clienteId: clienteFixo || '', cpf: '', codigo: '' })}>Cadastrar código</button>
          )}
          {form && (
            <form onSubmit={salvar} autoComplete="off" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
              <div style={{ flex: '1 1 240px' }}>
                <label className="form-label">Empresa</label>
                {form.troca || clienteFixo
                  ? <div style={{ fontSize: 12.5, padding: '7px 0' }}>{porId.get(form.clienteId)?.nome}</div>
                  : <EmpresaCombobox empresas={semCodigo} value={form.clienteId} onChange={(id) => setForm((f) => ({ ...f, clienteId: id }))} />}
              </div>
              <div style={{ flex: '1 1 150px' }}>
                <label className="form-label" htmlFor="simples-cpf">CPF do responsável</label>
                <input id="simples-cpf" inputMode="numeric" autoComplete="off" maxLength={14} value={form.cpf} onChange={(e) => setForm((f) => ({ ...f, cpf: e.target.value }))} />
              </div>
              <div style={{ flex: '1 1 150px' }}>
                <label className="form-label" htmlFor="simples-codigo">Código de acesso (12 dígitos)</label>
                <input id="simples-codigo" type="password" inputMode="numeric" autoComplete="new-password" maxLength={15} value={form.codigo} onChange={(e) => setForm((f) => ({ ...f, codigo: e.target.value }))} />
              </div>
              <button className="btn btn-accent btn-sm" disabled={ocupado || !formOk}>Salvar</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(null)}>Cancelar</button>
            </form>
          )}
        </div>
      )}
    </div>
  )
}
