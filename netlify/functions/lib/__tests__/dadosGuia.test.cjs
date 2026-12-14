// Recálculo: o imposto e a competência vêm da guia anexada (lib/dadosGuia.js)
const test = require('node:test')
const assert = require('node:assert')
const { faltaLer, lerGuia, completarRecalculos } = require('../dadosGuia')
const { legenda } = require('../entregaGuia')
const { mensagemAviso } = require('../avisoPainel')

const RECALCULO = { titulo: 'RECALCULO PGDAS', tipo: 'RECALCULO PGDAS', competencia: '12/2026' }
const doc = (x = {}) => ({ id: 'd1', storage_path: 'g.pdf', valor_guia: 100, vencimento_guia: '2026-12-20', valor_guia_extraido_em: 'x',
  guia_tributo: null, guia_competencia: null, guia_info_em: null, obrigacoes: RECALCULO, ...x })
const banco = (linha) => {
  const gravado = []
  return { gravado,
    storage: { from: () => ({ download: async () => ({ data: new Blob(['x']) }) }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: linha }) }) }),
      update: (p) => ({ eq: async () => { gravado.push(p); return {} } }) }) }
}
const extrair = async () => ({ valor: 999, vencimento: '2026-01-01', tributo: 'DAS Simples Nacional', competencia: '08/2026' })

test('só o recálculo já lido é relido, e uma vez', () => {
  assert.equal(faltaLer(doc()), true)
  assert.equal(faltaLer(doc({ guia_info_em: 'x' })), false)
  assert.equal(faltaLer(doc({ obrigacoes: { titulo: 'PGDAS' } })), false)
  const semColuna = doc(); delete semColuna.guia_info_em
  assert.equal(faltaLer(semColuna), false)
})

test('a releitura não mexe no valor já gravado', async () => {
  const db = banco()
  const r = await lerGuia(db, doc(), { extrair })
  assert.equal(r.valor_guia, 100)
  assert.ok(!('valor_guia' in db.gravado[0]))
  assert.equal(db.gravado[0].guia_competencia, '08/2026')
})

test('mensagens: recálculo sai com os dados da guia, nunca com a competência da obrigação', async () => {
  const [d] = await completarRecalculos(banco(doc()), [doc()], { extrair })
  const texto = legenda({ ...d, clientes: { nome: 'Alfa' } })
  assert.match(texto, /RECALCULO PGDAS\* \(DAS Simples Nacional 08\/2026\)/)
  const aviso = mensagemAviso({ nome: 'Alfa' }, [d], 'link')
  assert.match(aviso, /\(DAS Simples Nacional 08\/2026\)/)
  assert.doesNotMatch(texto + aviso, /12\/2026\)/)
})

test('leitura que falha não impede a mensagem, que sai sem competência', async () => {
  const [d] = await completarRecalculos(banco(doc()), [doc()], { extrair: async () => { throw new Error('fora do ar') } })
  assert.match(legenda({ ...d, clientes: { nome: 'Alfa' } }), /guia \*RECALCULO PGDAS\* de \*Alfa\*/)
})

test('obrigação comum segue com a competência dela', () => {
  assert.match(legenda(doc({ obrigacoes: { titulo: 'FGTS', competencia: '11/2026' }, clientes: { nome: 'Alfa' } })), /\(competência 11\/2026\)/)
})
