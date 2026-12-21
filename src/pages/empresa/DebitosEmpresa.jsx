// DebitosEmpresa.jsx
// Aba "Débitos" da empresa: busca todos os débitos na Receita pelo Integra Contador
// (Relatório de Situação Fiscal — SITFIS — lido pela IA), deixa recalcular cada débito com a
// data de pagamento e o valor escolhidos (DARF pelo Sicalc, DAS pelo PGDAS-D) e manda ao
// cliente, pelo WhatsApp, só o que for marcado: uma mensagem organizada + os PDFs das guias.
// Servidor: netlify/functions/lib/serpro/debitos.js. Regras: src/lib/debitosEmpresa.js.
import { useEffect, useMemo, useState } from 'react'
import { RefreshCwIcon, CalculatorIcon, BadgeCheckIcon, FileDownIcon, SendIcon, SearchIcon, AlertCircleIcon, LandmarkIcon } from 'lucide-react'
import { chamarIntegra } from '../integra/integraApi'
import { useToast } from '../../components/shared'
import { GRUPOS, itensDaSituacao, valorBase, guiaDoItem, mensagemDebitos, codigoReceita, brl, dataBR } from '../../lib/debitosEmpresa'

const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
const dormir = (ms) => new Promise((r) => setTimeout(r, ms))
const campo = { boxSizing: 'border-box', padding: '5px 7px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text1)', fontSize: 12 }
const th = { padding: '4px 6px', fontSize: 11, color: 'var(--text3)', textAlign: 'left', fontWeight: 600, whiteSpace: 'nowrap' }
const td = { padding: '6px', borderTop: '1px solid var(--border)', fontSize: 12, verticalAlign: 'middle' }
const ROTULO_TIPO = { darf: 'DARF (Sicalc)', das: 'DAS (PGDAS-D)' }

export default function DebitosEmpresa({ cliente }) {
  const { show } = useToast()
  const [dados, setDados] = useState(null) // { situacao, url, guias }
  const [erro, setErro] = useState('')
  const [busca, setBusca] = useState('') // texto do andamento da busca no SERPRO
  const [linhas, setLinhas] = useState({}) // id → { tipo, valor, data, tipo_pa, codigo, gerando, guia, erro }
  const [marcados, setMarcados] = useState(() => new Set())
  const [dataTodos, setDataTodos] = useState(hoje())
  const [lote, setLote] = useState(false)
  const [numero, setNumero] = useState(cliente.whatsapp_entrega || cliente.telefone || '')
  const [observacao, setObservacao] = useState('')
  const [comRelatorio, setComRelatorio] = useState(false)
  const [comCnd, setComCnd] = useState(false)
  const [textoEditado, setTextoEditado] = useState(null) // null = segue o gerado
  const [enviando, setEnviando] = useState(false)
  const [resultadoEnvio, setResultadoEnvio] = useState(null)

  const carregar = () => {
    setErro('')
    return chamarIntegra('debitos_ultimo', { cliente_id: cliente.id })
      .then((d) => {
        setDados(d)
        const itens = itensDaSituacao(d.situacao)
        setMarcados(new Set(itens.filter((i) => i.grupo !== 'parcelamento').map((i) => i.id)))
        setComCnd(!!d.cnd && !d.cnd.vencida && d.cnd.situacao !== 'pendente')
        setLinhas({})
        setTextoEditado(null)
      })
      .catch((e) => { setErro(e.message); setDados({ situacao: null, url: null, guias: [] }) })
  }
  useEffect(() => { carregar() }, [cliente.id])

  const itens = useMemo(() => itensDaSituacao(dados?.situacao), [dados])
  const linha = (item) => {
    const l = linhas[item.id] || {}
    const tipo = l.tipo !== undefined ? l.tipo : (item.tipo === 'darf' || item.tipo === 'das' ? item.tipo : '')
    const guia = l.guia || (tipo ? guiaDoItem(item, dados?.guias, hoje(), tipo) : null)
    return {
      tipo, guia, gerando: !!l.gerando, erro: l.erro || '',
      valor: l.valor !== undefined ? l.valor : (valorBase(item) != null ? String(valorBase(item).toFixed(2)).replace('.', ',') : ''),
      data: l.data || dataTodos, tipo_pa: l.tipo_pa || 'ME', codigo: l.codigo !== undefined ? l.codigo : codigoReceita(item.tributo),
    }
  }
  const mudar = (id, campos) => setLinhas((s) => ({ ...s, [id]: { ...s[id], ...campos } }))

  // ---------------------------------------------------------------- buscar na Receita
  const buscar = async () => {
    if (!window.confirm('Buscar o Relatório de Situação Fiscal na Receita pelo Integra Contador?\n\nSão pelo menos 2 requisições cobradas pelo SERPRO, e a empresa precisa ter procuração no e-CAC para o escritório.')) return
    setErro('')
    try {
      setBusca('Pedindo o relatório à Receita…')
      let protocolo = null
      for (let i = 0; i < 5 && !protocolo; i++) {
        const r = await chamarIntegra('debitos_solicitar', { cliente_id: cliente.id })
        protocolo = r.protocolo
        if (r.espera_ms) { setBusca(`A Receita pediu para aguardar ${Math.round(r.espera_ms / 1000)}s…`); await dormir(r.espera_ms) }
      }
      if (!protocolo) throw new Error('A Receita não liberou o relatório agora. Tente de novo em alguns minutos.')
      let rel = null
      for (let i = 0; i < 10; i++) {
        setBusca(`Baixando o relatório${i ? ` (tentativa ${i + 1})` : ''}…`)
        rel = await chamarIntegra('debitos_relatorio', { cliente_id: cliente.id, protocolo })
        if (rel.pronto) break
        setBusca(`Relatório sendo gerado pela Receita, aguardando ${Math.round(rel.espera_ms / 1000)}s…`)
        await dormir(rel.espera_ms)
      }
      if (!rel?.pronto) throw new Error('O relatório demorou demais na Receita. Tente de novo em alguns minutos.')
      setBusca('Lendo os débitos do relatório…')
      await chamarIntegra('debitos_ler', { cliente_id: cliente.id, path: rel.path })
      await carregar()
      show('Débitos atualizados')
    } catch (e) {
      setErro(e.message)
    } finally {
      setBusca('')
    }
  }

  // ---------------------------------------------------------------- recalcular
  const recalcular = async (item) => {
    const l = linha(item)
    if (!l.tipo) return
    mudar(item.id, { gerando: true, erro: '' })
    try {
      const r = await chamarIntegra('debito_recalcular', {
        cliente_id: cliente.id, tipo: l.tipo, tributo: item.tributo, codigo_receita: l.codigo, tipo_pa: l.tipo_pa,
        periodo: item.competencia, vencimento: item.vencimento || undefined, valor: l.valor, data_consolidacao: l.data,
      })
      mudar(item.id, { gerando: false, guia: { ...r.guia, url: r.url } })
      setDados((d) => ({ ...d, guias: [r.guia, ...(d.guias || [])] }))
      return true
    } catch (e) {
      mudar(item.id, { gerando: false, erro: e.message })
      return false
    }
  }
  const recalcularMarcados = async () => {
    const alvo = itens.filter((i) => marcados.has(i.id) && linha(i).tipo)
    if (!alvo.length) return show('Marque débitos com DARF ou DAS para recalcular')
    if (!window.confirm(`Recalcular ${alvo.length} guia${alvo.length > 1 ? 's' : ''}? Cada uma é uma requisição cobrada pelo SERPRO.`)) return
    setLote(true)
    let feitas = 0
    for (const i of alvo) if (await recalcular(i)) feitas++
    setLote(false)
    show(`${feitas} de ${alvo.length} guia${alvo.length > 1 ? 's' : ''} recalculada${alvo.length > 1 ? 's' : ''}`)
  }
  const aplicarDataTodos = (v) => {
    setDataTodos(v)
    setLinhas((s) => Object.fromEntries(Object.entries(s).map(([k, l]) => [k, { ...l, data: undefined }])))
  }
  const abrirGuia = async (g) => {
    try { window.open(g.url || (await chamarIntegra('arquivo', { id: g.id })).url, '_blank', 'noopener') } catch (e) { show(e.message) }
  }

  // ---------------------------------------------------------------- enviar ao cliente
  const escolhidos = itens.filter((i) => marcados.has(i.id)).map((i) => ({ ...i, guia: linha(i).guia }))
  const cnd = dados?.cnd || null
  const cndDisponivel = !!cnd && !cnd.vencida
  const mandarCnd = comCnd && cndDisponivel
  const textoGerado = mensagemDebitos({ cliente, dataPosicao: dados?.situacao?.data_emissao, itens: escolhidos, observacao, comRelatorio, cnd: mandarCnd ? cnd : null })
  const texto = textoEditado ?? textoGerado
  const guiasEnvio = escolhidos.filter((i) => i.guia).map((i) => i.guia.id)

  const enviar = async () => {
    if (!escolhidos.length && !mandarCnd && !comRelatorio) return show('Marque o que vai para o cliente')
    if (!window.confirm(`Enviar ao cliente pelo WhatsApp ${numero ? `(${numero})` : '(número do cadastro)'}: a mensagem${guiasEnvio.length ? ` + ${guiasEnvio.length} guia${guiasEnvio.length > 1 ? 's' : ''}` : ''}${comRelatorio ? ' + o relatório' : ''}${mandarCnd ? ' + a CND' : ''}?`)) return
    setEnviando(true)
    setResultadoEnvio(null)
    try {
      const r = await chamarIntegra('debitos_enviar', {
        cliente_id: cliente.id, whatsapp: numero, texto, guias: guiasEnvio,
        relatorio_path: comRelatorio ? dados?.situacao?.storage_path : undefined,
        cnd_path: mandarCnd ? cnd.path : undefined,
      })
      setResultadoEnvio(r)
      const falhas = r.arquivos.filter((a) => !a.ok).length
      show(!r.texto.ok ? `WhatsApp não enviou: ${r.texto.erro}` : falhas ? `Mensagem enviada; ${falhas} arquivo(s) falharam` : 'Enviado ao cliente')
    } catch (e) {
      show(e.message)
    } finally {
      setEnviando(false)
    }
  }

  // ---------------------------------------------------------------- tela
  if (!dados) return <div className="empresa-aba-bloco"><p style={{ fontSize: 12, color: 'var(--text3)', margin: 0 }}>Carregando débitos…</p></div>
  const sit = dados.situacao
  const todosMarcados = itens.length > 0 && itens.every((i) => marcados.has(i.id))
  const alternar = (id) => setMarcados((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="empresa-aba-bloco">
        <h4 style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><LandmarkIcon size={14} /> Débitos na Receita (Integra Contador)</span>
          <span style={{ display: 'flex', gap: 6 }}>
            {dados.url && <a className="btn btn-sm btn-ghost" href={dados.url} target="_blank" rel="noreferrer"><FileDownIcon size={13} /> Relatório</a>}
            <button type="button" className="btn btn-sm btn-accent" onClick={buscar} disabled={!!busca}>
              {busca ? <RefreshCwIcon size={13} /> : <SearchIcon size={13} />} {busca ? 'Buscando…' : 'Buscar débitos na Receita'}
            </button>
          </span>
        </h4>
        <p style={{ fontSize: 12, color: 'var(--text2)', margin: 0 }}>
          {sit
            ? <>Posição de <b>{dataBR(sit.data_emissao) || dataBR(sit.created_at)}</b> · {sit.situacao_geral === 'regular' ? 'sem pendências' : `${itens.filter((i) => i.grupo !== 'parcelamento').length} pendência(s)`}
              {sit.observacao_ia ? <span style={{ color: 'var(--text3)' }}> · {sit.observacao_ia}</span> : null}</>
            : 'Nenhum relatório de situação fiscal desta empresa ainda. Busque na Receita (precisa de procuração no e-CAC para o escritório).'}
        </p>
        <Cnd cnd={cnd} regular={sit?.situacao_geral === 'regular'} />
        {busca && <p style={{ fontSize: 12, color: 'var(--accent)', margin: '6px 0 0' }}>{busca}</p>}
        {erro && <p style={{ fontSize: 12, color: 'var(--danger)', margin: '6px 0 0', display: 'flex', gap: 4 }}><AlertCircleIcon size={13} /> {erro}</p>}
      </div>

      {itens.length > 0 && (
        <div className="empresa-aba-bloco" style={{ overflowX: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'end', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <label style={{ fontSize: 11, color: 'var(--text2)' }}>Data do pagamento (todos)<br />
              <input type="date" style={campo} value={dataTodos} min={hoje()} onChange={(e) => aplicarDataTodos(e.target.value)} />
            </label>
            <button type="button" className="btn btn-sm" onClick={recalcularMarcados} disabled={lote}>
              <CalculatorIcon size={13} /> {lote ? 'Recalculando…' : 'Recalcular marcados'}
            </button>
            <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 'auto' }}>Cada recálculo é uma requisição cobrada e entra no relatório de recálculos.</span>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 880 }}>
            <thead><tr>
              <th style={th}><input type="checkbox" checked={todosMarcados} aria-label="Marcar todos"
                onChange={() => setMarcados(todosMarcados ? new Set() : new Set(itens.map((i) => i.id)))} /></th>
              <th style={th}>Débito</th><th style={th}>Período</th><th style={th}>Vencimento</th><th style={th}>Saldo atualizado</th>
              <th style={th}>Guia</th><th style={th}>Valor p/ recalcular</th><th style={th}>Pagar em</th><th style={th}></th>
            </tr></thead>
            <tbody>
              {GRUPOS.map((g) => {
                const doGrupo = itens.filter((i) => i.grupo === g.id)
                if (!doGrupo.length) return null
                return [
                  <tr key={g.id}><td colSpan={9} style={{ ...td, fontWeight: 700, fontSize: 11.5, background: 'var(--surface2)' }}>{g.rotulo}</td></tr>,
                  ...doGrupo.map((i) => {
                    const l = linha(i)
                    const recalculavel = i.grupo === 'receita' || i.grupo === 'simples'
                    return (
                      <tr key={i.id}>
                        <td style={td}><input type="checkbox" checked={marcados.has(i.id)} onChange={() => alternar(i.id)} aria-label={`Marcar ${i.tributo}`} /></td>
                        <td style={{ ...td, maxWidth: 240 }} title={i.situacao}>
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.tributo}</div>
                          {i.situacao && <div style={{ fontSize: 10.5, color: 'var(--text3)' }}>{i.situacao}</div>}
                        </td>
                        <td style={td}>{i.competencia || '—'}</td>
                        <td style={td}>{dataBR(i.vencimento) || '—'}</td>
                        <td style={{ ...td, whiteSpace: 'nowrap' }}>{brl(i.valor)}</td>
                        {!recalculavel ? (
                          <td colSpan={4} style={{ ...td, color: 'var(--text3)', fontSize: 11 }}>
                            {i.grupo === 'pgfn' ? 'Dívida ativa: emitir no Regularize (PGFN)' : i.grupo === 'mei' ? 'DAS do MEI: emitir no PGMEI' : 'Parcelamento: guias na aba Parcelamentos'}
                          </td>
                        ) : (<>
                          <td style={td}>
                            <select style={campo} value={l.tipo} onChange={(e) => mudar(i.id, { tipo: e.target.value })}>
                              <option value="">—</option><option value="darf">DARF</option><option value="das">DAS</option>
                            </select>
                            {l.tipo === 'darf' && (<>
                              <input style={{ ...campo, width: 72, marginLeft: 4 }} value={l.codigo} placeholder="0000-01" title="Código da receita"
                                onChange={(e) => mudar(i.id, { codigo: e.target.value })} />
                              <select style={{ ...campo, marginLeft: 4 }} value={l.tipo_pa} title="Período de apuração" onChange={(e) => mudar(i.id, { tipo_pa: e.target.value })}>
                                <option value="ME">mensal</option><option value="TR">trimestral</option><option value="AN">anual</option>
                              </select>
                            </>)}
                          </td>
                          <td style={td}>
                            {l.tipo === 'darf'
                              ? <input style={{ ...campo, width: 96 }} value={l.valor} inputMode="decimal" title="Principal (sem multa e juros)" onChange={(e) => mudar(i.id, { valor: e.target.value })} />
                              : <span style={{ fontSize: 11, color: 'var(--text3)' }}>{l.tipo === 'das' ? 'da declaração' : '—'}</span>}
                          </td>
                          <td style={td}><input type="date" style={campo} value={l.data} min={hoje()} onChange={(e) => mudar(i.id, { data: e.target.value })} /></td>
                          <td style={{ ...td, whiteSpace: 'nowrap' }}>
                            <button type="button" className="btn btn-sm" disabled={!l.tipo || l.gerando || lote || !l.data} onClick={() => recalcular(i)}
                              title={l.tipo ? `Gerar ${ROTULO_TIPO[l.tipo]} com multa e juros até ${dataBR(l.data)}` : 'Escolha DARF ou DAS'}>
                              <CalculatorIcon size={12} /> {l.gerando ? '…' : 'Recalcular'}
                            </button>
                          </td>
                        </>)}
                      </tr>
                    )
                  }).flatMap((tr, k) => {
                    const i = doGrupo[k]
                    const l = linha(i)
                    if (!l.guia && !l.erro) return [tr]
                    return [tr, (
                      <tr key={`${i.id}-r`}><td />
                        <td colSpan={8} style={{ padding: '0 6px 6px', fontSize: 11.5 }}>
                          {l.erro
                            ? <span style={{ color: 'var(--danger)' }}>{l.erro}</span>
                            : <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', color: 'var(--ok)' }}>
                                Guia: <b>{brl(l.guia.total)}</b>
                                {l.guia.multa ? <span style={{ color: 'var(--text3)' }}>(principal {brl(l.guia.principal)}, multa {brl(l.guia.multa)}, juros {brl(l.guia.juros)})</span> : null}
                                · pagar até {dataBR(l.guia.validade || l.guia.vencimento)}
                                <button type="button" className="btn btn-sm btn-ghost" onClick={() => abrirGuia(l.guia)}><FileDownIcon size={12} /> PDF</button>
                              </span>}
                        </td>
                      </tr>
                    )]
                  }),
                ]
              })}
            </tbody>
          </table>
        </div>
      )}

      {(itens.length > 0 || cndDisponivel) && (
        <div className="empresa-aba-bloco">
          <h4><SendIcon size={14} /> Enviar ao cliente ({escolhidos.length} item{escolhidos.length !== 1 ? 's' : ''} marcado{escolhidos.length !== 1 ? 's' : ''}, {guiasEnvio.length} guia{guiasEnvio.length !== 1 ? 's' : ''})</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) 2fr', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 11, color: 'var(--text2)' }}>WhatsApp (vazio = o de entrega do cadastro)<br />
                <input style={{ ...campo, width: '100%' }} value={numero} placeholder="(11) 98888-7777" onChange={(e) => setNumero(e.target.value)} />
              </label>
              <label style={{ fontSize: 11, color: 'var(--text2)' }}>Observação no fim da mensagem<br />
                <textarea style={{ ...campo, width: '100%', resize: 'vertical', fontFamily: 'inherit' }} rows={3} value={observacao}
                  onChange={(e) => { setObservacao(e.target.value); setTextoEditado(null) }} />
              </label>
              <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={comRelatorio} disabled={!sit?.storage_path} onChange={(e) => { setComRelatorio(e.target.checked); setTextoEditado(null) }} /> Mandar também o relatório da Receita (PDF)
              </label>
              {cndDisponivel && (
                <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={comCnd} onChange={(e) => { setComCnd(e.target.checked); setTextoEditado(null) }} /> Mandar também a CND federal (PDF{cnd.validade ? `, válida até ${dataBR(cnd.validade)}` : ''})
                </label>
              )}
              <p style={{ fontSize: 11, color: 'var(--text3)', margin: 0 }}>Vão só os itens marcados na tabela. Recalcule antes para a guia ir junto; sem guia vai o saldo atualizado do relatório.</p>
              <button type="button" className="btn btn-accent" onClick={enviar} disabled={enviando || (!escolhidos.length && !mandarCnd && !comRelatorio)}>
                <SendIcon size={14} /> {enviando ? 'Enviando…' : 'Enviar pelo WhatsApp'}
              </button>
              {resultadoEnvio && (
                <div style={{ fontSize: 11.5, color: 'var(--text2)' }}>
                  {resultadoEnvio.texto.ok ? `Mensagem enviada para ${resultadoEnvio.destino}.` : `Mensagem não enviada: ${resultadoEnvio.texto.erro}`}
                  {resultadoEnvio.arquivos.filter((a) => !a.ok).map((a) => <div key={a.id} style={{ color: 'var(--danger)' }}>Arquivo não enviado: {a.erro}</div>)}
                </div>
              )}
            </div>
            <label style={{ fontSize: 11, color: 'var(--text2)' }}>
              Mensagem {textoEditado !== null && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTextoEditado(null)}>Refazer do zero</button>}
              <textarea style={{ ...campo, width: '100%', minHeight: 260, resize: 'vertical', fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
                value={texto} onChange={(e) => setTextoEditado(e.target.value)} />
            </label>
          </div>
        </div>
      )}
    </div>
  )
}

// CND federal que o gestor já tem (cnd_manual). O Integra Contador não emite certidão: sem CND
// guardada e sem pendências, a tela aponta o site da Receita e onde mandar o PDF.
const SITE_CND = 'https://servicos.receitafederal.gov.br/servico/certidoes/#/home/cnpj'
function Cnd({ cnd, regular }) {
  const p = { fontSize: 12, margin: '6px 0 0', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }
  if (!cnd) {
    if (!regular) return null
    return (
      <p style={{ ...p, color: 'var(--text3)' }}>
        <BadgeCheckIcon size={13} /> Sem pendências: a CND pode ser emitida no <a href={SITE_CND} target="_blank" rel="noreferrer">site da Receita</a>.
        Envie o PDF em Situação Fiscal / CND para ela aparecer aqui.
      </p>
    )
  }
  const positiva = cnd.situacao === 'pendente'
  const cor = cnd.vencida ? 'var(--warn)' : positiva ? 'var(--text2)' : 'var(--ok)'
  return (
    <p style={{ ...p, color: cor }}>
      <BadgeCheckIcon size={13} />
      <b>{cnd.vencida ? 'CND federal vencida' : positiva ? 'Certidão federal disponível' : 'CND federal disponível'}</b>
      {cnd.validade ? <span>· {cnd.vencida ? 'venceu em' : 'válida até'} {dataBR(cnd.validade)}</span> : null}
      {cnd.url && <a className="btn btn-sm btn-ghost" href={cnd.url} target="_blank" rel="noreferrer"><FileDownIcon size={12} /> CND</a>}
      {cnd.vencida && <span style={{ color: 'var(--text3)' }}>· emita uma nova no <a href={SITE_CND} target="_blank" rel="noreferrer">site da Receita</a></span>}
    </p>
  )
}
