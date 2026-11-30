-- ============================================================
-- CÓDIGO DE ACESSO DO SIMPLES — avulsos — Gestor Escritório Contábil
-- Requer supabase-schema-simples-acessos.sql. Permite guardar o acesso de um
-- devedor sem cadastro em `clientes` (nome, CNPJ e regime próprios). A chave
-- passa a ser `id`. Não apaga nada. Seguro rodar mais de uma vez.
-- ============================================================
alter table simples_acessos
  add column if not exists id   uuid not null default gen_random_uuid(),
  add column if not exists nome text,
  add column if not exists cnpj text,
  add column if not exists mei  boolean not null default false;

-- chave primária: de cliente_id para id
do $$
begin
  if exists (select 1 from information_schema.key_column_usage
             where table_name = 'simples_acessos' and constraint_name = 'simples_acessos_pkey' and column_name = 'cliente_id') then
    alter table simples_acessos drop constraint simples_acessos_pkey;
    alter table simples_acessos add constraint simples_acessos_pkey primary key (id);
    alter table simples_acessos alter column cliente_id drop not null;
  end if;
end $$;

create unique index if not exists simples_acessos_cliente_unico on simples_acessos(cliente_id);
create unique index if not exists simples_acessos_cnpj_unico on simples_acessos(cnpj);

alter table simples_acessos drop constraint if exists simples_acessos_dono;
alter table simples_acessos add constraint simples_acessos_dono check (
  (cliente_id is not null and cnpj is null)
  or (cliente_id is null and nome is not null and cnpj ~ '^\d{14}$')
);

notify pgrst, 'reload schema';
