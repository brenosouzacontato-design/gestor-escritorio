-- supabase-schema-entrega-painel-retroativa.sql
--
-- Correção única (pode rodar mais de uma vez): documentos que chegaram ao
-- cliente pelo painel mas ficaram "a entregar" / "Pronta" no Fechamento e na
-- Central de Entregas, de antes da correção do aviso do painel
-- (avisoPainel.js → outrosNoPainel, painel-evento.js).
--
-- Entram só os arquivos que o cliente vê no painel: anexos de obrigação ou
-- parcelamento que não estão 'oculto' e documentos avulsos marcados para o
-- painel. Olha os últimos 120 dias.

-- 1) O escritório notificou o cliente pelo painel depois que o arquivo já
--    estava lá: fica entregue pelo painel na data desse aviso.
with aviso as (
  select d.id, min(a.entregue_em) as quando
  from documentos d
  join documentos a on a.cliente_id = d.cliente_id
    and a.entrega_canal = 'painel' and a.entregue_em >= d.confirmado_em
  where d.status = 'confirmado' and d.entregue_em is null
    and d.confirmado_em >= now() - interval '120 days'
    and ((d.obrigacao_id is not null or d.parcelamento_id is not null) and coalesce(d.painel_exibicao, '') <> 'oculto'
         or d.painel_visivel is true)
  group by d.id
)
update documentos d
set entregue_em = aviso.quando, entrega_canal = 'painel', entrega_erro = null
from aviso where d.id = aviso.id;

-- 2) O cliente abriu o painel depois que o arquivo estava lá (sem aviso):
--    entregue pelo painel e visto na primeira visita.
with visita as (
  select d.id, min(e.criado_em) as quando
  from documentos d
  join painel_eventos e on e.cliente_id = d.cliente_id
    and e.tipo = 'visualizacao' and coalesce(e.origem, 'cliente') <> 'escritorio'
    and e.criado_em >= d.confirmado_em
  where d.status = 'confirmado' and d.entregue_em is null
    and d.confirmado_em >= now() - interval '120 days'
    and ((d.obrigacao_id is not null or d.parcelamento_id is not null) and coalesce(d.painel_exibicao, '') <> 'oculto'
         or d.painel_visivel is true)
  group by d.id
)
update documentos d
set entregue_em = visita.quando, entrega_canal = 'painel', entrega_erro = null, visto_em = visita.quando
from visita where d.id = visita.id;

-- 3) Entregue e o cliente abriu o painel depois, mas sem a marca de visto.
with visto as (
  select d.id, min(e.criado_em) as quando
  from documentos d
  join painel_eventos e on e.cliente_id = d.cliente_id
    and e.tipo = 'visualizacao' and coalesce(e.origem, 'cliente') <> 'escritorio'
    and e.criado_em >= d.entregue_em
  where d.entregue_em is not null and d.visto_em is null
    and d.entregue_em >= now() - interval '120 days'
  group by d.id
)
update documentos d
set visto_em = visto.quando
from visto where d.id = visto.id;
