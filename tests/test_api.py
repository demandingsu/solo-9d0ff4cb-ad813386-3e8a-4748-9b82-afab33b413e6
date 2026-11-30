"""API 与 SQLite 持久化的集成测试（每个用例独立临时库）。"""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import create_app  # noqa: E402
from app.db import get_db, init_db  # noqa: E402


@pytest.fixture()
def app(tmp_path):
    db_path = str(tmp_path / "test.db")
    app = create_app(db_path)
    app.config.update(TESTING=True)
    return app


@pytest.fixture()
def client(app):
    return app.test_client()


def test_seed_state_served(client):
    resp = client.get("/api/state")
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["beats"] == 12
    assert len(data["singers"]) == 4
    # 同拍最多一人换气
    used = [m["beat"] for s in data["singers"] for m in s["marks"]]
    assert len(used) == len(set(used))
    # 连唱长度不超上限
    for s in data["singers"]:
        assert max(s["run_lengths"]) <= s["max_legato"]


def test_index_page_renders(client):
    resp = client.get("/")
    assert resp.status_code == 200
    assert "合唱换气排班".encode() in resp.data


def test_recompute_persists_and_keeps_locks(client, app):
    # 先锁住歌手 0 现用表中的一个换气拍
    state = client.get("/api/state").get_json()
    mark = state["singers"][0]["marks"][0]["beat"]
    resp = client.patch("/api/lock", json={
        "singer_idx": 0, "beat": mark, "locked": True
    })
    assert resp.status_code == 200
    locked_state = resp.get_json()["state"]
    assert any(m["beat"] == mark and m["locked"]
               for m in locked_state["singers"][0]["marks"])

    # 修改候选拍后重排，锁定记号必须保留
    payload = {
        "beats": locked_state["beats"],
        "singers": [
            {
                "name": s["name"],
                "max_legato": s["max_legato"],
                # 从候选拍里去掉一个未锁定的拍，制造与原表不同的输入
                "candidates": s["candidates"][:-1] or s["candidates"],
            }
            for s in locked_state["singers"]
        ],
    }
    resp = client.post("/api/recompute", json=payload)
    assert resp.status_code == 200
    new_state = resp.get_json()["state"]
    assert any(m["beat"] == mark and m["locked"]
               for m in new_state["singers"][0]["marks"])


def test_infeasible_recompute_rolls_back_everything(client):
    before = client.get("/api/state").get_json()
    # 先加一个锁定记号
    mark = before["singers"][1]["marks"][0]["beat"]
    client.patch("/api/lock", json={
        "singer_idx": 1, "beat": mark, "locked": True
    })
    locked_before = client.get("/api/state").get_json()

    # 把连唱上限改成 1（每拍都得有人换气，12 拍 4 人也无法满足
    # 非候选拍约束），制造无解；候选拍保留，先通过输入校验。
    payload = {
        "beats": locked_before["beats"],
        "singers": [
            {"name": s["name"], "max_legato": 1,
             "candidates": s["candidates"]}
            for s in locked_before["singers"]
        ],
    }
    resp = client.post("/api/recompute", json=payload)
    assert resp.status_code == 422
    data = resp.get_json()
    assert data["infeasible"] is True

    # 库里的现用表和锁定记号必须原样保留
    after = client.get("/api/state").get_json()
    assert after == locked_before


def test_recompute_drops_stale_unlocked_marks(client):
    """重排必须完全由求解结果重建现用表，旧的未锁定记号不得残留。"""
    state = client.get("/api/state").get_json()
    # 用一组与种子差异很大的参数重排（上限 3、12 拍、全候选，可行）
    payload = {
        "beats": 12,
        "singers": [
            {"name": "甲", "max_legato": 3,
             "candidates": list(range(1, 13))},
            {"name": "乙", "max_legato": 3,
             "candidates": list(range(1, 13))},
            {"name": "丙", "max_legato": 3,
             "candidates": list(range(1, 13))},
            {"name": "丁", "max_legato": 3,
             "candidates": list(range(1, 13))},
        ],
    }
    resp = client.post("/api/recompute", json=payload)
    assert resp.status_code == 200
    new_state = resp.get_json()["state"]
    assert new_state["beats"] == 12

    # 直接查库：breath_mark 行数必须等于求解结果的记号总数
    conn = get_db(client.application.config["DB_PATH"])
    db_count = conn.execute("SELECT COUNT(*) AS c FROM breath_mark").fetchone()["c"]
    conn.close()
    assert db_count == new_state["total_breaths"]

    # 同拍最多一人；所有记号都能在返回结果中找到
    used = [m["beat"] for s in new_state["singers"] for m in s["marks"]]
    assert len(used) == len(set(used))


def test_unlock_recomputes_without_mark(client):
    state = client.get("/api/state").get_json()
    mark = state["singers"][0]["marks"][0]["beat"]
    client.patch("/api/lock", json={
        "singer_idx": 0, "beat": mark, "locked": True
    })
    resp = client.patch("/api/lock", json={
        "singer_idx": 0, "beat": mark, "locked": False
    })
    assert resp.status_code == 200
    after = resp.get_json()["state"]
    # 解锁后重排，表仍合法
    used = [m["beat"] for s in after["singers"] for m in s["marks"]]
    assert len(used) == len(set(used))
    assert all(not m["locked"] for s in after["singers"] for m in s["marks"])


def test_lock_nonexistent_mark_rejected(client):
    state = client.get("/api/state").get_json()
    singer = state["singers"][0]
    free_beat = next(
        b for b in range(1, state["beats"] + 1)
        if b not in [m["beat"] for m in singer["marks"]]
    )
    resp = client.patch("/api/lock", json={
        "singer_idx": 0, "beat": free_beat, "locked": True
    })
    assert resp.status_code == 422


def test_reset_phrase_wipes_locks(client):
    state = client.get("/api/state").get_json()
    mark = state["singers"][0]["marks"][0]["beat"]
    client.patch("/api/lock", json={
        "singer_idx": 0, "beat": mark, "locked": True
    })
    resp = client.post("/api/phrase", json={
        "beats": 8,
        "singers": [
            {"name": "甲", "max_legato": 3, "candidates": [2, 4, 6]},
            {"name": "乙", "max_legato": 3, "candidates": [3, 5, 7]},
        ],
    })
    assert resp.status_code == 200
    data = resp.get_json()["state"]
    assert data["beats"] == 8
    assert len(data["singers"]) == 2
    assert data["locked_count"] == 0


def test_validation_endpoints(client):
    resp = client.post("/api/phrase", json={
        "beats": 30,
        "singers": [
            {"name": "甲", "max_legato": 3, "candidates": [2]},
            {"name": "乙", "max_legato": 3, "candidates": [2]},
        ],
    })
    assert resp.status_code == 400

    resp = client.post("/api/phrase", json={
        "beats": 8,
        "singers": [
            {"name": "甲", "max_legato": 3, "candidates": []},
            {"name": "乙", "max_legato": 3, "candidates": [2]},
        ],
    })
    assert resp.status_code == 400


def test_sqlite_persistence_across_connections(tmp_path):
    db_path = str(tmp_path / "persist.db")
    init_db(db_path)
    app1 = create_app(db_path)
    client1 = app1.test_client()
    state = client1.get("/api/state").get_json()
    mark = state["singers"][2]["marks"][0]["beat"]
    client1.patch("/api/lock", json={
        "singer_idx": 2, "beat": mark, "locked": True
    })

    # 重新"打开"应用（模拟重启），数据仍在
    app2 = create_app(db_path)
    client2 = app2.test_client()
    reloaded = client2.get("/api/state").get_json()
    assert any(m["beat"] == mark and m["locked"]
               for m in reloaded["singers"][2]["marks"])

    # 直接查库确认 breath_mark 行落盘
    conn = get_db(db_path)
    rows = conn.execute(
        "SELECT b.beat, b.locked FROM breath_mark b "
        "JOIN singer s ON s.id = b.singer_id WHERE s.idx = 2"
    ).fetchall()
    conn.close()
    assert any(r["beat"] == mark and r["locked"] == 1 for r in rows)
