-- NFS-e: substituição (a nota autorizada é trocada por outra, com número novo, pela Sefin Nacional).
-- A nota substituta guarda a chave da substituída (vai na DPS em <subst>); quando ela é autorizada,
-- a original passa para o estado "substituida" (sai do painel, dos totais e da trava de duplicidade).
-- Rodar no SQL Editor do Supabase.

alter table nfse_notas add column if not exists substitui_nota_id uuid references nfse_notas(id);
alter table nfse_notas add column if not exists subst_chave text;
alter table nfse_notas add column if not exists subst_motivo text;

alter table nfse_notas drop constraint if exists nfse_notas_estado_check;
alter table nfse_notas add constraint nfse_notas_estado_check
  check (estado in ('importada','validada','numero_reservado','enviada','autorizada','rejeitada','indeterminada','cancelada','substituida'));
