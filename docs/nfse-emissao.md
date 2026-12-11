# Módulo de emissão de NFS-e (Sefin Nacional) no gestor-escritorio

Origem: o app local `C:\projetos\emissor-nfse` (Python), que já emitiu notas em produção restrita e em
produção (Simple Care, NFS-e nº 13). Este módulo leva o mesmo núcleo para a nuvem, dentro do gestor.

Decisões (15/10/2026):
- **Nuvem, dentro do gestor-escritorio**: Netlify (telas + functions) + Supabase (banco).
- **Multiempresas**: cada cliente do gestor (`clientes`) pode ter configuração de emissão e certificado A1.
- **WhatsApp**: mensagens encaminhadas chegam pelo `whatsapp-webhook.js` e entram numa fila **para aprovação**.
- **Recorrentes**: cadastro com dia do mês; no dia, o cron gera as notas e elas entram na fila **para aprovação**.

## Fases

0. **Login e proteção.** Hoje o gestor não tem login nem RLS: a chave anônima do Supabase está no navegador
   e qualquer pessoa com a URL lê e grava qualquer tabela. Para o módulo de NFS-e:
   - Supabase Auth no gestor (tela de login);
   - tabelas `nfse_*` com RLS (só usuário autenticado; certificados nunca acessíveis pelo navegador);
   - functions de NFS-e conferem o token do usuário antes de qualquer ação.
1. **Núcleo em JavaScript** (`netlify/functions/lib/nfse/`): DPS a partir do gabarito, assinatura XMLDSIG,
   cliente mTLS da Sefin, máquina de estados. Testes golden: o Python gera DPS assinadas de referência e o JS
   precisa produzir **os mesmos bytes** (RSA PKCS#1 v1.5 é determinística, então até a assinatura bate).
2. **Banco**: `nfse_empresas` (configuração + gabarito importado de um XML de NFS-e já emitida),
   `nfse_certificados` (pfx e senha cifrados com AES-256-GCM, chave só no Netlify), `nfse_lotes`, `nfse_notas`,
   `nfse_sequencias` (por empresa + ambiente + série), `nfse_eventos`.
   **Migrar a Simple Care**: série 900 em produção já usou o nº 1 (NFS-e 13). A sequência na nuvem tem que
   continuar do 2, senão a Sefin rejeita a DPS por Id repetido.
3. **Tela "Emitir NFS-e"**: empresa, importação (colar/planilha), prévia editável, competência, emissão nota a nota,
   relatório. Validar em produção restrita depois do deploy.
4. **WhatsApp**: o webhook reconhece pedidos de nota (grupo/número → empresa), usa o mesmo parser e manda
   para a fila "A aprovar".
5. **Recorrentes**: cadastro (tomador, serviço, valor, dia do mês, competência) + `nfse-cron` diário.

## Painel do cliente: notas emitidas e DANFSe (19/10/2026)

- **Seção "Notas fiscais emitidas — MM/AAAA"** no painel do cliente (`PainelCompartilhadoPage`), com
  número, tomador, valor e botões **PDF** e **XML**. Só aparece quando há nota autorizada de **produção**
  na competência (pela `dCompet` da DPS). O escritório pode ocultá-la no modo de edição, como as outras.
- **Function `painel-nfse`**: lista e entrega PDF/XML. O cliente entra pelo token do painel
  (`x-painel-token`, ver `docs/seguranca-rls.md`) e só vê as notas dele de produção; o escritório
  logado vê qualquer cliente e, na tela de emissão, também as de homologação.
- **DANFSe gerado pelo gestor** (`netlify/functions/lib/nfse/danfse/`). A API pública de DANFSe do
  Ambiente Nacional foi **suspensa em 03/08/2026** (NT SE/CGNFS-e nº 008/2026 v1.02), e a geração
  passou para o software emissor. O PDF segue o Anexo I da NT: A4 em uma página, grade e posições do
  item 2.4.5, logomarca da NFS-e, QR Code da consulta pública, "NFS-e SEM VALIDADE JURÍDICA" em
  homologação, blocos não identificados suprimidos e traço em campo vazio. Gerado na hora a partir
  do `xml_retorno` (menos de 1 s); não fica guardado.
  - Fonte: Helvetica no lugar de Arial/Microsoft Sans Serif (não dá para embutir as fontes da
    Microsoft); as métricas da Helvetica são as da Arial.
  - Marca d'água "CANCELADA"/"SUBSTITUÍDA" já existe no gerador (`marcaDagua`), mas o módulo ainda
    não registra cancelamento/substituição de nota.
  - Municípios fora do XML (endereço do tomador) vêm da API de localidades do IBGE; se ela falhar,
    sai o código.
- Tela "Emitir NFS-e": link **PDF (DANFSe)** ao lado de "XML NFS-e" nas notas autorizadas.
- Testes: `danfse.test.cjs` e `painelNfse.test.cjs` (`npm run test:nfse`, 42 no total).

## Leiaute da DPS: 1.01 e 1.02 (NT 009) — 11/12/2026

Desde 08/12/2026 a produção tem dois endereços da Sefin, e **cada um só aceita a sua versão**:

| | 1.01 (NT 004 + NT 007) | 1.02 (NT 009, Releases 1 a 3) |
|---|---|---|
| Produção | `https://sefin.nfse.gov.br/SefinNacional` | `https://sefin.nfse.gov.br/v2` |
| Produção restrita (homologação) | não | `https://sefin.producaorestrita.nfse.gov.br/SefinNacional` |
| Atributo `versao` da DPS | `1.01` | `1.02` |

**Uma só variável no Netlify liga a produção: `NFSE_LEIAUTE_PRODUCAO=1.02`.** Sem ela (ou com `1.01`), a
produção continua como está. Endereço, `versao` e campos mudam juntos (`lib/nfse/leiaute.js` e `sefin.js`);
qualquer outro valor é recusado com erro antes de gastar número. A homologação é sempre 1.02, porque o portal
só publica esquemas 1.02 para ela. As variáveis antigas `NFSE_NT009_*` e `NFSE_GIBSCBS_VAZIO` não existem mais.

### O que foi confirmado no portal (gov.br/nfse, lido em 11/12/2026)

- **Endereços:** página [APIs - Prod. Restrita e Produção](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/apis-prod-restrita-e-producao)
  ("Ambiente 1 – v1.01" e "Ambiente 2 – v1.02"). A notícia
  [Releases 1, 2 e 3 em produção](https://www.gov.br/nfse/pt-br/noticias/releases-1-2-e-3-em-producao) diz que os novos
  só aceitam documentos na 1.02.
- **Desligamento da 1.01: ainda sem data.** Será divulgado em Nota Técnica específica. A adequação é recomendada até
  **01/01/2027** ([notícia](https://www.gov.br/nfse/pt-br/noticias/releases-1-2-e-3-da-nota-tecnica-009-entram-em-producao-em-07-de-dezembro)).
- **Esquemas e regras:** [Documentação Atual](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual)
  (XSD 1.02 de 08/12/2026 e Anexo I de 10/12/2026). O XSD da produção restrita é idêntico ao de produção.
- **Cronograma:** [Releases da NT 009](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009).
  O **Release 4 (Simples Nacional) está previsto para 24/12/2026** nos dois ambientes.

Não deu para confirmar, porque a documentação interativa das APIs (`/docs/index`) exige certificado digital:
o caminho exato dos métodos no `/v2` (usamos os mesmos da 1.01: `/nfse`, `/dps/{id}`, `/nfse/{chave}`) e se a
distribuição aos contribuintes do ADN ganhou caminho novo (a leitura das notas emitidas segue no atual).

### O que muda na DPS 1.02

- `finNFSe = 0` (obrigatório) depois de `tpEmit`; `indDest = 0` (obrigatório) depois de `toma`;
- em `serv/cServ`, `cNBS` e `cIntContrib` vêm **antes** de `xDescServ`;
- `vDedRed` virou `vAjusteBC` (`pDR`/`vDR` → `pAjusteBCISSQN`/`vAjusteBCISSQN`);
- `IBSCBS`: `cIndOp` e `valores/trib/CST` + `cClassTrib`, da configuração da empresa (tela "Emitir NFS-e" →
  Editar). O XSD trata o grupo como opcional, mas o Anexo I traz a regra E0855 (obrigatório para competência a
  partir de 01/10/2026), que já rejeitou nota na homologação: por isso o gestor sempre envia o grupo, e
  **empresa sem CST, cClassTrib e cIndOp configurados não emite na 1.02** (erro antes de gastar número).
  Nos CST 400, 410 e 820, sem tributação no documento, o `cIndOp` não vai (E0859);
- `regApIBSCBSSN` e `cAtvSN` (Simples) **não existem no XSD 1.02 atual** e são do Release 4. O código está pronto
  e desligado (`RELEASE_4` em `leiaute.js`). Continue preenchendo os dois na tela: serão usados depois.
  Simple Care: regApIBSCBSSN = 1, cAtvSN = 7; NBS 1.2301.23.00, cIndOp 030101, CST 200 / cClassTrib 200029.

O gabarito da empresa pode ser de qualquer versão: o portal passou a gerar notas 1.02, e elas servem de
gabarito também para emitir na 1.01 (e o contrário). Comércio exterior (`comExt`) e dedução por documentos não têm
conversão segura: o gestor pede um gabarito da versão em uso.

Na virada, a nota assinada na 1.01 e reenviada depois continua saindo pelo endereço da 1.01, e a consulta "já existe
NFS-e para esta DPS?" olha os dois endereços. Se um deles não responder, a nota fica indeterminada, sem reenvio.

### Passo a passo para ligar a 1.02 na produção

1. **Antes:** esta versão publicada, junto com a correção de numeração (`fix/nfse-numero-dps-ja-usado`), que também
   aceita a chave nova, com letras, na substituição de nota.
2. **Configuração:** em "Emitir NFS-e" → Editar, preencher NBS, cIndOp, CST e cClassTrib de **todas** as empresas
   que emitem por certificado. Quem decide os códigos é o contador; conferir o cIndOp na tabela nova (Anexo VII v1.03.00).
3. **Homologação:** com uma empresa em homologação, emitir uma nota e conferir "autorizada", o PDF e, na prévia da DPS,
   `versao="1.02"`.
4. **Endereço:** num navegador com o certificado A1 instalado, abrir `https://sefin.nfse.gov.br/v2/docs/index` e
   conferir os métodos `POST /nfse`, `GET /dps/{id}` e `GET /nfse/{chaveAcesso}`. Se o caminho for outro, corrigir
   `URLS` em `sefin.js` antes de seguir.
5. **Pendências:** resolver as notas "indeterminada" ou "enviada" de produção, e escolher um horário sem emissão agendada.
6. **Ligar:** no Netlify, Site configuration → Environment variables, criar `NFSE_LEIAUTE_PRODUCAO` = `1.02` (contexto
   Production, escopo Functions) e publicar de novo (Deploys → Trigger deploy): variável nova só vale no próximo deploy.
7. **Conferir:** gerar a prévia de uma nota real (`versao="1.02"`, sem gastar número) e emitir **uma** nota verdadeira.
   Só liberar as demais depois de ela sair "autorizada".
8. **Voltar atrás:** apagar a variável (ou pôr `1.01`) e publicar de novo. Funciona enquanto a 1.01 estiver no ar.

**Release 4 (24/12/2026):** pode mudar o XSD da 1.02. Se a ideia é ligar perto dessa data, melhor esperar por ele.
Quando o portal publicar o XSD novo: trocar os arquivos de `__tests__/fixtures/xsd-1.02`, ver se
`regApIBSCBSSN`/`cAtvSN` entraram e com que obrigatoriedade, mudar `RELEASE_4` para `true`, rodar os testes e emitir em
homologação. **Quando a 1.01 for desligada:** tirar o endereço dela de `sefin.js`, senão as consultas ficam inconclusivas.

Testes: `leiaute.test.cjs` valida a DPS assinada contra os XSD oficiais (guardados em `__tests__/fixtures/xsd-*`) com
`xmllint-wasm`, dependência só de desenvolvimento (rodar `npm install` uma vez depois de atualizar).
O DANFSe lê `finNFSe`/`indDest`/`dest` da posição nova e da antiga.

## Cadastro de clientes do prestador (tomadores) — 23/10/2026

- Tabela `nfse_tomadores` (`supabase-schema-nfse-tomadores.sql`, aplicado): nome, CPF, apelidos, endereço,
  contato, descrição e valor padrão, por empresa. Mesma regra de RLS (logado só lê; escrita pela function).
- Tela "Emitir NFS-e" → **Clientes do prestador**: busca, cadastro/edição, e **importação de planilha de
  controle** (nome | CPF | meses...): descobre as colunas sozinha, lê apelido entre parênteses
  ("Maria Helena Costa (José Ricardo)"), completa CPF sem o zero à esquerda, avisa DV errado e CPF repetido
  (repetido fica de fora para conferência). Sempre com prévia antes de gravar.
- Ao importar atendimentos, o que faltar vem do cadastro: CPF **só quando o nome bate sem dúvida** (todas as
  palavras do nome menor, no mínimo duas, uma pessoa só) ou por apelido; nome parecido vira aviso com o
  candidato. Pelo nome, fica o nome da mensagem (mais completo); pelo apelido, a nota sai no nome do cadastro.
- **Lista datada** (agenda: linha com a data, depois "Nome valor" por linha) é reconhecida no texto colado.
- `nfse_empresas.descricao_padrao`: descrição do serviço quando nem a mensagem nem o cadastro trazem.
- Testes: `tomadores.test.cjs` (dados fictícios no formato da planilha real).

## Link "todas as notas emitidas" do cliente (27/10/2026)

- **Link:** `?notas=<token do painel>`. Na tela "Emitir NFS-e", o botão **Link: todas as notas** copia o link
  (`NotasEmitidasPage.jsx`). É separado do painel mensal: lista **todas** as NFS-e emitidas pela empresa,
  inclusive as que não saíram do gestor (Emissor Nacional, notas antigas). Tem busca (paciente, número,
  descrição), filtro por ano e mês, total, e por nota **PDF** (DANFSe com QR Code da consulta pública),
  **XML** e **WhatsApp** (link assinado do PDF, 30 dias). Canceladas e substituídas ficam escondidas, com
  opção de mostrar; o PDF delas sai com marca d'água.
- **De onde vêm:** distribuição do Ambiente de Dados Nacional, `GET adn.nfse.gov.br/contribuintes/DFe/{NSU}`
  com o A1 da empresa (`lib/nfse/adn.js`). Até 50 documentos por chamada, em ordem de NSU. Guardamos só as
  notas em que a empresa é **emitente** (`nfse_adn_notas`) e o último NSU lido (`nfse_adn_controle`);
  eventos de cancelamento (101101, 105104, 305101) e substituição (105102) marcam a nota.
  Conferido em 27/10/2026 com a Simple Care: 135 documentos desde 02/2023 (28 emitidas, 107 recebidas),
  leitura completa em menos de 1 s, DANFSe gerado para as 28.
- **Quando atualiza:** ao abrir o link, se a última leitura tiver mais de 15 min (function `nfse-emitidas`).
  Falha do ADN não derruba a página: mostra as notas já salvas, com aviso.
- **Banco:** `supabase-schema-nfse-adn.sql` (rodar no SQL Editor; mesma regra de RLS das outras `nfse_*`).
- Testes: `nfseEmitidas.test.cjs`.

## Regras herdadas do app local (não mudar)

- nDPS reservado e gravado **antes** de qualquer chamada HTTP; número nunca reutilizado.
- Timeout/erro de rede/5xx → `indeterminada`. Reenvio só depois de `GET /dps/{id}` responder `E2404`.
- XML assinado é guardado e reaproveitado em qualquer reenvio (mesmo Id, mesmo dhEmi).
- C14N: gerar a forma canônica diretamente; não confiar em canonizadores de terceiros sem o teste golden
  (o libxml2 e o signxml inserem `xmlns=""` em DPS com namespaces padrão aninhados → E0714 na Sefin).
- Homologação e produção com numeração separada.

## Andamento (15/10/2026)

- [x] Login (src/components/ComLogin.jsx), usuário criado no Supabase, cadastro público desligado.
- [x] Tabelas nfse_* com RLS (supabase-schema-nfse.sql) aplicadas no Supabase.
- [x] Núcleo JS em netlify/functions/lib/nfse/ com paridade byte a byte com o Python; function nfse.js.
      Testes: `npm run test:nfse` (32).
- [x] Tela "Emitir NFS-e" (src/pages/nfse/) e item no menu.
- [x] Migração da Simple Care: sequência série 900 = 9 (produção) e 4 (homologação); NFS-e 13 a 21 com XMLs
      num lote "migracao" (gerado por emissor-nfse/scripts/gerar_migracao_gestor.py, fora do git).
- [ ] Netlify: NFSE_CERT_KEY e NFSE_EMAILS_PERMITIDOS; publicar; configurar a Simple Care na tela
      (gabarito + certificado) e testar 1 nota em homologação antes de produção.
- [x] Painel do cliente com as notas emitidas e DANFSe em PDF (ver seção acima).
- [ ] Antes de publicar: emitir 1 nota em homologação, conferir o PDF pela tela de emissão e o painel
      (com uma nota de produção já migrada, ex.: NFS-e 21).
- [x] Fase 5 (recorrentes), semanal: "Notas recorrentes" na tela de emissão. Modelo com tomador (CNPJ ou CPF),
      descrição com {inicio}/{fim}; cada semana (seg a dom), inclusive a em andamento, aparece a emitir como
      cartão da nota (tela Hoje e tela de emissão). O escritório pode ajustar só aquela nota (tomador,
      descrição, data dentro da semana até hoje), digita o valor e a nota sai na hora (lib/nfse/recorrentes.js, supabase-schema-nfse-recorrentes-semanal.sql).
      Tomador pessoa jurídica: o campo cpf da nota guarda o CNPJ e a DPS sai com toma/CNPJ.
- [ ] Fase 4 (WhatsApp). Recorrente mensal.

## Trava de duplicidade e nota cancelada

Conferida na hora de emitir (não só na importação), contra as notas já emitidas ou em emissão do mesmo CPF:

- **Igual** — mesmo CPF, mesma data de atendimento e mesmo valor: bloqueada, nada é enviado.
- **Parecida** — mesmo CPF e mesmo valor, com data ou competência no mesmo mês: a tela pergunta
  nota por nota "Emitir mesmo assim?" (Cancelar pula a nota). Na revalidação do lote ela já aparece
  com o aviso "Possível nota repetida".

Nota cancelada no portal nacional: na linha da nota, **Cancelada no portal** registra o motivo. Ela sai do
painel do cliente, dos totais e da trava (a nota certa pode ser emitida de novo). Requer
`supabase-schema-nfse-cancelamento.sql` aplicado no Supabase.

## Endereço do tomador na DPS — E0234 (13/11/2026)

A DPS saía só com documento e nome do tomador. Com o leiaute novo, quando o `cIndOp` da empresa ou a
incidência do ISSQN cai no domicílio do tomador, a Sefin exige `toma/end` e rejeita com **E0234**.
`lib/nfse/enderecoTomador.js` transforma o endereço livre da nota no grupo `end`
(`endNac/cMun` + `CEP`, `xLgr`, `nro`, `xCpl`, `xBairro`):

- CEP da nota (ou o que estiver no texto) → município IBGE, logradouro e bairro pelo **ViaCEP**;
  número e complemento saem do texto ("Rua Tal, 150, Sala 3, Centro"); sem número, `S/N`;
- tomador **CNPJ** sem CEP utilizável: endereço do cadastro da Receita (**BrasilAPI**);
- sem dados suficientes, a DPS sai sem endereço, como antes.

Nota já rejeitada com E0234: "Copiar para corrigir" (o número rejeitado não volta), conferir se o
endereço tem número e CEP, e emitir a cópia. A prévia da DPS (ícone ao lado da nota) mostra o `<end>`.
Testes: `enderecoTomador.test.cjs` e o fluxo da function em `recorrente.test.cjs`.

## Emissão agendada (25/11/2026)

- **Pelo gestor:** Emitir NFS-e → Notas recorrentes → **Agendar** no modelo. Escolhe dia e hora (Brasília),
  valor, data do serviço (padrão: o dia da emissão), se conta como a nota da semana/mês ou é avulsa, e se
  vai no WhatsApp da empresa. A lista do modelo mostra os agendamentos (cancelar enquanto não saiu) e o
  resultado dos últimos 30 dias; a semana agendada aparece com "⏰ Emissão agendada" (também na tela Hoje).
- **Pelo grupo Documentos:** `agendar nfse <empresa> <modelo> <valor> <dd/mm> <hh:mm>` (sem hora: 9h).
  Mostra a prévia e só agenda depois do "sim"; quando a nota sai (ou não), o robô avisa no grupo.
  Vale para modelos recorrentes e modelos MEI (também pelo assistente do grupo ANALISTA JR, opção 2).
- **MEI:** NFS-e MEI → **Agendar** no modelo (dia e hora, valor, competência). Na hora marcada o robô põe a
  nota na fila do robô MEI (`nfse_mei_notas`, "na fila"), com as mesmas conferências do botão Emitir
  (senha cadastrada, nota repetida no mês); o robô MEI emite no portal e manda o PDF ao cliente. Um
  agendamento pendente por modelo e mês. Banco: `supabase-schema-nfse-agendamentos-mei.sql`.
- **Robô:** `nfse-agendamentos-cron` (a cada 5 min) emite com a mesma ação da tela (`recorrente_emitir`):
  ambiente, duplicidade e validação valem igual. Semana que já ganhou nota antes da hora: não sai outra
  (o agendamento fica "Não saiu" com o motivo). Execução que caiu no meio vira erro e não é repetida
  sozinha (confira a nota antes de emitir de novo).
- **Banco:** rodar `supabase-schema-nfse-agendamentos.sql` (tabela `nfse_agendamentos`). Sem ela, o botão
  avisa e o resto da tela segue normal. Código: `lib/nfse/agendamentos.js`.

## Número da DPS já usado no portal (11/12/2026)

O Emissor Web também pode ter usado a série da empresa (RR Planejamento: série 900 nº 3, de 01/12/2025).
Antes de reservar o número, o emissor consulta `GET /dps/{id}` e adianta `nfse_sequencias` até o primeiro
livre (`pularNumerosUsados`). Se mesmo assim a Sefin recusar, a mensagem original dela aparece junto.

**Leiaute 1.02:** em 12/2026 a produção ganhou endereços novos para a 1.02 (Sefin: `sefin.nfse.gov.br/v2`,
a confirmar na página de APIs do portal). O endereço atual, usado pelo gestor, continua na 1.01 até data a
divulgar; a adequação é recomendada até 01/01/2027. Não ligar `NFSE_NT009_PRODUCAO_A_PARTIR` sem trocar
também o endereço e a `versao` da DPS.

## Substituição de NFS-e (01/12/2026)

Nota autorizada não muda. Para corrigir (ex.: descrição), a Sefin emite uma **NFS-e substituta**, com
número novo, e a original fica substituída.

- **Tela "Emitir NFS-e"**: na nota emitida, link **substituir**. Pede a descrição nova e o motivo (vai na
  nota, mínimo de 15 caracteres). A substituta entra no mesmo lote, editável; emitir como as outras.
- **Function**: `{ acao: 'substituir', nota_id, campos: { descricao, ... }, motivo }` (`lotes.substituirNota`).
  A substituta guarda `substitui_nota_id`, `subst_chave` (chave da original) e `subst_motivo`.
- **DPS**: grupo `<subst>` logo antes de `<prest>`: `chSubstda`, `cMotivo` 99 (outros) e `xMotivo`
  (`dps.aplicarSubstituicao`).
- **Autorizada a substituta**, a original passa a `substituida`: sai do painel do cliente, dos totais e da
  trava de duplicidade. A substituta não trava como "Já emitida" contra a original (mesmo CPF/data/valor).
- **Banco**: rodar `supabase-schema-nfse-substituicao.sql` (colunas novas e o estado `substituida`). Sem ele,
  o botão avisa e o resto segue igual.
- Testes: `substituicao.test.cjs`.
