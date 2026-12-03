# Guias do e-mail (OneFlow) → Gestor

O OneFlow manda por e-mail (`noreply@omie.com.br`) as guias e os recibos da
folha: Folha mensal, Folha de 13º, DCTF Web, Guia FGTS e também a Guia do
Simples Nacional. O botão **Fechamento › Guias do e-mail (OneFlow)** lê esses
e-mails direto do Gmail do escritório e:

1. importa cada PDF na obrigação da competência (o CNPJ e a competência vêm do
   nome do arquivo) e dá baixa quando o arquivo é uma guia:
   - DCTF Web → DCTFWeb / INSS Mensal
   - Guia do FGTS → FGTS Digital
   - Folha de pagamento / 13º → Folha (ou Pró-labore)
   - recibos, líquidos e relatório do FGTS só são anexados;
2. **Guia do Simples Nacional** (assunto "Guia do Simples Nacional de MM/AAAA"): os 5 PDFs
   entram no PGDAS da competência. A guia de recolhimento dá a baixa; declaração, extrato,
   recibo e detalhamento só são anexados. A **declaração** (ou, sem ela, o extrato) vai para
   o painel do cliente — faturamento, RBT12, alíquota e DAS — lida pela IA em segundo plano
   (`declaracao-simples-email-background.js`, mesma regra do upload em Declaração do Simples).
   O resultado fica anotado no documento ("Painel: declaração 11/2026 carregada…");
3. **Painel do cliente:** só as guias (`guia`/`darf` no nome) aparecem sozinhas. Os demais
   (declaração, recibos, folha, líquidos…) entram fora do painel; para mandar um deles, marque
   "no painel" no resultado da busca ou use o olho em **Empresa › Documentos e painel**.
   Precisa do `supabase-schema-painel-exibicao.sql` (sem ele, tudo vai para o painel, como antes);
4. põe o marcador `Gestor/Importado` na conversa do Gmail, pra não importar de
   novo. Nada é enviado nem apagado.

Empréstimos / crédito do trabalhador e pensão alimentícia são ignorados.
Reenvios com os mesmos arquivos entram uma vez só (e a importação é
idempotente: o mesmo arquivo da mesma empresa não entra duas vezes).

Código: `netlify/functions/folha-email-buscar.js` (o botão),
`netlify/functions/folha-email-importar.js` (recebe PDFs já baixados),
`netlify/functions/lib/folhaEmail.js` (regras) e `lib/gmail.js` (Gmail).
Testes: `npm run test:folha`.

## Configuração (uma vez)

Variáveis de ambiente no Netlify (Project configuration › Environment variables):

| Variável | O que é |
|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | o mesmo OAuth Client já usado pelo Drive |
| `GMAIL_REFRESH_TOKEN` | refresh token da conta do Gmail que recebe os e-mails do OneFlow, com o escopo `https://www.googleapis.com/auth/gmail.modify` |

Como gerar o `GMAIL_REFRESH_TOKEN`:

1. No Google Cloud Console do projeto do OAuth Client, ative a **Gmail API**
   (APIs e serviços › Biblioteca › Gmail API › Ativar) e, na tela de
   consentimento OAuth, adicione o escopo `.../auth/gmail.modify`.
   Se o app estiver em modo "Teste", a conta do Gmail precisa estar em
   "Usuários de teste".
2. Abra <https://developers.google.com/oauthplayground>, clique na engrenagem,
   marque **Use your own OAuth credentials** e cole o Client ID e o Client
   Secret. (O OAuth Client precisa ter
   `https://developers.google.com/oauthplayground` em "URIs de redirecionamento
   autorizados".)
3. Em "Input your own scopes" cole `https://www.googleapis.com/auth/gmail.modify`,
   clique **Authorize APIs** e entre com a conta do Gmail do escritório.
4. Clique **Exchange authorization code for tokens** e copie o **Refresh token**
   para a variável `GMAIL_REFRESH_TOKEN` no Netlify. Faça um novo deploy
   (Deploys › Trigger deploy) pra function enxergar a variável.

Sem a variável, o botão mostra "Gmail não configurado".

## Pelo WhatsApp (Analista Jr)

No grupo **ANALISTA JR**, mande *oi* e escolha **9 · Buscar guias do e-mail (OneFlow)**. O robô
responde na hora que começou e, quando termina, manda no grupo o resumo por empresa (baixa dada,
só anexado, Simples já entregue, já importado, precisa de atenção). Quem faz o trabalho é a
`guias-email-whatsapp-background.js`, com a mesma rodada do botão (`lib/guiasEmail.js`).
