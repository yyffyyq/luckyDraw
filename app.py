"""抽奖台。页面从 Excel 读，抽奖和增删写回同一个文件。"""

from __future__ import annotations

import os
from pathlib import Path

from flask import Flask, flash, jsonify, redirect, render_template, request, url_for

from store import (
    Store,
    StoreError,
    _waiting_people,
    build_digest,
    is_ball_stage,
    is_internal_only,
    is_lucky_ball,
    level_number,
    prize_kind,
)
from wheel import build_slices

ROOT = Path(__file__).resolve().parent
STORE = Store(ROOT / "data" / "lottery.xlsx")

app = Flask(__name__)
app.secret_key = os.environ.get("LOTTERY_SECRET", "lottery-stall-local")


def make_board(snap: dict) -> dict:
    available = [prize for prize in snap["prizes"] if prize["remaining"] > 0]
    slices = build_slices(available)
    colors = {item["id"]: item["color"] for item in slices}
    prizes = []
    for prize in snap["prizes"]:
        row = dict(prize)
        row["color"] = colors.get(prize["id"], "")
        row["kind"] = prize_kind(prize["level"])
        row["level_number"] = level_number(prize["level"])
        row["ball"] = is_lucky_ball(prize["level"])
        row["ball_stage"] = is_ball_stage(prize["level"])
        prizes.append(row)
    return {
        "prizes": prizes,
        "slices": slices,
        "records": list(reversed(snap["records"]))[:8],
        "waiting": _waiting_people(snap["participants"], snap["records"]),
        "digest": build_digest(snap),
        "block_reason": _block_reason(snap, available),
    }


def _block_reason(snap: dict, available: list) -> str:
    if not snap["prizes"]:
        return "还没有奖品。到管理页添加，或写进 Excel。"
    if not available:
        return "奖已经抽完了。"
    general_waiting = _waiting_people(snap["participants"], snap["records"])
    internal_waiting = _waiting_people(snap.get("internal") or [], snap["records"])

    def drawable(prize: dict) -> bool:
        if is_internal_only(prize["level"]):
            return bool(internal_waiting)
        return bool(general_waiting or internal_waiting)

    if any(drawable(prize) for prize in available):
        return ""
    internal_left = any(is_internal_only(prize["level"]) for prize in available)
    general_left = any(not is_internal_only(prize["level"]) for prize in available)
    if internal_left and not general_left:
        return "这个奖现在抽不了。"
    if general_left and not internal_left:
        everyone = list(snap["participants"]) + list(snap.get("internal") or [])
        if not everyone:
            return "还没有参与人员。"
        eligible = [person for person in everyone if person["eligible"]]
        if not eligible:
            return "现在没有可参与的人。"
        return "可以参与的人都已经中过奖了。"
    return "现在没有还能抽的人。"


def _roster(snap: dict) -> list[dict]:
    roster = []
    seen = set()
    won = {(row["participant_name"], row["department"]) for row in snap["records"]}
    for internal, people in ((False, snap["participants"]), (True, snap.get("internal") or [])):
        for person in people:
            key = (person["name"], person.get("department") or "")
            if not person.get("eligible") or key in won or key in seen:
                continue
            seen.add(key)
            roster.append({
                "serial": person.get("serial") or person["name"],
                "internal": internal,
            })
    return roster


def _scoped_board(snap: dict, ball_stage: bool) -> dict:
    board = make_board(snap)
    prizes = [prize for prize in board["prizes"] if bool(prize.get("ball_stage")) == ball_stage]
    available = [prize for prize in prizes if prize["remaining"] > 0]
    board["prizes"] = prizes
    board["digest"] = {
        "remaining": sum(prize["remaining"] for prize in prizes),
        "waiting": board["digest"]["waiting"],
    }
    if not prizes:
        board["block_reason"] = "还没有这类奖品。"
    else:
        board["block_reason"] = _block_reason(snap, available)
    return board


@app.get("/")
def home():
    snap = STORE.snapshot()
    board = _scoped_board(snap, False)
    latest = board["records"][0] if board["records"] else None
    names = []
    for people in (snap["participants"], snap.get("internal") or []):
        for person in people:
            if person.get("name") and person["name"] not in names:
                names.append(person["name"])
    return render_template(
        "index.html",
        board=board,
        latest=latest,
        names=names,
        roster=_roster(snap),
        nav="draw",
    )


def _shake_board(snap: dict) -> dict:
    board = _scoped_board(snap, True)
    lucky = [prize for prize in board["prizes"] if is_lucky_ball(prize["level"])]
    others = [prize for prize in board["prizes"] if not is_lucky_ball(prize["level"])]
    if lucky:
        names = []
        for prize in lucky:
            if prize["name"] not in names:
                names.append(prize["name"])
        board["prizes"] = [{
            "id": lucky[0]["id"],
            "level": "幸运奖",
            "name": "、".join(names),
            "remaining": sum(prize["remaining"] for prize in lucky),
            "ball": True,
            "pool": True,
            "color": lucky[0].get("color") or "",
        }] + others
    return board


@app.get("/shake")
def shake():
    snap = STORE.snapshot()
    board = _shake_board(snap)
    return render_template("balls.html", board=board, roster=_roster(snap), nav="shake")


@app.get("/admin")
def admin():
    snap = STORE.snapshot()
    return render_template(
        "admin.html",
        prizes=snap["prizes"],
        participants=snap["participants"],
        records=list(reversed(snap["records"])),
        won_people={(row["participant_name"], row["department"]) for row in snap["records"]},
        won_prizes={row["prize_id"] for row in snap["records"]},
        nav="admin",
    )


@app.post("/api/draw")
def api_draw():
    payload = request.get_json(silent=True) or {}
    try:
        prize_id = int(payload.get("prize_id"))
    except (TypeError, ValueError):
        return jsonify(ok=False, error="先选一个奖。"), 400
    try:
        outcome = STORE.draw(prize_id)
    except StoreError as err:
        return jsonify(ok=False, error=str(err)), 400
    record = outcome["record"]
    return jsonify(
        ok=True,
        slice_index=outcome["slice_index"],
        slice_count=outcome["slice_count"],
        result={
            "name": record["participant_name"],
            "display": outcome.get("display") or record["participant_name"],
            "kind": prize_kind(record["level"]),
            "department": record["department"],
            "level": record["level"],
            "prize_name": record["prize_name"],
            "drawn_at": record["drawn_at"],
        },
        board=_scoped_board(STORE.snapshot(), False),
    )


@app.post("/api/lucky-draw")
def api_lucky_draw():
    try:
        outcome = STORE.draw_lucky()
    except StoreError as err:
        return jsonify(ok=False, error=str(err)), 400
    return jsonify(ok=True, winners=outcome["winners"], board=_shake_board(STORE.snapshot()))


@app.post("/api/ball-draw")
def api_ball_draw():
    payload = request.get_json(silent=True) or {}
    try:
        prize_id = int(payload.get("prize_id"))
    except (TypeError, ValueError):
        return jsonify(ok=False, error="先选一个奖。"), 400
    try:
        outcome = STORE.draw_balls(prize_id, payload.get("count"))
    except StoreError as err:
        return jsonify(ok=False, error=str(err)), 400
    return jsonify(ok=True, winners=outcome["winners"], board=_shake_board(STORE.snapshot()))


@app.post("/admin/prizes")
def add_prize():
    try:
        prize = STORE.add_prize(
            request.form.get("level", ""),
            request.form.get("name", ""),
            request.form.get("quantity", ""),
            request.form.get("note", ""),
        )
    except StoreError as err:
        flash(str(err), "err")
    else:
        flash(f"已放入奖池：{prize['level']} {prize['name']}", "ok")
    return redirect(url_for("admin"))


@app.post("/admin/prizes/<int:prize_id>/delete")
def delete_prize(prize_id: int):
    try:
        prize = STORE.delete_prize(prize_id)
    except StoreError as err:
        flash(str(err), "err")
    else:
        flash(f"已移除 {prize['name']}", "ok")
    return redirect(url_for("admin"))


@app.post("/admin/people")
def add_person():
    try:
        person = STORE.add_participant(
            request.form.get("name", ""),
            request.form.get("department", ""),
        )
    except StoreError as err:
        flash(str(err), "err")
    else:
        flash(f"已加入名单：{person['name']}", "ok")
    return redirect(url_for("admin"))


@app.post("/admin/people/<int:person_id>/delete")
def delete_person(person_id: int):
    try:
        person = STORE.delete_participant(person_id)
    except StoreError as err:
        flash(str(err), "err")
    else:
        flash(f"已移除 {person['name']}", "ok")
    return redirect(url_for("admin"))


@app.post("/admin/people/<int:person_id>/eligible")
def set_eligible(person_id: int):
    eligible = request.form.get("eligible") == "1"
    try:
        person = STORE.set_eligible(person_id, eligible)
    except StoreError as err:
        flash(str(err), "err")
    else:
        state = "可以参与" if person["eligible"] else "已暂停"
        flash(f"{person['name']}{state}", "ok")
    return redirect(url_for("admin"))


@app.errorhandler(StoreError)
def show_store_error(err: StoreError):
    if request.path.startswith("/api/"):
        return jsonify(ok=False, error=str(err)), 400
    flash(str(err), "err")
    return redirect(url_for("admin"))


@app.errorhandler(404)
def missing(_err):
    return render_template("missing.html", nav=""), 404


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5050, debug=True)
