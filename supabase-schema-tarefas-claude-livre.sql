-- ============================================================
-- TAREFAS DO CLAUDE EM TEXTO LIVRE + AGENDAMENTO — Gestor Escritório Contábil
-- ============================================================
-- Fase 2 de supabase-schema-tarefas-claude.sql (rode aquele antes).
--
-- Tela "Tarefas do Claude": o escritório descreve o que quer ("calcular as
-- férias do João de 10/01 a 08/02 na empresa X") e a tarefa entra na fila
-- (tarefas_robo, tipo 'livre', executor 'claude'). O worker do PC
-- (deploy/claude-worker/) executa no OneFlow. Consultas terminam sozinhas;
-- se a tarefa for gravar/calcular/transmitir, o Claude para antes do clique
-- final e espera a aprovação no gestor.
--
-- Agendamento:
--   * tarefas_robo.agendada_para: a tarefa só sai da fila a partir dessa hora;
--   * tarefas_claude_agenda: repetição mensal (dia + hora), uma tarefa por
--     empresa a cada mês. Quem cria as tarefas do mês é a function do worker
--     (tarefas-claude-worker.js, ação 'pegar'), então só roda com o PC ligado:
--     se o PC estiver desligado no dia, cria quando ele voltar.
--
-- Acesso: RLS ligado e SEM policy (só service role), como tarefas_robo.
-- Aditivo e seguro rodar mais de uma vez.
-- ============================================================

-- ── tarefas_robo: tipo 'livre', competência opcional, título e agendamento ──
alter table tarefas_robo drop constraint if exists tarefas_robo_tipo_check;
alter table tarefas_robo add constraint tarefas_robo_tipo_check check (tipo in ('relatorio_folha', 'livre'));

-- tarefa livre pode não ter competência (o check de formato continua valendo quando há)
alter table tarefas_robo alter column competencia drop not null;

alter table tarefas_robo add column if not exists titulo text;               -- nome curto da tarefa livre
alter table tarefas_robo add column if not exists agendada_para timestamptz; -- null = assim que possível
alter table tarefas_robo add column if not exists agenda_id uuid;

-- tarefa livre só existe para o Claude
alter table tarefas_robo drop constraint if exists tarefas_robo_livre_claude_chk;
alter table tarefas_robo add constraint tarefas_robo_livre_claude_chk
  check (tipo <> 'livre' or (executor = 'claude' and coalesce(btrim(instrucao), '') <> ''));

-- "uma ativa por empresa/competência/tipo" não vale para a livre (várias tarefas
-- diferentes para a mesma empresa no mesmo mês)
drop index if exists tarefas_robo_uma_ativa_idx;
create unique index tarefas_robo_uma_ativa_idx
  on tarefas_robo (tipo, cliente_id, competencia)
  where status in ('na_fila', 'processando', 'aguardando_pessoa', 'aguardando_aprovacao') and tipo <> 'livre';

create index if not exists tarefas_robo_claude_lista_idx on tarefas_robo (criado_em desc) where executor = 'claude';

-- ── repetição mensal ───────────────────────────────────────────────────────
create table if not exists tarefas_claude_agenda (
  id uuid primary key default gen_random_uuid(),
  titulo text not null,
  instrucao text not null check (btrim(instrucao) <> '' and length(instrucao) <= 4000),
  cliente_ids uuid[] not null check (cardinality(cliente_ids) between 1 and 300),
  dia_mes integer not null check (dia_mes between 1 and 28),
  hora time not null default '08:00',                     -- horário de Brasília
  -- competência das tarefas criadas: mês anterior ao da execução, o próprio mês, ou nenhuma
  competencia_ref text not null default 'anterior' check (competencia_ref in ('anterior', 'atual', 'nenhuma')),
  ativo boolean not null default true,
  proxima_em timestamptz not null,
  ultima_em timestamptz,
  criado_por text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create index if not exists tarefas_claude_agenda_proxima_idx on tarefas_claude_agenda (proxima_em) where ativo;

alter table tarefas_claude_agenda enable row level security;  -- sem policy: só service role

alter table tarefas_robo drop constraint if exists tarefas_robo_agenda_fk;
alter table tarefas_robo add constraint tarefas_robo_agenda_fk
  foreign key (agenda_id) references tarefas_claude_agenda(id) on delete set null;
