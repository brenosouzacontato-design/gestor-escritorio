const test = require('node:test')
const assert = require('node:assert')
const { outrosNoPainel } = require('../avisoPainel')

// Supabase falso: cada consulta guarda os filtros e devolve as linhas que os atendem
function fakeSupabase(linhas, { semPainelVisivel = false } = {}) {
  return {
    from() {
      const filtros = []
      const q = {
        select() { return q },
        eq(c, v) { filtros.push((d) => d[c] === v); if (c === 'painel_visivel') q.avulsos = true; return q },
        is(c, v) { filtros.push((d) => (d[c] ?? null) === v); return q },
        gte(c, v) { filtros.push((d) => String(d[c] || '') >= v); return q },
        then(res, rej) {
          if (q.avulsos && semPainelVisivel) return Promise.resolve({ data: null, error: { message: 'column painel_visivel does not exist' } }).then(res, rej)
          return Promise.resolve({ data: linhas.filter((d) => filtros.every((f) => f(d))), error: null }).then(res, rej)
        },
      }
      return q
    },
  }
}

const agora = new Date('2026-12-16T12:00:00Z')
const recente = '2026-12-10T12:00:00Z'
const antigo = '2026-01-10T12:00:00Z'
const doc = (id, extra) => ({ id, cliente_id: 'c1', status: 'confirmado', entregue_em: null, confirmado_em: recente, ...extra })

test('outrosNoPainel: anexos visíveis no painel entram; ocultos, entregues e de outro cliente não', async () => {
  const linhas = [
    doc('holerite', { obrigacao_id: 'folha' }),
    doc('declaracao', { obrigacao_id: 'pgdas', painel_exibicao: 'visivel' }),
    doc('guiaPaga', { obrigacao_id: 'pgdas', painel_exibicao: 'guia', pago_em: recente }),
    doc('parcela', { parcelamento_id: 'p1' }),
    doc('oculto', { obrigacao_id: 'pgdas', painel_exibicao: 'oculto' }),
    doc('jaEntregue', { obrigacao_id: 'folha', entregue_em: recente }),
    doc('outroCliente', { obrigacao_id: 'folha', cliente_id: 'c2' }),
    doc('soltoSemPainel', {}),
    doc('anexoAntigo', { obrigacao_id: 'folha', confirmado_em: antigo }),
    doc('avulsoAntigo', { painel_visivel: true, confirmado_em: antigo }),
    doc('pendente', { obrigacao_id: 'folha', status: 'pendente' }),
  ]
  const ids = (await outrosNoPainel(fakeSupabase(linhas), 'c1', agora)).map((d) => d.id).sort()
  assert.deepStrictEqual(ids, ['avulsoAntigo', 'declaracao', 'guiaPaga', 'holerite', 'parcela'])
})

test('outrosNoPainel: banco sem painel_visivel segue só com os anexos', async () => {
  const linhas = [doc('holerite', { obrigacao_id: 'folha' })]
  const ids = (await outrosNoPainel(fakeSupabase(linhas, { semPainelVisivel: true }), 'c1', agora)).map((d) => d.id)
  assert.deepStrictEqual(ids, ['holerite'])
})
