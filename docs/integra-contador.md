# Integra Contador (SERPRO)

API oficial da Receita/SERPRO, usada no gestor (menu **Documentos → Integra Contador**) para:

| Aba | Serviço SERPRO | O que faz |
|-----|----------------|-----------|
| Recalcular DARF | `SICALC / CONSOLIDARGERARDARF51` (Emitir, v2.9) | multa e juros até a data do pagamento + PDF do DARF |
| DAS do Simples | `PGDASD / GERARDAS12` (Emitir, v1.0) | DAS de uma declaração já transmitida; com data de pagamento = DAS recalculado |
| Parcelamentos SN/MEI | `<sistema> / PARCELASPARAGERARxx2` (Consultar) e `GERARDASxx1` (Emitir) | lista as parcelas disponíveis e emite o DAS da parcela |
| Declaração do Simples | `PGDASD / TRANSDECLARACAO11` (Declarar), `CONSDECLARACAO13`, `CONSULTIMADECREC14`, `CONSDECREC15` (Consultar) | simula, transmite e traz declaração, recibo e DAS; só para as empresas liberadas |

Parcelamentos aceitos: PARCSN, PARCSN-ESP, PERTSN, RELPSN, PARCMEI, PARCMEI-ESP, PERTMEI, RELPMEI.
Parcelamentos da **PGFN não estão** no Integra Contador; continuam pelo robô do SISPAR.

Códigos conferidos no catálogo da documentação em 25/11/2026 e testados no ambiente de
demonstração do SERPRO (as respostas reais estão em `netlify/functions/lib/serpro/__tests__/fixtures`).

## Como funciona

```
Tela (src/pages/integra/IntegraContadorPage.jsx)
  → netlify/functions/integra-contador.js   (login do escritório)
      → lib/serpro/emissao.js                certificado, chamada registrada, PDF + integra_guias
      → lib/serpro/integraContador.js        autenticação + chamada
      → lib/serpro/servicos.js               monta os dados e lê as respostas
  → PDF no bucket "documentos" (integra/<id>.pdf) + linha em integra_guias
  → "Enviar para Documentos do cliente": cria o documento (status confirmado, valor e
     vencimento preenchidos) e a guia segue o fluxo normal de Documentos/Entregas
```

Autenticação: `POST https://autenticacao.sapi.serpro.gov.br/authenticate` com TLS mútuo usando o
**certificado e-CNPJ do escritório (contratante)** + `Basic base64(ConsumerKey:ConsumerSecret)` e
`Role-Type: TERCEIROS`. O token (≈30 min) é reaproveitado e renovado sozinho no 401.

O escritório é contratante e autor dos pedidos, então **não precisa do Termo de Autorização**
(Autentica Procurador). Mas **cada empresa precisa ter dado procuração eletrônica no e-CAC ao CNPJ
do escritório** para os serviços usados (ver "Serviços × Procurações" na documentação do SERPRO).

Cada requisição é cobrada pelo SERPRO e fica registrada em `integra_chamadas`. A tela mostra quantas
requisições foram feitas no mês.

## Declaração do Simples (PGDAS-D)

Rode `supabase-schema-simples-declaracoes.sql` (depois do `supabase-schema-integra-contador.sql`).
A procuração da empresa precisa do serviço "PGDAS-D - a partir de 01/2018" (00146).

1. **Liberar** a empresa (poucas; o servidor recusa as outras) e dizer se o regime é competência ou caixa.
2. Digitar o **faturamento** e a **segregação**. A do mês anterior volta preenchida, sem valores; com uma
   atividade só, o faturamento vai inteiro nela.
3. **Calcular sem transmitir**: a Receita diz se é original ou retificadora e devolve os tributos (2 requisições).
4. **Transmitir**: vai o pedido guardado na simulação, com os valores para comparação. Se a Receita calcular
   R$ 0,01 diferente, ela recusa.
5. Os PDFs ficam na lista e o DAS é gerado em seguida. **Enviar para Documentos** publica no cliente.

6. **Anexar e dar baixa** (opção marcada na conferência, ou botão na lista): liga declaração, recibo e DAS à
   atividade PGDAS da competência e conclui a atividade. No painel do cliente aparece só o DAS. Faltando o DAS
   ou um PDF, anexa o que tem e deixa a atividade aberta.

**Sem resposta**: o envio saiu e a resposta não voltou, então a declaração pode ter sido entregue. A
transmissão do período fica travada até "Conferir na Receita".

Não cobre (fazer no portal): isenção/redução, exigibilidade suspensa, valor fixo de ICMS/ISS, imunidade,
lançamento de ofício e empresa não optante. Código em `lib/serpro/pgdas.js` (regras) e
`lib/serpro/pgdasDeclaracao.js` (fluxo).

## Débitos da empresa (aba da empresa → Débitos (Integra))

| Passo | Serviço SERPRO | O que faz |
|-------|----------------|-----------|
| Buscar débitos | `SITFIS / SOLICITARPROTOCOLO91` (Apoiar, v2.0) e `SITFIS / RELATORIOSITFIS92` (Emitir, v2.0) | Relatório de Situação Fiscal em PDF; se a Receita pedir para esperar (`tempoEspera`), a tela espera e tenta de novo |
| Ler | IA (`lib/extrairSituacaoFiscal.js`) | débitos, dívida ativa e parcelamentos → `situacao_fiscal_rfb` da competência atual (o painel do cliente também é atualizado) |
| Recalcular | Sicalc (DARF) ou PGDAS-D (DAS) | cada débito com a data de pagamento e o valor escolhidos na linha; entra em `recalculos_guia` |
| Enviar | WhatsApp | só os itens marcados: uma mensagem organizada por grupo (editável na tela) + os PDFs das guias e, se marcado, o relatório |

A procuração da empresa precisa incluir o serviço de situação fiscal. Dívida ativa (PGFN) e DAS do MEI
aparecem na lista e podem ir na mensagem, mas não são recalculados aqui. Código em `lib/serpro/debitos.js`
(servidor), `src/lib/debitosEmpresa.js` (regras e mensagem) e `src/pages/empresa/DebitosEmpresa.jsx` (tela).

## Pelo WhatsApp (grupo ANALISTA JR)

No assistente do grupo ANALISTA JR (mande *oi*), as opções **7 · Recalcular DAS do Simples** e
**8 · Recalcular DARF** fazem o mesmo que as abas da tela, passo a passo como a emissão de NFS-e:

```
7 DAS  → empresa (Simples, com CNPJ) → competência → data do pagamento → prévia
8 DARF → empresa (com CNPJ) → código da receita → período (08/2026 · 3T/2026 · 2025) → principal
         → vencimento original → data do pagamento → prévia
prévia: 1 = gerar · 2 = gerar e mandar para Documentos do cliente
```

Na prévia, a guia é gerada por `integra-whatsapp-background.js` (mesma biblioteca da tela,
`lib/serpro/emissao.js`): fica no Histórico da tela e o PDF volta no grupo com principal, multa,
juros, total e data limite. Passos em `netlify/functions/lib/assistenteGuias.js`
(testes: `npm run test:whatsapp`).

## Colocar no ar

1. Rodar `supabase-schema-integra-contador.sql` no Supabase.
2. No Netlify (Site configuration → Environment variables):
   - `SERPRO_CONSUMER_KEY` e `SERPRO_CONSUMER_SECRET`, da Área do Cliente SERPRO → Chaves de Acesso;
   - `NFSE_CERT_KEY` já existe (é o cofre dos certificados da NFS-e e também cifra o do escritório).
   - opcional: `SERPRO_AMBIENTE=trial` para testar com a demonstração pública (dados simulados,
     sem gastar requisições). Tire a variável para usar o contrato de verdade.
3. Deploy.
4. Na tela Integra Contador → Configuração, envie o **.pfx do e-CNPJ do escritório** e a senha.
5. Teste com uma empresa que tenha procuração: um DAS de um mês já declarado é o mais simples.

## Erros comuns

- **"Autenticação no SERPRO recusada"**: chaves erradas/trocadas ou certificado diferente do
  usado na contratação.
- **Mensagem do SERPRO sobre procuração/autorização**: a empresa não deu procuração ao escritório
  no e-CAC para aquele serviço.
- **DARF recusado por data**: a data do pagamento precisa ser dia útil.
- **Município**: o Sicalc usa o código TOM da Receita (não o IBGE); deixe em branco para usar o
  cadastro do contribuinte.

## Testes

`npm run test:integra` — funções puras e o cliente (token, renovação no 401), com respostas reais
da demonstração.
