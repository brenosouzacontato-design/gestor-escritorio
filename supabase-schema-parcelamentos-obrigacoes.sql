-- ============================================================
-- PARCELAMENTOS: OBRIGAÇÕES DAS PARCELAS, WHATSAPP DO AVULSO E
-- BUSCA DE TODAS AS GUIAS EM ABERTO
--  1) Tipos "PARCELAMENTO MEI" e "PARCELAMENTO PGFN" (este só se não houver
--     "Parcelamento Divida ativa"; uma etapa "Concluir"):
--     cadastrar um parcelamento de empresa cria uma obrigação por mês até a
--     última parcela (src/lib/guiaParcelamento.js → criarObrigacoesParcelamento).
--  2) parcelamentos.whatsapp_envio: número para mandar as guias do avulso
--     (sem empresa) — botão "Enviar no WhatsApp" na guia e o robô.
--  3) parcelamentos.busca_modo: 'todas' = o robô emite todas as parcelas em
--     aberto (não só a do mês) e manda o print da tabela de parcelas;
--     ultimo_print_path: o último print (bucket documentos).
-- Rode depois de supabase-schema-parcelamentos-buscar-agora.sql. Idempotente.
-- ============================================================

insert into tipos_obrigacao (departamento_id, nome, descricao, recorrente, ativo)
select d.id, n.nome, n.descricao, false, true
from departamentos d
cross join (values
  ('PARCELAMENTO MEI',  'Parcela do PARCMEI (Receita) — criada pelo cadastro do parcelamento'),
  ('PARCELAMENTO PGFN', 'Parcela da dívida ativa (PGFN/SISPAR) — criada pelo cadastro do parcelamento')
) as n(nome, descricao)
where d.nome = 'Fiscal'
  and not exists (select 1 from tipos_obrigacao t where upper(t.nome) = n.nome)
  -- para o PGFN serve também o tipo que o escritório já tinha
  and not (n.nome = 'PARCELAMENTO PGFN'
           and exists (select 1 from tipos_obrigacao t where upper(t.nome) = 'PARCELAMENTO DIVIDA ATIVA'));

insert into etapas_template (tipo_obrigacao_id, nome, ordem, prazo_dias_relativo)
select t.id, 'Concluir', 1, 0
from tipos_obrigacao t
where upper(t.nome) in ('PARCELAMENTO MEI', 'PARCELAMENTO PGFN', 'PARCELAMENTO DIVIDA ATIVA')
  and not exists (select 1 from etapas_template e where e.tipo_obrigacao_id = t.id);

update tipos_obrigacao set eh_imposto = true where upper(nome) in ('PARCELAMENTO MEI', 'PARCELAMENTO PGFN', 'PARCELAMENTO DIVIDA ATIVA');

alter table parcelamentos
  add column if not exists whatsapp_envio text,
  add column if not exists busca_modo text,
  add column if not exists ultimo_print_path text,
  add column if not exists ultimo_print_em timestamptz;

alter table documentos
  add column if not exists entregue_em timestamptz,
  add column if not exists entrega_canal text,
  add column if not exists entrega_destino text,
  add column if not exists entrega_erro text;
