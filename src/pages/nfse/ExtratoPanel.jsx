import { useEffect, useMemo, useState } from 'react'
import { LandmarkIcon, PrinterIcon, XIcon, ClockIcon, SendIcon } from 'lucide-react'
import { useToast } from '../../components/shared'
import { chavePainelPorId, urlPublica } from '../../lib/linksPublicos'
import { chamarNfse } from './nfseApi'
import DataEmissaoModal from './DataEmissaoModal'
import { limparNomeResposta } from './periodo'
import { soDig, docFmt as cpfFmt, docValido, rotuloDoc } from './documento'

// Emissão por extrato bancário: o escritório envia o extrato (PDF ou OFX), cada PIX recebido vira
// uma linha com quem pagou (sugerido pelo cadastro e pelas notas anteriores), e os PIX conferidos
// viram um lote, que segue para "Conferir e emitir" como qualquer importação. Os lançamentos ficam
// guardados: o que não virou nota fica pendente ("Pendentes de extratos anteriores") até ser tratado
// (virar nota, "já tinha nota" ou "não é nota" com o motivo).
// "Pedir ao cliente": os PIX selecionados aparecem no painel do cliente e no link "todas as notas"
// (src/pages/painel/PixParaIdentificar.jsx) e vai uma mensagem pelo WhatsApp com o link. O que o
// cliente responde volta aqui já preenchido (pedido.resposta), para conferir e criar o lote.
// Servidor: ações extrato_* (netlify/functions/nfse.js, lib/nfse/extrato.js).

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16, marginBottom: 14 }
const suave = { color: 'var(--text3)', fontSize: 12 }
const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '')

const SITUACAO = {
  identificado: ['Identificado', 'var(--ok-dim)', 'var(--ok)'],
  provavel: ['Confira', 'var(--info-dim)', 'var(--info)'],
  escolher: ['Escolha quem pagou', 'var(--warn-dim)', 'var(--warn)'],
  sem_cadastro: ['Não identificado', 'var(--warn-dim)', 'var(--warn)'],
  ja_tem_nota: ['Já tem nota', 'var(--surface3)', 'var(--ok)'],
  nao_receita: ['Não é de cliente', 'var(--surface2)', 'var(--text3)'],
}
// O que já foi feito com o lançamento (guardado no banco)
const TRATADO = {
  em_lote: ['Foi para lote', 'var(--ok-dim)', 'var(--ok)'],
  ja_tem_nota: ['Já tinha nota', 'var(--surface3)', 'var(--ok)'],
  ignorado: ['Não é nota', 'var(--surface2)', 'var(--text3)'],
}
const FILTROS = [
  ['', 'Todos'],
  ['emitir', 'Marcados para emitir'],
  ['voce', 'Precisam de você'],
  ['cliente', 'Pedidos ao cliente'],
  ['pendentes', 'Ficam pendentes'],
  ['tratados', 'Já tratados'],
]
// Pedido ao cliente ainda sem resposta: espera o cliente, não precisa de você
const aguardaCliente = (l) => !l.tratado && !!l.pedido && !l.pedido.resposta
const precisaDeVoce = (l, e) => !l.tratado && (e.emitir ? (!e.nome || !docValido(e.cpf)) : !aguardaCliente(l) && ['escolher', 'sem_cadastro'].includes(l.situacao))
// Onde dá para selecionar PIX para pedir ao cliente
const FILTROS_PEDIDO = ['voce', 'pendentes']
// Sem nota e sem decisão: continua pendente depois de criar o lote
const ficaPendente = (l, e) => !l.tratado && !e.emitir && !['nao_receita', 'ja_tem_nota'].includes(l.situacao)

// Texto do PDF linha a linha, na ordem da página (pdf.js, o mesmo leitor do extrato contábil)
async function textoDoArquivo(arquivo) {
  if (/\.pdf$/i.test(arquivo.name)) {
    const { lerLinhasPdf } = await import('../contabil/extratoNubank')
    const paginas = await lerLinhasPdf(await arquivo.arrayBuffer())
    return paginas.flat().map((l) => l.itens.map((i) => i.s).join(' ')).join('\n')
  }
  return arquivo.text()
}

// foco: id do lançamento guardado; mostra só ele (botão "Criar nota" da visão por período), para não
// criar junto as notas dos outros PIX.
// abrirPendentes: abre já nos pendentes de extratos anteriores (aviso "o cliente respondeu" da tela de emissão)
export default function ExtratoPanel({ clienteId, onLoteCriado, onFechar, abrirPendentes = false, foco = null }) {
  const { show } = useToast()
  const [arquivo, setArquivo] = useState('')
  const [lancamentos, setLancamentos] = useState(null)
  const [pessoas, setPessoas] = useState([])
  const [escolhas, setEscolhas] = useState({}) // id → { emitir, nome, cpf, data, salvar, digitar }
  const [filtro, setFiltro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [aviso, setAviso] = useState(null)
  const [anteriores, setAnteriores] = useState(null) // { total, valor } pendentes de extratos anteriores
  const [perguntarData, setPerguntarData] = useState(false)
  const [paraCliente, setParaCliente] = useState(() => new Set()) // ids selecionados para pedir ao cliente

  async function contarAnteriores() {
    try { setAnteriores(await chamarNfse('extrato_pendentes', { cliente_id: clienteId, so_contar: true })) } catch { setAnteriores(null) }
  }
  useEffect(() => { contarAnteriores() }, [clienteId])
  useEffect(() => { if (abrirPendentes) tratarAnteriores() }, [clienteId, abrirPendentes])

  function carregar(r, nome) {
    setArquivo(nome)
    setAviso(r.aviso || null)
    setLancamentos(r.lancamentos)
    setPessoas(r.pessoas || [])
    setEscolhas(Object.fromEntries(r.lancamentos.map((l) => {
      // o cliente disse quem pagou: já vem preenchido e marcado (o escritório confere)
      const resp = !l.tratado && l.pedido?.resposta?.nome ? l.pedido.resposta : null
      return [l.id, resp
        ? { emitir: true, nome: limparNomeResposta(resp.nome), cpf: resp.cpf || '', data: l.dataPix, salvar: true, digitar: true }
        : { emitir: l.emitir, nome: l.sugerido?.nome || '', cpf: l.sugerido?.cpf || '', data: l.dataPix, salvar: true, digitar: l.situacao === 'sem_cadastro' }]
    })))
    setParaCliente(new Set())
    setFiltro('')
  }

  async function analisar(f) {
    if (!f) return
    setOcupado(true)
    try {
      const texto = await textoDoArquivo(f)
      carregar(await chamarNfse('extrato_analisar', { cliente_id: clienteId, texto, arquivo: f.name }), f.name)
    } catch (e) { show(e.message) } finally { setOcupado(false) }
  }

  async function tratarAnteriores() {
    setOcupado(true)
    try {
      const r = await chamarNfse('extrato_pendentes', { cliente_id: clienteId })
      if (!r.lancamentos.length) { show(r.aviso || 'Nenhum lançamento pendente'); return }
      const so = foco ? r.lancamentos.filter((l) => l.lancamentoId === foco) : r.lancamentos
      if (!so.length) { show('Este PIX já foi tratado'); if (onFechar) onFechar(); return }
      carregar({ ...r, lancamentos: so }, foco ? 'PIX escolhido na visão por período' : 'Pendentes de extratos anteriores')
    } catch (e) { show(e.message) } finally { setOcupado(false) }
  }

  const mudar = (id, campos) => setEscolhas((s) => ({ ...s, [id]: { ...s[id], ...campos } }))
  const mudarLancamento = (id, campos) => setLancamentos((ls) => ls.map((l) => (l.id === id ? { ...l, ...campos } : l)))

  // "Não é nota" (com o motivo) e "reabrir": gravados na hora
  async function naoENota(l) {
    const doCliente = l.pedido?.resposta?.nao_servico ? `Cliente informou: ${l.pedido.resposta.observacao || 'não é atendimento'}` : ''
    const motivo = window.prompt('Por que este lançamento não vira nota?\n(ex.: transferência entre contas, reembolso, empréstimo, venda de bem)', doCliente)
    if (motivo === null) return
    if (!motivo.trim()) { show('Escreva o motivo'); return }
    try {
      await chamarNfse('extrato_marcar', { cliente_id: clienteId, ids: [l.lancamentoId], situacao: 'ignorado', motivo })
      mudarLancamento(l.id, { tratado: { situacao: 'ignorado', motivo: motivo.trim() } })
      mudar(l.id, { emitir: false })
    } catch (e) { show(e.message) }
  }
  // Os selecionados vão para o painel do cliente; o WhatsApp abre com a lista e o link
  async function pedirAoCliente() {
    const sel = todos.filter((l) => paraCliente.has(l.id) && l.lancamentoId && !l.tratado)
    if (!sel.length) return
    const aba = window.open('', '_blank') // abre já no clique, antes do await (bloqueio de pop-up)
    try {
      await chamarNfse('extrato_pedir_cliente', { cliente_id: clienteId, ids: sel.map((l) => l.lancamentoId) })
      const em = new Date().toISOString()
      const ids = new Set(sel.map((l) => l.id))
      setLancamentos((ls) => ls.map((l) => (ids.has(l.id) ? { ...l, pedido: { em, resposta: null, respondidoEm: null } } : l)))
      setParaCliente(new Set())
      const url = urlPublica({ notas: await chavePainelPorId(clienteId) })
      const linhas = sel.map((l) => `• ${dataBR(l.dataPix)} · ${brl(l.valor)}${l.nomeExtrato ? ` · "${l.nomeExtrato}"` : ''}`).join('\n')
      const texto = `Olá! ${sel.length === 1 ? 'Recebemos este PIX' : `Recebemos estes ${sel.length} PIX`} e o banco não mostra o nome completo de quem pagou:\n${linhas}\n\n`
        + `Pode nos dizer o nome e o CPF (ou o CNPJ, se foi uma empresa) de cada um (ou avisar se não foi atendimento)? É só responder neste link, que também está no seu painel:\n${url}`
      const destino = `https://wa.me/?text=${encodeURIComponent(texto)}`
      if (aba) aba.location.href = destino; else window.open(destino, '_blank')
      show(`${sel.length} PIX pedido(s) ao cliente: aparecem no painel e no link de todas as notas.`)
    } catch (e) {
      if (aba) aba.close()
      show(e.message)
    }
  }
  async function cancelarPedido(l) {
    try {
      await chamarNfse('extrato_pedir_cliente', { cliente_id: clienteId, ids: [l.lancamentoId], cancelar: true })
      mudarLancamento(l.id, { pedido: null })
    } catch (e) { show(e.message) }
  }
  const selecionar = (id, sim) => setParaCliente((s) => { const n = new Set(s); if (sim) n.add(id); else n.delete(id); return n })

  async function reabrir(l) {
    try {
      await chamarNfse('extrato_marcar', { cliente_id: clienteId, ids: [l.lancamentoId], situacao: 'pendente' })
      mudarLancamento(l.id, { tratado: null })
    } catch (e) { show(e.message) }
  }

  const todos = lancamentos || []
  const receitas = useMemo(() => todos.filter((l) => l.situacao !== 'nao_receita'), [lancamentos])
  const marcados = useMemo(() => todos.filter((l) => !l.tratado && escolhas[l.id]?.emitir), [lancamentos, escolhas])
  const pendentes = marcados.filter((l) => precisaDeVoce(l, escolhas[l.id]))
  const ficam = todos.filter((l) => ficaPendente(l, escolhas[l.id] || {}))
  const soma = (ls) => ls.reduce((s, l) => s + Number(l.valor), 0)
  const passa = {
    '': () => true,
    emitir: (l, e) => !l.tratado && e.emitir,
    voce: (l, e) => precisaDeVoce(l, e),
    pendentes: (l, e) => ficaPendente(l, e),
    cliente: (l) => !l.tratado && !!l.pedido,
    tratados: (l) => !!l.tratado,
  }
  const visiveis = todos.filter((l) => passa[filtro](l, escolhas[l.id] || {}))
  const podePedir = FILTROS_PEDIDO.includes(filtro)
  const selecionaveis = podePedir ? visiveis.filter((l) => !l.tratado && l.lancamentoId) : []
  const nSel = selecionaveis.filter((l) => paraCliente.has(l.id)).length
  const contagem = Object.fromEntries(Object.entries(passa).map(([k, f]) => [k, todos.filter((l) => f(l, escolhas[l.id] || {})).length]))

  // Confere os marcados e pergunta a data das notas; o lote só é criado depois da resposta
  function pedirData() {
    const semNome = marcados.filter((l) => !escolhas[l.id].nome.trim())
    if (semNome.length) { show(`Falta o nome de quem pagou em ${semNome.length} PIX marcado(s)`); setFiltro('voce'); return }
    const cpfErrado = marcados.filter((l) => escolhas[l.id].cpf && !docValido(escolhas[l.id].cpf))
    if (cpfErrado.length) { show(`CPF/CNPJ inválido em ${cpfErrado.length} PIX marcado(s)`); setFiltro('voce'); return }
    setPerguntarData(true)
  }

  async function criarLote(dataEmissao) {
    setPerguntarData(false)
    setOcupado(true)
    try {
      const r = await chamarNfse('extrato_criar_lote', {
        cliente_id: clienteId, arquivo, data_emissao: dataEmissao,
        itens: marcados.map((l) => {
          const e = escolhas[l.id]
          return { lancamento_id: l.lancamentoId, nome: e.nome.trim(), cpf: e.cpf, data: e.data, valor: l.valor, descricao_extrato: l.descricao,
            nome_extrato: l.nomeExtrato, salvar_cadastro: e.digitar && e.salvar }
        }),
        // vistos na conferência como "já tem nota" e deixados de fora
        ja_tem_nota_ids: todos.filter((l) => !l.tratado && l.situacao === 'ja_tem_nota' && !escolhas[l.id]?.emitir && l.lancamentoId).map((l) => l.lancamentoId),
      })
      show(`Lote criado com ${marcados.length} nota(s)${r.salvos ? ` · ${r.salvos} cliente(s) novo(s) no cadastro` : ''}.`
        + `${ficam.length ? ` ${ficam.length} lançamento(s) ficaram pendentes para tratar depois.` : ''} Confira e emita abaixo.`)
      setLancamentos(null)
      contarAnteriores()
      onLoteCriado(r.lote_id)
    } catch (e) { show(e.message) } finally { setOcupado(false) }
  }

  function imprimir() {
    const linhas = todos.map((l) => {
      const e = escolhas[l.id] || {}
      const [rot] = l.tratado ? TRATADO[l.tratado.situacao] : ficaPendente(l, e) ? ['Fica pendente'] : SITUACAO[l.situacao]
      const motivo = l.tratado ? l.tratado.motivo : l.motivo
      const nome = l.tratado ? l.tratado.nome : e.nome
      return `<tr><td>${!l.tratado && e.emitir ? '✔' : ''}</td><td>${dataBR(e.data || l.dataPix)}</td><td>${esc(l.descricao)}</td><td style="text-align:right">${brl(l.valor)}</td>`
        + `<td>${esc(nome || '')}${!l.tratado && e.cpf ? `<br><small>${cpfFmt(e.cpf)}</small>` : ''}</td><td>${rot}<br><small>${esc(motivo)}</small></td></tr>`
    }).join('')
    const w = window.open('', '_blank')
    if (!w) { show('O navegador bloqueou a janela do relatório'); return }
    w.document.write(`<!doctype html><meta charset="utf-8"><title>Conferência do extrato · ${esc(arquivo)}</title>
      <style>body{font:12px system-ui,sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:5px 6px;vertical-align:top}th{background:#f2f2f2;text-align:left}small{color:#666}h1{font-size:16px}p{margin:4px 0}</style>
      <h1>Conferência do extrato para emissão de NFS-e</h1>
      <p>Arquivo: ${esc(arquivo)} · emitido em ${new Date().toLocaleString('pt-BR')}</p>
      <p>PIX recebidos: ${receitas.length} (${brl(soma(receitas))}) · Marcados para emitir: ${marcados.length} (${brl(soma(marcados))}) · Ficam pendentes: ${ficam.length} (${brl(soma(ficam))}) · Já tratados: ${contagem.tratados}</p>
      <table><thead><tr><th>Emitir</th><th>Data</th><th>No extrato</th><th>Valor</th><th>Cliente</th><th>Situação</th></tr></thead><tbody>${linhas}</tbody></table>`)
    w.document.close()
    w.focus()
    w.print()
  }

  if (!lancamentos) {
    return (
      <div style={{ ...card, background: 'var(--surface2)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <LandmarkIcon size={16} /><b style={{ fontSize: 13 }}>Emitir pelo extrato bancário</b>
          {onFechar && <button className="btn btn-icon btn-ghost" style={{ marginLeft: 'auto' }} title="Fechar" onClick={onFechar}><XIcon size={14} /></button>}
        </div>
        <p style={{ ...suave, margin: '0 0 10px' }}>
          Envie o extrato da conta (PDF do Itaú ou OFX de qualquer banco). Cada PIX recebido vira uma linha com quem pagou, conferida
          pelo cadastro de clientes e pelas notas anteriores. Você confere, marca o que emitir e cria o lote.
        </p>
        <input type="file" accept=".pdf,.ofx,.txt" disabled={ocupado} style={{ width: 'auto' }}
          onChange={(e) => { analisar(e.target.files[0]); e.target.value = '' }} />
        {ocupado && <span style={{ ...suave, marginLeft: 8 }}>Lendo o extrato…</span>}
        {anteriores?.total > 0 && (
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, background: 'var(--warn-dim)' }}>
            <ClockIcon size={14} style={{ color: 'var(--warn)' }} />
            <span style={{ fontSize: 12 }}><b>{anteriores.total}</b> lançamento(s) de extratos anteriores esperando tratamento ({brl(anteriores.valor)})
              {anteriores.respondidos > 0 && <> · <b>{anteriores.respondidos}</b> com resposta do cliente</>}</span>
            <button className="btn" style={{ marginLeft: 'auto' }} disabled={ocupado} onClick={tratarAnteriores}>Tratar pendentes</button>
          </div>
        )}
      </div>
    )
  }

  const resumo = [
    ['PIX recebidos', receitas.length, soma(receitas), 'var(--text1)'],
    ['Marcados para emitir', marcados.length, soma(marcados), 'var(--accent)'],
    ['Ficam pendentes', ficam.length, soma(ficam), ficam.length ? 'var(--warn)' : 'var(--text3)'],
    ['Já tratados', contagem.tratados, soma(todos.filter((l) => l.tratado)), 'var(--ok)'],
  ]

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <LandmarkIcon size={16} /><b style={{ fontSize: 14 }}>Conferência do extrato</b>
        <span style={suave}>{arquivo}</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <button className="btn" onClick={imprimir}><PrinterIcon size={14} /> Imprimir relatório</button>
          {foco
            ? <button className="btn btn-ghost" onClick={onFechar}>Fechar</button>
            : <button className="btn btn-ghost" onClick={() => { setLancamentos(null); contarAnteriores() }}>Trocar extrato</button>}
        </div>
      </div>
      {aviso && <div style={{ fontSize: 12, padding: '6px 10px', borderRadius: 8, background: 'var(--warn-dim)', color: 'var(--warn)', marginBottom: 10 }}>{aviso}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, marginBottom: 12 }}>
        {resumo.map(([rot, n, v, cor]) => (
          <div key={rot} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px' }}>
            <div style={suave}>{rot}</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: cor }}>{n}{v !== null && <span style={{ fontSize: 12, fontWeight: 600, marginLeft: 6 }}>{brl(v)}</span>}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {FILTROS.map(([k, rot]) => (
          <button key={k || 'todos'} className={`btn ${filtro === k ? 'btn-accent' : 'btn-ghost'}`} style={{ padding: '3px 10px', fontSize: 12 }} onClick={() => setFiltro(k)}>
            {rot} <span style={{ opacity: 0.7 }}>({contagem[k]})</span>
          </button>
        ))}
      </div>

      {podePedir && selecionaveis.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10, padding: '8px 10px', borderRadius: 8, background: 'var(--info-dim)' }}>
          <span style={{ fontSize: 12 }}>
            Não sabe quem pagou? Selecione na coluna <b>Pedir</b> e mande para o cliente: os PIX aparecem no painel dele e no link de todas as notas.
          </span>
          <button className="btn btn-accent" style={{ marginLeft: 'auto' }} disabled={!nSel} onClick={pedirAoCliente}>
            <SendIcon size={14} /> Pedir ao cliente{nSel ? ` (${nSel})` : ''}
          </button>
        </div>
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--text3)' }}>
              {podePedir && <th style={th}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Selecionar todos para pedir ao cliente">
                  <input type="checkbox" checked={!!selecionaveis.length && nSel === selecionaveis.length}
                    onChange={(ev) => setParaCliente(ev.target.checked ? new Set(selecionaveis.map((l) => l.id)) : new Set())} /> Pedir
                </label>
              </th>}
              <th style={th}>Emitir</th><th style={th}>Data</th><th style={th}>No extrato</th><th style={{ ...th, textAlign: 'right' }}>Valor</th><th style={th}>Quem pagou (sai na nota)</th><th style={th}>Situação</th>
            </tr>
          </thead>
          <tbody>
            {visiveis.map((l) => <Linha key={l.id} l={l} e={escolhas[l.id]} pessoas={pessoas} mudar={(c) => mudar(l.id, c)}
              onNaoENota={() => naoENota(l)} onReabrir={() => reabrir(l)} onCancelarPedido={() => cancelarPedido(l)}
              pedir={podePedir ? { pode: !l.tratado && !!l.lancamentoId, marcado: paraCliente.has(l.id), mudar: (sim) => selecionar(l.id, sim) } : null} />)}
            {!visiveis.length && <tr><td colSpan={podePedir ? 7 : 6} style={{ ...td, ...suave }}>Nada aqui.</td></tr>}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
        <button className="btn btn-accent" disabled={ocupado || !marcados.length} onClick={pedirData}>
          Criar lote com {marcados.length} nota{marcados.length === 1 ? '' : 's'} · {brl(soma(marcados))}
        </button>
        <span style={suave}>
          {pendentes.length ? `${pendentes.length} marcado(s) sem nome ou CPF/CNPJ: a nota entra como "falta dado" e você completa antes de emitir. ` : ''}
          {ficam.length ? `${ficam.length} sem decisão ficam pendentes e voltam em "Tratar pendentes". ` : ''}
          Nada é emitido agora: o lote vai para "Conferir e emitir".
        </span>
      </div>
      {perguntarData && <DataEmissaoModal quantidade={marcados.length} rotuloData="data da coluna Data (a do PIX, se você não mudou)"
        onConfirmar={criarLote} onCancelar={() => setPerguntarData(false)} />}
    </div>
  )
}

const th = { padding: '6px 8px', borderBottom: '1px solid var(--border)', fontWeight: 600, whiteSpace: 'nowrap' }
const td = { padding: '6px 8px', borderBottom: '1px solid var(--border)', verticalAlign: 'top' }
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function Linha({ l, e, pessoas, mudar, onNaoENota, onReabrir, onCancelarPedido, pedir }) {
  const colPedir = pedir && (
    <td style={td}><input type="checkbox" disabled={!pedir.pode} checked={pedir.marcado} onChange={(ev) => pedir.mudar(ev.target.checked)}
      title={l.pedido ? 'Já foi pedido ao cliente; pedir de novo apaga a resposta anterior' : 'Pedir ao cliente que diga quem pagou'} /></td>
  )
  if (l.tratado) {
    const [rotT, bgT, corT] = TRATADO[l.tratado.situacao] || TRATADO.ignorado
    return (
      <tr style={{ opacity: 0.7 }}>
        {colPedir}
        <td style={td}><input type="checkbox" checked={false} disabled /></td>
        <td style={td}>{dataBR(l.dataPix)}</td>
        <td style={{ ...td, maxWidth: 240 }}>{l.descricao}</td>
        <td style={{ ...td, textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>{brl(l.valor)}</td>
        <td style={td}>{l.tratado.nome || '—'}</td>
        <td style={{ ...td, maxWidth: 260 }}>
          <span style={{ background: bgT, color: corT, borderRadius: 99, padding: '2px 8px', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{rotT}</span>
          {l.tratado.motivo && <div style={{ ...suave, marginTop: 3 }}>{l.tratado.motivo}</div>}
          {l.lancamentoId && <button className="btn btn-ghost" style={{ padding: 0, fontSize: 11, marginTop: 2 }} onClick={onReabrir}
            title="Volta para pendente (ex.: a nota do lote foi excluída)">reabrir</button>}
        </td>
      </tr>
    )
  }
  const [rot, bg, cor] = SITUACAO[l.situacao]
  const foraDeUso = l.situacao === 'nao_receita'
  const opcoes = [...l.candidatos, ...pessoas.filter((p) => !l.candidatos.some((c) => c.cpf === p.cpf))]
  const cpfRuim = e.cpf && !docValido(e.cpf)
  return (
    <tr style={{ opacity: e.emitir || l.pedido || l.situacao === 'escolher' || l.situacao === 'sem_cadastro' ? 1 : 0.6 }}>
      {colPedir}
      <td style={td}><input type="checkbox" checked={!!e.emitir} onChange={(ev) => mudar({ emitir: ev.target.checked })} title={foraDeUso ? 'Não parece pagamento de cliente, mas pode marcar' : ''} /></td>
      <td style={td}>
        <input type="date" value={e.data} onChange={(ev) => mudar({ data: ev.target.value })} style={{ padding: '2px 4px', fontSize: 12, width: 130 }} title="Data do atendimento na nota (veio a data do PIX)" />
      </td>
      <td style={{ ...td, maxWidth: 240 }}><div>{l.descricao}</div>{l.data !== l.dataPix && <div style={suave}>lançado em {dataBR(l.data)}</div>}</td>
      <td style={{ ...td, textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>{brl(l.valor)}</td>
      <td style={{ ...td, minWidth: 260 }}>
        {e.digitar ? (
          <div style={{ display: 'grid', gap: 4 }}>
            <input placeholder="Nome completo de quem pagou" value={e.nome} onChange={(ev) => mudar({ nome: ev.target.value })} style={{ padding: '3px 6px', fontSize: 12 }} />
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input placeholder="CPF ou CNPJ" value={cpfFmt(e.cpf)} onChange={(ev) => mudar({ cpf: soDig(ev.target.value).slice(0, 14) })}
                style={{ padding: '3px 6px', fontSize: 12, width: 150, borderColor: cpfRuim ? 'var(--danger)' : undefined }} />
              <label style={{ ...suave, display: 'flex', gap: 4, alignItems: 'center' }}>
                <input type="checkbox" checked={e.salvar} onChange={(ev) => mudar({ salvar: ev.target.checked })} /> salvar no cadastro
              </label>
            </div>
            {opcoes.length > 0 && <button className="btn btn-ghost" style={{ padding: 0, fontSize: 11, justifySelf: 'start' }} onClick={() => mudar({ digitar: false, nome: '', cpf: '' })}>escolher do cadastro</button>}
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 2 }}>
            <select value={e.cpf} onChange={(ev) => {
              if (ev.target.value === '__digitar') return mudar({ digitar: true, nome: '', cpf: '' })
              const p = opcoes.find((x) => x.cpf === ev.target.value)
              mudar({ cpf: p?.cpf || '', nome: p?.nome || '', emitir: p ? true : e.emitir })
            }} style={{ padding: '3px 6px', fontSize: 12 }}>
              <option value="">{l.candidatos.length ? '— escolha quem pagou —' : '— escolher cliente —'}</option>
              {l.candidatos.length > 0 && <optgroup label={`Começam com "${l.nomeExtrato}"`}>
                {l.candidatos.map((c) => <option key={c.cpf} value={c.cpf}>{c.nome} · {cpfFmt(c.cpf)}{c.notas ? ` · ${c.notas} nota(s)` : ''}</option>)}
              </optgroup>}
              {!l.candidatos.length && e.cpf && !pessoas.some((p) => p.cpf === e.cpf) && <option value={e.cpf}>{e.nome} · {cpfFmt(e.cpf)}</option>}
              <optgroup label="Todos os clientes">
                {pessoas.filter((p) => !l.candidatos.some((c) => c.cpf === p.cpf)).map((p) => <option key={p.cpf} value={p.cpf}>{p.nome} · {cpfFmt(p.cpf)}</option>)}
              </optgroup>
              <option value="__digitar">Outra pessoa (digitar nome e CPF/CNPJ)…</option>
            </select>
            {e.cpf && <span style={suave}>{rotuloDoc(e.cpf)} {cpfFmt(e.cpf)}</span>}
          </div>
        )}
      </td>
      <td style={{ ...td, maxWidth: 260 }}>
        <span style={{ background: bg, color: cor, borderRadius: 99, padding: '2px 8px', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{rot}</span>
        <div style={{ ...suave, marginTop: 3 }}>{l.motivo}</div>
        {l.pedido && <Pedido pedido={l.pedido} onCancelar={onCancelarPedido} />}
        {l.lancamentoId && !e.emitir && <button className="btn btn-ghost" style={{ padding: 0, fontSize: 11, marginTop: 2 }} onClick={onNaoENota}
          title="Tira dos pendentes, com o motivo (fica no histórico)">Não é nota…</button>}
      </td>
    </tr>
  )
}

// O que foi pedido ao cliente e o que ele respondeu
function Pedido({ pedido, onCancelar }) {
  const r = pedido.resposta
  const caixa = { marginTop: 4, padding: '4px 6px', borderRadius: 6, fontSize: 11, background: r ? 'var(--ok-dim)' : 'var(--info-dim)', color: r ? 'var(--ok)' : 'var(--info)' }
  if (!r) {
    return (
      <div style={caixa}>
        <b>Aguardando o cliente</b> · pedido em {dataBR(pedido.em)}
        <button className="btn btn-ghost" style={{ padding: '0 0 0 6px', fontSize: 11 }} onClick={onCancelar} title="Tira do painel do cliente">cancelar pedido</button>
      </div>
    )
  }
  return (
    <div style={caixa}>
      <b>Cliente respondeu</b>{pedido.respondidoEm ? ` em ${dataBR(pedido.respondidoEm)}` : ''}:{' '}
      {r.nao_servico ? 'não é atendimento' : `${r.nome}${r.cpf ? ` · ${cpfFmt(r.cpf)}` : ' · sem CPF/CNPJ'}`}
      {r.observacao ? ` · ${r.observacao}` : ''}
    </div>
  )
}
