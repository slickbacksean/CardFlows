"""Pure script-OCR box filters for the optional kana -> JA path.

Kept in sync with ``lang_router`` kana/hanzi ranges (``lang_router`` calls
these helpers). No model I/O. Box rules are fixed: do not retune them.
"""

from __future__ import annotations

from collections.abc import Iterable

SCORE_MIN = 0.3
MIN_CJK_PER_BOX = 2
UPSCALE = 3


def is_kana(ch: str) -> bool:
    """Hiragana / katakana letters. Katakana middle dot U+30FB is not kana."""
    code = ord(ch)
    return (
        0x3041 <= code <= 0x3096
        or 0x3099 <= code <= 0x309F
        or 0x30A1 <= code <= 0x30FA
        or code == 0x30FC
        or 0x30FD <= code <= 0x30FF
        or 0x31F0 <= code <= 0x31FF
        or 0xFF66 <= code <= 0xFF9D
    )


def is_hanzi(ch: str) -> bool:
    code = ord(ch)
    return 0x3400 <= code <= 0x4DBF or 0x4E00 <= code <= 0x9FFF or 0xF900 <= code <= 0xFAFF


def is_hangul(ch: str) -> bool:
    code = ord(ch)
    return 0xAC00 <= code <= 0xD7AF or 0x1100 <= code <= 0x11FF or 0x3130 <= code <= 0x318F


def count_scripts(text: str) -> tuple[int, int, int]:
    kana = hanzi = hangul = 0
    for ch in text:
        if is_kana(ch):
            kana += 1
        elif is_hanzi(ch):
            hanzi += 1
        elif is_hangul(ch):
            hangul += 1
    return kana, hanzi, hangul


def has_kana(
    boxes: Iterable[dict],
    score_min: float = SCORE_MIN,
    min_cjk_per_box: int = MIN_CJK_PER_BOX,
) -> bool:
    """True when a kept box contains at least one kana letter.

    Drop boxes under ``score_min`` and boxes with exactly one CJK character
    (kana + hanzi + hangul == 1). Zero CJK characters, or two or more, stay.
    """
    total = 0
    for box in boxes:
        text = str(box.get("text") or box.get("t") or "")
        score = float(box.get("score", box.get("s", 0.0)) or 0.0)
        if score < score_min:
            continue
        kana, hanzi, hangul = count_scripts(text)
        if 0 < kana + hanzi + hangul < min_cjk_per_box:
            continue
        total += kana
    return total >= 1


def router_text_from_boxes(
    client_text: str | None,
    boxes: Iterable[dict] | None,
    score_min: float = SCORE_MIN,
    min_cjk_per_box: int = MIN_CJK_PER_BOX,
) -> str:
    """Feed v2 the client text, plus kept kana lines when any kana remains.

    No kana after the box filters: return the client text unchanged so the
    existing latin/hanzi rule is not replaced by a hanzi override.
    """
    base = client_text or ""
    if not boxes or not has_kana(boxes, score_min=score_min, min_cjk_per_box=min_cjk_per_box):
        return base
    parts = [base] if base else []
    for box in boxes:
        text = str(box.get("text") or box.get("t") or "")
        score = float(box.get("score", box.get("s", 0.0)) or 0.0)
        if score < score_min:
            continue
        kana, hanzi, hangul = count_scripts(text)
        if 0 < kana + hanzi + hangul < min_cjk_per_box:
            continue
        if kana:
            parts.append(text)
    return "\n".join(parts)
