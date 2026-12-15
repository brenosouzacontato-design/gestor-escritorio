import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2Icon, PlusIcon, Trash2Icon, CalculatorIcon, SendIcon, FileDownIcon, AlertTriangleIcon, RefreshCwIcon, PanelTopOpenIcon } from 'lucide-react'
import { useToast } from '../../components/shared'
import EmpresaCombobox from '../../components/EmpresaCombobox'
import { chamarIntegra as chamar } from './integraApi'
import { digitos, centavos, lerDinheiro, mostrarDinheiro, parcelaVazia, atividadeVazia, dozeAnteriores, mesDaFolha, somaSegregada, doModelo, acompanharTotal, temProporcao, dividirPelaProporcao } from './pgdasForm'

// Declaração do Simples (PGDAS-D) pelo Integra Contador, só para as empresas liberadas:
// faturamento → segregação → simulação na Receita → transmissão → PDFs e DAS.
// Servidor: netlify/functions/lib/serpro/pgdasDeclaracao.js.

const rotulo = { fontSize: 11, color: 'var(--text2)', marginBottom: 3, display: 'block' }
const campo = { width: '100%', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text1)', fontSize: 13 }
const grade = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }
const caixa = { border: '1px solid var(--border)', borderRadius: 8, padding: 12, marginTop: 12 }
const td = { padding: '6px 8px', borderTop: '1px solid var(--border)', fontSize: 12, verticalAlign: 'middle' }
const nota = { fontSize: 11, color: 'var(--text3)' }
const brl = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const mesPassado = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` }
const paBr = (pa) => `${String(pa).slice(4)}/${String(pa).slice(0, 4)}`
const cnpjBr = (v) => digitos(v).replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
const STATUS = { simulada: 'Simulada', transmitindo: 'Sem resposta', incerta: 'Sem resposta', transmitida: 'Transmitida' }
const PDFS = { declaracao: 'Declaração', recibo: 'Recibo', maed: 'Multa', darf_maed: 'DARF da multa' }
const TIPOS = { 1: 'Original', 2: 'Retificadora' }

function Dinheiro({ valor, onChange, nome, vazio = '0,00' }) {
  return <input style={{ ...campo, textAlign: 'right' }} inputMode="numeric" placeholder={vazio} aria-label={nome}
    value={mostrarDinheiro(valor)} onChange={(e) => onChange(lerDinheiro(e.target.value))} />
}

const trocar = (lista, i, novo) => lista.map((x, n) => (n === i ? novo : x))
const tirar = (lista, i) => lista.filter((_, n) => n !== i)

function Parcela({ p, at, onChange, onTirar }) {
  const q = p.qualificacoes || {}
  return (
    <div style={{ ...grade, alignItems: 'end', marginTop: 8 }}>
      <label><span style={rotulo}>Valor</span><Dinheiro valor={p.valor} onChange={(valor) => onChange({ ...p, valor })} /></label>
      {(at?.qualificacoes || []).map((x) => (
        <label key={x.campo}><span style={rotulo}>{x.nome}</span>
          <select style={campo} value={q[x.campo] || ''} onChange={(e) => onChange({ ...p, qualificacoes: { ...q, [x.campo]: Number(e.target.value) || undefined } })}>
            <option value="">Tributação normal</option>
            {x.opcoes.map(([id, nome]) => <option key={id} value={id}>{nome}</option>)}
          </select>
        </label>
      ))}
      {(at?.municipio || at?.uf) && <label><span style={rotulo}>{at.municipio ? 'UF do ISS' : 'Outra UF (se houver)'}</span><input style={campo} maxLength={2} value={p.uf} onChange={(e) => onChange({ ...p, uf: e.target.value.toUpperCase() })} /></label>}
      {at?.municipio && <label><span style={rotulo}>Município (código TOM)</span><input style={campo} maxLength={4} inputMode="numeric" value={p.municipio} onChange={(e) => onChange({ ...p, municipio: digitos(e.target.value) })} /></label>}
      {onTirar && <div><button className="btn btn-sm" onClick={onTirar} aria-label="Retirar parte"><Trash2Icon size={12} /></button></div>}
    </div>
  )
}

function Atividade({ a, catalogo, usadas, onChange, onTirar }) {
  const at = catalogo.find((x) => x.id === Number(a.id))
  const grupos = [...new Set(catalogo.map((x) => x.grupo))]
  return (
    <div style={{ borderTop: '1px solid var(--border)', padding: '10px 0' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
        <label style={{ flex: 1, minWidth: 0 }}><span style={rotulo}>Atividade{at && <> · <b>{at.grupo}</b></>}</span>
          <select style={campo} value={a.id} onChange={(e) => onChange({ id: Number(e.target.value) || '', parcelas: a.parcelas.map((p) => ({ ...p, uf: '', municipio: '', qualificacoes: {} })) })}>
            <option value="">Escolha…</option>
            {grupos.map((g) => (
              <optgroup key={g} label={g}>
                {catalogo.filter((x) => x.grupo === g).map((x) => <option key={x.id} value={x.id} disabled={x.id !== Number(a.id) && usadas.includes(x.id)}>{x.nome}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <button className="btn btn-sm" onClick={onTirar} aria-label="Retirar atividade"><Trash2Icon size={12} /></button>
      </div>
      {a.parcelas.map((p, i) => (
        <Parcela key={i} p={p} at={at} onChange={(n) => onChange({ ...a, parcelas: trocar(a.parcelas, i, n) })}
          onTirar={a.parcelas.length > 1 ? () => onChange({ ...a, parcelas: tirar(a.parcelas, i) }) : null} />
      ))}
      {(at?.qualificacoes || at?.municipio || at?.uf) && (
        <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => onChange({ ...a, parcelas: [...a.parcelas, parcelaVazia()] })}><PlusIcon size={12} /> Dividir (outra tributação ou município)</button>
      )}
    </div>
  )
}

function Formulario({ empresa, catalogo, onSimulada }) {
  const { show } = useToast()
  const [periodo, setPeriodo] = useState(mesPassado())
  const [fat, setFat] = useState(null)
  const [comp, setComp] = useState({ interno: null, externo: null })
  const [ests, setEsts] = useState(() => doModelo(empresa.modelo, empresa.cnpj))
  const [folhas, setFolhas] = useState({})
  const [receitas, setReceitas] = useState({})
  const [filial, setFilial] = useState('')
  const [indo, setIndo] = useState(false)
  const [erro, setErro] = useState('')

  const regimeCaixa = empresa.regime === 'caixa'
  const meses = dozeAnteriores(periodo)
  const paFolha = mesDaFolha(periodo)
  const soma = somaSegregada(ests)
  const falta = centavos(fat) - centavos(soma)
  const mudarEst = (i, atividades) => setEsts((l) => trocar(l, i, { ...l[i], atividades }))

  const incluirFilial = () => {
    const c = digitos(filial)
    if (c.length !== 14 || c.slice(0, 8) !== digitos(empresa.cnpj).slice(0, 8)) { show('Digite o CNPJ completo de uma filial desta empresa'); return }
    if (ests.some((e) => e.cnpj === c)) { show('Essa filial já está na lista'); return }
    setEsts((l) => [...l, { cnpj: c, atividades: [] }]); setFilial('')
  }

  const simular = async () => {
    setErro('')
    if (fat === null) { setErro('Informe o faturamento do mês. Sem movimento: digite 0,00.'); return }
    setIndo(true)
    try {
      const form = {
        periodo, faturamento: fat,
        competencia_interno: regimeCaixa ? comp.interno : undefined, competencia_externo: regimeCaixa ? comp.externo : undefined,
        estabelecimentos: fat === 0 ? ests.map((e) => ({ ...e, atividades: [] })) : ests,
        folhas: [...meses, ...(paFolha ? [paFolha] : [])].map((pa) => ({ pa, valor: folhas[pa] ?? null })),
        receitas_anteriores: meses.map((pa) => ({ pa, interno: receitas[pa]?.interno ?? null, externo: receitas[pa]?.externo ?? null })),
      }
      onSimulada(await chamar('pgdas_simular', { cliente_id: empresa.cliente_id, form }))
    } catch (e) { setErro(e.message) } finally { setIndo(false) }
  }

  return (
    <div style={caixa}>
      <div style={grade}>
        <label><span style={rotulo}>Período de apuração (MM/AAAA)</span><input style={campo} value={periodo} onChange={(e) => setPeriodo(e.target.value)} /></label>
        <label><span style={rotulo}>{regimeCaixa ? 'Receita recebida no mês (caixa)' : 'Faturamento do mês'}</span>
          <Dinheiro valor={fat} onChange={(v) => { setFat(v); setEsts((l) => acompanharTotal(l, v)) }} /></label>
        {paFolha && <label><span style={rotulo}>Folha de salários de {paBr(paFolha)}</span>
          <Dinheiro vazio="em branco" valor={folhas[paFolha] ?? null} onChange={(v) => setFolhas((f) => ({ ...f, [paFolha]: v }))} />
          <span style={nota}>A Receita exige desde 11/2026. Sem folha: digite 0,00.</span></label>}
        {regimeCaixa && <>
          <label><span style={rotulo}>Receita por competência, mercado interno</span><Dinheiro valor={comp.interno} onChange={(interno) => setComp((c) => ({ ...c, interno }))} /></label>
          <label><span style={rotulo}>Receita por competência, exterior</span><Dinheiro valor={comp.externo} onChange={(externo) => setComp((c) => ({ ...c, externo }))} /></label>
        </>}
      </div>

      {fat === 0 ? <div style={{ ...nota, marginTop: 12 }}>Sem movimento: a declaração vai sem atividades.</div> : <>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
          <b style={{ fontSize: 13 }}>Segregação da receita</b>
          {temProporcao(ests) && fat > 0 && <button className="btn btn-sm" onClick={() => setEsts(dividirPelaProporcao(ests, fat))}>Usar a proporção do último mês</button>}
        </div>
        {ests.map((e, i) => (
          <div key={e.cnpj} style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginBottom: 6 }}>
              <span>{e.cnpj === digitos(empresa.cnpj) ? 'Matriz' : 'Filial'} {cnpjBr(e.cnpj)}</span>
              {e.cnpj !== digitos(empresa.cnpj) && <button className="btn btn-sm" onClick={() => setEsts(tirar(ests, i))}>Retirar filial</button>}
            </div>
            {e.atividades.map((a, n) => (
              <Atividade key={n} a={a} catalogo={catalogo} usadas={e.atividades.map((x) => Number(x.id))}
                onChange={(novo) => mudarEst(i, trocar(e.atividades, n, novo))} onTirar={() => mudarEst(i, tirar(e.atividades, n))} />
            ))}
            <button className="btn btn-sm" onClick={() => mudarEst(i, [...e.atividades, atividadeVazia()])}><PlusIcon size={12} /> Atividade</button>
          </div>
        ))}
      </>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12, maxWidth: 420 }}>
        <input style={campo} placeholder="CNPJ da filial (todas devem constar)" value={filial} onChange={(e) => setFilial(e.target.value)} />
        <button className="btn btn-sm" onClick={incluirFilial}><PlusIcon size={12} /> Filial</button>
      </div>

      <details style={{ marginTop: 14 }}>
        <summary style={{ fontSize: 13, cursor: 'pointer' }}>Folha de salários dos 12 meses anteriores</summary>
        <div style={{ ...nota, margin: '6px 0' }}>Para atividades com fator r. Preencha só os meses que a Receita pedir: em branco, vale a folha que ela já tem. O que for digitado, inclusive 0,00, substitui.</div>
        <div style={grade}>{meses.map((pa) => <label key={pa}><span style={rotulo}>{paBr(pa)}</span><Dinheiro vazio="em branco" valor={folhas[pa] ?? null} onChange={(v) => setFolhas((f) => ({ ...f, [pa]: v }))} /></label>)}</div>
      </details>
      <details style={{ marginTop: 10 }}>
        <summary style={{ fontSize: 13, cursor: 'pointer' }}>Receita bruta dos meses anteriores</summary>
        <div style={{ ...nota, margin: '6px 0' }}>Só para meses que a Receita ainda não tem (antes da opção ou sem declaração). Os outros ela ignora.</div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Mês', 'Mercado interno', 'Exterior'].map((t) => <th key={t} style={{ ...td, textAlign: 'left' }}>{t}</th>)}</tr></thead>
          <tbody>{meses.map((pa) => (
            <tr key={pa}><td style={td}>{paBr(pa)}</td>
              {['interno', 'externo'].map((k) => <td key={k} style={td}><Dinheiro vazio="em branco" nome={`Receita ${k === 'interno' ? 'interna' : 'do exterior'} ${paBr(pa)}`} valor={receitas[pa]?.[k] ?? null} onChange={(v) => setReceitas((r) => ({ ...r, [pa]: { ...r[pa], [k]: v } }))} /></td>)}
            </tr>))}</tbody>
        </table>
      </details>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 16 }}>
        <span style={{ fontSize: 13, color: fat && falta ? 'var(--warn)' : 'var(--text2)' }}>
          Segregado {brl(fat === 0 ? 0 : soma)} de {brl(fat ?? 0)}{fat && falta ? ` · ${falta > 0 ? 'falta' : 'passou'} ${brl(Math.abs(falta) / 100)}` : ''}
        </span>
        <button className="btn btn-accent" onClick={simular} disabled={indo || (fat > 0 && falta !== 0)}><CalculatorIcon size={14} /> {indo ? 'Calculando na Receita…' : 'Calcular sem transmitir'}</button>
      </div>
      {erro && <div className="notice notice-warn" role="alert" style={{ marginTop: 10 }}><AlertTriangleIcon size={14} /> <span>{erro}</span></div>}
    </div>
  )
}

function Segregacao({ d, catalogo }) {
  const ests = d.formulario?.estabelecimentos || []
  return ests.flatMap((e) => e.atividades.flatMap((a) => {
    const at = catalogo.find((x) => x.id === Number(a.id))
    return a.parcelas.map((p, i) => {
      const quals = (at?.qualificacoes || []).map((q) => [q.nome, q.opcoes.find(([id]) => id === (p.qualificacoes || {})[q.campo])?.[1]]).filter(([, o]) => o).map(([n, o]) => `${n}: ${o}`)
      const detalhe = [...quals, p.municipio && `município ${p.municipio}/${p.uf}`, !p.municipio && p.uf].filter(Boolean).join(' · ')
      return (
        <div key={`${e.cnpj}-${a.id}-${i}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12, padding: '4px 0', borderTop: '1px solid var(--border)' }}>
          <span>{ests.length > 1 ? `${cnpjBr(e.cnpj)} · ` : ''}{at?.grupo}: {at?.nome}{detalhe && <span style={{ ...nota, display: 'block' }}>{detalhe}</span>}</span><b>{brl(p.valor)}</b>
        </div>
      )
    })
  }))
}

// Conferência antes de transmitir: tudo aqui vem da simulação guardada no servidor
function Conferencia({ resultado, empresa, catalogo, tributos, onTransmitir, onFechar, indo }) {
  const { declaracao: d, avisos = [] } = resultado
  const [certo, setCerto] = useState(false)
  const [baixar, setBaixar] = useState(true)
  return (
    <div style={{ ...caixa, background: 'var(--surface2)' }}>
      <b style={{ fontSize: 14 }}>Confira antes de transmitir</b>
      <div style={{ ...grade, fontSize: 12, margin: '10px 0' }}>
        <div>Empresa<br /><b>{empresa.nome}</b><br />{cnpjBr(empresa.cnpj)}</div>
        <div>Período<br /><b>{paBr(d.pa)}</b></div>
        <div>Declaração<br /><b>{TIPOS[d.tipo]}</b>{d.tipo === 2 && <><br />substitui a {d.numero_anterior}</>}</div>
        <div>Receita<br /><b>{brl(d.faturamento)}</b></div>
        <div>Simples a pagar<br /><b style={{ fontSize: 16 }}>{brl(d.total)}</b></div>
      </div>
      <Segregacao d={d} catalogo={catalogo} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12, marginTop: 8 }}>
        {(d.valores || []).map((v, i) => <span key={i}>{tributos[v.codigoTributo] || v.codigoTributo} <b>{brl(v.valor)}</b></span>)}
      </div>
      {avisos.map((a) => <div key={a} className="notice notice-warn" style={{ marginTop: 10 }}><AlertTriangleIcon size={14} /> <span>{a}</span></div>)}
      <label style={{ display: 'block', fontSize: 12, margin: '12px 0' }}>
        <input type="checkbox" checked={certo} onChange={(e) => setCerto(e.target.checked)} /> Conferi a receita e a segregação. Depois de transmitida, só dá para corrigir com retificadora.
      </label>
      <label style={{ display: 'block', fontSize: 12, margin: '12px 0' }}>
        <input type="checkbox" checked={baixar} onChange={(e) => setBaixar(e.target.checked)} /> Ao terminar, anexar a declaração, o recibo e o DAS na atividade PGDAS de {paBr(d.pa)} e dar baixa.
      </label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-accent" disabled={!certo || indo} onClick={() => onTransmitir(d, baixar)}><SendIcon size={14} /> {indo ? 'Transmitindo…' : 'Transmitir à Receita'}</button>
        <button className="btn" disabled={indo} onClick={onFechar}>Voltar e corrigir</button>
      </div>
    </div>
  )
}

export default function PgdasDeclaracao({ clientes, onGuia }) {
  const { show } = useToast()
  const [base, setBase] = useState(null)
  const [erro, setErro] = useState('')
  const [clienteId, setClienteId] = useState('')
  const [nova, setNova] = useState({ cliente_id: '', regime: 'competencia' })
  const [lista, setLista] = useState([])
  const [resultado, setResultado] = useState(null)
  const [indo, setIndo] = useState('')
  const [periodoBusca, setPeriodoBusca] = useState(mesPassado())

  useEffect(() => { chamar('pgdas_empresas').then(setBase).catch((e) => setErro(e.message)) }, [])
  const recarregar = (id = clienteId) => chamar('pgdas_listar', { cliente_id: id }).then((r) => setLista(r.declaracoes)).catch((e) => setErro(e.message))
  const escolher = (id) => { setClienteId(id); setLista([]); setResultado(null); setErro(''); if (id) recarregar(id) }

  const empresa = base?.empresas.find((e) => e.cliente_id === clienteId)
  const naoLiberadas = useMemo(() => clientes.filter((c) => !base?.empresas.some((e) => e.cliente_id === c.id)), [clientes, base])

  // Uma ação por vez; o erro fica na tela (as mensagens da Receita são longas para um aviso rápido)
  const fazer = async (chave, f) => {
    setIndo(chave); setErro('')
    try { await f() } catch (e) { setErro(e.message) } finally { setIndo('') }
  }

  const liberar = () => fazer('liberar', async () => {
    if (!nova.cliente_id) throw new Error('Escolha a empresa para liberar')
    setBase(await chamar('pgdas_liberar', nova)); escolher(nova.cliente_id); setNova({ cliente_id: '', regime: 'competencia' })
  })
  const retirar = () => fazer('retirar', async () => { setBase(await chamar('pgdas_retirar', { cliente_id: clienteId })); escolher('') })

  const gerarDas = async (d) => { const r = await chamar('pgdas_das', { id: d.id }); onGuia(); return r }
  // → texto com o que ficou pendente ('' = baixa dada)
  const darBaixa = async (d) => {
    const r = await chamar('pgdas_baixar', { id: d.id })
    if (r.baixada) show(`Atividade PGDAS de ${paBr(d.pa)} baixada, com os documentos anexados`)
    return r.avisos.join(' ')
  }
  const transmitir = (d, baixar) => fazer('transmitir', async () => {
    try {
      const r = await chamar('pgdas_transmitir', { id: d.id })
      if (r.erro) { setErro(r.erro); if (!r.recusada) setResultado(null); return }
      setResultado(null)
      show(r.declaracao?.painel === 'carregando' ? 'Declaração transmitida e levada ao painel do cliente' : 'Declaração transmitida')
      const pendencias = []
      if (['parcial', 'falhou'].includes(r.declaracao?.painel)) pendencias.push('O painel do cliente não foi atualizado por completo: use "Levar ao painel" na lista.')
      // abaixo de R$ 10,00 a Receita não emite o DAS
      if (d.total >= 10) await gerarDas(d).catch((e) => pendencias.push(`O DAS não saiu: ${e.message} Use "Gerar DAS" na lista.`))
      if (baixar) pendencias.push(await darBaixa(d).catch((e) => `A baixa na atividade não foi feita: ${e.message}`))
      const texto = pendencias.filter(Boolean).join(' ')
      if (texto) setErro(`Declaração transmitida. ${texto}`)
    } catch (e) {
      // a resposta se perdeu no caminho: a lista mostra o estado real
      setResultado(null)
      throw new Error(`${e.message}. Veja a situação na lista abaixo antes de tentar de novo.`)
    } finally { await recarregar() }
  })
  const abrir = (acao, dados) => fazer('abrir', async () => { const r = await chamar(acao, dados); window.open(r.url, '_blank', 'noopener') })
  const naLinha = (d, acao, ok) => fazer(d.id, async () => { const r = await chamar(acao, { id: d.id }); if (ok) show(ok(r)); await recarregar() })

  if (!base) return <div style={{ fontSize: 13, color: erro ? 'var(--warn)' : 'var(--text3)' }}>{erro || 'Carregando…'}</div>
  return (
    <div>
      <div style={{ ...grade, alignItems: 'end' }}>
        <label><span style={rotulo}>Empresa liberada</span>
          <select style={campo} value={clienteId} onChange={(e) => escolher(e.target.value)} disabled={!!indo}>
            <option value="">{base.empresas.length ? 'Escolha…' : 'Nenhuma empresa liberada ainda'}</option>
            {base.empresas.map((e) => <option key={e.cliente_id} value={e.cliente_id}>{e.nome}</option>)}
          </select>
        </label>
        {empresa && <div style={{ fontSize: 12 }}>{cnpjBr(empresa.cnpj)} · regime de {empresa.regime === 'caixa' ? 'caixa' : 'competência'}<br />
          <button className="btn btn-sm" style={{ marginTop: 4 }} onClick={retirar} disabled={!!indo}>Tirar da lista</button></div>}
      </div>
      <details style={{ marginTop: 10 }} open={!base.empresas.length}>
        <summary style={{ fontSize: 12, cursor: 'pointer' }}>Liberar outra empresa</summary>
        <div style={{ ...grade, alignItems: 'end', marginTop: 8 }}>
          <div><span style={rotulo}>Empresa</span><EmpresaCombobox empresas={naoLiberadas} value={nova.cliente_id} onChange={(cliente_id) => setNova((n) => ({ ...n, cliente_id }))} /></div>
          <label><span style={rotulo}>Regime da receita no PGDAS-D</span>
            <select style={campo} value={nova.regime} onChange={(e) => setNova((n) => ({ ...n, regime: e.target.value }))}><option value="competencia">Competência</option><option value="caixa">Caixa</option></select></label>
          <div><button className="btn" onClick={liberar} disabled={!!indo}><PlusIcon size={14} /> Liberar</button></div>
        </div>
      </details>

      {empresa && <>
        <div style={{ display: resultado ? 'none' : 'block' }}>
          <Formulario key={empresa.cliente_id} empresa={empresa} catalogo={base.atividades} onSimulada={(r) => { setResultado(r); setErro(''); recarregar() }} />
        </div>
        {resultado && <Conferencia key={resultado.declaracao.id} resultado={resultado} empresa={empresa} catalogo={base.atividades} tributos={base.tributos}
          indo={indo === 'transmitir'} onTransmitir={transmitir} onFechar={() => setResultado(null)} />}
      </>}
      {erro && <div className="notice notice-warn" role="alert" style={{ marginTop: 12 }}><AlertTriangleIcon size={14} /> <span>{erro}</span></div>}

      {empresa && <div style={caixa}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end', flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
          <b style={{ fontSize: 13 }}>Declarações</b>
          <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
            <input style={{ ...campo, width: 100 }} aria-label="Período para buscar" value={periodoBusca} onChange={(e) => setPeriodoBusca(e.target.value)} />
            <button className="btn" disabled={!!indo} onClick={() => fazer('buscar', async () => { await chamar('pgdas_buscar', { cliente_id: clienteId, periodo: periodoBusca }); await recarregar(); show('Declaração trazida da Receita') })}>
              <RefreshCwIcon size={14} /> {indo === 'buscar' ? 'Buscando…' : 'Buscar na Receita'}</button>
          </div>
        </div>
        {!lista.length ? <div style={nota}>Nenhuma declaração ainda.</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Período', 'Situação', 'Receita', 'Simples', ''].map((t) => <th key={t} style={{ ...td, textAlign: 'left', color: 'var(--text2)' }}>{t}</th>)}</tr></thead>
              <tbody>{lista.map((d) => {
                const semResposta = d.status === 'transmitindo' || d.status === 'incerta'
                const enviados = Object.keys(d.documentos || {}).length
                const baixada = d.anexada && d.atividade?.status === 'concluido'
                const prontos = Object.keys(d.arquivos || {}).length + (d.guia_id ? 1 : 0)
                return (
                  <tr key={d.id}>
                    <td style={td}>{paBr(d.pa)}</td>
                    <td style={td}><b style={{ color: semResposta ? 'var(--warn)' : d.status === 'transmitida' ? 'var(--accent)' : undefined }}>{STATUS[d.status]}</b>{d.ambiente === 'trial' ? ' (demo)' : ''}
                      {d.numero_declaracao && <div style={nota}>{d.origem === 'receita' ? 'Buscada na Receita' : TIPOS[d.tipo]} nº {d.numero_declaracao}</div>}
                      {d.erro && <div style={{ ...nota, maxWidth: 340 }}>{d.erro}</div>}</td>
                    <td style={td}>{brl(d.faturamento)}</td>
                    <td style={td}>{brl(d.total)}</td>
                    <td style={td}><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {d.status === 'simulada' && <button className="btn btn-sm" disabled={!!indo} onClick={() => setResultado({ declaracao: d })}>Conferir e transmitir</button>}
                      {semResposta && <button className="btn btn-sm" disabled={!!indo} onClick={() => naLinha(d, 'pgdas_conferir', (r) => (r.entregue ? 'A declaração foi entregue' : 'Não foi entregue: pode transmitir de novo'))}><RefreshCwIcon size={12} /> Conferir na Receita</button>}
                      {d.status === 'transmitida' && <>
                        {Object.keys(PDFS).filter((t) => d.arquivos?.[t]).map((t) => <button key={t} className="btn btn-sm" disabled={!!indo} onClick={() => abrir('pgdas_arquivo', { id: d.id, tipo: t })}><FileDownIcon size={12} /> {PDFS[t]}</button>)}
                        {(!d.arquivos?.declaracao || !d.arquivos?.recibo) && <button className="btn btn-sm" disabled={!!indo} onClick={() => naLinha(d, 'pgdas_pdfs')}><RefreshCwIcon size={12} /> Buscar PDFs</button>}
                        {d.guia_id ? <button className="btn btn-sm" disabled={!!indo} onClick={() => abrir('arquivo', { id: d.guia_id })}><FileDownIcon size={12} /> DAS</button>
                          : d.total !== 0 && <button className="btn btn-sm" disabled={!!indo} onClick={() => fazer(d.id, async () => { await gerarDas(d); await recarregar() })}>Gerar DAS</button>}
                        {d.ambiente === 'producao' && (baixada
                          ? <span style={{ fontSize: 11, color: 'var(--accent)', alignSelf: 'center' }}><CheckCircle2Icon size={12} /> Atividade baixada</span>
                          : <button className="btn btn-sm" disabled={!!indo} onClick={() => fazer(d.id, async () => { const falta = await darBaixa(d); await recarregar(); if (falta) throw new Error(falta) })}><CheckCircle2Icon size={12} /> Anexar e dar baixa</button>)}
                        {d.ambiente === 'producao' && d.arquivos?.declaracao && (d.no_painel === 'completo'
                          ? <span style={{ fontSize: 11, color: 'var(--accent)', alignSelf: 'center' }}><CheckCircle2Icon size={12} /> No painel do cliente</span>
                          : <button className="btn btn-sm" disabled={!!indo} title={d.no_painel ? 'Faturamento e DAS já estão no painel; falta o RBT12 e a alíquota (a leitura leva cerca de 1 minuto)' : 'Grava faturamento, RBT12, alíquota, DAS e o PDF no painel do cliente'}
                              onClick={() => naLinha(d, 'pgdas_painel', () => 'Levada ao painel do cliente. RBT12 e alíquota entram em cerca de 1 minuto')}><PanelTopOpenIcon size={12} /> {d.no_painel ? 'Completar painel' : 'Levar ao painel'}</button>)}
                        {prontos > 0 && !baixada && <button className="btn btn-sm" disabled={!!indo || enviados >= prontos} onClick={() => naLinha(d, 'pgdas_enviar_documentos', () => 'Enviado para Documentos')}><SendIcon size={12} /> {enviados >= prontos ? 'Em Documentos' : 'Enviar para Documentos'}</button>}
                      </>}
                    </div></td>
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
        )}
      </div>}
    </div>
  )
}
