"""Entrada no portal do Simples Nacional / Simei com o código de acesso da empresa
(cadastrado no gestor, tela Parcelamentos → Códigos de acesso do Simples).

O login tem hCaptcha: o robô preenche CNPJ, CPF do responsável e código, e uma
pessoa resolve o captcha e clica em "Continuar" pela tela remota. O robô nunca
envia o login sozinho nem tenta de novo depois de uma recusa (código errado
repetido pode bloquear o acesso).

`entrar(page, acesso)` deixa a página logada, para as rotinas que forem usar o
portal. Por enquanto quem usa é o "Testar acesso" do gestor (`rodar`).
Campos conferidos na página pública em 30/11/2026; o que aparece depois do
login ainda não foi visto — ver docs/codigo-acesso-simples.md.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
import time

import requests
from playwright.sync_api import Page, sync_playwright

import notificador as aviso
from gestor_db import KEY, _req, agora

log = logging.getLogger("simples")

BASE = "https://www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=t&area="
URL_SIMPLES = os.environ.get("SIMPLES_URL_LOGIN", BASE + "1")
URL_MEI = os.environ.get("SIMPLES_URL_LOGIN_MEI", BASE + "2")
GESTOR_URL = os.environ.get("GESTOR_URL", "https://gestorcount.netlify.app").rstrip("/")
LINK_TELA = os.environ.get("LINK_TELA_REMOTA", "")
MINUTOS = int(os.environ.get("MINUTOS_CAPTCHA", "30"))

CAMPO_CNPJ, CAMPO_CPF, CAMPO_CODIGO = 'input[id$="txtCNPJ"]', 'input[id$="txtCPFResponsavel"]', 'input[id$="txtCodigoAcesso"]'
RE_RECUSA = re.compile(
    r"[^\n]*(?:c[oó]digo de acesso|cpf|cnpj|usu[aá]rio)[^\n]*(?:inv[aá]lid|incorret|n[aã]o confere|expirad|bloquead|n[aã]o cadastrad)[^\n]*", re.I)


class AcessoRecusado(Exception):
    """O portal não aceitou o CPF/código: alguém precisa corrigir o cadastro."""


class NinguemResolveu(Exception):
    pass


def recusa(texto: str) -> str | None:
    """Mensagem de recusa do portal, se houver no texto da página."""
    m = RE_RECUSA.search(texto or "")
    return re.sub(r"\d{6,}", "***", m.group(0).strip())[:200] if m else None


def url_login(regime: str | None) -> str:
    return URL_MEI if (regime or "").strip().upper() == "MEI" else URL_SIMPLES


# ---------------------------------------------------------------- gestor
def credencial(acesso_id: str) -> dict:
    segredo = hashlib.sha256(f"{KEY}:gestor-interno".encode()).hexdigest()  # = lib/autenticacao.js
    r = requests.post(f"{GESTOR_URL}/.netlify/functions/simples-acesso", timeout=60,
                      headers={"x-segredo-interno": segredo}, json={"acao": "credencial", "id": acesso_id})
    if r.status_code >= 400:
        raise RuntimeError(f"Gestor não entregou o código de acesso ({r.status_code}).")
    return r.json()


def pegar_testes() -> list[dict]:
    """Testes pedidos na tela; limpa a fila na mesma chamada."""
    try:
        return _req("PATCH", "/rest/v1/simples_acessos", params={
            "teste_solicitado_em": "not.is.null", "select": "id,nome,cnpj,mei,clientes(nome,cnpj,regime)",
        }, json={"teste_solicitado_em": None, "status": "testando", "mensagem": "O robô pegou o pedido", "testado_em": agora()},
            headers={"Prefer": "return=representation"}) or []
    except RuntimeError as e:
        if "simples_acessos" in str(e):  # supabase-schema-simples-acessos.sql não aplicado
            return []
        raise


def empresa(acesso: dict) -> dict:
    """{nome, cnpj, regime} da empresa cadastrada ou, no avulso, do próprio acesso."""
    return acesso.get("clientes") or {
        "nome": acesso.get("nome"), "cnpj": acesso.get("cnpj"), "regime": "MEI" if acesso.get("mei") else None}


def marcar(acesso_id: str, status: str, msg: str) -> None:
    # só quem está em teste: se trocaram o código no meio, o resultado é do código antigo
    _req("PATCH", "/rest/v1/simples_acessos", params={"id": f"eq.{acesso_id}", "status": "eq.testando"},
         json={"status": status, "mensagem": msg[:300], "testado_em": agora()}, headers={"Prefer": "return=minimal"})


# ---------------------------------------------------------------- portal
def _preencher(page: Page, seletor: str, valor: str) -> None:
    """As mensagens de erro do Playwright repetem o valor digitado: nunca deixar passar."""
    try:
        page.locator(seletor).first.fill(valor, timeout=20000)
    except Exception:  # noqa: BLE001
        raise RuntimeError("O portal do Simples mudou: não achei os campos do login.") from None


def entrar(page: Page, acesso: dict, minutos: int = MINUTOS) -> None:
    """acesso: {id, clientes: {nome, cnpj, regime}} ou, avulso, {id, nome, cnpj, mei}. Volta com a página logada."""
    c = empresa(acesso)
    cred = credencial(acesso["id"])
    page.goto(url_login(c.get("regime")), wait_until="domcontentloaded")
    _preencher(page, CAMPO_CNPJ, re.sub(r"\D", "", c.get("cnpj") or ""))
    _preencher(page, CAMPO_CPF, cred["cpf"])
    _preencher(page, CAMPO_CODIGO, cred["codigo"])
    aviso.texto(f"🔑 Simples Nacional — {c.get('nome')}: preenchi o acesso. Abra {LINK_TELA}, "
                'clique em "Continuar" e resolva o captcha se aparecer.')
    fim = time.time() + minutos * 60
    while time.time() < fim:
        page.wait_for_timeout(1500)
        try:
            texto, campos = page.inner_text("body"), page.locator(CAMPO_CODIGO).count()
        except Exception:  # noqa: BLE001 — página trocando
            continue
        msg = recusa(texto)
        if msg and campos:
            raise AcessoRecusado(msg)
        # sem o campo do código, num endereço da Receita e com página carregada: entrou
        if not campos and len(texto.strip()) > 80 and re.match(r"https://[^/]*\.fazenda\.gov\.br/", page.url):
            if msg:
                raise AcessoRecusado(msg)
            if not re.search(r"\b(erro|indispon[ií]vel|tente novamente)\b", texto, re.I):
                return
    raise NinguemResolveu(f"Ninguém concluiu o login em {minutos} min.")


def rodar() -> int:
    testes = pegar_testes()
    for t in testes:
        nome = empresa(t).get("nome")
        try:
            with sync_playwright() as pw:
                navegador = pw.chromium.launch(headless=os.environ.get("ROBO_HEADLESS") == "1",
                                               args=["--window-size=1280,800", "--window-position=0,0"])
                try:
                    # contexto novo por empresa: a sessão de uma não passa para outra
                    entrar(navegador.new_context(viewport=None, locale="pt-BR").new_page(), t)
                finally:
                    navegador.close()
            status, msg = "ok", "Entrou no portal do Simples Nacional."
        except AcessoRecusado as e:
            status, msg = "recusado", str(e)
        except Exception as e:  # noqa: BLE001
            log.warning("Teste de acesso do Simples falhou: %s", type(e).__name__)
            status = "erro"
            msg = str(e) if isinstance(e, (RuntimeError, NinguemResolveu)) else f"Falha ao abrir o portal ({type(e).__name__})."
        marcar(t["id"], status, msg)
        aviso.texto(f"{'✅' if status == 'ok' else '❌'} Acesso do Simples — {nome}: {msg}")
    return len(testes)
