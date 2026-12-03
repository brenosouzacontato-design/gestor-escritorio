// RecalculoGuia.jsx
// Recálculo de guia do PGDAS a partir de uma obrigação pendente
// (ModalRecalcularGuia, aberto pelo botão na obrigação do Fechamento) e o
// relatório de recálculos por empresa, para cobrar do cliente
// (RelatorioRecalculos, na tela do Integra Contador).
// Servidor: netlify/functions/lib/serpro/recalculo.js.
import { Fragment, useEffect, useState } from 'react'
import { CalculatorIcon, FileDownIcon, DownloadIcon, RefreshCwIcon } from 'lucide-react'
import { cabecalhosFunctions } from '../../lib/supabase'
import { useToast } from '../../components/shared'
import { ModalBase } from '../andamento/modaisObrigacao'

async function chamar(acao, dados = {}) {
  const r = await fetch('/.netlify/functions/integra-contador', {
    method: 'POST', headers: await cabecalhosFunctions(), body: JSON.stringify({ acao, ...dados }),
  })
  const corpo = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(corpo.erro || corpo.error || `Erro ${r.status}`)
  return corpo
}

const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
const brl = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—')
const campo = { width: '100%', boxSizing: 'border-box', padding: '7px 9px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', color: 'var(--text1)', fontSize: 13 }
const rotulo = { fontSize: 11, color: 'var(--text2)', marginBottom: 3, display: 'block' }

// Obrigação de PGDAS em aberto → dá para recalcular a guia
export const podeRecalcular = (o) => /PGDAS/i.test(o.titulo || o.tipo || '') && !/RECALC/i.test(o.titulo || o.tipo || '')
  && ['pendente', 'vencido'].includes(o.status || 'pendente') && /^\d{2}\/\d{4}$/.test(o.competencia || '')

export function ModalRecalcularGuia({ obrigacao, cliente, onClose, onFeito }) {
  const { show } = useToast()
  const [data, setData] = useState(hoje())
  const [enviar, setEnviar] = useState(true)
  const [numero, setNumero] = useState(cliente?.whatsapp_entrega || cliente?.telefone || '')
  const [indo, setIndo] = useState(false)
  const [r, setR] = useState(null)

  const executar = async () => {
    setIndo(true)
    try {
      const res = await chamar('recalcular_das', {
        cliente_id: obrigacao.cliente_id, competencia: obrigacao.competencia, data_consolidacao: data,
        obrigacao_id: obrigacao.id, enviar_whatsapp: enviar, whatsapp: enviar ? numero : undefined,
      })
      setR(res)
      if (enviar && res.whatsapp?.ok === false) show(`Guia gerada, mas o WhatsApp falhou: ${res.whatsapp.erro}`)
      else show(enviar ? 'Guia recalculada e enviada' : 'Guia recalculada')
      onFeito?.()
    } catch (e) {
      show(e.message)
    } finally {
      setIndo(false)
    }
  }

  return (
    <ModalBase onClose={onClose} titulo={`Recalcular guia — ${obrigacao.titulo || obrigacao.tipo} ${obrigacao.competencia}`}>
      <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 12 }}>
        {cliente?.nome}. O Integra Contador gera o DAS com multa e juros até a data de pagamento; a guia vai para Documentos do cliente e
        fica registrada como <strong>RECALCULO PGDAS</strong> (conta no relatório de recálculos para cobrança).
      </div>
      {!r ? (
        <>
          <label style={{ display: 'block', marginBottom: 10 }}>
            <span style={rotulo}>Data do pagamento</span>
            <input type="date" style={campo} value={data} min={hoje()} onChange={(e) => setData(e.target.value)} />
          </label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, marginBottom: 6 }}>
            <input type="checkbox" checked={enviar} onChange={(e) => setEnviar(e.target.checked)} /> Enviar a guia pelo WhatsApp
          </label>
          {enviar && (
            <label style={{ display: 'block', marginBottom: 10 }}>
              <span style={rotulo}>Número ou grupo (vazio = WhatsApp de entrega do cadastro)</span>
              <input style={campo} value={numero} placeholder="(11) 98888-7777" onChange={(e) => setNumero(e.target.value)} />
            </label>
          )}
          <button className="btn btn-accent" style={{ width: '100%', justifyContent: 'center' }} disabled={indo || !data} onClick={executar}>
            <CalculatorIcon size={14} /> {indo ? 'Recalculando…' : 'Recalcular guia'}
          </button>
        </>
      ) : (
        <div style={{ fontSize: 13 }}>
          <div><strong>Total:</strong> {brl(r.guia.total)} {r.guia.multa ? <span style={{ color: 'var(--text3)', fontSize: 11 }}>(multa {brl(r.guia.multa)}, juros {brl(r.guia.juros)})</span> : null}</div>
          <div><strong>Pagar até:</strong> {dataBR(r.guia.validade || r.guia.vencimento)}</div>
          <div style={{ marginTop: 6, color: r.whatsapp?.ok === false ? 'var(--danger)' : 'var(--text2)', fontSize: 12 }}>
            {r.whatsapp?.ok ? `Enviada no WhatsApp ${r.whatsapp.destino}` : r.whatsapp?.ok === false ? `WhatsApp não enviado: ${r.whatsapp.erro}` : 'Não enviada no WhatsApp'}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <a className="btn" href={r.url} target="_blank" rel="noreferrer"><FileDownIcon size={14} /> Abrir PDF</a>
            <button className="btn btn-ghost" onClick={onClose}>Fechar</button>
          </div>
        </div>
      )}
    </ModalBase>
  )
}

function primeiroDoMes() { const h = hoje(); return `${h.slice(0, 8)}01` }

export function RelatorioRecalculos() {
  const { show } = useToast()
  const [de, setDe] = useState(primeiroDoMes())
  const [ate, setAte] = useState(hoje())
  const [dados, setDados] = useState(null)
  const [aberto, setAberto] = useState(null)
  const [carregando, setCarregando] = useState(false)

  const carregar = () => {
    setCarregando(true)
    chamar('recalculos', { de, ate }).then(setDados).catch((e) => show(e.message)).finally(() => setCarregando(false))
  }
  useEffect(() => { carregar() }, [])

  const exportar = () => {
    const linhas = [['Empresa', 'CNPJ', 'Recálculos', 'Competências', 'Soma das guias', 'Último']]
    for (const e of dados.empresas) linhas.push([e.nome, e.cnpj, e.quantidade, e.competencias.join(' '), String(e.total_guias.toFixed(2)).replace('.', ','), dataBR(e.ultimo)])
    const csv = linhas.map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
    a.download = `recalculos-${de}-a-${ate}.csv`
    a.click()
  }

  const td = { padding: '6px 8px', borderTop: '1px solid var(--border)', fontSize: 12 }
  const total = dados?.empresas.reduce((s, e) => s + e.quantidade, 0) || 0

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16, marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'end', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <strong style={{ fontSize: 14, marginRight: 'auto' }}>Recálculos de guia por empresa {dados ? `(${total})` : ''}</strong>
        <label><span style={rotulo}>De</span><input type="date" style={campo} value={de} onChange={(e) => setDe(e.target.value)} /></label>
        <label><span style={rotulo}>Até</span><input type="date" style={campo} value={ate} onChange={(e) => setAte(e.target.value)} /></label>
        <button className="btn" onClick={carregar} disabled={carregando}><RefreshCwIcon size={14} /> {carregando ? 'Buscando…' : 'Buscar'}</button>
        <button className="btn" onClick={exportar} disabled={!dados?.empresas.length}><DownloadIcon size={14} /> CSV</button>
      </div>
      {!dados ? null : dados.empresas.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--text3)' }}>Nenhum recálculo no período.</div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr style={{ fontSize: 11, color: 'var(--text3)', textAlign: 'left' }}>
            <th style={{ padding: '4px 8px' }}>Empresa</th><th>Recálculos</th><th>Competências</th><th>Soma das guias</th><th>Último</th>
          </tr></thead>
          <tbody>
            {dados.empresas.map((e) => (
              <Fragment key={e.cliente_id}>
                <tr style={{ cursor: 'pointer' }} onClick={() => setAberto(aberto === e.cliente_id ? null : e.cliente_id)}>
                  <td style={td}>{e.nome}</td>
                  <td style={{ ...td, fontWeight: 700 }}>{e.quantidade}</td>
                  <td style={td}>{e.competencias.join(', ')}</td>
                  <td style={td}>{brl(e.total_guias)}</td>
                  <td style={td}>{dataBR(e.ultimo)}</td>
                </tr>
                {aberto === e.cliente_id && dados.recalculos.filter((r) => r.cliente_id === e.cliente_id).map((r) => (
                  <tr key={r.id} style={{ background: 'var(--surface2)' }}>
                    <td style={{ ...td, paddingLeft: 20, color: 'var(--text2)' }}>{dataBR(r.criado_em)} · {r.criado_por || ''}</td>
                    <td style={td}>{r.competencia}</td>
                    <td style={td}>pagar em {dataBR(r.data_consolidacao)}</td>
                    <td style={td}>{brl(r.total)}</td>
                    <td style={{ ...td, color: r.whatsapp_ok === false ? 'var(--danger)' : 'var(--text3)' }}>
                      {r.whatsapp_ok ? 'WhatsApp ok' : r.whatsapp_ok === false ? 'WhatsApp falhou' : '—'}
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
