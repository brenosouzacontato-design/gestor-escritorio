-- ============================================================
-- TAREFAS PARA O CLAUDE — Gestor Escritório Contábil
-- ============================================================
-- Estende a fila tarefas_robo (supabase-schema-tarefas-robo.sql) com um
-- segundo executor: além do robô do servidor, que segue roteiros gravados
-- (executor 'roteiro'), a tarefa pode ser feita pelo Claude rodando no PC do
-- escritório (executor 'claude', deploy/claude-worker/). O Claude lê a tarefa,
-- opera o OneFlow num navegador próprio e devolve os arquivos; o worker sobe os
-- arquivos, grava em "documentos" e dá baixa na obrigação ligada (se houver).
--
-- Fluxo: na_fila → processando → (aguardando_pessoa | aguardando_aprovacao)
--        → ok | erro.  Aprovar = volta para 'na_fila' com aprovado_em preenchido.
--
-- O robô do servidor (oneflow.py) só pega executor = 'roteiro'; o worker do PC
-- só pega executor = 'claude' (netlify/functions/tarefas-claude-worker.js).
-- Requer supabase-schema-tarefas-robo.sql. Aditivo e seguro rodar mais de uma vez.
-- ============================================================

alter table tarefas_robo
  add column if not exists executor text not null default 'roteiro',
  add column if not exists instrucao text,                 -- detalhes em texto livre para o Claude
  add column if not exists obrigacao_id uuid references obrigacoes(id) on delete set null,
  add column if not exists dar_baixa boolean not null default false,  -- concluir a obrigação quando der certo
  add column if not exists exige_aprovacao boolean not null default false,
  add column if not exists aprovado_em timestamptz,
  add column if not exists aprovado_por text,
  add column if not exists resumo text,                    -- o que o Claude fez, em poucas linhas
  add column if not exists arquivos jsonb not null default '[]'::jsonb,  -- [{path, nome, mime, tamanho}]
  add column if not exists sessao_claude text,             -- id da sessão do Claude Code (retomar após aprovação)
  add column if not exists custo_usd numeric(10, 4);       -- custo informado pelo Claude Code (referência)

do $$ begin
  alter table tarefas_robo add constraint tarefas_robo_executor_chk check (executor in ('roteiro', 'claude'));
exception when duplicate_object then null; end $$;

-- status novo: aguardando_aprovacao
alter table tarefas_robo drop constraint if exists tarefas_robo_status_check;
alter table tarefas_robo add constraint tarefas_robo_status_check
  check (status in ('na_fila', 'processando', 'aguardando_pessoa', 'aguardando_aprovacao', 'ok', 'erro', 'cancelada'));

-- "uma ativa por empresa/competência/tipo" passa a contar quem espera aprovação
drop index if exists tarefas_robo_uma_ativa_idx;
create unique index if not exists tarefas_robo_uma_ativa_idx
  on tarefas_robo (tipo, cliente_id, competencia)
  where status in ('na_fila', 'processando', 'aguardando_pessoa', 'aguardando_aprovacao');

create index if not exists tarefas_robo_fila_executor_idx on tarefas_robo (executor, criado_em) where status = 'na_fila';
