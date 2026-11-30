-- ============================================================
-- CÓDIGO DE ACESSO DO SIMPLES NACIONAL — Gestor Escritório Contábil
-- CNPJ + CPF do responsável + código de acesso de cada empresa, para o robô
-- do servidor (deploy/robo-parcelamentos/simples_acesso.py) entrar no portal
-- do Simples Nacional / Simei. CPF e código ficam cifrados (AES-256-GCM,
-- NFSE_CERT_KEY no Netlify) e nunca voltam para o navegador: só a function
-- simples-acesso (service role) lê e grava.
-- Requer `clientes`. Seguro rodar mais de uma vez.
-- ============================================================
create table if not exists simples_acessos (
  cliente_id             uuid primary key references clientes(id) on delete cascade,
  cpf_cifrado            text not null,
  codigo_cifrado         text not null,
  cpf_final              text,                     -- 2 últimos dígitos, para conferência na tela
  teste_solicitado_em    timestamptz,              -- "Testar acesso": fila do robô
  status                 text check (status in ('na_fila', 'testando', 'ok', 'recusado', 'erro')),
  mensagem               text,
  testado_em             timestamptz,
  atualizado_em          timestamptz not null default now()
);

create index if not exists idx_simples_acessos_fila
  on simples_acessos(teste_solicitado_em) where teste_solicitado_em is not null;

alter table simples_acessos enable row level security;  -- sem policy de propósito: só service role
revoke all on simples_acessos from anon, authenticated;

notify pgrst, 'reload schema';
