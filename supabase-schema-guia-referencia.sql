-- ============================================================
-- IMPOSTO E COMPETÊNCIA DA GUIA — Gestor Escritório Contábil
-- O que a própria guia anexada traz impresso. Nas obrigações de recálculo
-- (RECALCULO PGDAS, RECALCULO INSS...) o gestor mostra isto no lugar da
-- competência da obrigação, que é só o mês em que o recálculo foi pedido.
-- Gravado por netlify/functions/lib/dadosGuia.js. Seguro rodar mais de uma vez.
-- ============================================================

alter table documentos
  add column if not exists guia_tributo text,          -- ex.: "DAS Simples Nacional", "INSS"
  add column if not exists guia_competencia text,      -- "MM/AAAA" ou "MM/AAAA a MM/AAAA"
  add column if not exists guia_info_em timestamptz;   -- marca a leitura (mesmo sem achar nada): lida uma vez só
