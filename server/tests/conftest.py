from __future__ import annotations

import sys
from pathlib import Path

import pytest

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

TEST_ENV_DEFAULTS = {
    "ALLOWED_ORIGINS": "capacitor://localhost,http://tauri.localhost",
    "COOKIE_SECURE": "false",
    "AI_BASE_URL": "",
    "AI_API_KEY": "",
    "AI_MODEL": "",
    "AI_DAILY_LIMIT": "30",
    "AI_TIMEOUT": "30",
    "OCR_ENABLED": "",
    "OCR_PER_HOUR": "60",
    "STATIC_DIR": "",
    "ACCESS_TTL": "900",
    "REFRESH_TTL": "2592000",
    "INVITE_TTL": "259200",
}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    """Fresh database + settings for every test."""
    monkeypatch.setenv("DB_PATH", str(tmp_path / "bill.sqlite"))
    for key, value in TEST_ENV_DEFAULTS.items():
        monkeypatch.setenv(key, value)

    from app.config import reset_settings_cache
    from app.db import reset_init_cache
    from app.security import limiter

    reset_settings_cache()
    reset_init_cache()
    limiter.reset()
    yield tmp_path
    reset_settings_cache()
    reset_init_cache()
    limiter.reset()


@pytest.fixture()
def app(env):
    from app.db import init_db
    from app.main import create_app

    init_db()
    return create_app()


@pytest.fixture()
def client(app):
    from fastapi.testclient import TestClient

    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def seeded(client):
    """A group with an admin (林夏/admin) and a member (周屿/bob), each with a ledger."""
    from app.db import create_user, get_conn, transaction, write_lock
    from app.security import hash_password

    with write_lock:
        conn = get_conn()
        try:
            with transaction(conn):
                admin = create_user(
                    conn,
                    "admin",
                    hash_password("adminpass1"),
                    display_name="林夏",
                    is_admin=1,
                    group_name="我们的小家",
                )
                bob = create_user(
                    conn,
                    "bob",
                    hash_password("bobpass12"),
                    display_name="周屿",
                    is_admin=0,
                    group_id=admin["group_id"],
                )
        finally:
            conn.close()
    return {"admin": admin, "bob": bob, "group_id": admin["group_id"]}
