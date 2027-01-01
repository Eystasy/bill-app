from __future__ import annotations

import uuid
from typing import Any

NATIVE = {"X-Client-Mode": "native"}


def login(client: Any, username: str, password: str) -> dict[str, Any]:
    r = client.post("/api/auth/login", json={"username": username, "password": password}, headers=NATIVE)
    assert r.status_code == 200, r.text
    return r.json()


def auth(tokens: dict[str, Any]) -> dict[str, str]:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def push(client: Any, tokens: dict[str, Any], ops: list[dict[str, Any]], batch_id: str | None = None):
    body: dict[str, Any] = {"ops": ops}
    if batch_id:
        body["batch_id"] = batch_id
    return client.post("/api/sync/push", json=body, headers=auth(tokens))


def push_one(client: Any, tokens: dict[str, Any], op: dict[str, Any]) -> dict[str, Any]:
    r = push(client, tokens, [op])
    assert r.status_code == 200, r.text
    return r.json()["results"][0]


def make_txn_op(
    ledger_id: str,
    category_id: str,
    *,
    amount: int = 1200,
    day: str = "2026-12-01",
    kind: str = "expense",
    split: dict[str, int] | None = None,
    note: str = "",
    record_id: str | None = None,
    base_rev: int = 0,
    op_id: str | None = None,
    occurred_at: int | None = None,
    source: str = "manual",
    deleted: int = 0,
) -> dict[str, Any]:
    return {
        "op_id": op_id or str(uuid.uuid4()),
        "table": "txns",
        "action": "upsert",
        "base_rev": base_rev,
        "data": {
            "id": record_id or str(uuid.uuid4()),
            "ledger_id": ledger_id,
            "kind": kind,
            "amount_cents": amount,
            "category_id": category_id,
            "note": note,
            "occurred_at": occurred_at if occurred_at is not None else 1796083200000,
            "day": day,
            "source": source,
            "split": split,
            "deleted": deleted,
        },
    }


def make_category_op(
    name: str,
    *,
    kind: str = "expense",
    icon: str = "other",
    sort: int = 900,
    record_id: str | None = None,
    base_rev: int = 0,
    op_id: str | None = None,
    archived: int = 0,
    is_split: int = 0,
    deleted: int = 0,
) -> dict[str, Any]:
    return {
        "op_id": op_id or str(uuid.uuid4()),
        "table": "categories",
        "action": "upsert",
        "base_rev": base_rev,
        "data": {
            "id": record_id or str(uuid.uuid4()),
            "kind": kind,
            "name": name,
            "icon": icon,
            "sort": sort,
            "is_split": is_split,
            "archived": archived,
            "deleted": deleted,
        },
    }


def make_ledger_op(ledger_id: str, *, name: str, avatar: str | None = None, owner_id: str, base_rev: int, op_id: str | None = None, deleted: int = 0) -> dict[str, Any]:
    return {
        "op_id": op_id or str(uuid.uuid4()),
        "table": "ledgers",
        "action": "upsert",
        "base_rev": base_rev,
        "data": {"id": ledger_id, "owner_id": owner_id, "name": name, "avatar": avatar, "deleted": deleted},
    }


def make_group_op(group_id: str, *, name: str, avatar: str | None = "🏡", base_rev: int, op_id: str | None = None) -> dict[str, Any]:
    return {
        "op_id": op_id or str(uuid.uuid4()),
        "table": "groups",
        "action": "upsert",
        "base_rev": base_rev,
        "data": {"id": group_id, "name": name, "avatar": avatar, "deleted": 0},
    }


def pull_all(client: Any, tokens: dict[str, Any], since: int = 0, limit: int = 500) -> tuple[list[dict[str, Any]], int]:
    """Pull like the client: advance cursor to `next` until caught up to `seq`."""
    records: list[dict[str, Any]] = []
    cursor = since
    for _ in range(500):
        r = client.get(f"/api/sync/pull?since={cursor}&limit={limit}", headers=auth(tokens))
        assert r.status_code == 200, r.text
        page = r.json()
        records.extend(page["records"])
        seq = int(page["seq"])
        nxt = int(page["next"])
        assert nxt >= cursor, "pull cursor must never move backwards"
        cursor = nxt
        if not page["has_more"] and cursor >= seq:
            break
        assert cursor > since, "pull made no progress"
        since = cursor
    return records, cursor


def category_by_name(records: list[dict[str, Any]], name: str, kind: str = "expense") -> dict[str, Any]:
    found = [r for r in records if r.get("table") == "categories" and r.get("name") == name and r.get("kind") == kind]
    assert found, f"category {name!r} not found"
    return found[0]


def pull_categories(client: Any, tokens: dict[str, Any]) -> list[dict[str, Any]]:
    records, _ = pull_all(client, tokens, since=0, limit=2000)
    return [r for r in records if r["table"] == "categories"]
