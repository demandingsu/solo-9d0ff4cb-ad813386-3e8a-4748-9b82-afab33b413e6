"""SQLite 持久化：保存当前乐句、每位歌手的参数与现用换气表、锁定记号。

所有会改写数据的接口都在单个事务内完成；重排失败时抛
``InfeasibleError``，事务回滚，库里的现用表和记号保持原样。
"""

from __future__ import annotations

import sqlite3
from typing import Any, Dict, List, Mapping, Optional, Sequence

from .solver import InfeasibleError, explain, solve

SCHEMA = """
CREATE TABLE IF NOT EXISTS project (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    beats INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS singer (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idx INTEGER NOT NULL,
    name TEXT NOT NULL,
    max_legato INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS candidate_beat (
    singer_id INTEGER NOT NULL REFERENCES singer(id) ON DELETE CASCADE,
    beat INTEGER NOT NULL,
    PRIMARY KEY (singer_id, beat)
);
CREATE TABLE IF NOT EXISTS breath_mark (
    singer_id INTEGER NOT NULL REFERENCES singer(id) ON DELETE CASCADE,
    beat INTEGER NOT NULL,
    locked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (singer_id, beat)
);
"""

# 首次启动的示例乐句：4 人、12 拍、连唱上限 4 拍。
SEED_BEATS = 12
SEED_SINGERS = [
    {"name": "女高", "max_legato": 4, "candidates": [2, 4, 6, 8, 10, 12]},
    {"name": "女低", "max_legato": 4, "candidates": [3, 5, 7, 9, 11, 12]},
    {"name": "男高", "max_legato": 4, "candidates": [2, 3, 6, 7, 10, 11]},
    {"name": "男低", "max_legato": 4, "candidates": [3, 4, 7, 9, 11, 12]},
]


def get_db(path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db(path: str) -> None:
    conn = get_db(path)
    try:
        conn.executescript(SCHEMA)
        exists = conn.execute("SELECT 1 FROM project WHERE id = 1").fetchone()
        if exists is None:
            _replace_project(
                conn,
                SEED_BEATS,
                [
                    {
                        "name": s["name"],
                        "max_legato": s["max_legato"],
                        "candidates": s["candidates"],
                    }
                    for s in SEED_SINGERS
                ],
            )
        conn.commit()
    finally:
        conn.close()


def _replace_project(
    conn: sqlite3.Connection, beats: int, singers: Sequence[Mapping[str, Any]]
) -> None:
    """清空并重建乐句（调用方负责事务）。"""
    conn.execute("DELETE FROM breath_mark")
    conn.execute("DELETE FROM candidate_beat")
    conn.execute("DELETE FROM singer")
    conn.execute("DELETE FROM project")
    conn.execute("INSERT INTO project (id, beats) VALUES (1, ?)", (beats,))
    for idx, s in enumerate(singers):
        cur = conn.execute(
            "INSERT INTO singer (idx, name, max_legato) VALUES (?, ?, ?)",
            (idx, s["name"], int(s["max_legato"])),
        )
        sid = cur.lastrowid
        for b in sorted(set(int(x) for x in s["candidates"])):
            conn.execute(
                "INSERT INTO candidate_beat (singer_id, beat) VALUES (?, ?)",
                (sid, b),
            )
    _solve_and_store(conn)


def _read_model(
    conn: sqlite3.Connection,
) -> Dict[str, Any]:
    project = conn.execute("SELECT beats FROM project WHERE id = 1").fetchone()
    rows = conn.execute(
        "SELECT id, idx, name, max_legato FROM singer ORDER BY idx"
    ).fetchall()
    singers: List[Dict[str, Any]] = []
    for row in rows:
        cands = [
            r["beat"]
            for r in conn.execute(
                "SELECT beat FROM candidate_beat WHERE singer_id = ? ORDER BY beat",
                (row["id"],),
            )
        ]
        locks = [
            r["beat"]
            for r in conn.execute(
                "SELECT beat FROM breath_mark WHERE singer_id = ? AND locked = 1 "
                "ORDER BY beat",
                (row["id"],),
            )
        ]
        singers.append(
            {
                "id": row["id"],
                "idx": row["idx"],
                "name": row["name"],
                "max_legato": row["max_legato"],
                "candidates": cands,
                "locked": locks,
            }
        )
    return {"beats": project["beats"], "singers": singers}


def _solve_and_store(conn: sqlite3.Connection) -> Dict[str, Any]:
    """按库里的参数与锁定记号重排，并用结果覆盖现用表（同事务内）。"""
    model = _read_model(conn)
    singers = model["singers"]
    result = solve(
        model["beats"],
        [s["max_legato"] for s in singers],
        [s["candidates"] for s in singers],
        [s["locked"] for s in singers],
    )
    conn.execute("DELETE FROM breath_mark")
    for s, marks in zip(singers, result):
        lock_set = set(s["locked"])
        for b in marks:
            conn.execute(
                "INSERT INTO breath_mark (singer_id, beat, locked) VALUES (?, ?, ?)",
                (s["id"], b, 1 if b in lock_set else 0),
            )
    return load_state_conn(conn)


def load_state(path: Optional[str] = None, conn: Optional[sqlite3.Connection] = None) -> Dict[str, Any]:
    own = conn is None
    if own:
        assert path is not None
        conn = get_db(path)
    try:
        return load_state_conn(conn)
    finally:
        if own:
            conn.close()


def load_state_conn(conn: sqlite3.Connection) -> Dict[str, Any]:
    model = _read_model(conn)
    singers_out: List[Dict[str, Any]] = []
    for s in model["singers"]:
        marks = [
            {"beat": r["beat"], "locked": bool(r["locked"])}
            for r in conn.execute(
                "SELECT beat, locked FROM breath_mark WHERE singer_id = ? ORDER BY beat",
                (s["id"],),
            )
        ]
        singers_out.append(
            {
                "idx": s["idx"],
                "name": s["name"],
                "max_legato": s["max_legato"],
                "candidates": s["candidates"],
                "locked": s["locked"],
                "marks": marks,
            }
        )
    result = [[m["beat"] for m in s["marks"]] for s in singers_out]
    runs = explain(model["beats"], [s["max_legato"] for s in singers_out], result)
    for s, run_row in zip(singers_out, runs):
        s["run_lengths"] = run_row
    total_breaths = sum(len(s["marks"]) for s in singers_out)
    locked_count = sum(
        1 for s in singers_out for m in s["marks"] if m["locked"]
    )
    return {
        "beats": model["beats"],
        "singers": singers_out,
        "total_breaths": total_breaths,
        "locked_count": locked_count,
    }


def reset_project(
    db_path: str, beats: int, singers: Sequence[Mapping[str, Any]]
) -> Dict[str, Any]:
    """新建/替换乐句并重排（无锁定记号）。"""
    conn = get_db(db_path)
    try:
        _replace_project(conn, beats, singers)
        conn.commit()
        return load_state_conn(conn)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def recompute(
    db_path: str,
    beats: int,
    singers: Sequence[Mapping[str, Any]],
) -> Dict[str, Any]:
    """试改候选拍/连唱上限/拍数后重排。

    锁定记号仍按（歌手序号 -> 拍）保留并作为硬约束；无解则整体回滚，
    现用表与记号不变。
    """
    conn = get_db(db_path)
    try:
        current = _read_model(conn)
        old_locks = {s["idx"]: set(s["locked"]) for s in current["singers"]}

        conn.execute("UPDATE project SET beats = ? WHERE id = 1", (beats,))
        # 人数与顺序不变（人数变更走 reset_project 新建乐句）。
        if len(singers) != len(current["singers"]):
            raise ValueError("重排不能改变歌手人数，新建乐句请使用重置功能")

        # 清掉旧现用表，随后只把锁定记号作为硬约束重新写入；
        # 未锁定记号由求解器重新决定，不能残留在表里。
        conn.execute("DELETE FROM breath_mark")

        for new_s, old_s in zip(singers, current["singers"]):
            sid = old_s["id"]
            idx = old_s["idx"]
            conn.execute(
                "UPDATE singer SET name = ?, max_legato = ? WHERE id = ?",
                (new_s["name"], int(new_s["max_legato"]), sid),
            )
            conn.execute(
                "DELETE FROM candidate_beat WHERE singer_id = ?", (sid,)
            )
            for b in sorted(set(int(x) for x in new_s["candidates"])):
                conn.execute(
                    "INSERT INTO candidate_beat (singer_id, beat) VALUES (?, ?)",
                    (sid, b),
                )
            # 锁定记号原样保留：拍号超出新拍数或不在新候选拍内，
            # 求解器会判定无解并触发回滚。
            for b in old_locks[idx]:
                conn.execute(
                    "INSERT INTO breath_mark (singer_id, beat, locked) "
                    "VALUES (?, ?, 1)",
                    (sid, b),
                )

        state = _solve_and_store(conn)
        conn.commit()
        return state
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def set_lock(db_path: str, singer_idx: int, beat: int, locked: bool) -> Dict[str, Any]:
    """锁定/解锁某位歌手在某拍的换气记号。

    记号必须存在于现用表中。锁定只是给现用记号加标记；解锁后立刻
    重排（锁定约束放宽，必有解），得到不含该记号的最优表。
    """
    conn = get_db(db_path)
    try:
        model = _read_model(conn)
        if not 0 <= singer_idx < len(model["singers"]):
            raise ValueError("歌手序号不存在")
        sid = model["singers"][singer_idx]["id"]
        row = conn.execute(
            "SELECT 1 FROM breath_mark WHERE singer_id = ? AND beat = ?",
            (sid, beat),
        ).fetchone()
        if row is None:
            raise InfeasibleError(
                f"歌手 {model['singers'][singer_idx]['name']} 在第 {beat} 拍"
                "没有换气记号，无法锁定"
            )
        conn.execute(
            "UPDATE breath_mark SET locked = ? WHERE singer_id = ? AND beat = ?",
            (1 if locked else 0, sid, beat),
        )
        state = _solve_and_store(conn)
        conn.commit()
        return state
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
