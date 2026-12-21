"""Excel 数据层。

工作簿 data/lottery.xlsx 第一行是表头，不要改表名和表头：

- 奖品：编号、等级、名称、数量、剩余、备注
- 人员：编号、姓名、部门、可参与
- 内部人员：编号、姓名、部门、可参与，手机可另加一列。二等奖、一等奖、特等奖只从这张表抽
- 记录：编号、奖品编号、等级、奖品名称、人员编号、姓名、部门、抽奖时间
"""

from __future__ import annotations

import os
import re
import secrets
import threading
from datetime import datetime
from pathlib import Path
from zipfile import BadZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils.exceptions import InvalidFileException
from openpyxl.worksheet.worksheet import Worksheet

PRIZE_SHEET = "奖品"
PERSON_SHEET = "人员"
INTERNAL_SHEET = "内部人员"
RECORD_SHEET = "记录"
_DIGIT_TRANS = str.maketrans("０１２３４５６７８９", "0123456789")


def normalize_level(level: str) -> str:
    return (level or "").strip().translate(_DIGIT_TRANS)


def level_number(level: str) -> int:
    match = re.search(r"(\d+)", normalize_level(level))
    return int(match.group(1)) if match else 0


def is_internal_only(level: str) -> bool:
    text = normalize_level(level)
    return text.startswith("二等奖") or text.startswith("一等奖") or text.startswith("特等奖")


def is_lucky_ball(level: str) -> bool:
    return normalize_level(level).startswith("幸运奖")


def is_ball_stage(level: str) -> bool:
    text = normalize_level(level)
    return text.startswith("幸运奖") or text.startswith("三等奖")


def prize_kind(level: str) -> str:
    text = normalize_level(level)
    if text.startswith("特等奖"):
        return "phone"
    if text.startswith("三等奖") or text.startswith("幸运奖"):
        return "serial"
    if text.startswith("二等奖") or text.startswith("一等奖"):
        return "name"
    if text.startswith("一等奖"):
        return "name"
    return "name"


def mask_phone(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    if len(digits) < 3:
        return ""
    return digits[:3] + "********"


def public_label(person: dict, kind: str) -> str:
    if kind == "phone":
        return mask_phone(person.get("phone") or "") or "—"
    if kind == "serial":
        return person.get("serial") or person.get("name") or "—"
    return person.get("name") or "—"

PRIZE_HEADERS = ("编号", "等级", "名称", "数量", "剩余", "备注")
PERSON_HEADERS = ("编号", "姓名", "部门", "可参与")
RECORD_HEADERS = ("编号", "奖品编号", "等级", "奖品名称", "人员编号", "姓名", "部门", "抽奖时间")

PRIZE_WIDTHS = (8, 14, 24, 10, 10, 30)
PERSON_WIDTHS = (8, 16, 16, 12)
RECORD_WIDTHS = (8, 12, 12, 22, 12, 14, 14, 22)

HEADER_FILL = PatternFill("solid", fgColor="1F3A3A")
HEADER_FONT = Font(name="微软雅黑", bold=True, color="F4EAD4", size=11)
BODY_FONT = Font(name="微软雅黑", size=11)
THIN = Border(
    left=Side(style="thin", color="E4D5B5"),
    right=Side(style="thin", color="E4D5B5"),
    top=Side(style="thin", color="E4D5B5"),
    bottom=Side(style="thin", color="E4D5B5"),
)
CENTER = Alignment(vertical="center", horizontal="center")
LEFT = Alignment(vertical="center", horizontal="left")

SEED_PRIZES = (
    {"等级": "一等奖", "名称": "头戴降噪耳机", "数量": 1, "备注": "适合安静办公"},
    {"等级": "二等奖", "名称": "机械键盘", "数量": 2, "备注": "青轴"},
    {"等级": "三等奖", "名称": "手冲咖啡礼盒", "数量": 5, "备注": "豆子和滤杯"},
    {"等级": "参与奖", "名称": "烫金贴纸", "数量": 8, "备注": "抽奖台同款"},
)
SEED_PEOPLE = (
    ("陈晓宁", "市场部"),
    ("周启明", "研发部"),
    ("林夏", "设计部"),
    ("赵闻", "人事部"),
    ("孙可", "财务部"),
    ("吴迪", "研发部"),
    ("郑一楠", "市场部"),
    ("何清", "运营部"),
    ("马良", "设计部"),
    ("许安", "客服部"),
    ("黄澄", "研发部"),
    ("唐糖", "运营部"),
)


class StoreError(Exception):
    """表格里的数据不满足这次操作。消息可以直接显示给使用的人。"""


def build_digest(snap: dict) -> dict:
    general = _waiting_people(snap["participants"], snap["records"])
    internal = _waiting_people(snap.get("internal") or [], snap["records"])
    return {
        "remaining": sum(prize["remaining"] for prize in snap["prizes"]),
        "waiting": len(general),
        "internal_waiting": len(internal),
        "records": len(snap["records"]),
        "people": len(snap["participants"]),
        "internal_people": len(snap.get("internal") or []),
    }


def _merge_people(*groups: list[dict]) -> list[dict]:
    merged = []
    seen = set()
    for people in groups:
        for person in people:
            key = (person["name"], person["department"])
            if key in seen:
                continue
            seen.add(key)
            merged.append(person)
    return merged


def _waiting_people(people: list[dict], records: list[dict]) -> list[dict]:
    won = {(row["participant_name"], row["department"]) for row in records}
    return [
        person
        for person in people
        if person["eligible"] and (person["name"], person["department"]) not in won
    ]


class Store:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.RLock()

    def ensure(self) -> None:
        with self._lock:
            self._ensure_unlocked()

    def snapshot(self) -> dict:
        with self._lock:
            return self._guard(self._read_for_snapshot)

    def draw(self, prize_id: int) -> dict:
        with self._lock:
            return self._guard(lambda: self._draw_unlocked(prize_id))

    def draw_lucky(self) -> dict:
        with self._lock:
            return self._guard(self._draw_lucky_unlocked)

    def draw_balls(self, prize_id: int, count=None) -> dict:
        with self._lock:
            return self._guard(lambda: self._draw_balls_unlocked(prize_id, count))

    def add_prize(self, level: str, name: str, quantity, note: str) -> dict:
        with self._lock:
            return self._guard(lambda: self._add_prize_unlocked(level, name, quantity, note))

    def add_participant(self, name: str, department: str) -> dict:
        with self._lock:
            return self._guard(lambda: self._add_participant_unlocked(name, department))

    def delete_prize(self, prize_id: int) -> dict:
        with self._lock:
            return self._guard(lambda: self._delete_prize_unlocked(prize_id))

    def delete_participant(self, person_id: int) -> dict:
        with self._lock:
            return self._guard(lambda: self._delete_participant_unlocked(person_id))

    def set_eligible(self, person_id: int, eligible: bool) -> dict:
        with self._lock:
            return self._guard(lambda: self._set_eligible_unlocked(person_id, eligible))

    def _guard(self, action):
        self._ensure_unlocked()
        try:
            return action()
        except OSError as err:
            raise StoreError("表格文件被占用了。先关闭 Excel 再试。") from err

    def _read_for_snapshot(self) -> dict:
        workbook = self._load()
        try:
            return self._read_all(workbook)
        finally:
            workbook.close()

    def _ensure_unlocked(self) -> None:
        if self.path.exists():
            self._ensure_internal_sheet()
            self._export_current()
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        workbook = Workbook()
        prize_sheet = workbook.active
        prize_sheet.title = PRIZE_SHEET
        person_sheet = workbook.create_sheet(PERSON_SHEET)
        internal_sheet = workbook.create_sheet(INTERNAL_SHEET)
        record_sheet = workbook.create_sheet(RECORD_SHEET)
        _write_headers(prize_sheet, PRIZE_HEADERS, PRIZE_WIDTHS, "C8372D")
        _write_headers(person_sheet, PERSON_HEADERS, PERSON_WIDTHS, "1F6F6A")
        _write_headers(internal_sheet, PERSON_HEADERS, PERSON_WIDTHS, "8C3A4A")
        _write_headers(record_sheet, RECORD_HEADERS, RECORD_WIDTHS, "E8A317")
        for item in SEED_PRIZES:
            self._append_prize_row(workbook, item["等级"], item["名称"], item["数量"], item["备注"])
        for name, department in SEED_PEOPLE:
            self._append_person_row(workbook, name, department, True)
        workbook.properties.title = "抽奖台"
        workbook.properties.creator = "抽奖台"
        self._save(workbook)
        workbook.close()

    def _draw_unlocked(self, prize_id: int) -> dict:
        workbook = self._load()
        try:
            prize_sheet = _sheet(workbook, PRIZE_SHEET)
            prize_cols = _require_headers(prize_sheet, PRIZE_HEADERS, PRIZE_SHEET)
            prize_row = _find_row(prize_sheet, prize_cols["编号"], prize_id)
            if prize_row is None:
                raise StoreError("没有这个奖品。")
            remaining = _as_int(prize_sheet.cell(prize_row, prize_cols["剩余"]).value)
            if remaining is None or remaining <= 0:
                raise StoreError("这个奖已经抽完了。")

            level = normalize_level(_cell_str(prize_sheet.cell(prize_row, prize_cols["等级"]).value))
            if is_ball_stage(level):
                raise StoreError("这个奖请到摇奖页抽取。")
            internal_only = is_internal_only(level)
            internal_people = self._read_people(workbook, INTERNAL_SHEET)
            general_people = self._read_people(workbook, PERSON_SHEET)
            people = internal_people if internal_only else _merge_people(general_people, internal_people)
            records = self._read_records(workbook)
            if not people:
                if internal_only:
                    raise StoreError("这个奖现在抽不了。")
                raise StoreError("还没有参与人员。")
            eligible = [person for person in people if person["eligible"]]
            if not eligible:
                if internal_only:
                    raise StoreError("这个奖现在抽不了。")
                raise StoreError("现在没有可参与的人。")
            won = {(row["participant_name"], row["department"]) for row in records}
            pool = [person for person in eligible if (person["name"], person["department"]) not in won]
            if not pool:
                if internal_only:
                    raise StoreError("这个奖现在抽不了。")
                raise StoreError("可以参与的人都已经中过奖了。")

            prizes_now = self._read_prizes(workbook)
            available = [item for item in prizes_now if item["remaining"] > 0]
            slice_index = next(
                (i for i, item in enumerate(available) if item["id"] == prize_id),
                None,
            )
            if slice_index is None:
                raise StoreError("这个奖已经抽完了。")
            winner = secrets.choice(pool)
            prize_sheet.cell(prize_row, prize_cols["剩余"]).value = remaining - 1
            record = self._append_record_row(
                workbook,
                prize_id=prize_id,
                level=level,
                prize_name=_cell_str(prize_sheet.cell(prize_row, prize_cols["名称"]).value),
                person=winner,
            )
            snap = self._read_all(workbook)
            updated = next(prize for prize in snap["prizes"] if prize["id"] == prize_id)
            self._save(workbook)
            return {
                "record": record,
                "prize": updated,
                "display": public_label(winner, prize_kind(level)),
                "digest": build_digest(snap),
                "slice_index": slice_index,
                "slice_count": len(available),
            }
        finally:
            workbook.close()

    def _draw_balls_unlocked(self, prize_id: int, count=None) -> dict:
        workbook = self._load()
        try:
            prizes = self._read_prizes(workbook)
            prize = next((item for item in prizes if item["id"] == prize_id), None)
            if prize is None:
                raise StoreError("没有这个奖品。")
            level = normalize_level(prize["level"])
            if not is_ball_stage(level):
                raise StoreError("这个奖请到抽奖台抽取。")
            if is_lucky_ball(level):
                workbook.close()
                workbook = None
                return self._draw_lucky_pool_unlocked(count)
            if prize["remaining"] <= 0:
                raise StoreError("这个奖已经抽完了。")
            people = _merge_people(
                self._read_people(workbook, PERSON_SHEET),
                self._read_people(workbook, INTERNAL_SHEET),
            )
            records = self._read_records(workbook)
            won = {(row["participant_name"], row["department"]) for row in records}
            pool = [
                person
                for person in people
                if person["eligible"] and (person["name"], person["department"]) not in won
            ]
            if not pool:
                raise StoreError("这个奖现在抽不了。")
            count = _draw_count(count, min(prize["remaining"], len(pool)))
            winners = _shuffle(pool)[:count]
            prize_sheet = _sheet(workbook, PRIZE_SHEET)
            prize_cols = _require_headers(prize_sheet, PRIZE_HEADERS, PRIZE_SHEET)
            row_index = _find_row(prize_sheet, prize_cols["编号"], prize_id)
            if row_index is None:
                raise StoreError("没有这个奖品。")
            drawn = []
            for rank, person in enumerate(winners, start=1):
                left = _as_int(prize_sheet.cell(row_index, prize_cols["剩余"]).value) or 0
                if left <= 0:
                    break
                prize_sheet.cell(row_index, prize_cols["剩余"]).value = left - 1
                record = self._append_record_row(
                    workbook,
                    prize_id=prize_id,
                    level=level,
                    prize_name=prize["name"],
                    person=person,
                )
                drawn.append(
                    {
                        "rank": rank,
                        "serial": person.get("serial") or "—",
                        "level": record["level"],
                        "prize_name": record["prize_name"],
                    }
                )
            if not drawn:
                raise StoreError("这个奖现在抽不了。")
            snap = self._read_all(workbook)
            self._save(workbook)
            return {"winners": drawn, "digest": build_digest(snap)}
        finally:
            if workbook is not None:
                workbook.close()

    def _draw_lucky_pool_unlocked(self, count=None) -> dict:
        workbook = self._load()
        try:
            prizes = [
                item
                for item in self._read_prizes(workbook)
                if is_lucky_ball(item["level"]) and item["remaining"] > 0
            ]
            gifts = []
            for prize in prizes:
                gifts.extend([prize] * prize["remaining"])
            if not gifts:
                raise StoreError("这个奖现在抽不了。")
            people = _merge_people(
                self._read_people(workbook, PERSON_SHEET),
                self._read_people(workbook, INTERNAL_SHEET),
            )
            records = self._read_records(workbook)
            won = {(row["participant_name"], row["department"]) for row in records}
            pool = [
                person
                for person in people
                if person["eligible"] and (person["name"], person["department"]) not in won
            ]
            if not pool:
                raise StoreError("这个奖现在抽不了。")
            count = _draw_count(count, min(len(gifts), len(pool)))
            winners = _shuffle(pool)[:count]
            assigned = _shuffle(gifts)[:count]
            prize_sheet = _sheet(workbook, PRIZE_SHEET)
            prize_cols = _require_headers(prize_sheet, PRIZE_HEADERS, PRIZE_SHEET)
            drawn = []
            for rank, (person, prize) in enumerate(zip(winners, assigned), start=1):
                row_index = _find_row(prize_sheet, prize_cols["编号"], prize["id"])
                if row_index is None:
                    continue
                left = _as_int(prize_sheet.cell(row_index, prize_cols["剩余"]).value) or 0
                if left <= 0:
                    continue
                prize_sheet.cell(row_index, prize_cols["剩余"]).value = left - 1
                record = self._append_record_row(
                    workbook,
                    prize_id=prize["id"],
                    level=normalize_level(prize["level"]),
                    prize_name=prize["name"],
                    person=person,
                )
                drawn.append(
                    {
                        "rank": rank,
                        "serial": person.get("serial") or "—",
                        "level": record["level"],
                        "prize_name": record["prize_name"],
                    }
                )
            if not drawn:
                raise StoreError("这个奖现在抽不了。")
            snap = self._read_all(workbook)
            self._save(workbook)
            return {"winners": drawn, "digest": build_digest(snap)}
        finally:
            workbook.close()

    def _draw_lucky_unlocked(self) -> dict:
        workbook = self._load()
        try:
            prizes = [item for item in self._read_prizes(workbook) if is_lucky_ball(item["level"]) and item["remaining"] > 0]
            prizes.sort(key=lambda item: (level_number(item["level"]), item["id"]))
            slots = []
            for prize in prizes:
                for _ in range(prize["remaining"]):
                    slots.append(prize)
                    if len(slots) >= 15:
                        break
                if len(slots) >= 15:
                    break
            if not slots:
                raise StoreError("这个奖现在抽不了。")
            people = _merge_people(
                self._read_people(workbook, PERSON_SHEET),
                self._read_people(workbook, INTERNAL_SHEET),
            )
            records = self._read_records(workbook)
            won = {(row["participant_name"], row["department"]) for row in records}
            pool = [
                person
                for person in people
                if person["eligible"] and (person["name"], person["department"]) not in won
            ]
            if not pool:
                raise StoreError("这个奖现在抽不了。")
            winners = _shuffle(pool)[: len(slots)]
            prize_sheet = _sheet(workbook, PRIZE_SHEET)
            prize_cols = _require_headers(prize_sheet, PRIZE_HEADERS, PRIZE_SHEET)
            drawn = []
            for rank, (person, prize) in enumerate(zip(winners, slots), start=1):
                row_index = _find_row(prize_sheet, prize_cols["编号"], prize["id"])
                if row_index is None:
                    continue
                left = _as_int(prize_sheet.cell(row_index, prize_cols["剩余"]).value) or 0
                if left <= 0:
                    continue
                prize_sheet.cell(row_index, prize_cols["剩余"]).value = left - 1
                record = self._append_record_row(
                    workbook,
                    prize_id=prize["id"],
                    level=normalize_level(prize["level"]),
                    prize_name=prize["name"],
                    person=person,
                )
                drawn.append(
                    {
                        "rank": rank,
                        "serial": person.get("serial") or "—",
                        "level": record["level"],
                        "prize_name": record["prize_name"],
                    }
                )
            if not drawn:
                raise StoreError("这个奖现在抽不了。")
            snap = self._read_all(workbook)
            self._save(workbook)
            return {"winners": drawn, "digest": build_digest(snap)}
        finally:
            workbook.close()

    def _add_prize_unlocked(self, level: str, name: str, quantity, note: str) -> dict:
        level_text = _text(level, limit=12, label="奖品等级", required=True)
        name_text = _text(name, limit=30, label="奖品名称", required=True)
        note_text = _text(note, limit=40, label="备注", required=False)
        amount = _quantity(quantity)
        workbook = self._load()
        try:
            prize = self._append_prize_row(workbook, level_text, name_text, amount, note_text)
            self._save(workbook)
            return prize
        finally:
            workbook.close()

    def _add_participant_unlocked(self, name: str, department: str) -> dict:
        name_text = _text(name, limit=20, label="姓名", required=True)
        department_text = _text(department, limit=20, label="部门", required=False)
        workbook = self._load()
        try:
            person = self._append_person_row(workbook, name_text, department_text, True)
            self._save(workbook)
            return person
        finally:
            workbook.close()

    def _delete_prize_unlocked(self, prize_id: int) -> dict:
        workbook = self._load()
        try:
            records = self._read_records(workbook)
            if any(row["prize_id"] == prize_id for row in records):
                raise StoreError("已经有人中过这个奖，记录要留着，所以不能删。")
            prize_sheet = _sheet(workbook, PRIZE_SHEET)
            cols = _require_headers(prize_sheet, PRIZE_HEADERS, PRIZE_SHEET)
            row_index = _find_row(prize_sheet, cols["编号"], prize_id)
            if row_index is None:
                raise StoreError("没有这个奖品，可能已经删过了。")
            prize = {
                "id": prize_id,
                "name": _cell_str(prize_sheet.cell(row_index, cols["名称"]).value),
            }
            prize_sheet.delete_rows(row_index)
            _touch_filter(prize_sheet, len(PRIZE_HEADERS))
            self._save(workbook)
            return prize
        finally:
            workbook.close()

    def _delete_participant_unlocked(self, person_id: int) -> dict:
        workbook = self._load()
        try:
            sheet = _sheet(workbook, PERSON_SHEET)
            cols = _require_headers(sheet, PERSON_HEADERS, PERSON_SHEET)
            row_index = _find_row(sheet, cols["编号"], person_id)
            if row_index is None:
                raise StoreError("没有这个人，可能已经删过了。")
            person_name = _cell_str(sheet.cell(row_index, cols["姓名"]).value)
            person_department = _cell_str(sheet.cell(row_index, cols["部门"]).value)
            records = self._read_records(workbook)
            if any(
                row["participant_name"] == person_name and row["department"] == person_department
                for row in records
            ):
                raise StoreError("这个人已经中过奖，不能删。")
            person = {
                "id": person_id,
                "name": person_name,
            }
            sheet.delete_rows(row_index)
            _touch_filter(sheet, len(PERSON_HEADERS))
            self._save(workbook)
            return person
        finally:
            workbook.close()

    def _set_eligible_unlocked(self, person_id: int, eligible: bool) -> dict:
        workbook = self._load()
        try:
            sheet = _sheet(workbook, PERSON_SHEET)
            cols = _require_headers(sheet, PERSON_HEADERS, PERSON_SHEET)
            row_index = _find_row(sheet, cols["编号"], person_id)
            if row_index is None:
                raise StoreError("没有这个人，可能已经删过了。")
            sheet.cell(row_index, cols["可参与"]).value = "是" if eligible else "否"
            person = {
                "id": person_id,
                "name": _cell_str(sheet.cell(row_index, cols["姓名"]).value),
                "eligible": eligible,
            }
            self._save(workbook)
            return person
        finally:
            workbook.close()

    def _append_prize_row(self, workbook, level: str, name: str, quantity: int, note: str) -> dict:
        sheet = _sheet(workbook, PRIZE_SHEET)
        cols = _require_headers(sheet, PRIZE_HEADERS, PRIZE_SHEET)
        prize_id = _next_id(sheet, cols["编号"])
        _append(
            sheet,
            cols,
            {
                "编号": prize_id,
                "等级": level,
                "名称": name,
                "数量": quantity,
                "剩余": quantity,
                "备注": note,
            },
        )
        return {
            "id": prize_id,
            "level": level,
            "name": name,
            "quantity": quantity,
            "remaining": quantity,
            "note": note,
        }

    def _append_person_row(self, workbook, name: str, department: str, eligible: bool) -> dict:
        sheet = _sheet(workbook, PERSON_SHEET)
        cols = _require_headers(sheet, PERSON_HEADERS, PERSON_SHEET)
        person_id = _next_id(sheet, cols["编号"])
        _append(
            sheet,
            cols,
            {
                "编号": person_id,
                "姓名": name,
                "部门": department,
                "可参与": "是" if eligible else "否",
            },
        )
        return {
            "id": person_id,
            "name": name,
            "department": department,
            "eligible": eligible,
        }

    def _append_record_row(self, workbook, prize_id: int, level: str, prize_name: str, person: dict) -> dict:
        sheet = _sheet(workbook, RECORD_SHEET)
        cols = _require_headers(sheet, RECORD_HEADERS, RECORD_SHEET)
        record_id = _next_id(sheet, cols["编号"])
        drawn_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        _append(
            sheet,
            cols,
            {
                "编号": record_id,
                "奖品编号": prize_id,
                "等级": level,
                "奖品名称": prize_name,
                "人员编号": person["id"],
                "姓名": person["name"],
                "部门": person["department"],
                "抽奖时间": drawn_at,
            },
        )
        time_cell_column = cols["抽奖时间"]
        sheet.cell(sheet.max_row, time_cell_column).number_format = "@"
        return {
            "id": record_id,
            "prize_id": prize_id,
            "level": level,
            "prize_name": prize_name,
            "participant_id": person["id"],
            "participant_name": person["name"],
            "department": person["department"],
            "drawn_at": drawn_at,
        }

    def _load(self):
        try:
            return load_workbook(self.path)
        except (BadZipFile, InvalidFileException) as err:
            raise StoreError("数据文件损坏了。确认 data/lottery.xlsx 已保存完整。") from err

    def _save(self, workbook) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(".xlsx.tmp")
        try:
            workbook.save(temporary)
            os.replace(temporary, self.path)
        except Exception:
            if temporary.exists():
                try:
                    temporary.unlink()
                except OSError:
                    pass
            raise
        self._export_results(workbook)

    def _export_current(self) -> None:
        workbook = self._load()
        try:
            self._export_results(workbook)
        finally:
            workbook.close()

    def _export_results(self, workbook) -> None:
        target = self.path.parent / "中奖结果.xlsx"
        try:
            self._write_results(workbook, target)
        except OSError:
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
            try:
                self._write_results(workbook, self.path.parent / f"中奖结果-{stamp}.xlsx")
            except OSError:
                pass

    def _write_results(self, workbook, target: Path) -> None:
        people = _merge_people(
            self._read_people(workbook, PERSON_SHEET),
            self._read_people(workbook, INTERNAL_SHEET),
        )
        serials = {
            (person["name"], person["department"]): person.get("serial") or str(person["id"])
            for person in people
        }
        result = Workbook()
        sheet = result.active
        sheet.title = "中奖结果"
        headers = ("序号", "姓名", "部门", "等级", "奖品名称", "抽奖时间")
        widths = (10, 16, 16, 14, 24, 22)
        _write_headers(sheet, headers, widths, "C8372D")
        for row_index, record in enumerate(self._read_records(workbook), start=2):
            key = (record["participant_name"], record["department"])
            values = (
                serials.get(key, ""),
                record["participant_name"],
                record["department"],
                record["level"],
                record["prize_name"],
                record["drawn_at"],
            )
            for column, value in enumerate(values, start=1):
                cell = sheet.cell(row_index, column, value)
                cell.font = BODY_FONT
                cell.border = THIN
                cell.alignment = LEFT
            sheet.cell(row_index, 6).number_format = "@"
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(".xlsx.tmp")
        try:
            result.save(temporary)
            os.replace(temporary, target)
        except Exception:
            if temporary.exists():
                try:
                    temporary.unlink()
                except OSError:
                    pass
            raise
        finally:
            result.close()

    def _ensure_internal_sheet(self) -> None:
        workbook = self._load()
        try:
            changed = False
            if INTERNAL_SHEET in workbook.sheetnames:
                sheet = workbook[INTERNAL_SHEET]
                if sheet.cell(1, 1).value in (None, "") and sheet.max_row <= 1:
                    _write_headers(sheet, PERSON_HEADERS, PERSON_WIDTHS, "8C3A4A")
                    changed = True
            else:
                sheet = workbook.create_sheet(INTERNAL_SHEET)
                _write_headers(sheet, PERSON_HEADERS, PERSON_WIDTHS, "8C3A4A")
                changed = True
            if _ensure_phone_column(workbook):
                changed = True
            if changed:
                self._save(workbook)
        finally:
            workbook.close()

    def _read_all(self, workbook) -> dict:
        return {
            "prizes": self._read_prizes(workbook),
            "participants": self._read_people(workbook, PERSON_SHEET),
            "internal": self._read_people(workbook, INTERNAL_SHEET),
            "records": self._read_records(workbook),
        }

    def _read_prizes(self, workbook) -> list[dict]:
        sheet = _sheet(workbook, PRIZE_SHEET)
        cols = _require_headers(sheet, PRIZE_HEADERS, PRIZE_SHEET)
        prizes = []
        for row in range(2, sheet.max_row + 1):
            prize_id = _as_int(sheet.cell(row, cols["编号"]).value)
            if prize_id is None:
                continue
            quantity = _as_int(sheet.cell(row, cols["数量"]).value) or 0
            remaining = _as_int(sheet.cell(row, cols["剩余"]).value)
            if remaining is None or remaining < 0:
                remaining = 0
            prizes.append(
                {
                    "id": prize_id,
                    "level": _cell_str(sheet.cell(row, cols["等级"]).value),
                    "name": _cell_str(sheet.cell(row, cols["名称"]).value),
                    "quantity": max(quantity, 0),
                    "remaining": remaining,
                    "note": _cell_str(sheet.cell(row, cols["备注"]).value),
                }
            )
        return prizes

    def _read_people(self, workbook, sheet_name: str = PERSON_SHEET) -> list[dict]:
        sheet = _sheet(workbook, sheet_name)
        cols = _require_headers(sheet, PERSON_HEADERS, sheet_name)
        people = []
        for row in range(2, sheet.max_row + 1):
            name = _cell_str(sheet.cell(row, cols["姓名"]).value)
            person_id = _as_int(sheet.cell(row, cols["编号"]).value)
            if not name:
                continue
            if person_id is None:
                if sheet_name != INTERNAL_SHEET:
                    continue
                person_id = 100000 + row
            flag = sheet.cell(row, cols["可参与"]).value
            if sheet_name == INTERNAL_SHEET and (flag is None or str(flag).strip() == ""):
                eligible = True
            else:
                eligible = _as_bool(flag)
            serial = ""
            if "序号" in cols:
                serial = _cell_str(sheet.cell(row, cols["序号"]).value)
            if not serial:
                serial = str(person_id if person_id < 100000 else row - 1)
            phone = _cell_str(sheet.cell(row, cols["手机"]).value) if "手机" in cols else ""
            people.append(
                {
                    "id": person_id,
                    "name": name,
                    "department": _cell_str(sheet.cell(row, cols["部门"]).value),
                    "eligible": eligible,
                    "serial": serial,
                    "phone": phone,
                }
            )
        return people

    def _read_records(self, workbook) -> list[dict]:
        sheet = _sheet(workbook, RECORD_SHEET)
        cols = _require_headers(sheet, RECORD_HEADERS, RECORD_SHEET)
        records = []
        for row in range(2, sheet.max_row + 1):
            record_id = _as_int(sheet.cell(row, cols["编号"]).value)
            if record_id is None:
                continue
            records.append(
                {
                    "id": record_id,
                    "prize_id": _as_int(sheet.cell(row, cols["奖品编号"]).value) or 0,
                    "level": _cell_str(sheet.cell(row, cols["等级"]).value),
                    "prize_name": _cell_str(sheet.cell(row, cols["奖品名称"]).value),
                    "participant_id": _as_int(sheet.cell(row, cols["人员编号"]).value) or 0,
                    "participant_name": _cell_str(sheet.cell(row, cols["姓名"]).value),
                    "department": _cell_str(sheet.cell(row, cols["部门"]).value),
                    "drawn_at": _cell_str(sheet.cell(row, cols["抽奖时间"]).value),
                }
            )
        return records


def _draw_count(count, available: int) -> int:
    if available <= 0:
        raise StoreError("这个奖现在抽不了。")
    if count is None or count == "":
        raise StoreError("先填写这一轮抽几人。")
    try:
        number = int(count)
    except (TypeError, ValueError) as err:
        raise StoreError("这一轮的人数要写成数字。") from err
    if number < 1:
        raise StoreError("这一轮至少抽 1 人。")
    if number > available:
        raise StoreError("这一轮最多抽 " + str(available) + " 人。")
    return number


def _shuffle(items: list) -> list:
    copied = list(items)
    for index in range(len(copied) - 1, 0, -1):
        swap = secrets.randbelow(index + 1)
        copied[index], copied[swap] = copied[swap], copied[index]
    return copied


def _ensure_phone_column(workbook) -> bool:
    changed = False
    for name in (PERSON_SHEET, INTERNAL_SHEET):
        if name not in workbook.sheetnames:
            continue
        sheet = workbook[name]
        headers = []
        for cell in sheet[1]:
            if cell.value is None:
                continue
            headers.append((str(cell.value).strip(), cell.column))
        if any(label == "手机" for label, _column in headers):
            continue
        column = max((item[1] for item in headers), default=0) + 1
        cell = sheet.cell(1, column, "手机")
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
        cell.alignment = CENTER
        cell.border = THIN
        sheet.column_dimensions[_column_letter(column)].width = 16
        changed = True
    return changed


def _write_headers(sheet: Worksheet, headers: tuple[str, ...], widths: tuple[int, ...], tab_color: str) -> None:
    sheet.sheet_properties.tabColor = tab_color
    for column, name in enumerate(headers, start=1):
        cell = sheet.cell(1, column, name)
        cell.font = HEADER_FONT
        cell.fill = HEADER_FILL
        cell.alignment = CENTER
        cell.border = THIN
        sheet.column_dimensions[_column_letter(column)].width = widths[column - 1]
    sheet.row_dimensions[1].height = 22
    sheet.freeze_panes = "A2"
    _touch_filter(sheet, len(headers))


def _append(sheet: Worksheet, cols: dict[str, int], values: dict) -> None:
    row = _last_data_row(sheet, cols["编号"]) + 1
    for key, value in values.items():
        cell = sheet.cell(row, cols[key], value)
        cell.font = BODY_FONT
        cell.border = THIN
        cell.alignment = LEFT
    _touch_filter(sheet, max(cols.values()))


def _touch_filter(sheet: Worksheet, column_count: int) -> None:
    last = max(sheet.max_row, 1)
    sheet.auto_filter.ref = f"A1:{_column_letter(column_count)}{last}"


def _last_data_row(sheet: Worksheet, id_column: int) -> int:
    last = 1
    for row in range(2, sheet.max_row + 1):
        if _as_int(sheet.cell(row, id_column).value) is not None:
            last = row
    return last


def _next_id(sheet: Worksheet, id_column: int) -> int:
    best = 0
    for row in range(2, sheet.max_row + 1):
        value = _as_int(sheet.cell(row, id_column).value)
        if value is not None and value > best:
            best = value
    return best + 1


def _find_row(sheet: Worksheet, id_column: int, target: int):
    for row in range(2, sheet.max_row + 1):
        if _as_int(sheet.cell(row, id_column).value) == target:
            return row
    return None


def _sheet(workbook, name: str) -> Worksheet:
    if name not in workbook.sheetnames:
        raise StoreError(f"数据文件里没有「{name}」表。不要改工作表的名字。")
    return workbook[name]


def _require_headers(sheet: Worksheet, headers: tuple[str, ...], sheet_name: str) -> dict[str, int]:
    found = {}
    for cell in sheet[1]:
        if cell.value is None:
            continue
        found[str(cell.value).strip()] = cell.column
    missing = [name for name in headers if name not in found]
    if missing:
        raise StoreError(f"「{sheet_name}」表缺少表头：{'、'.join(missing)}。不要改第一行的列名。")
    return found


def _column_letter(index: int) -> str:
    letters = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def _as_int(value):
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _as_bool(value) -> bool:
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"是", "1", "true", "yes", "y", "可"}


def _cell_str(value) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M:%S")
    return str(value).strip()


def _text(value, *, limit: int, label: str, required: bool) -> str:
    text = " ".join(str(value or "").replace("\u3000", " ").split())
    if not text:
        if required:
            raise StoreError(f"请填写{label}。")
        return ""
    if text[0] in "=+-@":
        raise StoreError(f"{label}不要用 =、+、-、@ 开头。")
    if len(text) > limit:
        raise StoreError(f"{label}最多 {limit} 个字。")
    return text


def _quantity(value) -> int:
    if isinstance(value, bool) or value is None or str(value).strip() == "":
        raise StoreError("数量要填 1 到 999 的整数。")
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        raise StoreError("数量要填 1 到 999 的整数。")
    if number < 1 or number > 999:
        raise StoreError("数量要填 1 到 999 的整数。")
    return number
