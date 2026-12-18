// Relatório de pendências do Fechamento (src/lib/relatorioFechamento.js)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { resumoEmpresa } from '../andamentoFechamento.js'
import {
  montarRelatorioFechamento, legendaRelatorioFechamento, gerarRelatorioFechamentoPdf, nomeArquivoRelatorioFechamento, textoPdf,
} from '../relatorioFechamento.js'

const HOJE = new Date(2026, 11, 18)
const ob = (id, titulo, status, vencimento, extra = {}) => ({ id, titulo, status, vencimento, competencia: '11/2026', ...extra })
function linha(id, nome, carteira, obrigacoes, guias = [], status = 'a_entregar') {
  const c = { id, nome, cnpj: '11.222.333/0001-81', carteira }
  return { c, nome, status, aguardando: status === 'aguardando_cliente', r: resumoEmpresa({ obrigacoes, guias, marcadoEntregue: status === 'entregue', hoje: HOJE }) }
}

const linhas = [
  linha('a', '11.222.333 LOJA A LTDA', 'Ana', [ob('a1', 'PGDAS', 'vencido', '2026-12-10'), ob('a2', 'FGTS', 'pendente', '2026-12-19'), ob('a3', 'DCTFWeb', 'pendente', '2026-12-30')]),
  linha('b', 'LOJA B', 'Ana', [ob('b1', 'PGDAS', 'concluido', '2026-12-20')], [{ id: 'g1', obrigacao_id: 'b1', entregue_em: null }]),
  linha('c', 'LOJA C', 'Bruno', [ob('c1', 'PGDAS', 'concluido', '2026-12-20')], [{ id: 'g2', obrigacao_id: 'c1', entregue_em: '2026-12-15', visto_em: '2026-12-16' }]),
  linha('d', 'LOJA D', null, [ob('d1', 'Folha', 'pendente', '2027-01-05')], [], 'aguardando_cliente'),
]

test('todas as carteiras: só quem tem pendência, agrupado por carteira', () => {
  const rel = montarRelatorioFechamento(linhas, { competencia: '11/2026', emitidoEm: HOJE })
  assert.equal(rel.totalEmpresas, 4)
  assert.equal(rel.totais.empresas, 3) // C está vista
  assert.deepEqual(rel.grupos.map((g) => g.carteira), ['Ana', 'Sem carteira'])
  const a = rel.grupos[0].empresas.find((e) => e.id === 'a')
  assert.equal(a.nome, 'LOJA A LTDA')
  assert.deepEqual(a.itens.map((i) => i.status), ['vencida', 'breve', 'prazo'])
  assert.equal(a.itens[0].titulo, 'PGDAS')
  assert.equal(rel.totais.vencidas, 1)
  assert.equal(rel.totais.enviar, 1)
  assert.equal(rel.totais.aguardando, 1)
  assert.match(legendaRelatorioFechamento(rel), /3 de 4 empresas/)
})

test('uma carteira só', () => {
  const rel = montarRelatorioFechamento(linhas, { competencia: '11/2026', carteira: 'Bruno', emitidoEm: HOJE })
  assert.equal(rel.totalEmpresas, 1)
  assert.equal(rel.totais.empresas, 0)
  assert.match(legendaRelatorioFechamento(rel), /Nenhuma pendência/)
  assert.equal(nomeArquivoRelatorioFechamento(rel), 'Pendencias fechamento 11-2026 - Bruno.pdf')
  const sem = montarRelatorioFechamento(linhas, { competencia: '11/2026', carteira: 'Sem carteira' })
  assert.equal(sem.totais.empresas, 1)
})

test('PDF gera e tira o que a fonte não tem', async () => {
  assert.equal(textoPdf('Ação ✅ — ok'), 'Ação  — ok')
  const muitas = Array.from({ length: 40 }, (_, i) => linha(`x${i}`, `EMPRESA ${i} 🚀`, i % 2 ? 'Ana' : 'Bruno',
    [ob(`x${i}a`, 'PGDAS', 'vencido', '2026-12-10'), ob(`x${i}b`, 'Obrigação com um título bem comprido para quebrar a linha no PDF', 'pendente', '2026-12-30')]))
  const rel = montarRelatorioFechamento([...linhas, ...muitas], { competencia: '11/2026', emitidoEm: HOJE })
  const bytes = await gerarRelatorioFechamentoPdf(rel)
  assert.ok(bytes.length > 2000)
  if (process.env.RELATORIO_PDF) writeFileSync(process.env.RELATORIO_PDF, bytes)
})

// ── Versão completa: todas as empresas, com datas ──
import { montarRelatorioCompleto, gerarRelatorioCompletoPdf, legendaRelatorioCompleto, nomeArquivoRelatorioCompleto, linhaObrigacao } from '../relatorioFechamentoCompleto.js'

function linhaCompleta(id, nome, carteira, obs, guias = []) {
  const l = linha(id, nome, carteira, obs, guias)
  return { ...l, obs, guias }
}

test('completo: datas de conclusão, entrega (com canal) e visualização', () => {
  const o = ob('p1', 'PGDAS', 'concluido', '2026-12-20', { data_conclusao: '2026-12-05', updated_at: '2026-12-06T10:00:00Z' })
  const vista = linhaObrigacao(o, [{ id: 'g', obrigacao_id: 'p1', entregue_em: '2026-12-07T12:00:00Z', entrega_canal: 'painel', visto_em: '2026-12-08T09:00:00Z' }], HOJE)
  assert.equal(vista.estado, 'vista')
  assert.equal(vista.concluidaEm, '2026-12-05')
  assert.equal(vista.entregueEm, '2026-12-07')
  assert.equal(vista.canal, 'painel')
  assert.equal(vista.vistaEm, '2026-12-08')
  const semData = linhaObrigacao({ ...o, data_conclusao: null }, [], HOJE)
  assert.equal(semData.concluidaEm, '2026-12-06') // cai na última alteração
  assert.equal(semData.estado, 'concluida')
  const pendente = linhaObrigacao(ob('p2', 'FGTS', 'pendente', '2026-12-30'), [], HOJE)
  assert.equal(pendente.concluidaEm, null)
})

test('completo: entram todas as empresas, inclusive as já vistas', () => {
  const linhas = [
    linhaCompleta('a', 'LOJA A', 'Ana', [ob('a1', 'PGDAS', 'vencido', '2026-12-10')]),
    linhaCompleta('c', 'LOJA C', 'Bruno', [ob('c1', 'PGDAS', 'concluido', '2026-12-20', { data_conclusao: '2026-12-05' })],
      [{ id: 'g2', obrigacao_id: 'c1', entregue_em: '2026-12-15', entrega_canal: 'whatsapp', visto_em: '2026-12-16' }]),
  ]
  const rel = montarRelatorioCompleto(linhas, { competencia: '11/2026', emitidoEm: HOJE, hoje: HOJE })
  assert.equal(rel.totalEmpresas, 2)
  assert.deepEqual(rel.grupos.map((g) => g.carteira), ['Ana', 'Bruno'])
  const c = rel.grupos[1].empresas[0]
  assert.equal(c.ultimaEntrega, '2026-12-15')
  assert.equal(c.obrigacoes[0].canal, 'WhatsApp')
  assert.equal(rel.totais.vistas, 1)
  assert.equal(rel.totais.vencidas, 1)
  assert.match(legendaRelatorioCompleto(rel), /2 empresas · 2 obrigações/)
  assert.equal(nomeArquivoRelatorioCompleto({ ...rel, carteira: 'Ana' }), 'Fechamento completo 11-2026 - Ana.pdf')
})

test('completo: PDF com muitas empresas', async () => {
  const estados = ['concluido', 'pendente', 'vencido', 'concluido', 'nao_aplica']
  const linhas = Array.from({ length: 30 }, (_, i) => linhaCompleta(`e${i}`, `EMPRESA ${String(i).padStart(2, '0')} LTDA`, i % 3 ? 'Ana' : 'Bruno',
    estados.map((st, k) => ob(`e${i}o${k}`, ['PGDAS', 'FGTS Digital', 'DCTFWeb', 'Folha de pagamento e encargos', 'EFD-Reinf'][k], st, `2026-12-${String(10 + k * 4).padStart(2, '0')}`,
      { data_conclusao: st === 'concluido' ? '2026-12-04' : null })),
    [{ id: `g${i}`, obrigacao_id: `e${i}o0`, entregue_em: '2026-12-06T10:00:00Z', entrega_canal: 'painel', visto_em: i % 2 ? '2026-12-07T10:00:00Z' : null },
      { id: `h${i}`, obrigacao_id: `e${i}o3`, entregue_em: null }]))
  const rel = montarRelatorioCompleto(linhas, { competencia: '11/2026', emitidoEm: HOJE, hoje: HOJE })
  const bytes = await gerarRelatorioCompletoPdf(rel)
  assert.ok(bytes.length > 2000)
  if (process.env.RELATORIO_COMPLETO_PDF) writeFileSync(process.env.RELATORIO_COMPLETO_PDF, bytes)
})
