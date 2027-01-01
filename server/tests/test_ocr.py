"""OCR endpoint: 100KB limit, optional engine, rate limit (doc §10)."""

from __future__ import annotations

import pytest

from app import ocr as ocr_module
from tests.util import auth, login


def test_ocr_not_configured(client, seeded):
    tokens = login(client, "admin", "adminpass1")
    r = client.post("/api/ocr", files={"file": ("shot.png", b"\x89PNG fake", "image/png")}, headers=auth(tokens))
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "OCR_NOT_CONFIGURED"


def test_ocr_rejects_oversized_image_before_engine(client, seeded, monkeypatch):
    tokens = login(client, "admin", "adminpass1")
    monkeypatch.setenv("OCR_ENABLED", "true")
    from app.config import reset_settings_cache

    reset_settings_cache()
    called = {"n": 0}

    def fake_recognize(data: bytes) -> list[str]:
        called["n"] += 1
        return ["never"]

    monkeypatch.setattr(ocr_module, "recognize_lines", fake_recognize)
    big = b"\x89PNG" + b"0" * (100 * 1024)
    r = client.post("/api/ocr", files={"file": ("big.png", big, "image/png")}, headers=auth(tokens))
    assert r.status_code == 413
    assert "100KB" in r.json()["error"]["message"]
    assert called["n"] == 0

    empty = client.post("/api/ocr", files={"file": ("empty.png", b"", "image/png")}, headers=auth(tokens))
    assert empty.status_code == 400

    not_image = client.post("/api/ocr", files={"file": ("note.txt", b"hello", "text/plain")}, headers=auth(tokens))
    assert not_image.status_code == 400
    assert called["n"] == 0


def test_ocr_returns_lines_and_never_writes_upload(client, seeded, monkeypatch, env):
    tokens = login(client, "admin", "adminpass1")
    monkeypatch.setenv("OCR_ENABLED", "true")
    from app.config import reset_settings_cache

    reset_settings_cache()
    seen = {}

    def fake_recognize(data: bytes) -> list[str]:
        seen["data"] = data
        return ["美团外卖", "合计 ¥35.80"]

    monkeypatch.setattr(ocr_module, "recognize_lines", fake_recognize)
    payload = b"\x89PNG\r\n\x1a\n" + b"x" * 2048
    r = client.post("/api/ocr", files={"file": ("shot.png", payload, "image/png")}, headers=auth(tokens))
    assert r.status_code == 200, r.text
    assert r.json() == {"lines": ["美团外卖", "合计 ¥35.80"]}
    assert seen["data"] == payload

    # Raw RapidOCR output is normalised (trimmed, blanks dropped).
    class _Result:
        txts = [" 美团外卖 ", "", "合计 ¥35.80", None]

    assert ocr_module._extract_texts(_Result()) == ["美团外卖", "合计 ¥35.80"]
    assert ocr_module._extract_texts(object()) == []
    assert ocr_module._extract_texts((_Result(), None)) == ["美团外卖", "合计 ¥35.80"]
    # The upload is processed in memory only.
    leftovers = [p.name for p in env.rglob("*") if p.is_file() and p.name not in ("bill.sqlite", "bill.sqlite-wal", "bill.sqlite-shm")]
    assert leftovers == []


def test_ocr_engine_failure_is_reported_as_503(client, seeded, monkeypatch):
    tokens = login(client, "admin", "adminpass1")
    monkeypatch.setenv("OCR_ENABLED", "true")
    from app.config import reset_settings_cache

    reset_settings_cache()

    def boom(data: bytes) -> list[str]:
        raise RuntimeError("secret image bytes should not leak")

    monkeypatch.setattr(ocr_module, "recognize_lines", boom)
    r = client.post("/api/ocr", files={"file": ("shot.png", b"\x89PNG data", "image/png")}, headers=auth(tokens))
    assert r.status_code == 503
    err = r.json()["error"]
    assert err["code"] == "OCR_FAILED"
    assert "secret" not in err["message"]


def test_ocr_rate_limit(client, seeded, monkeypatch):
    tokens = login(client, "admin", "adminpass1")
    monkeypatch.setenv("OCR_ENABLED", "true")
    monkeypatch.setenv("OCR_PER_HOUR", "2")
    from app.config import reset_settings_cache

    reset_settings_cache()
    monkeypatch.setattr(ocr_module, "recognize_lines", lambda data: ["ok"])
    for _ in range(2):
        r = client.post("/api/ocr", files={"file": ("s.png", b"\x89PNG", "image/png")}, headers=auth(tokens))
        assert r.status_code == 200
    limited = client.post("/api/ocr", files={"file": ("s.png", b"\x89PNG", "image/png")}, headers=auth(tokens))
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "RATE_LIMITED"
    assert int(limited.headers["retry-after"]) >= 1


@pytest.mark.parametrize("value,expected", [("true", True), ("false", False)])
def test_ocr_enabled_override(value, expected, env, monkeypatch):
    monkeypatch.setenv("OCR_ENABLED", value)
    from app.config import reset_settings_cache

    reset_settings_cache()
    assert ocr_module.ocr_available() is expected
