// Opções do "Dar baixa em" dos documentos (DocumentosPage.jsx e modal da
// empresa em Empresas.jsx), separadas em grupos: obrigações (mais recentes
// primeiro), tarefas e, quando houver, guias que o documento pode pagar.
// candidatos: saída de listarCandidatos (documentosApi.js), já filtrada pela
// empresa. guias: [{ id, rotulo }] de listarGuiasEmAberto, valor "guia:<id>".

// competência "MM/AAAA" (ou "AAAA-MM") vira "AAAAMM" pra ordenar
function chaveCompetencia(c) {
  const m = /^(\d{2})\/(\d{4})$/.exec(c || '')
  return m ? m[2] + m[1] : String(c || '').replace(/\D/g, '')
}

// obrigacoesVincular: obrigações da empresa (qualquer status), valor "obrig:<id>":
// o documento só fica ligado a ela, sem dar baixa (relatório que o importador
// do OneFlow não conseguiu ligar sozinho, por exemplo).
export default function OpcoesCandidatos({ candidatos = [], guias = [], obrigacoesVincular = [] }) {
  const obrigacoes = candidatos
    .filter((c) => c.tipo === 'etapa')
    .sort((a, b) => chaveCompetencia(b.competencia).localeCompare(chaveCompetencia(a.competencia)) || a.rotulo.localeCompare(b.rotulo, 'pt-BR'))
  const tarefas = candidatos
    .filter((c) => c.tipo === 'tarefa')
    .sort((a, b) => a.rotulo.localeCompare(b.rotulo, 'pt-BR'))
  const rotuloTarefa = (c) => c.rotulo.replace(/^Tarefa: /, '')

  return (
    <>
      <optgroup label={obrigacoes.length ? `Obrigações (${obrigacoes.length})` : 'Obrigações — nenhuma em aberto'}>
        {obrigacoes.map((c) => <option key={c.id} value={c.id}>{c.rotulo}</option>)}
      </optgroup>
      <optgroup label={tarefas.length ? `Tarefas (${tarefas.length})` : 'Tarefas — nenhuma pendente'}>
        {tarefas.map((c) => <option key={c.id} value={c.id}>{rotuloTarefa(c)}</option>)}
      </optgroup>
      {obrigacoesVincular.length > 0 && (
        <optgroup label="Só vincular à obrigação (sem dar baixa)">
          {[...obrigacoesVincular]
            .sort((a, b) => chaveCompetencia(b.competencia).localeCompare(chaveCompetencia(a.competencia)) || String(a.titulo || '').localeCompare(String(b.titulo || ''), 'pt-BR'))
            .map((o) => (
              <option key={o.id} value={`obrig:${o.id}`}>
                {`${o.titulo || o.tipo || 'Obrigação'}${o.competencia ? ` ${o.competencia}` : ''}${o.status === 'concluido' ? ' (concluída)' : ''}`}
              </option>
            ))}
        </optgroup>
      )}
      {guias.length > 0 && (
        <optgroup label="É comprovante de pagamento da guia">
          {guias.map((g) => <option key={g.id} value={`guia:${g.id}`}>{g.rotulo}</option>)}
        </optgroup>
      )}
    </>
  )
}
