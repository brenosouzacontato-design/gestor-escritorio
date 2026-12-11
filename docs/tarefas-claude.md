# Tarefas para o Claude (worker no PC)

O gestor põe a tarefa na fila e o **Claude Code**, rodando no PC do escritório, abre o
OneFlow num navegador próprio, faz o serviço, devolve os arquivos ao gestor e, quando a
tarefa está ligada a uma obrigação, dá baixa nela. É o mesmo lugar onde já ficam as
tarefas do robô do servidor (`tarefas_robo`, ver [robo-oneflow.md](robo-oneflow.md)).
A diferença é quem executa:

| executor  | quem faz                          | como sabe o caminho        |
|-----------|-----------------------------------|----------------------------|
| `roteiro` | robô do servidor (`oneflow.py`)   | roteiro JSON gravado à mão |
| `claude`  | Claude no PC (`deploy/claude-worker`) | lê a tarefa e explora a tela |

## Como funciona

```
Fechamentos ERP  ("Fazer com o Claude (PC)" marcado → Gerar relatório)
   │  netlify/functions/tarefas-robo.js   (login do escritório)
   ▼
tarefas_robo  executor='claude', status na_fila
   │  a cada minuto, pela function tarefas-claude-worker.js (token próprio, sem chave do Supabase no PC)
   ▼
deploy/claude-worker/worker.mjs  (no PC)
   1. monta as instruções: modelos/_regras.md + modelos/<tipo>.md + dados da tarefa
   2. roda `claude -p` com o navegador Playwright (perfil em dados/perfil, login salvo)
      — ferramentas liberadas: navegador, Write/Read/Glob na pasta da tarefa. Sem Bash, sem web.
   3. o Claude grava dados/tarefas/<id>/resultado.json (ok | login | aprovacao | erro)
   4. o worker sobe os arquivos baixados (URL assinada do storage), grava em "documentos"
      e conclui; com obrigação ligada e dar_baixa, a obrigação vira 'concluido'
```

O Claude **nunca** recebe a senha do OneFlow nem tem acesso ao banco: quem grava no
gestor é o worker, com regras fixas na function (só caminhos da própria tarefa, só
PDF/planilha/CSV/ZIP/TXT, no máximo 20 arquivos).

**Sessão caiu:** o Claude para com `login`, a tarefa fica em "Claude esperando login" e o
worker abre o Chrome com o perfil dele no OneFlow. Entre, **feche a janela**, e as tarefas
voltam para a fila sozinhas.

**Aprovação:** tipos que gravam no OneFlow (férias, rescisão... nas próximas fases) entram
em `EXIGE_APROVACAO` na function. O Claude para antes do clique final com status
`aguardando_aprovacao` e um resumo; a ação `aprovar` devolve a tarefa à fila e o Claude
retoma a mesma sessão para concluir. Relatório da folha é só consulta e não para.

## Instalar

1. Rode `supabase-schema-tarefas-claude.sql` no Supabase (depois do `supabase-schema-tarefas-robo.sql`).
2. No Netlify, crie a variável `CLAUDE_WORKER_TOKEN` (24+ caracteres) e faça o deploy:
   ```
   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
   ```
3. Atualize o robô do servidor (`bash robo-parcelamentos/instalar.sh`): ele passa a ignorar
   as tarefas do Claude.
4. No PC:
   ```
   npm install -g @anthropic-ai/claude-code
   claude            # uma vez, para entrar com a sua conta do Claude
   cd deploy\claude-worker
   copy .env.exemplo .env     # preencha GESTOR_URL e CLAUDE_WORKER_TOKEN
   node worker.mjs login      # entre no OneFlow e feche a janela
   node worker.mjs testar
   iniciar-worker.bat
   ```
   Para ligar junto com o Windows: atalho de `iniciar-worker.bat` em `shell:startup`.

## Comandos

```
node worker.mjs rodar    # fica olhando a fila (o .bat faz isso)
node worker.mjs uma      # uma tarefa e sai — bom para o primeiro teste
node worker.mjs login    # refaz o login do OneFlow no navegador do worker
node worker.mjs testar   # confere .env, Claude Code, Chrome e acesso ao gestor
```

Cada tarefa deixa em `dados/tarefas/<id>/`: o `resultado.json`, a saída do Claude
(`claude-saida.json`, com custo e id da sessão), erros e os arquivos do navegador. Para
ver o que ele fez passo a passo: `claude --resume <session_id>` nessa pasta.

Entrega: documentos (pdf, xlsx, csv, zip, txt) vão para a pasta da empresa. Numa tarefa
livre que grava algo e não gera documento, o print da tela de confirmação que o Claude
listar fica na tarefa como comprovante (não vai para a empresa nem para o cliente); se
um arquivo listado não for achado no PC, a tarefa livre conclui com aviso em vez de erro.
Tarefa em erro cujo trabalho já está certo no OneFlow: botão **Já foi feita** (não refaz
nada; dá baixa na obrigação se pedida). **Tentar de novo** refaz do zero.

## Tela "Tarefas do Claude" (texto livre e agendamento)

Menu **Mais → Tarefas do Claude**. Você descreve o que quer em português ("calcular as
férias do João de 10/01 a 08/02, baixar recibo e aviso"), marca a(s) empresa(s) e escolhe
quando:

- **Assim que possível**: entra na fila na hora;
- **Numa data e hora**: `tarefas_robo.agendada_para`; o worker só pega a partir dela;
- **Todo mês**: `tarefas_claude_agenda` (dia 1–28 + hora de Brasília + competência do mês
  anterior/atual/nenhuma). Quem cria as tarefas do mês é a ação `pegar` da function do
  worker, então só acontece com o PC ligado; se ele estiver desligado no dia, cria quando
  voltar.

Vira uma tarefa `tipo='livre'` por empresa (modelo `modelos/livre.md`). Aprovação:

- consulta, conferência ou download → o Claude termina sozinho (`ok`, com ou sem arquivo:
  a resposta fica no resumo);
- se precisar **gravar** (calcular, fechar, transmitir, excluir) → ele preenche, para antes
  do clique final, manda o print da tela de conferência e o resumo do que vai gravar, e a
  tarefa fica em **Esperando sua aprovação**. *Aprovar e gravar* devolve para a fila e o
  Claude retoma a mesma sessão para concluir; *Recusar* cancela sem gravar nada.

Se escolher uma única empresa, dá para ligar a tarefa a uma obrigação aberta e dar baixa
nela ao final. SQL: `supabase-schema-tarefas-claude-livre.sql` (depois do
`supabase-schema-tarefas-claude.sql`).

## Tipo novo de tarefa

1. `modelos/<tipo>.md`: o que fazer, em português, com `{empresa}`, `{cnpj_fmt}`,
   `{cnpj}`, `{competencia}`, `{url_oneflow}`. Diga o que é só consulta e o que grava.
2. Acrescente o tipo no `check` de `tarefas_robo.tipo` (SQL) e em `TIPOS` da
   `tarefas-robo.js`; se grava no OneFlow, também em `EXIGE_APROVACAO`.
3. Teste com `node worker.mjs uma` e confira a pasta da tarefa.

Quando um tipo estiver estável, dá para gravar o caminho como roteiro do robô do
servidor (`oneflow-gravar`) e trocar o executor: fica mais rápido e não depende do PC.

## Cadastrar parcelamentos no OneFlow

Tela **Parcelamentos** (geral ou na aba da empresa), bloco **Parcelamentos no OneFlow**:
**Cadastrar ativos no OneFlow** cria uma tarefa livre do Claude para cada parcelamento
ativo do gestor que ainda não foi mandado. Na busca do Integra (aba da empresa), cada
parcelamento do Simples/MEI achado tem o botão **Cadastrar no OneFlow**.

O Claude procura o parcelamento no OneFlow; se já existir, termina sem gravar. Se não,
preenche só com os dados do gestor e para antes de salvar (**Esperando sua aprovação**
em Tarefas do Claude). A instrução leva a marca `[parcelamento:<id>]` (ou
`[parcelamento:integra:<cliente>:<sistema>]`), que é como o gestor sabe o que já foi
mandado; tarefa com erro ou recusada libera o parcelamento para mandar de novo.
Texto da instrução: `src/lib/parcelamentosOneflow.js`. Nada de SQL novo.
