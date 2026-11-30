"""python test_simples_acesso.py — entrada no portal do Simples com página de mentira, sem navegador."""
import os

os.environ.setdefault("SUPABASE_URL", "http://teste.invalid")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "chave-de-teste")

from unittest import mock  # noqa: E402

import simples_acesso as s  # noqa: E402

CPF, CODIGO = "52998224725", "123456789012"  # fictícios
AVULSO = {"id": "a2", "nome": "AVULSO Y", "cnpj": "11444777000161", "mei": True, "clientes": None}
ACESSO = {"id": "a1", "clientes": {"nome": "EMPRESA X", "cnpj": "11.222.333/0001-81", "regime": "MEI"}}


class Pagina:
    """Página falsa: `telas` = [(texto, tem_campos)] a cada espera."""
    url = "https://www8.receita.fazenda.gov.br/SimplesNacional/x"

    def __init__(self, telas, quebra=False):
        self.telas, self.i, self.campos, self.quebra = telas, -1, {}, quebra

    def goto(self, url, **_):
        self.aberta = url

    def wait_for_timeout(self, _):
        self.i = min(self.i + 1, len(self.telas) - 1)

    def inner_text(self, _):
        return self.telas[self.i][0]

    def locator(self, sel):
        pag = self

        class L:
            first = property(lambda self: self)

            def count(self):
                return int(pag.telas[pag.i][1])

            def fill(self, v, **_):
                if pag.quebra:
                    raise Exception(f'fill("{v}")')
                pag.campos[sel] = v
        return L()


def entrar(pagina, minutos=1, acesso=ACESSO):
    with mock.patch.object(s, "credencial", return_value={"cpf": CPF, "codigo": CODIGO}), \
            mock.patch.object(s.aviso, "texto") as avisou:
        try:
            s.entrar(pagina, acesso, minutos)
            erro = None
        except Exception as e:  # noqa: BLE001
            erro = e
    assert all(CPF not in str(c) and CODIGO not in str(c) for c in avisou.call_args_list)
    return erro


def test_entra():
    p = Pagina([("login", True), ("Bem-vindo " * 20, False)])
    assert entrar(p) is None
    assert p.aberta == s.URL_MEI
    assert list(p.campos.values()) == ["11222333000181", CPF, CODIGO]


def test_avulso_entra_com_os_proprios_dados():
    for mei, url in ((True, s.URL_MEI), (False, s.URL_SIMPLES)):
        p = Pagina([("login", True), ("Bem-vindo " * 20, False)])
        assert entrar(p, acesso={**AVULSO, "mei": mei}) is None
        assert p.aberta == url and list(p.campos.values())[0] == "11444777000161"


def test_recusa_e_mascara():
    e = entrar(Pagina([("login", True), (f"Código de acesso inválido para {CPF}.", True)]))
    assert isinstance(e, s.AcessoRecusado) and CPF not in str(e)


def test_ninguem_resolve():
    assert isinstance(entrar(Pagina([("login", True)]), 0), s.NinguemResolveu)


def test_pagina_de_erro_nao_vira_ok():
    assert isinstance(entrar(Pagina([("Sistema indisponível no momento. " * 5, False)]), 0.005), s.NinguemResolveu)


def test_erro_do_playwright_nao_vaza():
    e = entrar(Pagina([("login", True)], quebra=True))
    assert isinstance(e, RuntimeError) and CPF not in str(e) and e.__cause__ is None


def test_rotulos_da_tela_nao_sao_recusa():
    assert s.recusa("Número do CPF do Responsável:\nCódigo de Acesso:\nEntre com CPF sem símbolos.") is None


def test_sem_sql_nao_quebra():
    with mock.patch.object(s, "_req", side_effect=RuntimeError("Could not find the table simples_acessos")):
        assert s.rodar() == 0


if __name__ == "__main__":
    for nome, f in list(globals().items()):
        if nome.startswith("test_"):
            f()
            print("ok", nome)
