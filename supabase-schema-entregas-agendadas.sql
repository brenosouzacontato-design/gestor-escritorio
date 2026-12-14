-- ============================================================
-- ENTREGAS AGENDADAS — Gestor Escritório Contábil
-- Central de Entregas e janela "Notificar o cliente" do painel → "Agendar".
--   tipo 'guia':   manda o PDF da guia (documento_id) no WhatsApp da empresa
--   tipo 'painel': manda o aviso com o link do painel da empresa
-- situacao: agendada → processando → enviada | erro;  cancelada (pela tela, ou
-- porque a guia foi entregue antes da hora).
-- Quem envia: netlify/functions/entregas-agendadas-cron.js (a cada 5 minutos).
-- Rode depois de supabase-schema-central-entregas.sql e
-- supabase-schema-aviso-guia-painel.sql. Seguro rodar mais de uma vez.
-- ============================================================

create table if not exists entregas_agendadas (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  documento_id uuid references documentos(id) on delete cascade,
  tipo text not null check (tipo in ('guia','painel')),
  executar_em timestamptz not null,
  situacao text not null default 'agendada' check (situacao in ('agendada','processando','enviada','erro','cancelada')),
  mensagem text,                          -- resultado do envio (ou o erro)
  criado_por text,
  criado_em timestamptz not null default now(),
  executado_em timestamptz,
  check ((tipo = 'guia') = (documento_id is not null))
);
create index if not exists entregas_agendadas_fila_idx on entregas_agendadas (executar_em) where situacao = 'agendada';
-- um agendamento em aberto por guia e um de painel por empresa
create unique index if not exists entregas_agendadas_guia_uniq on entregas_agendadas (documento_id) where situacao = 'agendada' and tipo = 'guia';
create unique index if not exists entregas_agendadas_painel_uniq on entregas_agendadas (cliente_id) where situacao = 'agendada' and tipo = 'painel';

-- Usuário logado só lê; agendar, cancelar e enviar passam pelas Netlify Functions (service role)
alter table entregas_agendadas enable row level security;
drop policy if exists "entregas_agendadas_leitura_autenticado" on entregas_agendadas;
create policy "entregas_agendadas_leitura_autenticado" on entregas_agendadas for select to authenticated using (true);
