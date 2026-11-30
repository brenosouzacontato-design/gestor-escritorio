// CodigosAcessoSimples.jsx
// Código de acesso do Simples Nacional por empresa ou avulso (devedor sem cadastro: nome e CNPJ próprios) (CPF do responsável + código), para o robô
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
const fmtCnpj = (v) => dig(v).replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '')
const STATUS = {
  na_fila:  ['Na fila do robô', 'var(--info)'],
  testando: ['Robô testando', 'var(--info)'],
  ok:       ['Acesso confirmado', 'var(--ok)'],
  recusado: ['Portal recusou', 'var(--danger)'],
  erro:     ['Teste não concluído', 'var(--warn)'],
}
const suave = { fontSize: 11.5, color: 'var(--text3)' }

export default function CodigosAcessoSimples({ clientes, clienteFixo = null, parcelamentos = [] }) {
  const { show } = useToast()
  const [aberto, setAberto] = useState(false)
  const [acessos, setAcessos] = useState(null)
  const [form, setForm] = useState(null) // { tipo, clienteId, nome, cnpj, mei, cpf, codigo, troca: id }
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
    const quem = form.troca ? { id: form.troca }
      : form.tipo === 'avulso' ? { nome: form.nome.trim(), cnpj: dig(form.cnpj), mei: form.mei }
        : { cliente_id: form.clienteId }
    if (await agir('salvar', { ...quem, cpf: dig(form.cpf), codigo: dig(form.codigo) }, 'Código salvo (cifrado).')) setForm(null)
  }

  const porId = new Map(clientes.map((c) => [c.id, c]))
  const nomeDe = (a) => (a.cliente_id ? porId.get(a.cliente_id)?.nome : a.nome) || '—'
  const linhas = (acessos || []).filter((a) => !a.cliente_id || porId.has(a.cliente_id))
    .sort((a, b) => nomeDe(a).localeCompare(nomeDe(b)))
  // devedores avulsos dos parcelamentos (com CNPJ) que ainda não têm código: sugestões do formulário
  const sugestoes = [...new Map(parcelamentos
    .filter((x) => !x.cliente_id && dig(x.documento_devedor).length === 14 && !linhas.some((a) => a.cnpj === dig(x.documento_devedor)))
    .map((x) => [dig(x.documento_devedor), x])).values()]
  const semCodigo = clientes.filter((c) => dig(c.cnpj).length === 14 && c.ativo !== false && !linhas.some((a) => a.cliente_id === c.id))
  const podeCadastrar = clienteFixo ? semCodigo.some((c) => c.id === clienteFixo) : true
  const quemOk = form && (form.troca || (form.tipo === 'avulso' ? form.nome.trim() && dig(form.cnpj).length === 14 : form.clienteId))
  const formOk = quemOk && dig(form.cpf).length === 11 && dig(form.codigo).length === 12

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
            const id = { id: a.id }
            return (
              <div key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '7px 0', borderTop: '1px solid var(--border)' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text1)' }}>{nomeDe(a)}{!a.cliente_id && <span style={{ ...suave, fontWeight: 400 }}> · avulso</span>}</div>
                  <div style={suave}>
                    {a.cnpj ? `CNPJ ${fmtCnpj(a.cnpj)} · ` : ''}
                    CPF ***.***.***-{a.cpf_final} · <b style={{ color: cor }}>{rotulo}</b>
                    {a.testado_em && a.status !== 'na_fila' ? ` em ${dataHora(a.testado_em)}` : ''}
                    {a.mensagem && a.status !== 'ok' ? ` · ${a.mensagem}` : ''}
                  </div>
                </div>
                {a.status === 'na_fila'
                  ? <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => agir('cancelar_teste', id, 'Teste cancelado.')}>Cancelar teste</button>
                  : <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => agir('testar', id, 'Pedido enviado. O robô manda o link no WhatsApp.')}>Testar acesso</button>}
                <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => setForm({ cpf: '', codigo: '', troca: a.id, nomeTroca: nomeDe(a) })}>Trocar</button>
                <button className="btn btn-ghost btn-sm" disabled={ocupado}
                  onClick={() => window.confirm(`Excluir o código de acesso de ${nomeDe(a)}?`) && agir('excluir', id, 'Código excluído.')}>Excluir</button>
              </div>
            )
          })}
          {acessos !== null && !linhas.length && !form && <div style={suave}>Nenhum código cadastrado.</div>}

          {!form && podeCadastrar && acessos !== null && (
            <button className="btn btn-accent btn-sm" style={{ marginTop: 10 }} onClick={() => setForm({ tipo: 'empresa', clienteId: clienteFixo || '', nome: '', cnpj: '', mei: true, cpf: '', codigo: '' })}>Cadastrar código</button>
          )}
          {form && (
            <form onSubmit={salvar} autoComplete="off" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
              {!form.troca && !clienteFixo && (
                <div style={{ flex: '1 0 100%', display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12.5, color: 'var(--text2)' }}>
                  {[['empresa', 'Empresa cadastrada'], ['avulso', 'Avulso (sem cadastro)']].map(([v, l]) => (
                    <label key={v} style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                      <input type="radio" name="simples-tipo" style={{ width: 'auto', margin: 0 }} checked={form.tipo === v} onChange={() => setForm((f) => ({ ...f, tipo: v }))} /> {l}
                    </label>
                  ))}
                </div>
              )}
              {!form.troca && form.tipo === 'avulso' && (
                <>
                  {sugestoes.length > 0 && (
                    <div style={{ flex: '1 0 100%', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <span style={suave}>Dos parcelamentos avulsos:</span>
                      {sugestoes.map((x) => (
                        <button key={x.id} type="button" className="btn btn-ghost btn-sm"
                          onClick={() => setForm((f) => ({ ...f, nome: x.nome_devedor || '', cnpj: fmtCnpj(x.documento_devedor), mei: x.origem === 'PARCMEI' || f.mei }))}>
                          {x.nome_devedor || fmtCnpj(x.documento_devedor)}
                        </button>
                      ))}
                    </div>
                  )}
                  <div style={{ flex: '2 1 200px' }}>
                    <label className="form-label" htmlFor="simples-nome">Nome</label>
                    <input id="simples-nome" autoComplete="off" maxLength={120} value={form.nome} onChange={(e) => setForm((f) => ({ ...f, nome: e.target.value }))} />
                  </div>
                  <div style={{ flex: '1 1 160px' }}>
                    <label className="form-label" htmlFor="simples-cnpj">CNPJ</label>
                    <input id="simples-cnpj" inputMode="numeric" autoComplete="off" maxLength={18} value={form.cnpj} onChange={(e) => setForm((f) => ({ ...f, cnpj: e.target.value }))} />
                  </div>
                  <div style={{ flex: '1 1 140px' }}>
                    <label className="form-label" htmlFor="simples-mei">Regime</label>
                    <select id="simples-mei" value={form.mei ? 'mei' : 'sn'} onChange={(e) => setForm((f) => ({ ...f, mei: e.target.value === 'mei' }))}>
                      <option value="mei">MEI</option><option value="sn">Simples Nacional</option>
                    </select>
                  </div>
                </>
              )}
              {(form.troca || form.tipo !== 'avulso') && <div style={{ flex: '1 1 240px' }}>
                <label className="form-label">Empresa</label>
                {form.troca || clienteFixo
                  ? <div style={{ fontSize: 12.5, padding: '7px 0' }}>{form.nomeTroca || porId.get(form.clienteId)?.nome}</div>
                  : <EmpresaCombobox empresas={semCodigo} value={form.clienteId} onChange={(id) => setForm((f) => ({ ...f, clienteId: id }))} />}
              </div>}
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
