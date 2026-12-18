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
