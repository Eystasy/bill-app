"""Server-side OCR for Windows/web screenshots (doc §10): ≤100KB image in, text lines out.

The image is processed in memory and never written to disk or logged.
RapidOCR is an optional dependency; when it is not installed the endpoint
reports OCR_NOT_CONFIGURED and the client hides the screenshot entry.
"""

from __future__ import annotations

import importlib.util
import logging
import threading
from typing import Any

from fastapi import APIRouter, Depends, File, UploadFile
from fastapi.concurrency import run_in_threadpool

from .config import get_settings
from .errors import ApiError
from .security import current_user, limiter, rate_limited

logger = logging.getLogger("bill.ocr")

router = APIRouter()

_engine: Any = None
_engine_failed = False
_engine_lock = threading.Lock()


def ocr_available() -> bool:
    override = (get_settings().ocr_enabled or "").strip().lower()
    if override in ("1", "true", "yes", "on"):
        return True
    if override in ("0", "false", "no", "off"):
        return False
    try:
        return importlib.util.find_spec("rapidocr") is not None
    except (ImportError, ValueError):
        return False


def _get_engine() -> Any:
    global _engine, _engine_failed
    with _engine_lock:
        if _engine is not None:
            return _engine
        if _engine_failed:
            raise RuntimeError("ocr engine unavailable")
        try:
            from rapidocr import RapidOCR  # type: ignore[import-not-found]

            _engine = RapidOCR()
        except Exception:  # noqa: BLE001 - optional dependency / model download failure
            _engine_failed = True
            raise
        return _engine


def _extract_texts(result: Any) -> list[str]:
    texts = getattr(result, "txts", None)
    if texts is None and isinstance(result, tuple) and result:
        texts = getattr(result[0], "txts", None)
    if not texts:
        return []
    out: list[str] = []
    for line in texts:
        if line is None:
            continue
        s = str(line).strip()
        if s:
            out.append(s)
    return out


def recognize_lines(data: bytes) -> list[str]:
    """Run RapidOCR on raw image bytes. Kept as a module function so tests can stub it."""
    engine = _get_engine()
    result = engine(data)
    return _extract_texts(result)


def reset_ocr_engine_for_tests() -> None:
    global _engine, _engine_failed
    with _engine_lock:
        _engine = None
        _engine_failed = False


@router.post("/api/ocr")
async def ocr_endpoint(file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    settings = get_settings()
    wait = limiter.check_and_record(f"ocr:{user['id']}", settings.ocr_per_hour, 3600)
    if wait:
        raise rate_limited(wait, "识别过于频繁，请稍后再试")
    if not ocr_available():
        raise ApiError(503, "OCR_NOT_CONFIGURED", "截图识别服务未配置")
    max_bytes = settings.max_upload_bytes
    data = await file.read(max_bytes + 1)
    await file.close()
    if not data:
        raise ApiError(400, "VALIDATION_ERROR", "图片为空")
    if len(data) > max_bytes:
        raise ApiError(413, "PAYLOAD_TOO_LARGE", f"图片不能超过 {max_bytes // 1024}KB，请裁剪后重试")
    content_type = (file.content_type or "").lower()
    if content_type and not (content_type.startswith("image/") or content_type == "application/octet-stream"):
        raise ApiError(400, "VALIDATION_ERROR", "仅支持图片文件")
    try:
        lines = await run_in_threadpool(recognize_lines, data)
    except Exception as err:  # noqa: BLE001 - never leak image contents
        logger.warning("ocr failed: %s", type(err).__name__)
        raise ApiError(503, "OCR_FAILED", "识别服务暂时不可用，请稍后重试") from None
    return {"lines": lines}
