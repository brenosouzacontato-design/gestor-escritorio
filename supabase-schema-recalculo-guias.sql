-- ============================================================
-- RECÁLCULO DE GUIA (PGDAS) A PARTIR DE UMA OBRIGAÇÃO PENDENTE
-- Na obrigação PGDAS em aberto, "Recalcular guia" chama o Integra Contador
-- (DAS com data de consolidação = data do pagamento), guarda a guia, manda
-- para o WhatsApp do cliente e cria/atualiza a obrigação "RECALCULO PGDAS"
-- da mesma competência. Cada recálculo fica registrado aqui, para contar
-- quantos foram feitos por empresa e cobrar do cliente
-- (Integra Contador → Recálculos). Ver netlify/functions/integra-contador.js
-- (ação recalcular_das).
-- Rode depois de supabase-schema-integra-contador.sql. Idempotente.
-- ============================================================

create table if not exists recalculos_guia (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  competencia text not null,                       -- 'MM/AAAA' do PGDAS recalculado
  data_consolidacao date,                          -- data de pagamento usada no cálculo
  obrigacao_origem_id uuid references obrigacoes(id) on delete set null, -- o PGDAS pendente
  obrigacao_id uuid references obrigacoes(id) on delete set null,        -- o "RECALCULO PGDAS"
  integra_guia_id uuid references integra_guias(id) on delete set null,
  total numeric(14,2),
  whatsapp_destino text,
  whatsapp_ok boolean,
  whatsapp_erro text,
  criado_por text,
  criado_em timestamptz not null default now()
);

create index if not exists idx_recalculos_guia_cliente on recalculos_guia(cliente_id, criado_em desc);
create index if not exists idx_recalculos_guia_criado on recalculos_guia(criado_em desc);

-- Só a function (service role) lê e grava, como as outras tabelas do Integra.
alter table recalculos_guia enable row level security;

-- Tipo de obrigação "RECALCULO PGDAS" (não recorrente, uma etapa "Concluir"),
-- no departamento Fiscal. Já existe em alguns bancos: aí só garante a etapa.
insert into tipos_obrigacao (departamento_id, nome, descricao, recorrente, ativo)
select d.id, 'RECALCULO PGDAS', 'Guia do PGDAS recalculada pelo Integra Contador (cobrada à parte)', false, true
from departamentos d
where d.nome = 'Fiscal'
  and not exists (select 1 from tipos_obrigacao t where upper(t.nome) = 'RECALCULO PGDAS');

insert into etapas_template (tipo_obrigacao_id, nome, ordem, prazo_dias_relativo)
select t.id, 'Concluir', 1, 0
from tipos_obrigacao t
where upper(t.nome) = 'RECALCULO PGDAS'
  and not exists (select 1 from etapas_template e where e.tipo_obrigacao_id = t.id);

update tipos_obrigacao set eh_imposto = true where upper(nome) = 'RECALCULO PGDAS';
