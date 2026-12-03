"""Emissão da parcela no SISPAR público da PGFN (o atalho "DARF prestação" do
Regularize): CPF/CNPJ + número do parcelamento + hCaptcha. Não precisa de
login gov.br. O captcha é resolvido por uma pessoa pela tela remota (noVNC);
o robô só espera o token aparecer e segue sozinho.

Seletores conferidos na tela real em 30/10/2026 (versão 2.6.5 do SISPAR).
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from typing import Callable

from playwright.sync_api import Page, TimeoutError as PWTimeout

URL_FORM = "https://sisparnet.pgfn.fazenda.gov.br/sisparInternet/internet/darf/consultaParcelamentoDarfInternet.xhtml"
CAMPO_DOC = '[id="formConsultaParcelamentoDarf:imNrCpfCnpjParcelamento"]'
CAMPO_CONTA = '[id="formConsultaParcelamentoDarf:imNrContaParcelamento"]'


class SemEmissao(Exception):
    """O SISPAR recusou a emissão (ex.: 'situação do parcelamento não permite').
    `diagnostico`: o que a tela mostrava (tabela de prestações e links), pro log."""

    def __init__(self, msg: str, diagnostico: str | None = None):
        super().__init__(msg)
        self.diagnostico = diagnostico


class CaptchaNaoResolvido(Exception):
    pass


@dataclass
class Emissao:
    conteudo: bytes
    prestacao: int | None
    total_parcelas: int | None
    pagas: int | None
    linhas: list = field(default_factory=list)


def _preencher(page: Page, seletor: str, valor: str) -> None:
    campo = page.locator(seletor)
    campo.click()
    campo.press("Control+A")
    campo.press("Delete")
    # máscara do campo: limpar via JS antes de digitar evita sobra do valor anterior
    page.eval_on_selector(seletor, "el => { el.value = '' }")
    campo.type(valor, delay=60)
    if re.sub(r"\D", "", campo.input_value()) != valor:
        raise RuntimeError(f"Campo não aceitou o valor ({campo.input_value()!r}).")


def _token_captcha(page: Page) -> str:
    return page.evaluate("() => document.querySelector('[name=h-captcha-response]')?.value || ''")


def esperar_captcha(page: Page, minutos: int, ao_esperar: Callable[[int], None] | None = None) -> None:
    """Espera alguém clicar no hCaptcha pela tela remota. `ao_esperar(min)` é
    chamado a cada 10 minutos de espera (lembrete)."""
    inicio = time.time()
    proximo_lembrete = 10
    while time.time() - inicio < minutos * 60:
        if _token_captcha(page):
            return
        decorrido = int((time.time() - inicio) / 60)
        if ao_esperar and decorrido >= proximo_lembrete:
            ao_esperar(decorrido)
            proximo_lembrete += 10
        page.wait_for_timeout(1500)
    raise CaptchaNaoResolvido(f"Captcha não resolvido em {minutos} min.")


# "Não emitido" pode vir com outra caixa/acentuação ou como botão
RE_NAO_EMITIDO = re.compile(r"n[aã]o\s*emitid", re.I)


def _diagnostico(page: Page) -> str:
    """Linhas da tabela de prestações com o texto/tipo de cada link ou botão
    da linha — sem dados do devedor (só prestação, vencimento, valores, situação)."""
    return page.evaluate("""() => [...document.querySelectorAll('tr')]
        .filter(tr => tr.cells.length >= 4 && /^\\d{1,4}$/.test((tr.cells[0].innerText || '').trim()))
        .slice(0, 80)
        .map(tr => [...tr.cells].map(td => {
            const t = td.innerText.trim().replace(/\\s+/g, ' ');
            const acoes = [...td.querySelectorAll('a,button,input[type=submit],input[type=image],img')]
              .map(e => `<${e.tagName.toLowerCase()} ${(e.getAttribute('title') || e.getAttribute('alt') || e.value || '').trim()}>`)
              .join('');
            return acoes ? `${t} ${acoes}` : t;
        }).join(' | '))
        .join('\\n')""")


def _linhas_prestacoes(page: Page) -> list[list[str]]:
    return page.evaluate("""() => [...document.querySelectorAll('tr')]
        .map(tr => [...tr.cells].map(td => td.innerText.trim()))
        .filter(c => c.length >= 5 && /^\\d{4}$/.test(c[0]))""")


def _abrir_parcelamento(page: Page, documento: str, conta: str, minutos_captcha: int,
                       ao_preencher: Callable[[], None] | None = None,
                       ao_esperar: Callable[[int], None] | None = None) -> str:
    """Preenche, espera o captcha, consulta e espera a tabela de prestações. Devolve o texto da página."""
    page.goto(URL_FORM, wait_until="domcontentloaded")
    rejeitar = page.get_by_role("button", name="Rejeitar")
    if rejeitar.count() and rejeitar.first.is_visible():
        rejeitar.first.click()

    _preencher(page, CAMPO_DOC, documento)
    _preencher(page, CAMPO_CONTA, conta)
    if ao_preencher:
        ao_preencher()
    esperar_captcha(page, minutos_captcha, ao_esperar)

    page.get_by_role("button", name="Consultar").click()
    try:  # JSF: a resposta pode ser outra página ou mensagem na mesma
        page.wait_for_function(
            "() => document.body && /Dados da Negocia|N[AÃ]O PERMITE|INV[AÁ]LID|N[AÃ]O ENCONTRAD/i.test(document.body.innerText)",
            timeout=45000)
    except PWTimeout:
        pass
    page.wait_for_load_state("domcontentloaded")
    texto = page.inner_text("body")
    if "NAO PERMITE EMISSAO" in texto.upper().replace("Ã", "A"):
        raise SemEmissao("Situação do parcelamento não permite emissão de DARF.")
    if "consultaParcelamento" in page.url and "Dados da Negocia" not in texto:
        msgs = [l for l in texto.splitlines() if l.isupper() and len(l) > 15]
        raise RuntimeError("SISPAR não abriu o parcelamento: " + (msgs[-1] if msgs else "sem mensagem"))
    _esperar_tabela(page)
    return page.inner_text("body")


def _esperar_tabela(page: Page, timeout: int = 90000) -> None:
    # Os dados da negociação aparecem antes; a tabela de prestações chega
    # depois, atrás do aviso "Aguarde — Solicitação em processamento...".
    # Sem esperar, o robô lia a página vazia e achava que não havia parcela.
    try:
        page.wait_for_function(
            """() => {
                const ocupado = [...document.querySelectorAll('div,span')].some(e =>
                    e.offsetParent !== null && e.children.length === 0 &&
                    /Solicita[cç][aã]o em processamento/i.test(e.textContent || ''));
                return !ocupado && /emitid/i.test(document.body.innerText);
            }""",
            timeout=timeout)
    except PWTimeout:
        pass  # segue; sem a tabela, cai no diagnóstico


def _links_nao_emitidos(page: Page):
    nao_emitido = page.get_by_role("link", name=RE_NAO_EMITIDO)
    if not nao_emitido.count():
        nao_emitido = page.get_by_text(RE_NAO_EMITIDO)
    return nao_emitido


def _baixar(page: Page, alvo) -> bytes:
    """Clica no "Não emitido" da linha, emite e baixa o PDF."""
    alvo.click()
    page.get_by_role("button", name="Emitir").locator("visible=true").first.click(timeout=20000)
    page.wait_for_load_state("networkidle")
    link_pdf = page.get_by_role("link", name=re.compile(r"^\d{10,}$")).first
    try:
        with page.expect_download(timeout=60000) as info:
            link_pdf.click()
        caminho = info.value.path()
        conteudo = open(caminho, "rb").read()
    except PWTimeout:
        raise RuntimeError("Cliquei no documento gerado, mas o PDF não baixou.")
    if not conteudo.startswith(b"%PDF"):
        raise RuntimeError("O arquivo baixado não é PDF.")
    return conteudo


def _sem_emissao(page: Page) -> SemEmissao:
    try:
        diag = _diagnostico(page)
    except Exception as e:  # noqa: BLE001
        diag = f"(não consegui ler a tabela: {e})"
    return SemEmissao("Nenhuma parcela em aberto para emitir.", diag)


def emitir_parcela(page: Page, documento: str, conta: str, minutos_captcha: int,
                   ao_preencher: Callable[[], None] | None = None,
                   ao_esperar: Callable[[int], None] | None = None) -> Emissao:
    texto = _abrir_parcelamento(page, documento, conta, minutos_captcha, ao_preencher, ao_esperar)
    total = re.search(r"Total de Parcelas:\s*(\d+)", texto)
    linhas = _linhas_prestacoes(page)
    pagas = sum(1 for c in linhas if c[2] in ("0.00", "0,00"))

    nao_emitido = _links_nao_emitidos(page)
    if not nao_emitido.count():
        raise _sem_emissao(page)
    alvo = nao_emitido.first
    prestacao = alvo.evaluate("a => a.closest('tr')?.cells[0]?.innerText.trim()")
    conteudo = _baixar(page, alvo)

    return Emissao(
        conteudo=conteudo,
        prestacao=int(prestacao) if prestacao and prestacao.isdigit() else None,
        total_parcelas=int(total.group(1)) if total else None,
        pagas=pagas,
        linhas=linhas,
    )


# ---------------------------------------------------------------- todas as parcelas em aberto
RE_DATA = re.compile(r"(\d{2})/(\d{2})/(\d{4})")


def vencimento_da_linha(celulas: list[str]) -> str | None:
    """Primeira data dd/mm/aaaa da linha da tabela, em ISO."""
    for c in celulas:
        m = RE_DATA.search(c or "")
        if m:
            return f"{m.group(3)}-{m.group(2)}-{m.group(1)}"
    return None


def escolher_em_aberto(linhas: list[dict], ate_iso: str, maximo: int) -> list[dict]:
    """Das linhas "Não emitido" ({prestacao, vencimento, celulas}), as que vencem até `ate_iso`
    (vencidas e do mês), da mais antiga para a mais nova. Sem data na linha: só a primeira."""
    com_data = [l for l in linhas if l.get("vencimento")]
    if not com_data:
        return linhas[:1]
    escolhidas = [l for l in com_data if l["vencimento"] <= ate_iso]
    escolhidas.sort(key=lambda l: (l["vencimento"], l.get("prestacao") or 0))
    return escolhidas[:maximo]


@dataclass
class ResultadoEmAberto:
    print_tabela: bytes | None
    total_parcelas: int | None
    pagas: int | None
    em_aberto: list = field(default_factory=list)   # [{prestacao, vencimento, celulas}] escolhidas
    emissoes: list = field(default_factory=list)    # [Emissao]
    falhas: list = field(default_factory=list)      # [(prestacao, msg)]


def _linhas_nao_emitidas(page: Page) -> list[dict]:
    dados = page.evaluate("""() => [...document.querySelectorAll('tr')]
        .filter(tr => tr.cells.length >= 3 && /^\\d{1,4}$/.test((tr.cells[0].innerText || '').trim())
                      && /n[aã]o\\s*emitid/i.test(tr.innerText))
        .map(tr => [...tr.cells].map(td => td.innerText.trim().replace(/\\s+/g, ' ')))""")
    saida = []
    for c in dados:
        n = re.sub(r"\D", "", c[0] or "")
        saida.append({"prestacao": int(n) if n else None, "vencimento": vencimento_da_linha(c[1:]), "celulas": c})
    return saida


def _clicar_prestacao(page: Page, prestacao: int | None):
    """O link "Não emitido" da linha da prestação (ou o primeiro, sem número)."""
    links = _links_nao_emitidos(page)
    for i in range(links.count()):
        el = links.nth(i)
        num = el.evaluate("a => (a.closest('tr')?.cells[0]?.innerText || '').replace(/\\D/g, '')")
        if prestacao is None or (num and int(num) == prestacao):
            return el
    return None


def _voltar_para_tabela(page: Page) -> bool:
    """Depois de baixar um PDF, tenta voltar à tabela sem novo captcha."""
    for tentativa in ("voltar", "historico"):
        try:
            if tentativa == "voltar":
                botao = page.get_by_role("button", name=re.compile(r"^Voltar", re.I))
                if not botao.count():
                    botao = page.get_by_role("link", name=re.compile(r"^Voltar", re.I))
                if not botao.count():
                    continue
                botao.first.click()
            else:
                page.go_back(wait_until="domcontentloaded")
            _esperar_tabela(page, timeout=30000)
            if _links_nao_emitidos(page).count() or "Dados da Negocia" in page.inner_text("body"):
                return True
        except Exception:  # noqa: BLE001
            continue
    return False


def emitir_em_aberto(page: Page, documento: str, conta: str, minutos_captcha: int, ate_iso: str,
                     maximo: int = 12,
                     ao_preencher: Callable[[], None] | None = None,
                     ao_esperar: Callable[[int], None] | None = None) -> ResultadoEmAberto:
    """Abre o parcelamento, tira o print da tabela de prestações e emite todas
    as parcelas "Não emitido" que vencem até `ate_iso` (vencidas e do mês).
    Entre uma parcela e outra tenta voltar à tabela; se não der, consulta de
    novo (outro captcha pela tela remota)."""
    texto = _abrir_parcelamento(page, documento, conta, minutos_captcha, ao_preencher, ao_esperar)
    total = re.search(r"Total de Parcelas:\s*(\d+)", texto)
    pagas = sum(1 for c in _linhas_prestacoes(page) if c[2] in ("0.00", "0,00"))
    try:
        foto = page.screenshot(full_page=True)
    except Exception:  # noqa: BLE001
        foto = None

    escolhidas = escolher_em_aberto(_linhas_nao_emitidas(page), ate_iso, maximo)
    r = ResultadoEmAberto(print_tabela=foto, total_parcelas=int(total.group(1)) if total else None, pagas=pagas, em_aberto=escolhidas)
    if not escolhidas:
        if not _links_nao_emitidos(page).count():
            raise _sem_emissao(page)
        return r

    for i, linha in enumerate(escolhidas):
        if i > 0 and not _voltar_para_tabela(page):
            _abrir_parcelamento(page, documento, conta, minutos_captcha, ao_preencher, ao_esperar)
        alvo = _clicar_prestacao(page, linha["prestacao"])
        if alvo is None:
            r.falhas.append((linha["prestacao"], "não achei a linha na tabela"))
            continue
        try:
            conteudo = _baixar(page, alvo)
        except Exception as e:  # noqa: BLE001
            r.falhas.append((linha["prestacao"], str(e)[:200]))
            continue
        r.emissoes.append(Emissao(conteudo=conteudo, prestacao=linha["prestacao"], total_parcelas=r.total_parcelas, pagas=pagas))
    return r
