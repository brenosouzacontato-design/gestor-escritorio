"""python test_pedidos_busca.py — botão "Buscar guias agora": quem entra na fila e o que fica gravado se o robô parar."""
import os

os.environ.setdefault("SUPABASE_URL", "http://teste.invalid")
os.environ.setdefault("SUPABASE_SERVICE_KEY", "chave-de-teste")

from datetime import datetime  # noqa: E402
from unittest import mock  # noqa: E402

import gestor_db as db  # noqa: E402
import robo  # noqa: E402

MES = datetime.now(robo.TZ).strftime("%Y-%m")
PEDIDOS = [{"id": "a", "ultima_guia_vencimento": f"{MES}-28"}, {"id": "b"}, {"id": "c"}]


def test_pula_quem_ja_tem_guia_do_mes():
    with mock.patch.object(db, "pegar_pedidos_de_busca", return_value=PEDIDOS), \
            mock.patch.object(db, "marcar_busca") as marcar, mock.patch.object(robo, "buscar") as buscar:
        assert robo.rodar_pedidos() == 2
    assert [p["id"] for p in buscar.call_args.args[0]] == ["b", "c"]
    assert [c.args[:2] for c in marcar.call_args_list] == [("a", "ok")]


def test_sem_pedido_nao_abre_navegador():
    with mock.patch.object(db, "pegar_pedidos_de_busca", return_value=[]), mock.patch.object(robo, "buscar") as buscar:
        assert robo.rodar_pedidos() == 0
    buscar.assert_not_called()


def test_queda_marca_erro_so_no_que_faltou():
    def cai(fila, parcmei, feitos):
        feitos.add("b")
        raise RuntimeError("navegador caiu")

    with mock.patch.object(db, "pegar_pedidos_de_busca", return_value=PEDIDOS[1:]), \
            mock.patch.object(db, "marcar_busca") as marcar, mock.patch.object(robo, "buscar", side_effect=cai):
        caiu = False
        try:
            robo.rodar_pedidos()
        except RuntimeError:
            caiu = True
    assert caiu
    assert [c.args[:2] for c in marcar.call_args_list] == [("c", "erro")]


def test_sem_o_sql_nao_quebra():
    with mock.patch.object(db, "_req", side_effect=RuntimeError("column parcelamentos.busca_solicitada_em does not exist")):
        assert db.pegar_pedidos_de_busca() == []


if __name__ == "__main__":
    for nome, f in list(globals().items()):
        if nome.startswith("test_"):
            f()
            print("ok", nome)
