-- supabase-schema-painel-exibicao.sql
--
-- O que de cada obrigação aparece no painel do cliente. Antes, todo arquivo
-- ligado a uma obrigação ia para o painel; com as guias do e-mail do OneFlow
-- chegam também declaração, extrato e recibo do PGDAS, folha, recibos...
--
--   painel_exibicao  'guia'    guia a pagar: vai para o painel sozinha
--                    'oculto'  outro documento: fica só no gestor
--                    'visivel' outro documento que o escritório mandou para o painel
--                    null      como antes (arquivos antigos e uploads manuais)
--
-- Marcada na importação do e-mail (netlify/functions/lib/folhaEmail.js) e
-- trocada pelo botão do olho em Empresa › Documentos e painel.
--
-- Rodar uma vez no SQL Editor do Supabase. Pode rodar de novo sem problema.
-- Sem ela, a importação segue como antes (tudo vai para o painel).

alter table documentos add column if not exists painel_exibicao text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'documentos_painel_exibicao_check') then
    alter table documentos add constraint documentos_painel_exibicao_check
      check (painel_exibicao is null or painel_exibicao in ('guia', 'oculto', 'visivel'));
  end if;
end $$;
