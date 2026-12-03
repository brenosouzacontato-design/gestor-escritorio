"""python test_em_aberto.py — "Buscar todas em aberto": quais parcelas emitir e WhatsApp do avulso."""
import os

os.environ.setdefault("SUPABASE_URL", "http://teste.invalid")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "chave-de-teste")

from datetime import date  # noqa: E402

import robo  # noqa: E402
import sispar  # noqa: E402


def test_vencimento_da_linha():
    assert sispar.vencimento_da_linha(["R$ 10,00", "31/12/2026", "Não emitido"]) == "2026-12-31"
    assert sispar.vencimento_da_linha(["sem data"]) is None


def test_escolhe_vencidas_e_do_mes_da_mais_antiga():
    linhas = [
        {"prestacao": 12, "vencimento": "2027-01-31"},
        {"prestacao": 11, "vencimento": "2026-12-31"},
        {"prestacao": 9, "vencimento": "2026-10-31"},
    ]
    assert [l["prestacao"] for l in sispar.escolher_em_aberto(linhas, "2026-12-31", 12)] == [9, 11]
    assert [l["prestacao"] for l in sispar.escolher_em_aberto(linhas, "2026-12-31", 1)] == [9]


def test_sem_data_so_a_primeira():
    linhas = [{"prestacao": 3, "vencimento": None}, {"prestacao": 4, "vencimento": None}]
    assert sispar.escolher_em_aberto(linhas, "2026-12-31", 12) == linhas[:1]


def test_fim_do_mes():
    assert robo.fim_do_mes(date(2027, 2, 10)) == "2027-02-28"


def test_whatsapp_so_do_avulso():
    enviados = []
    enviar = lambda n: enviados.append(n)  # noqa: E731
    assert robo.enviar_ao_avulso({"cliente_id": "x", "whatsapp_envio": "11988887777"}, enviar) is None
    assert robo.enviar_ao_avulso({"cliente_id": None, "whatsapp_envio": ""}, enviar) is None
    robo.enviar_ao_avulso({"cliente_id": None, "whatsapp_envio": "(11) 98888-7777"}, enviar)
    assert enviados == ["5511988887777"]
    assert "inválido" in robo.enviar_ao_avulso({"cliente_id": None, "whatsapp_envio": "123"}, enviar)


if __name__ == "__main__":
    for nome, f in list(globals().items()):
        if nome.startswith("test_"):
            f()
            print("ok", nome)
