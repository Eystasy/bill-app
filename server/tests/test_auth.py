"""Auth, cookies/CSRF, token rotation, invites and member visibility."""

from __future__ import annotations

import time

from app.db import get_conn
from tests.util import NATIVE, login


def _error(resp):
    body = resp.json()
    assert "error" in body, body
    err = body["error"]
    assert set(("code", "message", "request_id")) <= set(err)
    assert resp.headers.get("x-request-id")
    return err


def test_public_config_and_health(client):
    r = client.get("/api/config")
    assert r.status_code == 200
    cfg = r.json()
    assert cfg["ocr_enabled"] is False  # rapidocr is an optional dependency
    assert cfg["ai_enabled"] is False
    assert cfg["max_upload_bytes"] == 100 * 1024
    assert cfg["max_avatar_bytes"] == 100 * 1024
    assert cfg["version"] == "1.0.10"
    h = client.get("/api/health")
    assert h.status_code == 200 and h.json()["ok"] is True


def test_web_login_uses_httponly_cookies_and_csrf(client, seeded):
    r = client.post("/api/auth/login", json={"username": "admin", "password": "adminpass1"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["username"] == "admin"
    assert body["user"]["is_admin"] == 1
    assert body["user"]["group_name"] == "我们的小家"
    assert "access_token" not in body and "refresh_token" not in body
    set_cookies = r.headers.get_list("set-cookie")
    access = next(c for c in set_cookies if c.startswith("bill_access="))
    refresh = next(c for c in set_cookies if c.startswith("bill_refresh="))
    csrf = next(c for c in set_cookies if c.startswith("bill_csrf="))
    assert "HttpOnly" in access and "Path=/" in access
    assert "HttpOnly" in refresh and "Path=/api/auth" in refresh
    assert "HttpOnly" not in csrf

    # Cookie alone authenticates reads.
    me = client.get("/api/me")
    assert me.status_code == 200 and me.json()["username"] == "admin"

    # State-changing cookie requests require the CSRF echo header.
    no_csrf = client.post("/api/invites")
    assert no_csrf.status_code == 403
    assert _error(no_csrf)["code"] == "CSRF_FAILED"
    wrong = client.post("/api/invites", headers={"X-CSRF-Token": "nope"})
    assert wrong.status_code == 403

    csrf_value = client.cookies.get("bill_csrf")
    ok = client.post("/api/invites", headers={"X-CSRF-Token": csrf_value})
    assert ok.status_code == 200, ok.text
    inv = ok.json()
    assert len(inv["code"]) == 10
    assert abs(inv["expires_at"] - (int(time.time()) + 72 * 3600)) <= 5


def test_refresh_rotation_and_replay_revokes_session(client, seeded):
    client.post("/api/auth/login", json={"username": "admin", "password": "adminpass1"})
    old_refresh = client.cookies.get("bill_refresh")
    old_access = client.cookies.get("bill_access")
    csrf = client.cookies.get("bill_csrf")
    assert old_refresh and old_access and csrf

    r = client.post("/api/auth/refresh", headers={"X-CSRF-Token": csrf})
    assert r.status_code == 200 and r.json() == {"ok": True}
    new_refresh = client.cookies.get("bill_refresh")
    new_access = client.cookies.get("bill_access")
    assert new_refresh != old_refresh and new_access != old_access
    assert client.get("/api/me").status_code == 200

    # Replaying the rotated refresh cookie (with the current CSRF token) is rejected.
    client.cookies.set("bill_refresh", old_refresh, path="/api/auth")
    replay = client.post("/api/auth/refresh", headers={"X-CSRF-Token": client.cookies.get("bill_csrf")})
    assert replay.status_code == 401
    assert _error(replay)["code"] == "INVALID_REFRESH"

    # Replay of a rotated token revokes the whole session family.
    client.cookies.set("bill_access", new_access, path="/")
    assert client.get("/api/me").status_code == 401


def test_native_login_tokens_rotation_and_logout(client, seeded):
    tokens = login(client, "admin", "adminpass1")
    assert tokens["access_token"].startswith("at_")
    assert tokens["refresh_token"].startswith("rt_")
    assert tokens["expires_in"] == 900
    h = {"Authorization": f"Bearer {tokens['access_token']}"}
    assert client.get("/api/me", headers=h).json()["username"] == "admin"

    # Native refresh takes the token in the body and needs no CSRF/cookie.
    r = client.post("/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]}, headers=NATIVE)
    assert r.status_code == 200, r.text
    t2 = r.json()
    assert t2["access_token"] != tokens["access_token"]
    assert t2["refresh_token"] != tokens["refresh_token"]
    h2 = {"Authorization": f"Bearer {t2['access_token']}"}
    assert client.get("/api/me", headers=h2).status_code == 200

    # Replaying the consumed refresh token kills the session, including new tokens.
    replay = client.post("/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]}, headers=NATIVE)
    assert replay.status_code == 401
    assert client.get("/api/me", headers=h2).status_code == 401

    # A fresh login can be logged out with its bearer token.
    t3 = login(client, "admin", "adminpass1")
    h3 = {"Authorization": f"Bearer {t3['access_token']}"}
    out = client.post("/api/auth/logout", json={"refresh_token": t3["refresh_token"]}, headers=h3)
    assert out.status_code == 200
    assert client.get("/api/me", headers=h3).status_code == 401


def test_bad_credentials_and_login_rate_limit(client, seeded):
    r = client.post("/api/auth/login", json={"username": "admin", "password": "wrong-password"})
    assert r.status_code == 401
    assert _error(r)["code"] == "INVALID_CREDENTIALS"
    unknown = client.post("/api/auth/login", json={"username": "nobody", "password": "whatever1"})
    assert unknown.status_code == 401
    assert _error(unknown)["code"] == "INVALID_CREDENTIALS"
    missing = client.post("/api/auth/login", json={"username": "admin"})
    assert missing.status_code == 400

    for _ in range(9):
        client.post("/api/auth/login", json={"username": "admin", "password": "wrong-password"})
    limited = client.post("/api/auth/login", json={"username": "admin", "password": "adminpass1"})
    assert limited.status_code == 429
    err = _error(limited)
    assert err["code"] == "RATE_LIMITED"
    assert int(limited.headers["retry-after"]) >= 1
    # A different username from the same IP is still allowed.
    assert client.post("/api/auth/login", json={"username": "bob", "password": "bobpass12"}, headers=NATIVE).status_code == 200


def test_unauthenticated_requests_get_401_envelope(client, seeded):
    for method, path in [
        ("get", "/api/me"),
        ("get", "/api/group/members"),
        ("get", "/api/invites"),
        ("post", "/api/invites"),
        ("get", "/api/sync/head"),
        ("get", "/api/sync/pull?since=0"),
        ("post", "/api/sync/push"),
        ("get", "/api/sync/checksum"),
        ("post", "/api/ai/analyze"),
        ("post", "/api/ocr"),
    ]:
        r = getattr(client, method)(path)
        assert r.status_code == 401, (path, r.status_code, r.text)
        assert _error(r)["code"] == "UNAUTHENTICATED"
    # Unknown routes and the disabled public registration return the envelope too.
    assert client.post("/api/auth/register", json={}).status_code in (404, 405)
    assert _error(client.get("/api/nope"))["code"] == "NOT_FOUND"


def test_invite_flow_admin_only_single_use_and_expiry(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    ah = {"Authorization": f"Bearer {admin['access_token']}"}
    bh = {"Authorization": f"Bearer {bob['access_token']}"}

    # Members cannot create or list invites.
    assert client.post("/api/invites", headers=bh).status_code == 403
    assert _error(client.post("/api/invites", headers=bh))["code"] == "FORBIDDEN"
    assert client.get("/api/invites", headers=bh).status_code == 403

    inv = client.post("/api/invites", headers=ah).json()
    code = inv["code"]

    # Weak password / bad username / bad code are rejected without consuming the invite.
    bad_pw = client.post("/api/invites/accept", json={"code": code, "username": "carol", "password": "short"}, headers=NATIVE)
    assert bad_pw.status_code == 400
    bad_name = client.post("/api/invites/accept", json={"code": code, "username": "x", "password": "carolpass1"}, headers=NATIVE)
    assert bad_name.status_code == 400
    bad_code = client.post("/api/invites/accept", json={"code": "ZZZZZZZZZZ", "username": "carol", "password": "carolpass1"}, headers=NATIVE)
    assert bad_code.status_code == 400
    assert _error(bad_code)["code"] == "INVITE_INVALID"

    # Case-insensitive code; native client gets tokens and lands in the same group.
    r = client.post("/api/invites/accept", json={"code": code.lower(), "username": "carol", "password": "carolpass1", "display_name": "小满"}, headers=NATIVE)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["user"]["group_id"] == seeded["admin"]["group_id"]
    assert data["user"]["is_admin"] == 0
    assert data["user"]["display_name"] == "小满"
    assert data["access_token"].startswith("at_")

    # The invite is single use.
    again = client.post("/api/invites/accept", json={"code": code, "username": "dave", "password": "davepass1"}, headers=NATIVE)
    assert again.status_code == 400
    assert _error(again)["code"] == "INVITE_USED"

    # Taken username does not consume a fresh invite.
    inv2 = client.post("/api/invites", headers=ah).json()["code"]
    taken = client.post("/api/invites/accept", json={"code": inv2, "username": "bob", "password": "bobpass99"}, headers=NATIVE)
    assert taken.status_code == 409
    assert _error(taken)["code"] == "USERNAME_TAKEN"

    # Expired invite is rejected.
    conn = get_conn()
    try:
        conn.execute("UPDATE invites SET expires_at = ?", (int(time.time()) - 10,))
    finally:
        conn.close()
    expired = client.post("/api/invites/accept", json={"code": inv2, "username": "dave", "password": "davepass1"}, headers=NATIVE)
    assert expired.status_code == 400
    assert _error(expired)["code"] == "INVITE_EXPIRED"

    listing = client.get("/api/invites", headers=ah).json()["invites"]
    states = [i["state"] for i in listing]
    assert "used" in states and "expired" in states

    # Web accept sets HttpOnly cookies and returns no bearer tokens.
    inv3 = client.post("/api/invites", headers=ah).json()["code"]
    web = client.post("/api/invites/accept", json={"code": inv3, "username": "erin", "password": "erinpass1"})
    assert web.status_code == 200
    assert "access_token" not in web.json()
    assert client.get("/api/me").json()["username"] == "erin"


def test_members_list_includes_auto_created_ledgers(client, seeded):
    ah = {"Authorization": f"Bearer {login(client, 'admin', 'adminpass1')['access_token']}"}
    r = client.get("/api/group/members", headers=ah)
    assert r.status_code == 200
    members = r.json()["members"]
    assert [m["username"] for m in members] == ["admin", "bob"]
    assert members[0]["is_admin"] == 1 and members[1]["is_admin"] == 0
    assert members[0]["display_name"] == "林夏" and members[1]["display_name"] == "周屿"
    for m in members:
        assert m["ledger_id"]
        assert m["ledger_name"]
    assert members[0]["ledger_name"] == "林夏"
    assert members[0]["ledger_id"] != members[1]["ledger_id"]
    assert members[0]["ledger_id"] == seeded["admin"]["ledger_id"]


def test_web_logout_clears_cookies(client, seeded):
    client.post("/api/auth/login", json={"username": "admin", "password": "adminpass1"})
    csrf = client.cookies.get("bill_csrf")
    r = client.post("/api/auth/logout", headers={"X-CSRF-Token": csrf})
    assert r.status_code == 200
    assert client.get("/api/me").status_code == 401
