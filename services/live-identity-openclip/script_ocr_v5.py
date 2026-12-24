"""Optional PP-OCRv5 mobile recognizer for kana -> JA.

``LANG_SCRIPT_OCR_V5`` defaults off. The live match runs this only when
``LANG_ROUTER_V2`` is also on. Missing models or onnxruntime log once and
fall back to the client OCR text. Never raises into ``/v1/match``.

Detector is RapidOCR's bundled ``ch_PP-OCRv3_det`` (rapidocr-onnxruntime
1.2.3). The v5 rec onnx and dict stay on the volume; they are not in git.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from lang_router import lang_router_v2_enabled
from script_ocr_logic import UPSCALE, router_text_from_boxes

_ON_VALUES = frozenset({"1", "true", "yes", "on"})
REC_FILENAME = "ppocrv5-mobile-rec.onnx"
DICT_FILENAME = "ppocrv5_dict.txt"
DEFAULT_OCR_DIR = Path("/data/trained-model/ocr-v5")

logger = logging.getLogger("cardflow.script_ocr_v5")
logger.setLevel(logging.INFO)
logger.propagate = False
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("[script_ocr_v5] %(message)s"))
    logger.addHandler(_handler)

_missing_logged = False
_engine: Any = None
_engine_key: tuple[str, str] | None = None


def script_ocr_v5_enabled(env: Mapping[str, str] | None = None) -> bool:
    """True only for LANG_SCRIPT_OCR_V5 in {1, true, yes, on}. Unset and 0 are off."""
    src = os.environ if env is None else env
    raw = str(src.get("LANG_SCRIPT_OCR_V5", "") or "").strip().lower()
    return raw in _ON_VALUES


def resolve_v5_files(env: Mapping[str, str] | None = None) -> tuple[Path, Path] | None:
    """Rec onnx + dict. Env paths win; otherwise index/../ocr-v5, then /data."""
    src = os.environ if env is None else env
    rec_raw = str(src.get("LANG_OCR_V5_REC", "") or "").strip()
    dict_raw = str(src.get("LANG_OCR_V5_DICT", "") or "").strip()
    if rec_raw or dict_raw:
        if not rec_raw or not dict_raw:
            return None
        rec_path = Path(rec_raw).expanduser()
        dict_path = Path(dict_raw).expanduser()
        if rec_path.is_file() and dict_path.is_file():
            return rec_path, dict_path
        return None
    directories: list[Path] = []
    index = str(src.get("LIVE_IDENTITY_INDEX", "") or "").strip()
    if index:
        directories.append(Path(index).expanduser().parent / "ocr-v5")
    directories.append(DEFAULT_OCR_DIR)
    for directory in directories:
        rec_path = directory / REC_FILENAME
        dict_path = directory / DICT_FILENAME
        if rec_path.is_file() and dict_path.is_file():
            return rec_path, dict_path
    return None


def _log_missing(reason: str) -> None:
    global _missing_logged
    if _missing_logged:
        return
    _missing_logged = True
    logger.warning("unavailable (%s); using client OCR", reason)


def _rows_to_boxes(result: Any) -> list[dict[str, Any]]:
    boxes: list[dict[str, Any]] = []
    if not result:
        return boxes
    for row in result:
        if not isinstance(row, (list, tuple)) or len(row) < 3:
            continue
        text = "" if row[1] is None else str(row[1])
        boxes.append({"text": text, "score": float(row[2])})
    return boxes


def _build_engine(rec_path: Path, dict_path: Path) -> Any:
    """RapidOCR ch_PP-OCRv3 det + PP-OCRv5 mobile rec. CPU only."""
    from rapidocr_onnxruntime import RapidOCR
    from rapidocr_onnxruntime.ch_ppocr_v3_rec import TextRecognizer

    engine = RapidOCR(text_score=0.3)
    engine.text_recognizer = TextRecognizer(
        {
            "model_path": str(rec_path),
            "keys_path": str(dict_path),
            "rec_img_shape": [3, 48, 320],
            "rec_batch_num": 6,
            "use_cuda": False,
        }
    )
    return engine


def _engine_for(rec_path: Path, dict_path: Path) -> Any:
    global _engine, _engine_key
    key = (str(rec_path), str(dict_path))
    if _engine is not None and _engine_key == key:
        return _engine
    _engine = _build_engine(rec_path, dict_path)
    _engine_key = key
    return _engine


def _image_bgr(image: Any) -> Any:
    import cv2
    import numpy as np

    if isinstance(image, np.ndarray):
        array = image
        if array.ndim == 2:
            return cv2.cvtColor(array, cv2.COLOR_GRAY2BGR)
        if array.shape[-1] == 3:
            return array
        raise ValueError("unsupported ndarray shape")
    rgb = np.asarray(image.convert("RGB"))
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def _run_v5(image: Any, rec_path: Path, dict_path: Path) -> list[dict[str, Any]]:
    import cv2

    bgr = _image_bgr(image)
    upscaled = cv2.resize(bgr, None, fx=UPSCALE, fy=UPSCALE, interpolation=cv2.INTER_CUBIC)
    engine = _engine_for(rec_path, dict_path)
    result, _elapse = engine(upscaled)
    return _rows_to_boxes(result)


def recognize_boxes(
    image: Any,
    *,
    env: Mapping[str, str] | None = None,
    runner: Callable[[Any, Path, Path], list[dict[str, Any]]] | None = None,
) -> list[dict[str, Any]] | None:
    """OCR boxes, or None when v5 cannot run. Does not raise."""
    try:
        paths = resolve_v5_files(env)
        if paths is None:
            _log_missing("PP-OCRv5 rec/dict not found")
            return None
        rec_path, dict_path = paths
        run = runner or _run_v5
        return run(image, rec_path, dict_path)
    except Exception as exc:  # noqa: BLE001 — match must keep the client OCR
        _log_missing(f"{type(exc).__name__}")
        return None


def ocr_text_for_match(
    client_text: str | None,
    image: Any = None,
    *,
    env: Mapping[str, str] | None = None,
    recognize: Callable[[Any], list[dict[str, Any]] | None] | None = None,
) -> str:
    """Client OCR text, or that text plus kana lines when both flags are on.

    Either flag off: return ``client_text`` and do not call ``recognize``.
    """
    base = client_text or ""
    if not lang_router_v2_enabled(env) or not script_ocr_v5_enabled(env):
        return base
    try:
        if recognize is None:
            boxes = recognize_boxes(image, env=env)
        else:
            boxes = recognize(image)
    except Exception as exc:  # noqa: BLE001
        _log_missing(f"{type(exc).__name__}")
        return base
    if not boxes:
        return base
    return router_text_from_boxes(base, boxes)
