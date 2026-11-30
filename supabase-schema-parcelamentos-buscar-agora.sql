-- ============================================================
-- PARCELAMENTOS — "Buscar guias agora" (tela → robô do servidor)
-- O clique na tela grava busca_solicitada_em; o robô
-- (deploy/robo-parcelamentos/robo.py) olha a cada minuto, limpa a coluna ao
-- pegar o pedido e grava o resultado em ultima_busca_*.
-- Requer supabase-schema-parcelamentos-guias.sql. A policy de
-- `parcelamentos` já cobre a coluna. Seguro rodar mais de uma vez.
-- ============================================================
alter table parcelamentos
  add column if not exists busca_solicitada_em timestamptz;

create index if not exists idx_parcelamentos_busca_solicitada
  on parcelamentos(busca_solicitada_em) where busca_solicitada_em is not null;

notify pgrst, 'reload schema';
