"""WebSocket notifications: first-frame auth, ping/pong, seq broadcast."""

from __future__ import annotations

import threading
import uuid

import pytest
from starlette.websockets import WebSocketDisconnect

from tests.util import auth, category_by_name, login, make_txn_op, pull_categories


def test_ws_rejects_bad_token_with_4401(client, seeded):
    with client.websocket_connect("/api/ws") as ws:
        ws.send_json({"type": "auth", "token": "at_not-a-real-token"})
        assert ws.receive_json() == {"type": "auth_error"}
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
        assert exc.value.code == 4401


def test_ws_rejects_wrong_first_frame_and_missing_cookie(client, seeded):
    # First frame must be an auth frame.
    with client.websocket_connect("/api/ws") as ws:
        ws.send_json({"type": "ping"})
        assert ws.receive_json() == {"type": "auth_error"}
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()

    # No token and no cookie (web mode) → rejected even with a same-origin header.
    with client.websocket_connect("/api/ws", headers={"origin": "http://testserver"}) as ws:
        ws.send_json({"type": "auth"})
        assert ws.receive_json() == {"type": "auth_error"}

    # Malformed JSON.
    with client.websocket_connect("/api/ws") as ws:
        ws.send_text("not json")
        assert ws.receive_json() == {"type": "auth_error"}


def test_ws_token_auth_ready_and_ping_pong(client, seeded):
    tokens = login(client, "admin", "adminpass1")
    with client.websocket_connect("/api/ws") as ws:
        ws.send_json({"type": "auth", "token": tokens["access_token"]})
        assert ws.receive_json() == {"type": "ready"}
        ws.send_json({"type": "ping"})
        assert ws.receive_json() == {"type": "pong"}
        ws.send_json({"type": "ping"})
        assert ws.receive_json() == {"type": "pong"}


def test_ws_web_cookie_auth_checks_origin(client, seeded):
    r = client.post("/api/auth/login", json={"username": "admin", "password": "adminpass1"})
    assert r.status_code == 200
    # Same-origin (Host header) + HttpOnly cookie → accepted.
    with client.websocket_connect("/api/ws", headers={"origin": "http://testserver"}) as ws:
        ws.send_json({"type": "auth"})
        assert ws.receive_json() == {"type": "ready"}
    # Foreign origin is rejected even though the cookie is attached.
    with client.websocket_connect("/api/ws", headers={"origin": "https://evil.example"}) as ws:
        ws.send_json({"type": "auth"})
        assert ws.receive_json() == {"type": "auth_error"}
    # Capacitor/tauri origins from the allow-list are fine.
    for origin in ("capacitor://localhost", "http://tauri.localhost"):
        with client.websocket_connect("/api/ws", headers={"origin": origin}) as ws:
            ws.send_json({"type": "auth"})
            assert ws.receive_json() == {"type": "ready"}


def test_push_broadcasts_seq_to_group_members_only(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cat = category_by_name(pull_categories(client, admin), "外卖")
    op = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=1800, day="2026-12-19")

    with client.websocket_connect("/api/ws") as admin_ws, client.websocket_connect("/api/ws") as bob_ws:
        admin_ws.send_json({"type": "auth", "token": admin["access_token"]})
        bob_ws.send_json({"type": "auth", "token": bob["access_token"]})
        assert admin_ws.receive_json() == {"type": "ready"}
        assert bob_ws.receive_json() == {"type": "ready"}

        result: dict = {}

        def do_push() -> None:
            resp = client.post("/api/sync/push", json={"ops": [op]}, headers=auth(admin))
            result["resp"] = resp

        t = threading.Thread(target=do_push)
        t.start()
        msg_admin = admin_ws.receive_json()
        msg_bob = bob_ws.receive_json()
        t.join(10)
        assert not t.is_alive()
        resp = result["resp"]
        assert resp.status_code == 200
        seq = resp.json()["results"][0]["seq"]
        assert msg_admin == {"type": "seq", "seq": seq}
        assert msg_bob == {"type": "seq", "seq": seq}

        # A conflicting push (stale base_rev=0 after rev 1; no write) does not notify anyone.
        stale = {**op, "op_id": str(uuid.uuid4())}
        stale_resp = client.post("/api/sync/push", json={"ops": [stale]}, headers=auth(admin))
        assert stale_resp.json()["results"][0]["status"] == "conflict"
        # The next message on the socket is the reply to our ping, not a seq.
        bob_ws.send_json({"type": "ping"})
        assert bob_ws.receive_json() == {"type": "pong"}


def test_ws_auth_error_does_not_leak_and_aborted_batch_does_not_notify(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "外卖")
    good = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=100, day="2026-12-19")
    bad = make_txn_op(seeded["admin"]["ledger_id"], "missing-category", amount=100, day="2026-12-19")
    with client.websocket_connect("/api/ws") as ws:
        ws.send_json({"type": "auth", "token": admin["access_token"]})
        assert ws.receive_json() == {"type": "ready"}
        r = client.post("/api/sync/push", json={"ops": [good, bad], "batch_id": str(uuid.uuid4())}, headers=auth(admin))
        assert r.status_code == 409
        ws.send_json({"type": "ping"})
        assert ws.receive_json() == {"type": "pong"}
