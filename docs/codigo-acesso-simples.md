# Código de acesso do Simples Nacional

Em **Parcelamentos → Códigos de acesso do Simples** (ou na aba da empresa), o escritório cadastra o
CPF do responsável e o código de acesso (12 dígitos) de cada empresa. O robô usa para entrar no portal.

- **Avulso:** devedor sem cadastro em `clientes` (nome, CNPJ e regime próprios). Se o CNPJ for de uma
  empresa cadastrada, a tela recusa e pede para escolher a empresa. SQL: `supabase-schema-simples-acessos-avulso.sql`.
- **Guarda:** `simples_acessos` (`supabase-schema-simples-acessos.sql`), CPF e código cifrados com
  AES-256-GCM (`NFSE_CERT_KEY`, só no Netlify). Sem policy de RLS: o navegador não lê a tabela.
- **Quem lê:** só o robô, pela function `simples-acesso` (ação `credencial`, com `x-segredo-interno`).
- **Testar acesso:** entra na fila; o robô preenche o login e avisa no WhatsApp. O login tem hCaptcha:
  uma pessoa clica em "Continuar" e resolve o captcha pela tela remota. O robô não envia o login
  sozinho nem repete depois de uma recusa.
- `SIMPLES_ATIVO=0` no `.env` do robô desliga.

## O que ainda falta

As rotinas que usam o portal logado (emitir parcela do PARCMEI/PARCSN, PGDAS-D) não existem ainda:
precisam ser feitas com a tela de dentro aberta. A porta de entrada é `simples_acesso.entrar(page, acesso)`.
A confirmação de login foi feita sem ver a tela logada; confira no primeiro teste real.
