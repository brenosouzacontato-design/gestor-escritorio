import { useEffect, useState } from 'react';
import { Building2Icon, LayersIcon } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import PainelClientePage from './PainelClientePage';
import PainelCompartilhadoPage from './PainelCompartilhadoPage';
import ConsolidadoGrupo from './ConsolidadoGrupo.jsx';
import { registrarVisualizacaoPainel, avisarEventoPainel, registrarVisualizacaoGrupo } from './painelApi';
import { sessaoDoToken } from './AcessoPainel';
import { useTelaNoHistorico } from '../../lib/historico';

// Painel de um GRUPO de empresas num link só (?painel=token1,token2,...) — pra
// cliente dono de mais de uma empresa não receber um link por empresa. Uma
// barra no topo troca a empresa exibida; o painel em si é o mesmo de
// sempre (PainelCompartilhadoPage, ou PainelClientePage com &versao=1).
// A empresa escolhida fica na URL (&empresa=<id>) pra sobreviver a um F5.
// Visita/aviso pro escritório são registrados por empresa, quando o
// cliente abre cada uma (não só a primeira).
// A primeira aba, "Consolidado" (ConsolidadoGrupo.jsx), soma as empresas do
// grupo; é a que abre quando o link não diz a empresa (&empresa=consolidado).
// `admin` = prévia de dentro do gestor: não registra visita nem mexe na URL.
// No link público cada item de `clienteIds` é o token do painel da empresa
// (ver AcessoPainel.jsx): o nome sai de painel_sessao com o token de cada
// uma, e o painel exibido usa o token da empresa escolhida.
export const CONSOLIDADO = 'consolidado';

export default function PainelGrupoPage({ clienteIds, competencia, versao, empresaInicial, admin = false }) {
  const [empresas, setEmpresas] = useState(null); // [{ id, nome, cnpj }] na ordem do link
  const inicial = clienteIds.includes(empresaInicial) ? empresaInicial : CONSOLIDADO;
  // empresa escolhida no histórico do navegador (voltar retorna à anterior);
  // na prévia de dentro do gestor fica só no estado, sem mexer no histórico
  const [selecionada, setSelecionada] = useTelaNoHistorico('grupo-empresa', inicial,
    { paramsUrl: (id) => ({ empresa: id }), ativo: !admin });

  useEffect(() => {
    if (admin) {
      // sem a coluna painel_competencias no banco, lê sem ela
      const ler = (colunas) => supabase.from('clientes').select(colunas).in('id', clienteIds);
      ler('id, nome, cnpj, inicio_escritorio, painel_competencias')
        .then((r) => (r.error ? ler('id, nome, cnpj') : r))
        .then(({ data }) => {
          const porId = new Map((data || []).map((c) => [c.id, c]));
          setEmpresas(clienteIds.map((id) => porId.get(id)).filter(Boolean));
        });
      return;
    }
    // token que não abre (trocado pelo escritório) some da barra
    Promise.all(clienteIds.map((token) => sessaoDoToken(token)
      .then((s) => ({ id: token, nome: s.nome, cnpj: s.cnpj, inicio_escritorio: s.inicio_escritorio || null, painel_competencias: s.painel_competencias || null }))
      .catch(() => null)))
      .then((lista) => setEmpresas(lista.filter(Boolean)));
  }, [clienteIds.join(','), admin]);

  // empresa escolhida saiu da barra (painel desligado / token trocado): vai pra primeira que abre
  useEffect(() => {
    if (empresas?.length && selecionada !== CONSOLIDADO && !empresas.some((e) => e.id === selecionada)) setSelecionada(CONSOLIDADO);
  }, [empresas]);

  // Consolidado aberto: o cliente está vendo todas as empresas, então conta
  // como visita a cada uma (Fechamento e Central de Entregas marcam as guias
  // entregues como vistas) — uma vez por carregamento da página
  const [grupoRegistrado, setGrupoRegistrado] = useState(false);
  useEffect(() => {
    if (admin || grupoRegistrado || selecionada !== CONSOLIDADO || !empresas?.length) return;
    setGrupoRegistrado(true);
    registrarVisualizacaoGrupo(empresas.map((e) => e.id), competencia).catch(() => {});
  }, [selecionada, empresas, admin, grupoRegistrado]);

  useEffect(() => {
    // a visita é registrada por empresa, quando o cliente abre o painel dela
    if (admin || selecionada === CONSOLIDADO) return;
    registrarVisualizacaoPainel(selecionada, competencia, versao === 'completa' ? 'completa' : 'nova').catch(() => {});
    avisarEventoPainel(selecionada, 'visualizacao', { competencia });
  }, [selecionada]);

  // Nomes herdados da sincronização com o ERP vêm com o CNPJ na frente
  // ("48.976.362 AMANDA LIMA GONCALVES") — no seletor mostra só o nome.
  const nomeCurto = (nome) => (nome || '').replace(/^[\d./-]+\s+/, '');

  return (
    <div style={{ background: 'var(--bg)' }}>
      <div style={{ position: 'sticky', top: 0, zIndex: 10, background: 'var(--bg)', padding: '12px 12px 0' }}>
        <div style={{ maxWidth: 720, margin: '0 auto', background: 'var(--surface)', border: '1px solid var(--border)',
          borderRadius: 'var(--r-lg)', padding: '10px 12px', boxShadow: 'var(--shadow-sm)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, fontWeight: 700, color: 'var(--text3)',
            textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 8 }}>
            <Building2Icon size={13} /> Suas empresas {empresas ? `· ${empresas.length}` : ''}
          </div>
          <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
            <BotaoAba ativa={selecionada === CONSOLIDADO} onClick={() => setSelecionada(CONSOLIDADO)} titulo="Consolidado"
              sub={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}><LayersIcon size={10} /> todas as empresas</span>} />
            {(empresas || clienteIds.map((id) => ({ id, nome: '...' }))).map((e) => {
              return (
                <BotaoAba key={e.id} ativa={e.id === selecionada} onClick={() => setSelecionada(e.id)} titulo={nomeCurto(e.nome)} dica={e.nome} sub={e.cnpj} />
              );
            })}
          </div>
        </div>
      </div>

      {selecionada === CONSOLIDADO
        ? (empresas
          ? <ConsolidadoGrupo empresas={empresas} competencia={competencia} admin={admin} onAbrirEmpresa={(id) => { setSelecionada(id); window.scrollTo(0, 0); }} />
          : <div style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>Carregando...</div>)
        : versao === 'completa'
        ? <PainelClientePage key={selecionada} clienteId={selecionada} competencia={competencia} admin={admin} />
        : <PainelCompartilhadoPage key={selecionada} clienteId={selecionada} competencia={competencia} admin={admin} />}
    </div>
  );
}

function BotaoAba({ ativa, onClick, titulo, sub, dica }) {
  return (
    <button type="button" onClick={onClick} title={dica || titulo}
      style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1, maxWidth: 240,
        cursor: 'pointer', borderRadius: 10, padding: '7px 12px', textAlign: 'left',
        border: `1px solid ${ativa ? 'var(--navy)' : 'var(--border)'}`,
        background: ativa ? 'var(--navy)' : 'var(--surface2)' }}>
      <span style={{ fontSize: 12.5, fontWeight: 700, color: ativa ? '#fff' : 'var(--text1)', maxWidth: '100%',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {titulo}
      </span>
      {sub && <span style={{ fontSize: 10, color: ativa ? 'var(--navy-text)' : 'var(--text3)' }}>{sub}</span>}
    </button>
  );
}
