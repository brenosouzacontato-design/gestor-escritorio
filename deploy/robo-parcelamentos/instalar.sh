#!/usr/bin/env bash
# Sobe o robô de guias de parcelamento no mesmo servidor da Evolution API
# (deploy/whatsapp). Precisa que o deploy/whatsapp/instalar.sh já tenha rodado.
#
# Uso, no servidor, como root, de dentro desta pasta copiada pro servidor:
#   bash instalar.sh
# Pode rodar de novo (atualização): mantém o .env e a senha da tela remota.
#
# O que faz:
#   1. copia o robô para /opt/gestor-robo e pede as configurações (uma vez);
#   2. publica a tela remota (noVNC) em https://SEU-DOMINIO/robo/, com senha,
#      pelo Caddy que já atende a Evolution;
#   3. constrói e sobe o container e manda uma mensagem de teste no WhatsApp.
set -euo pipefail

ORIGEM=$(cd "$(dirname "$0")" && pwd)
PASTA=/opt/gestor-robo
WPP=/opt/gestor-whatsapp
ENV="$PASTA/.env"

[ "$(id -u)" = 0 ] || { echo "Rode como root (sudo bash instalar.sh)."; exit 1; }
[ -f "$WPP/.env" ] || { echo "Não achei $WPP/.env — rode antes o deploy/whatsapp/instalar.sh."; exit 1; }
# shellcheck disable=SC1091
. "$WPP/.env"   # DOMINIO, EVOLUTION_API_KEY, EVOLUTION_INSTANCE

mkdir -p "$PASTA/dados/certificado" "$PASTA/dados/emissor" "$PASTA/dados/oneflow"
chmod 700 "$PASTA/dados/certificado" "$PASTA/dados/emissor" "$PASTA/dados/oneflow"
cp "$ORIGEM"/{Dockerfile,docker-compose.yml,requirements.txt,supervisord.conf,*.py,configurar-ecac.sh,configurar-emissor.sh} "$PASTA"/
cp -r "$ORIGEM/roteiros" "$PASTA"/
cd "$PASTA"

# ── 1. Configuração (perguntada uma vez, guardada em .env) ─────────────
[ -f "$ENV" ] && . "$ENV"
if [ -z "${SUPABASE_SERVICE_KEY:-}" ]; then
  read -rp "SUPABASE_URL [https://kaheieshcaqmhqzvwino.supabase.co]: " SUPABASE_URL
  SUPABASE_URL=${SUPABASE_URL:-https://kaheieshcaqmhqzvwino.supabase.co}
  read -rsp "SUPABASE_SERVICE_KEY (a mesma do Netlify; não aparece ao digitar): " SUPABASE_SERVICE_KEY; echo
fi
if [ -z "${NOTIFICAR_WHATSAPP:-}" ]; then
  read -rp "WhatsApp que recebe os avisos (só números, com 55 e DDD; vários separados por vírgula): " NOTIFICAR_WHATSAPP
fi
# Opcional: só pergunta na primeira instalação (vazia no .env = o robô pede a senha do MEI ao gestor).
if [ -z "${NFSE_CERT_KEY+x}" ]; then
  read -rsp "NFSE_CERT_KEY (opcional: Enter pula, o robô pede a senha do MEI ao gestor): " NFSE_CERT_KEY; echo
fi
# Chave AES de 32 bytes em base64 tem 44 caracteres; outra coisa digitada aqui quebraria a leitura das senhas
NFSE_CERT_KEY=$(printf %s "${NFSE_CERT_KEY:-}" | tr -d '[:space:]')
if [ -n "$NFSE_CERT_KEY" ] && [ ${#NFSE_CERT_KEY} -ne 44 ]; then
  echo "NFSE_CERT_KEY inválida (precisa ser a chave de 44 caracteres do Netlify); deixando vazia."
  NFSE_CERT_KEY=
fi
ROBO_USUARIO=${ROBO_USUARIO:-breno}
if [ -z "${ROBO_SENHA:-}" ]; then
  ROBO_SENHA=$(openssl rand -base64 12 | tr -d '/+=' | cut -c1-12)
fi
TELEGRAM_BOT_TOKEN=${TELEGRAM_BOT_TOKEN:-}
TELEGRAM_CHAT_ID=${TELEGRAM_CHAT_ID:-}
DIAS_EXECUCAO=${DIAS_EXECUCAO:-20,25}
HORA_EXECUCAO=${HORA_EXECUCAO:-09:00}
MINUTOS_CAPTCHA=${MINUTOS_CAPTCHA:-30}
ECAC_DIAS_SEMANA=${ECAC_DIAS_SEMANA-0,3}
ECAC_HORA=${ECAC_HORA:-08:00}
ECAC_DIAS_PAGAMENTOS=${ECAC_DIAS_PAGAMENTOS:-90}
ECAC_SITUACAO_DIAS=${ECAC_SITUACAO_DIAS:-7}
GESTOR_URL=${GESTOR_URL:-https://gestorcount.netlify.app}
EMISSOR_ATIVO=${EMISSOR_ATIVO:-1}
EMISSOR_TRANSMITIR=${EMISSOR_TRANSMITIR:-1}
MEI_ATIVO=${MEI_ATIVO:-1}
MEI_TRANSMITIR=${MEI_TRANSMITIR:-1}
ONEFLOW_ATIVO=${ONEFLOW_ATIVO:-1}
SIMPLES_ATIVO=${SIMPLES_ATIVO:-1}
ONEFLOW_ENVIAR_PDF=${ONEFLOW_ENVIAR_PDF:-0}

umask 077
cat > "$ENV" <<EOF
SUPABASE_URL=$SUPABASE_URL
SUPABASE_SERVICE_KEY=$SUPABASE_SERVICE_KEY
EVOLUTION_API_URL=http://evolution:8080
EVOLUTION_API_KEY=$EVOLUTION_API_KEY
EVOLUTION_INSTANCE=$EVOLUTION_INSTANCE
NOTIFICAR_WHATSAPP=$NOTIFICAR_WHATSAPP
TELEGRAM_BOT_TOKEN=$TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID=$TELEGRAM_CHAT_ID
LINK_TELA_REMOTA="https://$DOMINIO/robo/vnc.html?autoconnect=1&resize=scale&path=robo/websockify&v=2"
DIAS_EXECUCAO=$DIAS_EXECUCAO
HORA_EXECUCAO=$HORA_EXECUCAO
MINUTOS_CAPTCHA=$MINUTOS_CAPTCHA
ECAC_DIAS_SEMANA=$ECAC_DIAS_SEMANA
ECAC_HORA=$ECAC_HORA
ECAC_DIAS_PAGAMENTOS=$ECAC_DIAS_PAGAMENTOS
ECAC_SITUACAO_DIAS=$ECAC_SITUACAO_DIAS
GESTOR_URL=$GESTOR_URL
EMISSOR_ATIVO=$EMISSOR_ATIVO
EMISSOR_TRANSMITIR=$EMISSOR_TRANSMITIR
NFSE_CERT_KEY=$NFSE_CERT_KEY
MEI_ATIVO=$MEI_ATIVO
MEI_TRANSMITIR=$MEI_TRANSMITIR
ONEFLOW_ATIVO=$ONEFLOW_ATIVO
SIMPLES_ATIVO=$SIMPLES_ATIVO
ONEFLOW_ENVIAR_PDF=$ONEFLOW_ENVIAR_PDF
ROBO_USUARIO=$ROBO_USUARIO
ROBO_SENHA=$ROBO_SENHA
TZ=America/Sao_Paulo
EOF
umask 022

# ── 2. Tela remota no Caddy da Evolution ───────────────────────────────
HASH=$(docker run --rm caddy:2.8 caddy hash-password --plaintext "$ROBO_SENHA")
# O Safari/iPhone não repete a senha no websocket: quem abre a página com a senha recebe
# um cookie que só vale para o websocket. O header fica em "route", depois do basic_auth,
# para o cookie nunca sair sem senha; "no-store" evita página em cache sem cookie.
COOKIE=$(openssl rand -hex 32)
cat > "$WPP/Caddyfile.robo" <<EOF
	@robo_tela {
		path /robo/websockify
		header_regexp tela Cookie (^|;\\s*)robo_tela=$COOKIE(;|\$)
	}
	handle @robo_tela {
		uri strip_prefix /robo
		reverse_proxy robo-parcelamentos:6080 {
			header_up -Cookie
		}
	}
	handle_path /robo/* {
		route {
			basic_auth {
				$ROBO_USUARIO $HASH
			}
			header +Set-Cookie "robo_tela=$COOKIE; Path=/robo/; Max-Age=43200; Secure; HttpOnly; SameSite=Strict"
			header Cache-Control "no-store"
			reverse_proxy robo-parcelamentos:6080 {
				header_up -Cookie
			}
		}
	}
EOF
chmod 600 "$WPP/Caddyfile.robo"
# mesmo modelo de Caddyfile do deploy/whatsapp/instalar.sh (que também inclui Caddyfile.*)
EXTRA=""
for f in "$WPP"/Caddyfile.*; do [ -f "$f" ] && EXTRA="$EXTRA$(cat "$f")"$'\n'; done
cat > "$WPP/Caddyfile" <<EOF
{\$DOMINIO} {
$EXTRA	handle {
		reverse_proxy evolution:8080
	}
}
EOF
chmod 600 "$WPP/Caddyfile"

# ── 3. Sobe o robô e recarrega o Caddy ─────────────────────────────────
echo ">> Construindo o robô (a primeira vez demora alguns minutos)..."
docker compose build -q
docker compose up -d
(cd "$WPP" && docker compose --env-file "$WPP/.env" restart caddy >/dev/null)

sleep 8
echo ">> Mandando mensagem de teste..."
docker compose exec -T robo python robo.py testar-aviso || true

cat <<EOF

========================================================================
 Robô no ar. Ele roda sozinho nos dias $DIAS_EXECUCAO às $HORA_EXECUCAO
 (se cair em fim de semana, na segunda) e avisa no WhatsApp.

 Tela remota (pra resolver o captcha, abre no celular):
   https://$DOMINIO/robo/vnc.html?autoconnect=1&resize=scale&path=robo/websockify&v=2
   usuário: $ROBO_USUARIO
   senha:   $ROBO_SENHA

 Rodar agora:        cd $PASTA && docker compose exec robo python robo.py rodar
 Ver o que ele faz:  cd $PASTA && docker compose logs -f robo
 Configurações:      $ENV (dias, hora, números, Telegram) — depois: docker compose up -d
 e-CAC (certificado): bash $PASTA/configurar-ecac.sh /caminho/certificado.pfx
 NF-e de venda (login do Emissor): bash $PASTA/configurar-emissor.sh
 OneFlow (relatório da folha): cd $PASTA && docker compose exec robo python robo.py oneflow-gravar CNPJ MM/AAAA
========================================================================
EOF
