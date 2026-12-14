-- ============================================================
-- DECLARAÇÃO DO SIMPLES (PGDAS-D) PELO GESTOR — Integra Contador
-- ============================================================
-- Tela Integra Contador → Declaração do Simples: o escritório informa o
-- faturamento, confere a segregação, simula na Receita e transmite.
-- Servidor: netlify/functions/lib/serpro/pgdasDeclaracao.js.
--
-- simples_empresas: as empresas liberadas para isso (só elas aparecem e só
--   elas são aceitas pelo servidor) e a última segregação usada (modelo).
-- simples_declaracoes: uma linha por simulação. A transmissão usa exatamente
--   o pedido e os valores guardados aqui, os mesmos que foram conferidos.
--   status: simulada → transmitindo → transmitida
--           incerta = a resposta não chegou; conferir na Receita antes de repetir
--
-- Acesso: RLS ligado e SEM policy (só service role, pela function).
-- Rodar depois de supabase-schema-integra-contador.sql. Aditivo e seguro
-- rodar mais de uma vez.
-- ============================================================

create table if not exists simples_empresas (
  cliente_id uuid primary key references clientes(id) on delete cascade,
  regime text not null default 'competencia' check (regime in ('competencia', 'caixa')),
  modelo jsonb,                 -- estabelecimentos e atividades da última simulação
  criado_por text,
  criado_em timestamptz not null default now()
);

create table if not exists simples_declaracoes (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  pa integer not null,          -- AAAAMM
  status text not null default 'simulada' check (status in ('simulada', 'transmitindo', 'incerta', 'transmitida')),
  origem text not null default 'gestor' check (origem in ('gestor', 'receita')),  -- receita = só buscada
  tipo smallint,                -- 1 original, 2 retificadora
  numero_anterior text,         -- última declaração do período antes desta
  faturamento numeric(15,2),
  formulario jsonb,             -- o que foi digitado
  pedido jsonb,                 -- o que foi simulado no SERPRO
  valores jsonb,                -- [{ codigoTributo, valor }] calculados pela Receita
  total numeric(15,2),
  numero_declaracao text,
  transmitida_em timestamptz,
  arquivos jsonb not null default '{}'::jsonb,    -- { declaracao, recibo, maed, darf_maed } → caminho no bucket
  documentos jsonb not null default '{}'::jsonb,  -- os mesmos, já enviados para Documentos do cliente → id
  guia_id uuid references integra_guias(id) on delete set null,   -- DAS
  erro text,
  ambiente text not null default 'producao',
  criado_por text,
  criado_em timestamptz not null default now(),
  envio_iniciado_em timestamptz,
  transmitida_por text
);
create index if not exists simples_declaracoes_cliente_idx on simples_declaracoes (cliente_id, pa desc, criado_em desc);
-- nunca duas transmissões em aberto do mesmo período
create unique index if not exists simples_declaracoes_em_envio_idx
  on simples_declaracoes (cliente_id, pa) where status in ('transmitindo', 'incerta');

alter table simples_empresas enable row level security;      -- sem policy: só service role
alter table simples_declaracoes enable row level security;
