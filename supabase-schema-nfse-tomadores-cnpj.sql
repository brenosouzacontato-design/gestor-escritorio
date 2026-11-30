-- Cadastro de clientes do prestador: aceita CNPJ (14 dígitos) além de CPF (11) na coluna cpf.
-- Rodar no SQL Editor do Supabase. Idempotente. Sem ele, a nota para CNPJ sai normalmente; só o
-- cadastro do tomador com CNPJ é recusado pelo banco.

alter table nfse_tomadores drop constraint if exists nfse_tomadores_cpf_check;
alter table nfse_tomadores add constraint nfse_tomadores_cpf_check check (cpf is null or cpf ~ '^(\d{11}|\d{14})$');
