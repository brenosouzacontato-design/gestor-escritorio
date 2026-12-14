import { useEffect, useMemo, useRef, useState } from 'react'
import { FileSignatureIcon, LandmarkIcon, SearchIcon, UploadIcon, ShieldCheckIcon, SendIcon, RefreshCwIcon, CopyIcon, Trash2Icon, FileCodeIcon, SettingsIcon, CheckCircleIcon, AlertTriangleIcon, InboxIcon } from 'lucide-react'
import { useStore } from '../../store'
import EmpresaCombobox from '../../components/EmpresaCombobox'
import { Modal, useToast } from '../../components/shared'
import { chamarNfse, listarLotes, listarNotas, listarNotasEmpresa, listarNotasNaoEmitidas, baixarXml, arquivoParaBase64, totais, enviarNfseWhatsapp } from './nfseApi'
import { baixarNfse } from '../painel/nfsePainelApi'
import TomadoresPanel from './TomadoresPanel'
import DataEmissaoModal from './DataEmissaoModal'
import ExtratoPanel from './ExtratoPanel'
import RecorrentesPanel from './RecorrentesPanel'
import { PERIODOS, intervalo, dataDaNota, noPeriodo, buscaNota, buscaPix, pixSemNota, limparNomeResposta } from './periodo'
import { chavePainelPorId, urlPublica } from '../../lib/linksPublicos'

// Emissão de NFS-e pela API da Sefin Nacional, por empresa. Ver docs/nfse-emissao.md.
// Tudo que grava passa pela function nfse (login conferido no servidor); a tela só lê do Supabase.

const brl = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
const valorBR = (v) => (v === null || v === undefined ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '')
const cpfFmt = (c) => (c && c.length === 11 ? `${c.slice(0, 3)}.${c.slice(3, 6)}.${c.slice(6, 9)}-${c.slice(9)}`
  : c && c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c || '')
const hoje = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10)

const COR_STATUS = {
  pronto: ['var(--ok-dim)', 'var(--ok)'],
  pendente: ['var(--warn-dim)', 'var(--warn)'],
  invalido: ['var(--danger-dim)', 'var(--danger)'],
  autorizada: ['var(--ok)', '#fff'],
  rejeitada: ['var(--danger-dim)', 'var(--danger)'],
  indeterminada: ['var(--warn-dim)', 'var(--warn)'],
  enviada: ['var(--warn-dim)', 'var(--warn)'],
  numero_reservado: ['var(--surface3)', 'var(--text2)'],
  cancelada: ['var(--surface3)', 'var(--text3)'],
  substituida: ['var(--surface3)', 'var(--text3)'],
  ja_emitida: ['var(--surface3)', 'var(--ok)'],
  complementar: ['var(--info-dim)', 'var(--info)'],
}
const EDITAVEL = (n) => n.estado === 'importada' || n.estado === 'validada'

// Situação mostrada na tela. "Já emitida" e "Complementar?" vêm da validação no servidor (inclusive
// contra as notas do Ambiente Nacional emitidas fora do gestor) e travam a emissão.
const JA_EMITIDA = 'Já emitida:'
const COMPLEMENTAR = 'Complementar?'
function situacao(n) {
  if (!EDITAVEL(n)) return n.estado
  if (n.erros.some((e) => e.startsWith(JA_EMITIDA))) return 'ja_emitida'
  if (n.erros.some((e) => e.startsWith(COMPLEMENTAR))) return 'complementar'
  return n.status_validacao
}
const ROTULO = { pronto: 'pronta', pendente: 'falta dado', invalido: 'com erro', ja_emitida: 'já emitida', complementar: 'decidir', autorizada: 'emitida', rejeitada: 'rejeitada', indeterminada: 'sem resposta', enviada: 'enviando', numero_reservado: 'reservada', cancelada: 'cancelada', substituida: 'substituída' }

// Trecho útil da mensagem da validação ("… já tem NFS-e nº 12 de R$ 2.500,00 (…)"), sem a instrução
const anteriorDe = (n, prefixo) => (n.erros.find((e) => e.startsWith(prefixo)) || '')
  .slice(prefixo.length).replace(/\s*(Se faltar só a diferença|Remova do lote|O valor já emitido cobre|Confira com).*$/, '').trim()
// Valor da diferença sugerida na "Complementar?" (null quando o já emitido cobre a nota)
const diferencaDe = (n) => ((n.erros.find((e) => e.startsWith(COMPLEMENTAR)) || '').match(/mude o valor para (R\$\s?[\d.,]+)/) || [])[1] || null

// "E0234 — texto longo da Sefin → explicação | E0160 — …" → [{ codigo, curto, completo }]
function errosSefin(msg) {
  return String(msg || '').split(' | ').filter(Boolean).map((parte) => {
    const m = parte.match(/^([A-Z]+\d+|HTTP \d+) — ([\s\S]*?)(?: → ([\s\S]*))?$/)
    if (!m) return { codigo: '', curto: parte, completo: '' }
    return { codigo: m[1], curto: m[3] || m[2], completo: m[3] ? m[2] : '' }
  })
}

// Erro da Sefin em uma linha por código (explicação do gestor); o texto original fica recolhido
function MensagemSefin({ texto, cor }) {
  const erros = errosSefin(texto)
  const completos = erros.filter((e) => e.completo)
  return (
    <div style={{ color: cor, lineHeight: 1.4 }}>
      {erros.map((e, i) => <div key={i}>{e.codigo && <b>{e.codigo} · </b>}{e.curto}</div>)}
      {completos.length > 0 && (
        <details style={{ marginTop: 2 }}>
          <summary style={{ ...suave, cursor: 'pointer' }}>texto da Sefin</summary>
          {completos.map((e, i) => <div key={i} style={{ ...suave, marginTop: 2 }}>{e.codigo} — {e.completo}</div>)}
        </details>
      )}
    </div>
  )
}

// Abas da conferência: o que fazer com cada nota
const ABAS = [
  ['', 'Todas', () => true],
  ['pix', 'PIX sem nota', () => false],
  ['pronto', 'Prontas', (n) => situacao(n) === 'pronto'],
  ['pendente', 'Falta dado', (n) => situacao(n) === 'pendente'],
  ['decidir', 'Precisa decidir', (n) => ['complementar', 'ja_emitida'].includes(situacao(n)) && !n.ciente_em],
  ['invalido', 'Com erro', (n) => situacao(n) === 'invalido'],
  ['emitidas', 'Emitidas', (n) => n.estado === 'autorizada'],
  ['problema', 'Rejeitadas / sem resposta', (n) => ['rejeitada', 'indeterminada', 'enviada'].includes(n.estado)],
  ['ciente', 'Já emitidas (cliente ciente)', (n) => !!n.ciente_em && EDITAVEL(n)],
]
const DICA_ABA = {
  pix: 'PIX recebidos que ainda não viraram nota. Use "Criar nota" na linha: ela entra num lote para conferir e emitir.',
  atencao: 'Falta dado, tem erro, precisa de decisão, foi recusada ou ficou sem resposta.',
  pronto: 'Conferidas e prontas. Use "Emitir" para mandar todas (ou só as que você marcar).',
  pendente: 'Falta algum dado (borda tracejada). Preencha na própria linha ou espere o cliente completar no painel.',
  decidir: 'O paciente já tem NFS-e parecida. Escolha em cada linha: emitir só a diferença, emitir o valor cheio (é outro serviço) ou remover do lote.',
  invalido: 'Algum dado está errado (CPF, data, valor…). Corrija na linha.',
  problema: 'A Sefin recusou ou não respondeu. Rejeitada: copie para corrigir. Sem resposta: reconsulte.',
  ciente: 'O cliente confirmou no painel que estas já tinham sido emitidas. Pode remover do lote.',
}
// Campo da tabela → nome usado nas pendências da validação
const PENDENCIA = { nome: 'Nome', cpf: 'CPF', data: 'Data', valor: 'Valor', descricao: 'Descrição', endereco: 'Endereço' }

function Pill({ tipo, children }) {
  const [bg, cor] = COR_STATUS[tipo] || ['var(--surface2)', 'var(--text3)']
  return <span style={{ background: bg, color: cor, borderRadius: 99, padding: '2px 8px', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{children}</span>
}

function AmbienteBadge({ ambiente, grande = false }) {
  const prod = ambiente === 'producao'
  return (
    <span style={{
      background: prod ? 'var(--danger)' : 'var(--warn-dim)', color: prod ? '#fff' : 'var(--warn)',
      border: prod ? 'none' : '1px solid var(--warn)', borderRadius: 6, fontWeight: 800, letterSpacing: '.04em',
      padding: grande ? '10px 16px' : '4px 10px', fontSize: grande ? 18 : 12, display: 'inline-block',
    }}>{prod ? 'PRODUÇÃO' : 'HOMOLOGAÇÃO'}</span>
  )
}

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: 16, marginBottom: 14 }
const titulo = { fontSize: 14, fontWeight: 700, color: 'var(--text1)', margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: 8 }
const suave = { color: 'var(--text3)', fontSize: 12 }

// ---------------------------------------------------------------- configuração da empresa e certificado

function Configuracao({ clienteId, status, onAtualizado }) {
  const { show } = useToast()
  const emp = status.empresa
  const [aberto, setAberto] = useState(!status.configurada)
  const [form, setForm] = useState({ serie_dps: emp?.serie_dps || '900', regra_competencia: emp?.regra_competencia || 'mes_do_atendimento', ambiente: emp?.ambiente || 'homologacao', whatsapp_origem: emp?.whatsapp_origem || '', descricao_padrao: emp?.descricao_padrao || '' })
  // Simples Nacional no leiaute da NT 009 (obrigatórios para ME/EPP ou opção pendente)
  const sp0 = emp?.servico_padrao || {}
  const [simples, setSimples] = useState({
    regApIBSCBSSN: sp0.regApIBSCBSSN || '', cAtvSN: sp0.cAtvSN || '',
    cNBS: sp0.cNBS || '', cIndOp: sp0.cIndOp || '', CST: sp0.CST || '', cClassTrib: sp0.cClassTrib || '',
  })
  const faltaIbsCbs = status.configurada && (!sp0.cIndOp || !sp0.CST || !sp0.cClassTrib)
  const optanteSimples = ['3', '4'].includes(emp?.gabarito?.op_simp_nac)
  const faltaSimples = optanteSimples && (!emp?.servico_padrao?.regApIBSCBSSN || !emp?.servico_padrao?.cAtvSN)
  const [gabarito, setGabarito] = useState(null)
  const [pfx, setPfx] = useState(null)
  const [senha, setSenha] = useState('')
  const [salvando, setSalvando] = useState(false)

  useEffect(() => { setAberto(!status.configurada) }, [clienteId, status.configurada])

  async function salvarEmpresa() {
    if (form.ambiente === 'producao' && emp?.ambiente !== 'producao'
      && !window.confirm('Mudar para PRODUÇÃO: as próximas notas emitidas serão notas fiscais reais. Confirmar?')) return
    setSalvando(true)
    try {
      const dados = { cliente_id: clienteId, ...form, servico_padrao: simples }
      if (gabarito) dados.gabarito_xml = await gabarito.text()
      onAtualizado(await chamarNfse('salvar_empresa', dados))
      setGabarito(null)
      show('Configuração salva')
      setAberto(false)
    } catch (e) { show(e.message) } finally { setSalvando(false) }
  }

  async function salvarCertificado() {
    if (!pfx || !senha) { show('Escolha o arquivo .pfx e digite a senha'); return }
    setSalvando(true)
    try {
      onAtualizado(await chamarNfse('salvar_certificado', { cliente_id: clienteId, pfx_base64: await arquivoParaBase64(pfx), senha }))
      setPfx(null)
      setSenha('')
      show('Certificado salvo (cifrado no servidor)')
    } catch (e) { show(e.message) } finally { setSalvando(false) }
  }

  const cert = status.certificado
  const tudoCerto = status.configurada && cert && !cert.bloqueios.length && !faltaIbsCbs && !faltaSimples
  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {tudoCerto
          ? <span style={{ color: 'var(--ok)', fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}><CheckCircleIcon size={15} /> Pronta para emitir
            <span style={{ ...suave, fontWeight: 400 }}>· certificado válido até {dataBR(cert.valido_ate)}</span></span>
          : <span style={{ color: 'var(--danger)', fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}><AlertTriangleIcon size={15} /> {status.configurada ? 'Falta ajustar a configuração' : 'Empresa ainda não configurada'}</span>}
        {status.configurada && aberto && (
          <span style={{ ...suave, flexBasis: '100%' }}>
            CNPJ {emp.cnpj} · município {emp.codigo_municipio} · serviço {emp.servico_padrao?.cTribNac} · série DPS {emp.serie_dps}
            {' · '}competência padrão: {emp.regra_competencia === 'mes_da_emissao' ? 'data da emissão' : 'data do atendimento'}
            {optanteSimples && emp.servico_padrao?.cAtvSN && <>{' · '}Simples: IBS/CBS {emp.servico_padrao.regApIBSCBSSN}, atividade {emp.servico_padrao.cAtvSN}</>}
          </span>
        )}
        {faltaIbsCbs && (
          <div style={{ flexBasis: '100%', color: 'var(--danger)', fontSize: 12 }}>
            Falta informar IBS/CBS (cIndOp, CST e cClassTrib), obrigatório para competência a partir de 10/2026. Clique em Editar.
          </div>
        )}
        {faltaSimples && (
          <div style={{ flexBasis: '100%', color: 'var(--danger)', fontSize: 12 }}>
            Falta informar o regime de IBS/CBS e a atividade do Simples Nacional (obrigatórios no leiaute novo da NFS-e). Clique em Editar.
          </div>
        )}
        <button className="btn btn-ghost" style={{ marginLeft: 'auto' }} onClick={() => setAberto((a) => !a)}><SettingsIcon size={14} /> {aberto ? 'Fechar' : 'Configuração'}</button>
      </div>

      {(aberto || !tudoCerto || cert?.alertas.length > 0) && <div style={{ marginTop: 10, fontSize: 13 }}>
        <ShieldCheckIcon size={14} style={{ verticalAlign: -2, marginRight: 6, color: cert && !cert.bloqueios.length ? 'var(--ok)' : 'var(--danger)' }} />
        {cert
          ? <>Certificado: <b>{cert.titular}</b> · válido até {dataBR(cert.valido_ate)} ({cert.dias_restantes} dias)</>
          : <span style={{ color: 'var(--danger)' }}>Sem certificado A1 cadastrado</span>}
        {cert && [...cert.bloqueios, ...cert.alertas].map((m) => <div key={m} style={{ color: cert.bloqueios.includes(m) ? 'var(--danger)' : 'var(--warn)' }}>{m}</div>)}
      </div>}

      {aberto && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16, marginTop: 14 }}>
          <div>
            <div className="form-field">
              <label className="form-label">XML de uma NFS-e já emitida (gabarito){status.configurada ? ' — só se quiser trocar' : ''}</label>
              <input type="file" accept=".xml" onChange={(e) => setGabarito(e.target.files[0] || null)} />
              <div style={suave}>Baixe no portal da NFS-e uma nota desta empresa. Dela vêm regime, código do serviço e tributação.</div>
            </div>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label">Série da DPS</label>
                <input value={form.serie_dps} onChange={(e) => setForm({ ...form, serie_dps: e.target.value })} />
              </div>
              <div className="form-field">
                <label className="form-label">Ambiente</label>
                <select value={form.ambiente} onChange={(e) => setForm({ ...form, ambiente: e.target.value })}>
                  <option value="homologacao">Homologação (testes)</option>
                  <option value="producao">Produção (nota real)</option>
                </select>
              </div>
            </div>
            {optanteSimples && (
              <div className="form-row">
                <div className="form-field">
                  <label className="form-label">IBS/CBS no Simples (regApIBSCBSSN)</label>
                  <select value={simples.regApIBSCBSSN} onChange={(e) => setSimples({ ...simples, regApIBSCBSSN: e.target.value })}>
                    <option value="">— escolher —</option>
                    <option value="1">1 - IBS e CBS apurados pelo SN</option>
                    <option value="2">2 - CBS pelo SN e IBS pelo regime regular</option>
                    <option value="3">3 - IBS e CBS pelo regime regular</option>
                  </select>
                </div>
                <div className="form-field">
                  <label className="form-label">Atividade no Simples (cAtvSN)</label>
                  <select value={simples.cAtvSN} onChange={(e) => setSimples({ ...simples, cAtvSN: e.target.value })}>
                    <option value="">— escolher —</option>
                    <option value="7">7 - Serviços exclusivamente do Anexo III</option>
                    <option value="8">8 - Serviços contábeis com ISS fixo (Anexo III)</option>
                    <option value="9">9 - Sujeitos ao Fator R (Anexo III ou V)</option>
                    <option value="10">10 - Transporte municipal de passageiros (Anexo III)</option>
                    <option value="11">11 - Locação de bens móveis e outras sem ISS (Anexo III)</option>
                    <option value="12">12 - Construção civil 7.02/7.05 (Anexo III)</option>
                    <option value="13">13 - Construção civil 7.02/7.05 (Anexo IV)</option>
                    <option value="14">14 - Serviços do Anexo IV</option>
                    <option value="90">90 - Operações não tributadas</option>
                  </select>
                </div>
              </div>
            )}
            <div style={{ ...suave, margin: '4px 0 6px' }}>IBS/CBS (Reforma Tributária) — tabelas no portal da NFS-e, Anexos VII e VIII</div>
            <div className="form-row">
              {[['cNBS', 'NBS do serviço', '123012300'], ['cIndOp', 'Indicador da operação (cIndOp)', '030101'],
                ['CST', 'CST', '200'], ['cClassTrib', 'cClassTrib', '200029']].map(([campo, rotulo, exemplo]) => (
                <div className="form-field" key={campo}>
                  <label className="form-label">{rotulo}</label>
                  <input value={simples[campo]} placeholder={`ex.: ${exemplo}`} onChange={(e) => setSimples({ ...simples, [campo]: e.target.value })} />
                </div>
              ))}
            </div>
            <div className="form-field">
              <label className="form-label">Competência padrão</label>
              <select value={form.regra_competencia} onChange={(e) => setForm({ ...form, regra_competencia: e.target.value })}>
                <option value="mes_do_atendimento">Data do atendimento</option>
                <option value="mes_da_emissao">Data da emissão</option>
              </select>
            </div>
            <div className="form-field">
              <label className="form-label">Descrição padrão do serviço</label>
              <input value={form.descricao_padrao} placeholder="ex.: Sessão de psicoterapia"
                onChange={(e) => setForm({ ...form, descricao_padrao: e.target.value })} />
              <div style={suave}>Usada quando nem a mensagem nem o cadastro do cliente trazem a descrição.</div>
            </div>
            <button className="btn btn-accent" disabled={salvando} onClick={salvarEmpresa}>Salvar configuração</button>
          </div>
          <div>
            <div className="form-field">
              <label className="form-label">Certificado A1 (.pfx)</label>
              <input type="file" accept=".pfx,.p12" onChange={(e) => setPfx(e.target.files[0] || null)} disabled={!status.configurada} />
            </div>
            <div className="form-field">
              <label className="form-label">Senha do certificado</label>
              <input type="password" autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} disabled={!status.configurada} />
            </div>
            <div style={{ ...suave, marginBottom: 10 }}>O arquivo e a senha são cifrados no servidor e nunca voltam para o navegador.</div>
            <button className="btn btn-accent" disabled={salvando || !status.configurada} onClick={salvarCertificado}>Salvar certificado</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- esperando o escritório

const dataHora = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

// Agrupa as notas não emitidas por lote: prontas (dá para emitir), com dado faltando, e quantas o
// cliente mexeu no painel. "Já emitida" sem decisão fica de fora (o cliente ou o escritório decide no lote).
function resumirNaoEmitidas(notas, lotes) {
  const porLote = new Map()
  for (const n of notas) {
    if ((n.erros || []).some((e) => e.startsWith(JA_EMITIDA))) continue
    const r = porLote.get(n.lote_id) || { loteId: n.lote_id, prontas: 0, faltam: 0, valorProntas: 0, doCliente: 0 }
    if (n.estado === 'validada' || n.status_validacao === 'pronto') { r.prontas += 1; r.valorProntas += Number(n.valor) || 0 } else r.faltam += 1
    if (n.observacao_cliente) r.doCliente += 1
    porLote.set(n.lote_id, r)
  }
  const ordem = new Map(lotes.map((l, i) => [l.id, i]))
  return [...porLote.values()]
    .map((r) => ({ ...r, lote: lotes.find((l) => l.id === r.loteId) || null }))
    .sort((a, b) => (ordem.get(a.loteId) ?? 999) - (ordem.get(b.loteId) ?? 999))
}

// Aviso no topo: o que o cliente respondeu no painel (PIX identificados) e as notas que ficaram
// paradas em lotes (a tela abre no lote mais recente; as antigas não apareciam).
function AvisoEsperando({ esperando, lotes, loteAtual, onConferirRespostas, onAbrirLote, onVerTodas }) {
  if (!esperando) return null
  const grupos = resumirNaoEmitidas(esperando.notas || [], lotes)
  if (!esperando.respondidos && !grupos.length) return null
  const linha = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, background: 'var(--warn-dim)', fontSize: 13 }
  return (
    <div style={{ ...card, borderColor: 'var(--warn)' }}>
      <h3 style={titulo}><InboxIcon size={16} /> Esperando o escritório</h3>
      <div style={{ display: 'grid', gap: 8 }}>
        {esperando.respondidos > 0 && (
          <div style={linha}>
            <span><b>{esperando.respondidos}</b> PIX que o cliente identificou no painel ({brl(esperando.valorRespondidos)}): confira e crie as notas</span>
            <button className="btn btn-accent" style={{ marginLeft: 'auto' }} onClick={onConferirRespostas}>Conferir respostas</button>
          </div>
        )}
        {grupos.length > 1 && (
          <div style={linha}>
            <span>Notas de {grupos.length} lotes sem emitir: <b>{grupos.reduce((s, g) => s + g.prontas, 0)}</b> pronta(s) ({brl(grupos.reduce((s, g) => s + g.valorProntas, 0))}) · <b>{grupos.reduce((s, g) => s + g.faltam, 0)}</b> com dado faltando</span>
            <button className="btn btn-accent" style={{ marginLeft: 'auto' }} onClick={onVerTodas}>Ver todas juntas</button>
          </div>
        )}
        {grupos.length === 1 && grupos.map((g) => (
          <div key={g.loteId} style={linha}>
            <span>
              Lote {g.lote ? `${dataHora(g.lote.criado_em)} · ${g.lote.descricao || g.lote.origem}` : 'sem nome'}:{' '}
              {g.prontas > 0 && <><b>{g.prontas}</b> pronta(s) para emitir ({brl(g.valorProntas)})</>}
              {g.prontas > 0 && g.faltam > 0 && ' · '}
              {g.faltam > 0 && <><b>{g.faltam}</b> com dado faltando</>}
              {g.doCliente > 0 && <> · {g.doCliente} com recado do cliente</>}
            </span>
            {g.loteId === loteAtual
              ? <span style={{ ...suave, marginLeft: 'auto' }}>lote aberto abaixo</span>
              : <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => onAbrirLote(g.loteId)}>Abrir lote</button>}
          </div>
        ))}
      </div>
    </div>
  )
}

// PIX que ainda não virou nota, na mesma tabela das notas (visão por período)
function LinhaPix({ l, ocupado, onCriar }) {
  const r = l.pedido?.resposta
  const doc = r?.nome ? r.cpf : l.sugerido?.cpf
  const td = { padding: '5px 8px' }
  return (
    <tr style={{ background: 'var(--warn-dim)', borderBottom: '1px solid var(--border)', verticalAlign: 'top' }}>
      <td />
      <td style={{ padding: '8px 6px' }}><Pill tipo="pendente">PIX sem nota</Pill></td>
      <td style={td}><b>{(r?.nome ? limparNomeResposta(r.nome) : l.sugerido?.nome || l.nomeExtrato) || 'Não identificado'}</b><div style={suave}>{cpfFmt(doc)}</div></td>
      <td style={td}>{dataBR(l.dataPix)}</td>
      <td style={{ ...td, textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>{valorBR(l.valor)}</td>
      <td style={{ ...td, ...suave }}>No extrato: {l.descricao}</td>
      <td style={{ padding: 6 }}>
        <div style={{ color: 'var(--warn)', fontWeight: 600 }}>
          {r?.nao_servico ? 'Cliente disse que não é atendimento'
            : r ? `Cliente respondeu em ${dataBR(l.pedido.respondidoEm)}: falta criar a nota`
              : l.pedido ? `Aguardando o cliente desde ${dataBR(l.pedido.em)}`
                : l.sugerido ? 'Falta conferir e criar a nota' : 'Falta dizer quem pagou'}
        </div>
        {r?.observacao && <div style={suave}>{r.observacao}</div>}
        <button className={`btn ${r?.nome ? 'btn-accent' : ''}`} style={{ marginTop: 6 }} disabled={ocupado} onClick={onCriar}>{r?.nao_servico ? 'Conferir' : 'Criar nota'}</button>
      </td>
      <td />
    </tr>
  )
}

// ---------------------------------------------------------------- página

// clienteFixo: aberta dentro da aba da empresa (EmpresaAbaPage) — sem trocar de
// empresa e sem mexer na empresa lembrada da tela Emitir NFS-e.
export default function NfseEmissaoPage({ clienteFixo = null } = {}) {
  const { show } = useToast()
  const clientes = useStore((s) => s.clientes)
  const empresas = useMemo(() => [...clientes].filter((c) => c.ativo !== false).sort((a, b) => a.nome.localeCompare(b.nome)), [clientes])
  const [clienteId, setClienteId] = useState(() => clienteFixo || localStorage.getItem('nfse-cliente') || '')
  const [status, setStatus] = useState(null)
  const [lotes, setLotes] = useState([])
  const [loteId, setLoteId] = useState('')
  const [carregadas, setNotas] = useState([])
  const [selecionadas, setSelecionadas] = useState(() => new Set())
  const [texto, setTexto] = useState('')
  const [perguntarData, setPerguntarData] = useState(null) // { arquivo | null }: escolhendo a data antes de gerar o lote
  const [compMassa, setCompMassa] = useState('')
  const [filtro, setFiltro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [progresso, setProgresso] = useState('')
  const [confirmar, setConfirmar] = useState(false)
  const [previa, setPrevia] = useState(null)
  const [extratoAberto, setExtratoAberto] = useState(false)
  const [extratoPendentes, setExtratoPendentes] = useState(false) // abrir o extrato já nos pendentes
  const [extratoFoco, setExtratoFoco] = useState(null) // PIX escolhido na visão por período ("Criar nota")
  const [modo, setModo] = useState('periodo') // 'periodo' (todos os lotes) | 'lote'
  const [periodo, setPeriodo] = useState('tres')
  const [datas, setDatas] = useState(() => intervalo('tres', hoje()))
  const [base, setBase] = useState('atendimento') // data usada no filtro: atendimento | competencia
  const [busca, setBusca] = useState('')
  const [pix, setPix] = useState([]) // PIX guardados ainda sem nota
  const pedidoNotas = useRef(0) // só a leitura mais recente vale (troca rápida de empresa, modo ou lote)
  const pedidoPix = useRef(0)
  const [esperando, setEsperando] = useState(null) // { respondidos, valorRespondidos, notas }

  const ambiente = status?.empresa?.ambiente
  const podeEmitir = status?.configurada && status.certificado && !status.certificado.bloqueios.length

  async function carregarStatus(id = clienteId) {
    if (!id) return
    try { setStatus(await chamarNfse('status', { cliente_id: id })) } catch (e) { show(e.message) }
  }

  async function carregarLotes(selecionar) {
    if (!clienteId || !ambiente) { setLotes([]); return }
    const l = await listarLotes(clienteId, ambiente)
    setLotes(l)
    const alvo = selecionar || (l.some((x) => x.id === loteId) ? loteId : l[0]?.id || '')
    setLoteId(alvo)
  }

  async function carregarNotas() {
    const vez = ++pedidoNotas.current
    if (modo === 'lote' ? !loteId : !clienteId || !ambiente) { setNotas([]); return }
    const n = modo === 'lote' ? await listarNotas(loteId) : await listarNotasEmpresa(clienteId, ambiente)
    if (vez !== pedidoNotas.current) return
    setNotas(n)
    // Seleção vale para notas ainda editáveis (competência em massa); a emissão usa só as prontas
    setSelecionadas((s) => new Set([...s].filter((x) => n.some((y) => y.id === x && EDITAVEL(y)))))
  }

  useEffect(() => {
    if (!clienteFixo) localStorage.setItem('nfse-cliente', clienteId)
    setStatus(null); setLotes([]); setLoteId(''); setNotas([]); setPix([]); setBusca(''); setFiltro(''); setSelecionadas(new Set()); setExtratoAberto(false); setExtratoFoco(null)
    carregarStatus(clienteId)
  }, [clienteId])
  useEffect(() => { carregarLotes().catch((e) => show(e.message)) }, [clienteId, ambiente])
  useEffect(() => { carregarNotas().catch((e) => show(e.message)) }, [clienteId, ambiente, modo, modo === 'lote' ? loteId : ''])

  // PIX guardados que ainda não viraram nota: não estão em lote nenhum, só aparecem por aqui
  async function carregarPix() {
    const vez = ++pedidoPix.current
    if (!clienteId || !ambiente) { setPix([]); return }
    try {
      const r = await chamarNfse('extrato_pendentes', { cliente_id: clienteId })
      if (vez === pedidoPix.current) setPix((r.lancamentos || []).filter(pixSemNota))
    } catch (e) { if (vez === pedidoPix.current) { setPix([]); show(`PIX sem nota não carregados: ${e.message}`) } }
  }
  useEffect(() => { carregarPix() }, [clienteId, ambiente])
  // O que está marcado é sempre o que está à vista: trocou o recorte, desmarca
  useEffect(() => { setSelecionadas(new Set()) }, [modo, loteId, datas, base, busca])

  const rolar = (id) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }), 50)
  function abrirLote(id) { setModo('lote'); setLoteId(id); setBusca(''); setFiltro('') }
  function escolherPeriodo(p) { setPeriodo(p); setDatas(intervalo(p, hoje())) }
  function verTodas() { setModo('periodo'); escolherPeriodo('tudo'); setBusca(''); setFiltro('abertas'); rolar('nfse-conferir') }
  function criarNotaDoPix(l) { setExtratoFoco(l.lancamentoId); setExtratoPendentes(true); setExtratoAberto(true); rolar('nfse-importar') }
  function fecharExtrato() { setExtratoAberto(false); setExtratoPendentes(false); setExtratoFoco(null); carregarEsperando(); carregarPix() }
  async function irParaLoteNovo(id) { abrirLote(id); await carregarLotes(id); carregarPix(); rolar('nfse-conferir') }

  // O que o cliente respondeu no painel e as notas paradas em lotes antigos (aviso no topo)
  async function carregarEsperando() {
    if (!clienteId || !ambiente) { setEsperando(null); return }
    const [extrato, naoEmitidas] = await Promise.all([
      chamarNfse('extrato_pendentes', { cliente_id: clienteId, so_contar: true }).catch(() => null),
      listarNotasNaoEmitidas(clienteId, ambiente).catch(() => []),
    ])
    setEsperando({ respondidos: extrato?.respondidos || 0, valorRespondidos: extrato?.valorRespondidos || 0, notas: naoEmitidas })
  }
  useEffect(() => { carregarEsperando() }, [clienteId, ambiente, lotes, carregadas])

  async function acao(fn, msgOk) {
    setOcupado(true)
    try {
      const r = await fn()
      if (msgOk) show(msgOk)
      return r
    } catch (e) { show(e.message) } finally { setOcupado(false) }
  }

  // A data das notas é sempre perguntada antes de gerar o lote
  function comData(dataEmissao) {
    const { arquivo } = perguntarData
    setPerguntarData(null)
    return arquivo ? importarPlanilha(arquivo, dataEmissao) : importarTexto(dataEmissao)
  }

  async function importarTexto(dataEmissao) {
    const r = await acao(() => chamarNfse('importar', { cliente_id: clienteId, texto, data_emissao: dataEmissao }), 'Mensagens importadas')
    if (r) { setTexto(''); await irParaLoteNovo(r.lote_id) }
  }

  async function importarPlanilha(arquivo, dataEmissao) {
    const r = await acao(async () => chamarNfse('importar', { cliente_id: clienteId, planilha_base64: await arquivoParaBase64(arquivo), nome_arquivo: arquivo.name, data_emissao: dataEmissao }), 'Planilha importada')
    if (r) await irParaLoteNovo(r.lote_id)
  }

  async function editar(nota, campo, valor) {
    const atual = { cpf: cpfFmt(nota.cpf), data: dataBR(nota.data), competencia: dataBR(nota.competencia), valor: valorBR(nota.valor) }[campo] ?? (nota[campo] || '')
    if (valor === atual) return
    await acao(() => chamarNfse('editar', { nota_id: nota.id, campos: { [campo]: valor } }))
    await carregarNotas()
  }

  async function aplicarCompetencia(valor) {
    if (!selecionadas.size) { show('Selecione as notas (caixinha à esquerda) antes'); return }
    await acao(() => chamarNfse('competencia', { nota_ids: [...selecionadas], competencia: valor }),
      valor ? `Competência ${valor} aplicada` : 'Competência padrão restaurada')
    await carregarNotas()
  }

  async function emitirSelecionadas() {
    setConfirmar(false)
    const fila = alvoEmissao.map((n) => n.id)
    const conta = { autorizada: 0, rejeitada: 0, indeterminada: 0, pulada: 0, whatsapp: 0, semWhatsapp: '' }
    setOcupado(true)
    try {
      for (const [i, id] of fila.entries()) {
        setProgresso(`Emitindo ${i + 1} de ${fila.length}…`)
        try {
          let r
          try {
            r = await chamarNfse('emitir', { nota_id: id, ambiente })
          } catch (e) {
            // Nota parecida com outra já emitida: só segue se o usuário confirmar, nota por nota
            if (!e.message.startsWith('Possível nota repetida')) throw e
            if (!window.confirm(`${e.message}\n\nEmitir mesmo assim? (Cancelar = pular esta nota)`)) { conta.pulada++; continue }
            r = await chamarNfse('emitir', { nota_id: id, ambiente, confirmar_repetida: true })
          }
          conta[r.resultado.estado] = (conta[r.resultado.estado] || 0) + 1
          if (r.resultado.estado === 'autorizada' && ambiente === 'producao') {
            const entrega = await enviarNfseWhatsapp(id)
            if (entrega.ok) conta.whatsapp++
            else conta.semWhatsapp = entrega.texto
          }
        } catch (e) {
          show(`Emissão interrompida: ${e.message}`)
          break
        }
        await carregarNotas()
        await new Promise((ok) => setTimeout(ok, 1500)) // uma nota por vez, com intervalo
      }
    } finally {
      setOcupado(false)
      setProgresso(`Concluído: ${conta.autorizada} autorizada(s)${conta.rejeitada ? `, ${conta.rejeitada} rejeitada(s)` : ''}${conta.indeterminada ? `, ${conta.indeterminada} sem resposta` : ''}${conta.pulada ? `, ${conta.pulada} pulada(s) por parecer repetida` : ''}${conta.whatsapp ? ` · ${conta.whatsapp} enviada(s) no WhatsApp da empresa` : ''}${conta.semWhatsapp ? ` · ${conta.semWhatsapp}` : ''}`)
      setSelecionadas(new Set())
      await carregarNotas()
    }
  }

  async function marcarCancelada(nota) {
    const motivo = window.prompt(`NFS-e nº ${nota.numero_nfse || '?'} — ${nota.nome || ''}\n\nEla já foi cancelada no portal nacional? Informe o motivo para registrar aqui (some do painel do cliente e dos totais):`, 'Nota emitida em duplicidade')
    if (!motivo || !motivo.trim()) return
    await acao(() => chamarNfse('marcar_cancelada', { nota_id: nota.id, motivo }), 'Nota marcada como cancelada')
    await carregarNotas()
  }

  // Substituição pela Sefin: a nota nova (número novo) sai com a descrição corrigida e a original fica
  // como substituída. Cria a substituta no lote; ela é emitida como as outras.
  async function substituir(nota) {
    const descricao = window.prompt(`Substituir a NFS-e nº ${nota.numero_nfse || '?'} — ${nota.nome || ''}\n\nSai uma NFS-e nova (outro número) e esta fica como substituída. Descrição da nota nova:`, nota.descricao || '')
    if (descricao === null || !descricao.trim()) return
    const motivo = window.prompt('Motivo da substituição (vai na nota, mínimo de 15 caracteres):', 'Correção da descrição do serviço a pedido do tomador.')
    if (motivo === null) return
    await acao(() => chamarNfse('substituir', { nota_id: nota.id, campos: { descricao: descricao.trim() }, motivo }), 'Substituta criada no lote: confira e emita')
    await carregarNotas()
  }

  async function mandarWhatsapp(nota) {
    setOcupado(true)
    try { show(`NFS-e nº ${nota.numero_nfse || ''} ${(await enviarNfseWhatsapp(nota.id)).texto}`) } finally { setOcupado(false) }
  }

  async function reconsultar(nota) {
    await acao(() => chamarNfse('emitir', { nota_id: nota.id, ambiente }))
    await carregarNotas()
  }

  // Decisões da trava "Complementar?" / "Já emitida"
  async function decidir(nota, nomeAcao, extra, msgOk) {
    await acao(() => chamarNfse(nomeAcao, { nota_id: nota.id, ...extra }), msgOk)
    await carregarNotas()
  }

  async function verPrevia(nota) {
    const r = await acao(() => chamarNfse('previa', { nota_id: nota.id }))
    if (r) setPrevia(r)
  }

  const regra = status?.empresa?.regra_competencia
  const porPeriodo = modo === 'periodo'
  const diaDe = (n) => dataDaNota(n, base, regra)
  const achadas = carregadas.filter((n) => buscaNota(n, busca))
  const notas = porPeriodo
    ? achadas.filter((n) => noPeriodo(diaDe(n), datas)).sort((a, b) => diaDe(b).localeCompare(diaDe(a)) || String(b.criado_em).localeCompare(String(a.criado_em)))
    : achadas
  const pixAchados = porPeriodo ? pix.filter((l) => buscaPix(l, busca)) : []
  const pixVisiveis = pixAchados.filter((l) => noPeriodo(l.dataPix, datas)).sort((a, b) => b.dataPix.localeCompare(a.dataPix))
  const foraDoPeriodo = porPeriodo && busca.trim() ? achadas.length - notas.length + pixAchados.length - pixVisiveis.length : 0
  const nomeLote = new Map(lotes.map((l) => [l.id, `${dataHora(l.criado_em)} · ${l.descricao || l.origem}`]))
  const t = totais(notas)
  const abaAtual = ABAS.find(([id]) => id === filtro) || ABAS[0]
  // atencao e abertas não são abas: vêm do quadro do topo e de "Ver todas juntas"
  const precisam = notas.filter((n) => ['pendente', 'invalido', 'rejeitada', 'indeterminada', 'enviada', 'numero_reservado', 'complementar', 'ja_emitida'].includes(situacao(n)) && !n.ciente_em && !n.copiada_para)
  const visiveis = filtro === 'atencao' ? precisam : filtro === 'abertas' ? notas.filter(EDITAVEL) : notas.filter(abaAtual[2])
  const pixNaTabela = filtro === '' || filtro === 'pix' ? pixVisiveis : []
  const soma = (ns) => ns.reduce((s, n) => s + Number(n.valor || 0), 0)
  const prontas = notas.filter((n) => n.estado === 'validada')
  const editaveis = notas.filter(EDITAVEL)
  const marcadas = notas.filter((n) => selecionadas.has(n.id)) // para competência em massa
  const sel = marcadas.filter((n) => n.estado === 'validada') // o que de fato pode ser emitido
  const totalSel = sel.reduce((s, n) => s + Number(n.valor || 0), 0)
  const conta = (f, id) => (id === 'pix' ? pixVisiveis.length : notas.filter(f).length + (id === '' ? pixVisiveis.length : 0))
  // Sem nada marcado, "Emitir" manda todas as prontas
  const alvoEmissao = sel.length ? sel : prontas
  const totalAlvo = alvoEmissao.reduce((s, n) => s + Number(n.valor || 0), 0)
  const competencias = Object.entries(alvoEmissao.reduce((m, n) => {
    const c = n.competencia ? dataBR(n.competencia) : status?.empresa?.regra_competencia === 'mes_da_emissao' ? dataBR(hoje()) : dataBR(n.data)
    m[c] = (m[c] || 0) + 1
    return m
  }, {})).map(([c, q]) => `${c} (${q})`).join(', ')

  // Campo que falta fica com borda tracejada e "preencher", para completar ali mesmo
  const inp = (n, campo, valor, largura, extra = {}) => {
    if (!EDITAVEL(n)) { // já emitida ou enviada: só leitura, com o texto inteiro à vista
      const { width, minWidth, ...estilo } = extra.style || {}
      return <div title={extra.title} style={{ padding: '3px 6px', fontSize: 12, overflowWrap: 'anywhere', ...estilo }}>{valor}</div>
    }
    const falta = EDITAVEL(n) && n.pendencias.includes(PENDENCIA[campo])
    return (
      <input key={`${n.id}-${campo}-${valor}`} defaultValue={valor} disabled={!EDITAVEL(n) || ocupado}
        onBlur={(e) => editar(n, campo, e.target.value.trim())} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
        placeholder={falta ? 'preencher' : undefined} title={falta ? `Falta ${PENDENCIA[campo]}` : undefined}
        onFocus={(e) => { e.target.style.borderColor = 'var(--accent)' }} {...extra}
        style={{ minWidth: largura, padding: '3px 6px', fontSize: 12, borderRadius: 4, background: falta ? 'var(--surface)' : 'transparent',
          border: falta ? '1px dashed var(--warn)' : '1px solid transparent', display: 'block', ...(extra.style || {}) }} />
    )
  }

  return (
    <div className="page">
      <div className="section-hdr">
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text1)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <FileSignatureIcon size={18} /> Emitir NFS-e
          </h2>
          <p style={suave}>Escolha a empresa, importe os atendimentos, confira e emita.</p>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        {!clienteFixo && <EmpresaCombobox empresas={empresas} value={clienteId} onChange={setClienteId} placeholder="Escolher empresa..." style={{ flex: 1, minWidth: 260 }} />}
        {ambiente && <AmbienteBadge ambiente={ambiente} />}
        {status?.configurada && (
          <button className="btn" title="Link para o cliente ver e baixar todas as notas emitidas (Sistema Nacional), com PDF, XML e WhatsApp"
            onClick={async () => {
              try {
                const url = urlPublica({ notas: await chavePainelPorId(clienteId) })
                await navigator.clipboard.writeText(url)
                show('Link de todas as notas copiado')
              } catch (e) { show(`Não foi possível copiar o link: ${e.message}`) }
            }}>
            <CopyIcon size={14} /> Link: todas as notas
          </button>
        )}
      </div>

      {!clienteId && <div style={{ ...card, ...suave }}>Escolha a empresa para configurar ou emitir.</div>}
      {clienteId && status && <Configuracao clienteId={clienteId} status={status} onAtualizado={setStatus} />}
      {clienteId && <TomadoresPanel clienteId={clienteId} />}
      {status?.configurada && ambiente && <RecorrentesPanel clienteId={clienteId} ambiente={ambiente} onEmitida={() => { carregarLotes().catch(() => {}); carregarNotas().catch(() => {}) }} />}

      {status?.configurada && (
        <AvisoEsperando esperando={esperando} lotes={lotes} loteAtual={porPeriodo ? null : loteId}
          onConferirRespostas={() => { setExtratoFoco(null); setExtratoPendentes(true); setExtratoAberto(true); rolar('nfse-importar') }}
          onAbrirLote={(id) => { abrirLote(id); rolar('nfse-conferir') }} onVerTodas={verTodas} />
      )}

      {status?.configurada && (
        <div style={card} id="nfse-importar">
          <h3 style={titulo}><UploadIcon size={16} /> Importar atendimentos</h3>
          <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={texto ? 5 : 2}
            placeholder={'Cole aqui as mensagens do WhatsApp…\n\n[10:03, 13/10/2026] Fulana: Nome do Paciente\n123.456.789-09\nRua Tal 150\n22/01/26\nValor: 900,00\nDescrição do serviço'}
            style={{ fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12 }} />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-accent" disabled={ocupado || !texto.trim()} onClick={() => setPerguntarData({ arquivo: null })}>Ler mensagens</button>
            <span style={suave} title="Colunas: data, nome, cpf (ou cnpj), endereco, cep, descricao, valor">ou planilha:</span>
            <input type="file" accept=".xlsx,.xls,.csv" style={{ width: 'auto' }} disabled={ocupado}
              onChange={(e) => { const arquivo = e.target.files[0]; if (arquivo) setPerguntarData({ arquivo }); e.target.value = '' }} />
            {!extratoAberto && (
              <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => { setExtratoFoco(null); setExtratoPendentes(false); setExtratoAberto(true) }} title="Cada PIX recebido no extrato vira uma sugestão de nota">
                <LandmarkIcon size={14} /> Emitir pelo extrato bancário
              </button>
            )}
          </div>
          {extratoAberto && (
            <div style={{ marginTop: 12 }}>
              <ExtratoPanel key={`${clienteId}-${extratoFoco || extratoPendentes}`} clienteId={clienteId} abrirPendentes={extratoPendentes} foco={extratoFoco} onFechar={fecharExtrato}
                onLoteCriado={async (id) => { setExtratoAberto(false); setExtratoPendentes(false); setExtratoFoco(null); await irParaLoteNovo(id) }} />
            </div>
          )}
        </div>
      )}

      {status?.configurada && (lotes.length > 0 || pix.length > 0) && (
        <div style={card} id="nfse-conferir">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <h3 style={{ ...titulo, margin: 0 }}><SendIcon size={16} /> Conferir e emitir</h3>
            <div role="group" aria-label="Forma de ver as notas" style={{ display: 'flex', gap: 4 }}>
              {[['periodo', 'Por período'], ['lote', 'Por lote']].map(([id, r]) => (
                <button key={id} type="button" aria-pressed={modo === id} className={`btn ${modo === id ? 'btn-accent' : 'btn-ghost'}`} disabled={ocupado} onClick={() => { setModo(id); setFiltro('') }}>{r}</button>
              ))}
            </div>
            <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: 380, marginLeft: 'auto' }}>
              <SearchIcon size={14} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text3)' }} />
              <input value={busca} onChange={(e) => setBusca(e.target.value)} disabled={ocupado} aria-label="Procurar nota" placeholder="Nome, CPF/CNPJ, nº da nota ou valor" style={{ width: '100%', paddingLeft: 30 }} />
            </div>
            {!porPeriodo && <select value={loteId} disabled={ocupado} onChange={(e) => setLoteId(e.target.value)} style={{ width: 'auto', minWidth: 260, maxWidth: '100%' }} title="Lote (cada importação vira um lote)">
              {lotes.map((l) => <option key={l.id} value={l.id}>{new Date(l.criado_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {l.descricao || l.origem}</option>)}
            </select>}
            <button className="btn btn-icon btn-ghost" title="Atualizar" disabled={ocupado} onClick={() => { carregarNotas().catch((e) => show(e.message)); carregarPix() }}><RefreshCwIcon size={16} /></button>
          </div>

          {porPeriodo && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
              <select value={periodo} disabled={ocupado} aria-label="Período" onChange={(e) => escolherPeriodo(e.target.value)} style={{ width: 'auto' }}>
                {PERIODOS.map(([id, r]) => <option key={id} value={id}>{r}</option>)}
                {periodo === 'datas' && <option value="datas">Datas escolhidas</option>}
              </select>
              {[['de', 'De'], ['ate', 'até']].map(([c, r]) => (
                <label key={c} style={{ ...suave, display: 'flex', gap: 6, alignItems: 'center' }}>{r}
                  <input type="date" value={datas[c]} disabled={ocupado} onChange={(e) => { setPeriodo('datas'); setDatas({ ...datas, [c]: e.target.value }) }} style={{ width: 145 }} />
                </label>
              ))}
              <select value={base} disabled={ocupado} aria-label="Data usada no período" onChange={(e) => setBase(e.target.value)} style={{ width: 'auto' }}>
                <option value="atendimento">pela data do atendimento</option>
                <option value="competencia">pela competência</option>
              </select>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, marginBottom: 12 }}>
            {[
              ['emitidas', 'Emitidas', conta((n) => n.estado === 'autorizada'), t.emitido, 'var(--ok)'],
              ['pronto', 'Prontas para emitir', conta((n) => situacao(n) === 'pronto'), soma(notas.filter((n) => situacao(n) === 'pronto')), 'var(--accent)'],
              ['atencao', 'Precisam de atenção', precisam.length, soma(precisam), 'var(--danger)'],
              ...(porPeriodo ? [['pix', 'PIX sem nota', pixVisiveis.length, soma(pixVisiveis), 'var(--warn)']] : []),
            ].map(([id, r, q, v, cor]) => (
              <button key={id} type="button" aria-pressed={filtro === id} onClick={() => setFiltro(filtro === id ? '' : id)}
                style={{ textAlign: 'left', cursor: 'pointer', borderRadius: 8, padding: '8px 12px', background: filtro === id ? 'var(--surface2)' : 'transparent', border: `1px solid ${filtro === id ? 'var(--accent)' : 'var(--border)'}` }}>
                <div style={suave}>{r}</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: q ? cor : 'var(--text3)' }}>{q} <span style={{ fontSize: 12, fontWeight: 600 }}>{brl(v)}</span></div>
              </button>
            ))}
          </div>

          {foraDoPeriodo > 0 && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, background: 'var(--info-dim)', fontSize: 13, marginBottom: 10 }}>
              <span>Mais <b>{foraDoPeriodo}</b> resultado(s) desta busca fora do período.</span>
              <button className="btn" style={{ marginLeft: 'auto' }} disabled={ocupado} onClick={() => escolherPeriodo('tudo')}>Procurar em todo o período</button>
            </div>
          )}

          {/* Abas: o que fazer com cada nota */}
          {ABAS.filter(([id, , f]) => id && conta(f, id)).length > 1 && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            {ABAS.map(([id, rotulo, f]) => {
              const q = conta(f, id)
              if (id && !q) return null
              const ativa = filtro === id
              const alerta = ['pix', 'decidir', 'pendente', 'invalido', 'problema'].includes(id)
              return (
                <button key={id || 'todas'} type="button" onClick={() => setFiltro(id)}
                  style={{ fontSize: 12, fontWeight: 700, borderRadius: 99, padding: '5px 12px', cursor: 'pointer',
                    border: `1px solid ${ativa ? 'var(--accent)' : alerta ? 'var(--warn)' : 'var(--border)'}`,
                    background: ativa ? 'var(--accent)' : 'transparent', color: ativa ? '#fff' : alerta ? 'var(--warn)' : 'var(--text2)' }}>
                  {rotulo} <span style={{ opacity: 0.8 }}>{q}</span>
                </button>
              )
            })}
          </div>}
          {DICA_ABA[filtro] && <div style={{ ...suave, marginBottom: 10 }}>{DICA_ABA[filtro]}</div>}

          {/* Barra de emissão: só quando há o que emitir */}
          {editaveis.length > 0 && <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0', padding: '10px 12px', background: 'var(--surface2)', borderRadius: 8 }}>
            <button className="btn btn-accent" disabled={ocupado || !alvoEmissao.length || !podeEmitir}
              title={podeEmitir ? '' : 'Configure o certificado A1 antes'} onClick={() => setConfirmar(true)}
              style={{ fontSize: 13, padding: '8px 16px' }}>
              <SendIcon size={14} /> {sel.length ? `Emitir ${sel.length} marcada${sel.length === 1 ? '' : 's'}` : `Emitir ${prontas.length} pronta${prontas.length === 1 ? '' : 's'}`} · {brl(totalAlvo)}
            </button>
            <span style={suave}>{sel.length ? 'Só as marcadas que estão prontas.' : 'Marque na caixinha para emitir só algumas.'}</span>
            {marcadas.length > 0 && <button className="btn btn-ghost" onClick={() => setSelecionadas(new Set())}>Desmarcar ({marcadas.length})</button>}
          </div>}
          {progresso && <div style={{ fontWeight: 600, fontSize: 12, margin: '6px 0' }}>{progresso}</div>}

          {editaveis.length > 0 && <details style={{ marginBottom: 10 }}>
            <summary style={{ ...suave, cursor: 'pointer' }}>Mudar a competência das notas marcadas</summary>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
              <input value={compMassa} onChange={(e) => setCompMassa(e.target.value)} placeholder="mm/aaaa ou dd/mm/aaaa" style={{ width: 160 }} />
              <button className="btn" disabled={ocupado} onClick={() => aplicarCompetencia(compMassa.trim())}>Aplicar nas marcadas</button>
              <button className="btn" disabled={ocupado} onClick={() => aplicarCompetencia('')}>Voltar ao padrão</button>
              <span style={suave}>Padrão: {status.empresa.regra_competencia === 'mes_da_emissao' ? 'data da emissão' : 'data do atendimento'}</span>
            </div>
          </details>}

          <div className="tabela-rolagem">
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ color: 'var(--text3)', textAlign: 'left' }}>
                  <th style={{ padding: 6, borderBottom: '1px solid var(--border)' }}>
                    <input type="checkbox" style={{ width: 'auto' }} title="Marcar todas as visíveis ainda não emitidas"
                      checked={visiveis.some(EDITAVEL) && visiveis.filter(EDITAVEL).every((n) => selecionadas.has(n.id))}
                      onChange={(e) => setSelecionadas((s) => { const x = new Set(s); visiveis.filter(EDITAVEL).forEach((n) => (e.target.checked ? x.add(n.id) : x.delete(n.id))); return x })} />
                  </th>
                  {['Situação', 'Tomador', 'Atendimento / comp.', 'Valor', 'Serviço e endereço', 'Resultado', ''].map((h, i) => (
                    <th key={i} style={{ padding: '8px 6px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', fontWeight: 600, textAlign: h === 'Valor' ? 'right' : 'left' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visiveis.length === 0 && pixNaTabela.length === 0 && <tr><td colSpan={8} style={{ padding: 16, ...suave, textAlign: 'center' }}>{busca.trim() ? 'Nada encontrado com esta busca.' : filtro ? 'Nenhuma nota nesta aba.' : porPeriodo ? 'Nenhuma nota neste período.' : 'Nenhuma nota neste lote.'}</td></tr>}
                {pixNaTabela.map((l) => <LinhaPix key={`pix-${l.id}`} l={l} ocupado={ocupado} onCriar={() => criarNotaDoPix(l)} />)}
                {visiveis.map((n) => {
                  const tipo = situacao(n)
                  const fundo = { pendente: 'var(--warn-dim)', invalido: 'var(--danger-dim)', rejeitada: 'var(--danger-dim)', indeterminada: 'var(--warn-dim)', complementar: 'var(--info-dim)' }[tipo]
                  const padraoComp = status.empresa.regra_competencia === 'mes_da_emissao' ? 'data da emissão' : dataBR(n.data)
                  const dif = tipo === 'complementar' ? diferencaDe(n) : null
                  const outrosErros = n.erros.filter((e) => !e.startsWith(JA_EMITIDA) && !e.startsWith(COMPLEMENTAR))
                  return (
                    <tr key={n.id} style={{ background: fundo, borderBottom: '1px solid var(--border)', verticalAlign: 'top', opacity: n.ciente_em || n.estado === 'cancelada' || n.estado === 'substituida' || n.copiada_para ? 0.6 : 1 }}>
                      <td style={{ padding: 6 }}><input type="checkbox" style={{ width: 'auto' }} disabled={!EDITAVEL(n)} checked={selecionadas.has(n.id)}
                        onChange={(e) => setSelecionadas((s) => { const x = new Set(s); e.target.checked ? x.add(n.id) : x.delete(n.id); return x })} /></td>
                      <td style={{ padding: '8px 6px' }}><Pill tipo={tipo}>{ROTULO[tipo] || tipo.replace('_', ' ')}</Pill></td>
                      <td style={{ padding: 2, minWidth: 190 }}>
                        {inp(n, 'nome', n.nome, 190, { style: { width: '100%', fontWeight: 600 } })}
                        {inp(n, 'cpf', cpfFmt(n.cpf), 150, { title: 'CPF ou CNPJ', style: { width: '100%', color: 'var(--text3)', fontSize: 11.5 } })}
                      </td>
                      <td style={{ padding: 2 }}>
                        {inp(n, 'data', dataBR(n.data), 96, { title: 'Data do atendimento' })}
                        {inp(n, 'competencia', dataBR(n.competencia), 96, { placeholder: `comp. ${padraoComp}`, title: `Competência. Vazio = ${padraoComp}. Aceita dd/mm/aaaa ou mm/aaaa`, style: { color: 'var(--text3)', fontSize: 11.5 } })}
                      </td>
                      <td style={{ padding: 2 }}>{inp(n, 'valor', valorBR(n.valor), 84, { style: { minWidth: 84, width: 84, textAlign: 'right', fontWeight: 600 } })}</td>
                      <td style={{ padding: 2, minWidth: 220 }}>
                        {inp(n, 'descricao', n.descricao, 220, { style: { width: '100%' } })}
                        {inp(n, 'endereco', n.endereco, 220, { title: 'Endereço do tomador (com número e CEP)', style: { width: '100%', color: 'var(--text3)', fontSize: 11.5 } })}
                      </td>
                      <td style={{ padding: 6, minWidth: 220, maxWidth: 340 }}>
                        {n.estado === 'autorizada' && <>
                          <div style={{ color: 'var(--ok)', fontWeight: 700 }} title={n.chave_acesso ? `Chave de acesso: ${n.chave_acesso}` : undefined}>✔ NFS-e nº {n.numero_nfse || '?'}</div>
                          <a href="#" onClick={(e) => { e.preventDefault(); baixarNfse(clienteId, { id: n.id, numero: n.numero_nfse, chave: n.chave_acesso }, 'pdf', { incluirHomologacao: true }).catch((x) => show(x.message)) }}
                            title="DANFSe (NT 008/2026) gerado a partir do XML autorizado">PDF</a>{' · '}
                          <a href="#" onClick={(e) => { e.preventDefault(); baixarXml(n.id, 'xml_retorno').catch((x) => show(x.message)) }}>XML</a>{' · '}
                          {ambiente === 'producao' && <><a href="#" onClick={(e) => { e.preventDefault(); if (!ocupado) mandarWhatsapp(n) }} title="Manda o PDF e o XML no WhatsApp da empresa">WhatsApp</a>{' · '}</>}
                          <a href="#" style={{ color: 'var(--text3)' }} onClick={(e) => { e.preventDefault(); if (!ocupado) marcarCancelada(n) }}
                            title="Use depois de cancelar a nota no portal nacional (www.nfse.gov.br)">cancelada no portal?</a>{' · '}
                          <a href="#" style={{ color: 'var(--text3)' }} onClick={(e) => { e.preventDefault(); if (!ocupado) substituir(n) }}
                            title="Emite uma NFS-e substituta (número novo) com os dados corrigidos; esta fica como substituída">substituir</a>
                          {n.chave_acesso && <div><a href="#" style={{ ...suave, fontSize: 11 }} title={n.chave_acesso}
                            onClick={(e) => { e.preventDefault(); navigator.clipboard.writeText(n.chave_acesso).then(() => show('Chave de acesso copiada'), () => show(n.chave_acesso)) }}>copiar chave de acesso</a></div>}
                        </>}
                        {n.estado === 'substituida' && <>
                          <div style={{ color: 'var(--text3)', textDecoration: 'line-through' }}>NFS-e nº {n.numero_nfse || '?'}</div>
                          <div style={suave}>{n.mensagem_sefin || 'Substituída por outra NFS-e'}</div>
                        </>}
                        {n.estado === 'cancelada' && <>
                          <div style={{ color: 'var(--text3)', textDecoration: 'line-through' }}>NFS-e nº {n.numero_nfse || '?'}</div>
                          <div style={suave}>{n.mensagem_sefin || 'Cancelada no portal nacional'}</div>
                          {n.copiada_para ? <div style={suave}>Refeita em outra nota</div>
                            : <button className="btn" style={{ marginTop: 6 }} disabled={ocupado}
                              title="Cria uma cópia editável desta nota no lote: corrija o que precisar na linha e emita de novo"
                              onClick={async () => { await acao(() => chamarNfse('copiar', { nota_id: n.id }), 'Cópia criada: corrija na linha nova e emita'); await carregarNotas() }}>
                              <CopyIcon size={12} /> Editar e emitir de novo</button>}
                        </>}
                        {n.estado === 'rejeitada' && <>
                          <MensagemSefin texto={n.mensagem_sefin} cor="var(--danger)" />
                          {n.copiada_para ? <div style={suave}>Refeita em outra nota (fora dos totais)</div>
                            : <button className="btn" style={{ marginTop: 6 }} disabled={ocupado}
                              onClick={async () => { await acao(() => chamarNfse('copiar', { nota_id: n.id }), 'Cópia criada para corrigir'); await carregarNotas() }}>
                              <CopyIcon size={12} /> Copiar para corrigir</button>}
                        </>}
                        {(n.estado === 'indeterminada' || n.estado === 'enviada') && <>
                          <MensagemSefin texto={n.mensagem_sefin || 'Envio sem resposta'} cor="var(--warn)" />
                          <button className="btn" style={{ marginTop: 6 }} disabled={ocupado} onClick={() => reconsultar(n)} title="Consulta a Sefin e só reenvia se a nota não existir">Reconsultar</button>
                        </>}
                        {['rejeitada', 'indeterminada', 'enviada'].includes(n.estado) && n.n_dps && (
                          <div><a href="#" style={{ ...suave, fontSize: 11 }} title="Baixa a DPS como foi mandada à Sefin (endereço, códigos de IBS/CBS...)"
                            onClick={(e) => { e.preventDefault(); baixarXml(n.id, 'xml_enviado').catch((x) => show(x.message)) }}>XML enviado</a></div>
                        )}
                        {n.estado === 'numero_reservado' && <div style={suave}>DPS nº {n.n_dps} reservada, ainda não enviada.</div>}

                        {EDITAVEL(n) && tipo === 'pronto' && <div style={{ color: 'var(--ok)', fontWeight: 600 }}>Pronta para emitir</div>}

                        {EDITAVEL(n) && tipo === 'complementar' && <>
                          <div style={{ color: 'var(--info)', fontWeight: 700 }}>Paciente já tem nota parecida</div>
                          <div style={{ color: 'var(--text2)' }}>{anteriorDe(n, COMPLEMENTAR)}</div>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                            {dif && <button className="btn btn-accent" disabled={ocupado} onClick={() => decidir(n, 'complementar', {}, `Nota ajustada para a diferença (${dif})`)}
                              title="A nota vira a complementar: valor da diferença e descrição começando com Complementar">Emitir só a diferença ({dif})</button>}
                            <button className="btn" disabled={ocupado} onClick={() => decidir(n, 'liberar_duplicidade', {}, 'Liberada: sai pelo valor cheio')}
                              title="É outro serviço para o mesmo paciente">Emitir valor cheio ({brl(n.valor)})</button>
                          </div>
                        </>}

                        {EDITAVEL(n) && tipo === 'ja_emitida' && <>
                          <div style={{ color: 'var(--text2)', fontWeight: 700 }}>Já foi emitida</div>
                          <div style={{ color: 'var(--text2)' }}>{anteriorDe(n, JA_EMITIDA)}</div>
                          {n.ciente_em && <div style={{ color: 'var(--ok)', fontWeight: 600 }}>✔ Cliente ciente em {dataBR(n.ciente_em)}</div>}
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                            <button className="btn" disabled={ocupado}
                              onClick={async () => { await acao(() => chamarNfse('excluir', { nota_id: n.id }), 'Removida do lote'); await carregarNotas() }}>Remover do lote</button>
                            {n.erros.some((e) => e.startsWith(JA_EMITIDA) && /fora do gestor/.test(e)) && (
                              <button className="btn" disabled={ocupado} onClick={() => decidir(n, 'liberar_duplicidade', {}, 'Liberada: sai pelo valor cheio')}
                                title="É outro atendimento, com o mesmo valor">É outro atendimento — emitir</button>
                            )}
                          </div>
                        </>}

                        {EDITAVEL(n) && n.duplicidade_liberada && (
                          <div style={{ ...suave, marginTop: 4 }}>
                            ✔ Conferido: sai pelo valor cheio · <a href="#" onClick={(e) => { e.preventDefault(); if (!ocupado) decidir(n, 'liberar_duplicidade', { liberar: false }, 'Trava de nota parecida reativada') }}>desfazer</a>
                          </div>
                        )}

                        {EDITAVEL(n) && <>
                          {outrosErros.map((e) => <div key={e} style={{ color: 'var(--danger)' }}>✖ {e}</div>)}
                          {n.pendencias.length > 0 && <div style={{ color: 'var(--warn)', fontWeight: 600 }}>Falta: {n.pendencias.join(', ')}</div>}
                          {n.avisos.map((a) => <div key={a} style={suave}>• {a}</div>)}
                        </>}
                        {porPeriodo && nomeLote.has(n.lote_id) && <div><a href="#" style={{ ...suave, fontSize: 11 }} title="Abrir só este lote"
                          onClick={(e) => { e.preventDefault(); if (!ocupado) abrirLote(n.lote_id) }}>lote {nomeLote.get(n.lote_id)}</a></div>}
                        {n.observacao_cliente && <div style={{ color: 'var(--info)', whiteSpace: 'pre-wrap' }}>💬 Cliente: {n.observacao_cliente}</div>}
                        {n.n_dps && n.estado !== 'autorizada' && <div style={{ ...suave, fontSize: 11 }}>DPS série {n.serie} nº {n.n_dps}</div>}
                        {n.texto_original && <details><summary style={{ ...suave, cursor: 'pointer' }}>mensagem original{n.autor ? ` de ${n.autor}` : ''}</summary>
                          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11, margin: '4px 0 0', maxWidth: 320 }}>{n.texto_original}</pre></details>}
                      </td>
                      <td style={{ padding: 6, whiteSpace: 'nowrap' }}>
                        {n.estado === 'validada' && <button className="btn btn-icon btn-ghost" title="Ver a DPS assinada que seria enviada" onClick={() => verPrevia(n)}><FileCodeIcon size={15} /></button>}
                        {EDITAVEL(n) && <button className="btn btn-icon btn-ghost" title="Remover do lote" disabled={ocupado}
                          onClick={async () => { if (window.confirm('Remover este registro do lote?')) { await acao(() => chamarNfse('excluir', { nota_id: n.id })); await carregarNotas() } }}>
                          <Trash2Icon size={15} /></button>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {perguntarData && <DataEmissaoModal onConfirmar={comData} onCancelar={() => setPerguntarData(null)} />}

      {confirmar && (
        <Modal onClose={() => setConfirmar(false)}>
          <div className="modal-title">Confirmar emissão</div>
          <div style={{ textAlign: 'center', margin: '12px 0' }}><AmbienteBadge ambiente={ambiente} grande /></div>
          {ambiente === 'producao' && <p style={{ color: 'var(--danger)', fontWeight: 600, textAlign: 'center' }}>Notas fiscais reais.</p>}
          <p><b>{alvoEmissao.length}</b> nota(s), total <b>{brl(totalAlvo)}</b>.</p>
          <p>Competência: <b>{competencias}</b></p>
          <div style={{ maxHeight: 220, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 12 }}>
            {alvoEmissao.map((n) => <div key={n.id} style={{ display: 'flex', gap: 10, padding: '2px 0' }}><span>{dataBR(n.data)}</span><span style={{ flex: 1 }}>{n.nome}</span><b>{brl(n.valor)}</b></div>)}
          </div>
          <p style={suave}>{empresas.find((e) => e.id === clienteId)?.nome} · série DPS {status.empresa.serie_dps}</p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
            <button className="btn" onClick={() => setConfirmar(false)}>Cancelar</button>
            <button className="btn btn-accent" onClick={emitirSelecionadas}>Emitir</button>
          </div>
        </Modal>
      )}

      {previa && (
        <Modal onClose={() => setPrevia(null)}>
          <div className="modal-title">Prévia da DPS — nº {previa.numero_previa} (não reservado)</div>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 11, maxHeight: '60vh', overflow: 'auto', background: 'var(--surface2)', padding: 10, borderRadius: 6 }}>
            {previa.xml.replace(/></g, '>\n<')}
          </pre>
          <div style={{ textAlign: 'right', marginTop: 10 }}><button className="btn" onClick={() => setPrevia(null)}>Fechar</button></div>
        </Modal>
      )}
    </div>
  )
}
