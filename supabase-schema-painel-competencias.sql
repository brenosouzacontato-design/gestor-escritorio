-- supabase-schema-painel-competencias.sql
--
-- Quais competências (períodos) o cliente pode abrir no painel. O escritório
-- escolhe uma ou mais no modo de edição do painel (PainelCompartilhadoPage.jsx,
-- "Períodos disponíveis para o cliente"). Vazio/null = automático, como antes:
-- as 4 competências anteriores à do link, a do link e a seguinte.
-- Formato de cada item: 'MM/AAAA'.
--
-- Rodar uma vez no SQL Editor do Supabase. Pode rodar de novo sem problema.
-- Sem ela o painel segue no automático (e o modo de edição avisa ao salvar).

alter table clientes add column if not exists painel_competencias text[];

-- painel_sessao (supabase-rls-01-preparacao.sql / supabase-schema-clientes-inicio.sql)
-- passa a devolver as competências liberadas, para o painel público.
-- Só quando o script do RLS já foi aplicado (sem ele, o painel lê o cliente direto da tabela).
do $bloco$
begin
  if exists (select 1 from pg_proc where proname = 'painel_cliente_id') then
    drop function if exists public.painel_sessao();
    execute $f$
      create function public.painel_sessao()
      returns table (
        id uuid, nome text, cnpj text, regime text, carteira text,
        municipio text, data_abertura date, socio_nome text, painel_secoes_ocultas text[], inicio_escritorio date,
        painel_competencias text[]
      )
      language sql stable security definer
      set search_path = public
      as $$
        select c.id, c.nome, c.cnpj, c.regime::text, c.carteira::text,
               c.municipio, c.data_abertura, c.socio_nome, c.painel_secoes_ocultas, c.inicio_escritorio,
               c.painel_competencias
          from clientes c
         where c.id = painel_cliente_id();
      $$
    $f$;
    revoke all on function public.painel_sessao() from public;
    grant execute on function public.painel_sessao() to anon, authenticated;
  end if;
end
$bloco$;
