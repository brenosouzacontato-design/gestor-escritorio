-- supabase-schema-documentos-excluidos.sql
--
-- Registro de guias/documentos excluídos com justificativa (janela de anexos
-- 📎 da obrigação — src/components/AnexosItem.jsx). O arquivo e o registro em
-- `documentos` são apagados; aqui fica quem excluiu, quando, por quê e os
-- dados principais da guia, para consulta depois.
--
-- Rodar uma vez no SQL Editor do Supabase. Pode rodar de novo sem problema.

create table if not exists documentos_excluidos (
  id               uuid primary key default gen_random_uuid(),
  documento_id     uuid not null,
  cliente_id       uuid references clientes(id) on delete cascade,
  obrigacao_id     uuid references obrigacoes(id) on delete set null,
  parcelamento_id  uuid,
  nome_arquivo     text,
  valor_guia       numeric(14,2),
  vencimento_guia  date,
  pago_em          timestamptz,
  justificativa    text not null,
  excluido_por     text,
  excluido_em      timestamptz not null default now()
);

create index if not exists idx_documentos_excluidos_cliente on documentos_excluidos(cliente_id, excluido_em desc);

-- Só o escritório (mesma regra das outras tabelas do gestor)
alter table documentos_excluidos enable row level security;
drop policy if exists escritorio_total on documentos_excluidos;
do $$
begin
  if exists (select 1 from pg_proc where proname = 'is_escritorio') then
    execute 'create policy escritorio_total on documentos_excluidos for all to authenticated
             using ((select is_escritorio())) with check ((select is_escritorio()))';
  else
    execute 'create policy escritorio_total on documentos_excluidos for all to authenticated
             using (true) with check (true)';
  end if;
end $$;

notify pgrst, 'reload schema';
