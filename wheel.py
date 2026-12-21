"""把奖品列表画成转盘扇区。指针固定在正上方。"""

from __future__ import annotations

import math

# 扇区底色和扇区上的字色。奶油色扇区让转盘看起来像一叠不同的票，而不是色环。
PALETTE = (
    ("#c8372d", "#fff8ee"),
    ("#e8a317", "#2a2116"),
    ("#1f6f6a", "#f4ead4"),
    ("#f3e2c4", "#2a2116"),
    ("#3d5a80", "#f4ead4"),
    ("#8c4a6f", "#fff8ee"),
    ("#d46a3a", "#2a2116"),
    ("#2f6f4e", "#f4ead4"),
)


def build_slices(prizes: list[dict]) -> list[dict]:
    count = len(prizes)
    if count == 0:
        return []

    cx = cy = 100
    radius = 100
    slices: list[dict] = []
    for index, prize in enumerate(prizes):
        start = -math.pi / 2 + (2 * math.pi * index / count)
        end = start + (2 * math.pi / count)
        color, ink = PALETTE[index % len(PALETTE)]
        mid = (start + end) / 2
        label_r = 64
        # 顺时针角度。字不跟盘转，停稳后按这个角度摆到扇区上，保持正向。
        visual = (math.degrees(mid) + 90) % 360
        rest = (360 - (180 / count)) % 360
        screen = (visual + rest) % 360
        rad = math.radians(screen)
        orbit = label_r / 2
        item = dict(prize)
        item.update(
            {
                "path": _slice_path(cx, cy, radius, start, end, count),
                "color": color,
                "ink": ink,
                "label": _label(prize),
                "rot": round(visual, 2),
                "orbit": round(orbit, 2),
                "left": round(50 + orbit * math.sin(rad), 2),
                "top": round(50 - orbit * math.cos(rad), 2),
                "show_label": count <= 8,
            }
        )
        slices.append(item)
    return slices


def _label(prize: dict) -> str:
    text = (prize.get("level") or prize.get("name") or "").strip()
    return text[:6]


def _slice_path(cx: float, cy: float, radius: float, start: float, end: float, count: int) -> str:
    if count == 1:
        return (
            f"M {cx - radius:.2f} {cy:.2f} "
            f"A {radius} {radius} 0 1 1 {cx + radius:.2f} {cy:.2f} "
            f"A {radius} {radius} 0 1 1 {cx - radius:.2f} {cy:.2f} Z"
        )
    x0 = cx + radius * math.cos(start)
    y0 = cy + radius * math.sin(start)
    x1 = cx + radius * math.cos(end)
    y1 = cy + radius * math.sin(end)
    large = 1 if (end - start) > math.pi else 0
    return (
        f"M {cx:.2f} {cy:.2f} L {x0:.2f} {y0:.2f} "
        f"A {radius} {radius} 0 {large} 1 {x1:.2f} {y1:.2f} Z"
    )
