"""Flask 应用：换气排练页与 JSON API。"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Mapping

from flask import Flask, jsonify, render_template, request

from .db import init_db, load_state, recompute, reset_project, set_lock
from .solver import InfeasibleError


def _validate_singer(s: Mapping[str, Any], beats: int) -> Dict[str, Any]:
    if not isinstance(s, dict):
        raise ValueError("singers 数组元素必须是对象")
    name = str(s.get("name", "")).strip()
    if not name or len(name) > 20:
        raise ValueError("歌手名称必填且不超过 20 字")
    try:
        max_legato = int(s.get("max_legato"))
    except (TypeError, ValueError):
        raise ValueError("连唱上限必须是整数")
    if not 1 <= max_legato <= beats:
        raise ValueError(f"{name} 的连唱上限必须在 1～{beats} 之间")
    raw_candidates = s.get("candidates", [])
    if not isinstance(raw_candidates, list):
        raise ValueError(f"{name} 的候选拍必须是数组")
    candidates: List[int] = []
    for b in raw_candidates:
        try:
            b = int(b)
        except (TypeError, ValueError):
            raise ValueError(f"{name} 的候选拍拍号必须是整数")
        if not 1 <= b <= beats:
            raise ValueError(f"{name} 存在拍号超出 1～{beats} 的候选拍")
        if b not in candidates:
            candidates.append(b)
    candidates.sort()
    if not candidates:
        raise ValueError(f"{name} 至少需要一个可换气拍")
    return {"name": name, "max_legato": max_legato, "candidates": candidates}


def _parse_phrase_payload(payload: Mapping[str, Any]) -> tuple[int, List[Dict[str, Any]]]:
    if not isinstance(payload, dict):
        raise ValueError("请求体必须是 JSON 对象")
    try:
        beats = int(payload.get("beats"))
    except (TypeError, ValueError):
        raise ValueError("拍数必须是整数")
    if not 1 <= beats <= 24:
        raise ValueError("乐句拍数必须在 1～24 之间")
    raw_singers = payload.get("singers", [])
    if not isinstance(raw_singers, list) or not 2 <= len(raw_singers) <= 4:
        raise ValueError("歌手人数必须在 2～4 人之间")
    singers = [_validate_singer(s, beats) for s in raw_singers]
    return beats, singers


def create_app(db_path: str | None = None) -> Flask:
    app = Flask(__name__)
    app.config["DB_PATH"] = db_path or os.environ.get(
        "BREATHE_DB_PATH", os.path.join(os.getcwd(), "data", "breathe.db")
    )
    init_db(app.config["DB_PATH"])

    @app.errorhandler(InfeasibleError)
    def _infeasible(err: InfeasibleError):
        return jsonify({"ok": False, "infeasible": True, "error": str(err)}), 422

    @app.errorhandler(ValueError)
    def _bad_request(err: ValueError):
        return jsonify({"ok": False, "infeasible": False, "error": str(err)}), 400

    @app.get("/")
    def index():
        return render_template("index.html")

    @app.get("/api/state")
    def api_state():
        return jsonify(load_state(path=app.config["DB_PATH"]))

    @app.post("/api/phrase")
    def api_phrase():
        beats, singers = _parse_phrase_payload(request.get_json(silent=True) or {})
        state = reset_project(app.config["DB_PATH"], beats, singers)
        return jsonify({"ok": True, "state": state})

    @app.post("/api/recompute")
    def api_recompute():
        beats, singers = _parse_phrase_payload(request.get_json(silent=True) or {})
        # 无解时 db 层已回滚，错误处理器返回 422，前端退回改动。
        state = recompute(app.config["DB_PATH"], beats, singers)
        return jsonify({"ok": True, "state": state})

    @app.patch("/api/lock")
    def api_lock():
        payload = request.get_json(silent=True) or {}
        try:
            singer_idx = int(payload.get("singer_idx"))
            beat = int(payload.get("beat"))
        except (TypeError, ValueError):
            raise ValueError("singer_idx 和 beat 必须是整数")
        locked = bool(payload.get("locked", True))
        state = set_lock(app.config["DB_PATH"], singer_idx, beat, locked)
        return jsonify({"ok": True, "state": state})

    return app
