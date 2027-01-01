"""Sync engine tests (doc §6, §17)."""

from __future__ import annotations

import hashlib
import sqlite3
import uuid

import pytest

from app.db import create_user, get_conn, transaction, write_lock
from app.security import hash_password
from tests.util import (
    NATIVE,
    auth,
    category_by_name,
    login,
    make_category_op,
    make_group_op,
    make_ledger_op,
    make_txn_op,
    pull_all,
    pull_categories,
    push,
    push_one,
)


def _headers(tokens):
    return auth(tokens)


# ---------------------------------------------------------------------------
# Read-only paths: head / etag / pull / checksum
# ---------------------------------------------------------------------------


def test_head_etag_and_304(client, seeded):
    tokens = login(client, "admin", "adminpass1")
    h = _headers(tokens)
    r = client.get("/api/sync/head", headers=h)
    assert r.status_code == 200
    seq = r.json()["seq"]
    etag = r.headers["etag"]
    assert etag == f'"{seq}"'
    assert r.headers["cache-control"] == "no-store"

    again = client.get("/api/sync/head", headers={**h, "If-None-Match": etag})
    assert again.status_code == 304
    assert again.content == b""
    # Weak validators and lists are accepted too.
    assert client.get("/api/sync/head", headers={**h, "If-None-Match": f'W/{etag}, "1"'}).status_code == 304
    assert client.get("/api/sync/head", headers={**h, "If-None-Match": '"999"'}).status_code == 200


def test_read_only_browsing_never_bumps_seq_or_checksum(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    head = client.get("/api/sync/head", headers=_headers(admin)).json()["seq"]
    checksum = client.get("/api/sync/checksum", headers=_headers(admin)).json()
    assert checksum["seq"] == head
    assert checksum["count"] == 1 + 2 + 26  # group + two ledgers + default categories

    for _ in range(3):
        assert client.get("/api/sync/head", headers=_headers(admin)).json()["seq"] == head
        records, cursor = pull_all(client, bob, limit=7)
        assert cursor == head
        assert client.get("/api/sync/checksum", headers=_headers(bob)).json()["checksum"] == checksum["checksum"]
        assert client.get("/api/sync/head", headers=_headers(admin)).json()["seq"] == head


def test_fresh_client_pull_includes_group_ledgers_and_default_categories(client, seeded):
    tokens = login(client, "bob", "bobpass12")
    records, cursor = pull_all(client, tokens, limit=5)
    head = client.get("/api/sync/head", headers=_headers(tokens)).json()["seq"]
    assert cursor == head
    tables = [r["table"] for r in records]
    assert tables.count("groups") == 1
    assert tables.count("ledgers") == 2
    assert tables.count("categories") == 26

    group = next(r for r in records if r["table"] == "groups")
    assert group["id"] == seeded["admin"]["group_id"]
    assert group["name"] == "我们的小家"
    assert group["rev"] == 1 and group["deleted"] == 0 and group["seq"] >= 1

    ledgers = {r["id"]: r for r in records if r["table"] == "ledgers"}
    assert set(ledgers) == {seeded["admin"]["ledger_id"], seeded["bob"]["ledger_id"]}
    assert ledgers[seeded["admin"]["ledger_id"]]["owner_id"] == seeded["admin"]["id"]
    assert ledgers[seeded["bob"]["ledger_id"]]["owner_id"] == seeded["bob"]["id"]
    assert ledgers[seeded["bob"]["ledger_id"]]["name"] == "周屿"
    assert ledgers[seeded["bob"]["ledger_id"]]["deleted"] == 0

    cats = [r for r in records if r["table"] == "categories"]
    expense = [c for c in cats if c["kind"] == "expense"]
    income = [c for c in cats if c["kind"] == "income"]
    assert len(expense) == 19 and len(income) == 7
    assert {c["name"] for c in income} == {"工资", "奖金", "理财", "红包", "报销", "兼职", "其他"}
    assert category_by_name(records, "房贷")["icon"] == "mortgage"
    assert all(c["deleted"] == 0 and c["archived"] == 0 and c["rev"] == 1 for c in cats)
    # Every seq is unique across all syncable rows, so pagination cannot skip.
    seqs = [(r["table"], r["seq"]) for r in records]
    assert len({s for _, s in seqs}) == len(seqs)

    # Client checksum parity: sha256 of sorted `id:rev` lines.
    lines = sorted(f"{r['id']}:{r['rev']}" for r in records)
    expected = hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()
    server = client.get("/api/sync/checksum", headers=_headers(tokens)).json()
    assert server["checksum"] == expected
    assert server["count"] == len(records)


# ---------------------------------------------------------------------------
# Push: happy path, idempotency, validation
# ---------------------------------------------------------------------------


def test_push_txn_then_pull_roundtrip(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cats = pull_categories(client, admin)
    cat = category_by_name(cats, "买菜")
    txn_id = str(uuid.uuid4())
    op = make_txn_op(
        seeded["admin"]["ledger_id"],
        cat["id"],
        amount=3580,
        day="2026-12-20",
        record_id=txn_id,
        note="周末采购",
        source="manual",
    )
    res = push_one(client, admin, op)
    assert res["status"] == "ok" and res["rev"] == 1 and res["seq"] > 0

    # Another member pulls the new row with all wire fields intact.
    records, cursor = pull_all(client, bob, since=res["seq"] - 1)
    assert cursor >= res["seq"]
    row = next(r for r in records if r["table"] == "txns" and r["id"] == txn_id)
    assert row["ledger_id"] == seeded["admin"]["ledger_id"]
    assert row["group_id"] == seeded["admin"]["group_id"]
    assert row["kind"] == "expense"
    assert row["amount_cents"] == 3580 and isinstance(row["amount_cents"], int)
    assert row["category_id"] == cat["id"]
    assert row["note"] == "周末采购"
    assert row["day"] == "2026-12-20" and row["source"] == "manual"
    assert row["split"] is None
    assert row["rev"] == 1 and row["seq"] == res["seq"] and row["deleted"] == 0

    # Head moved; the pushing client's next pull is empty and advances to head.
    head = client.get("/api/sync/head", headers=_headers(bob)).json()["seq"]
    assert head == res["seq"]
    empty = client.get(f"/api/sync/pull?since={head}&limit=50", headers=_headers(bob)).json()
    assert empty == {"records": [], "next": head, "has_more": False, "seq": head}


def test_op_id_push_twice_creates_one_txn(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "外卖")
    op_id = str(uuid.uuid4())
    txn_id = str(uuid.uuid4())
    op = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=2350, day="2026-12-18", record_id=txn_id, op_id=op_id)

    first = push(client, admin, [op])
    assert first.status_code == 200
    r1 = first.json()["results"][0]
    second = push(client, admin, [op])
    assert second.status_code == 200
    r2 = second.json()["results"][0]
    assert r1 == r2 == {"status": "ok", "rev": 1, "seq": r1["seq"]}
    assert "seq" not in second.json()  # nothing new was written

    records, _ = pull_all(client, admin)
    txns = [r for r in records if r["table"] == "txns"]
    assert len(txns) == 1 and txns[0]["id"] == txn_id and txns[0]["amount_cents"] == 2350

    # Reusing the same op_id with a different payload is rejected.
    changed = make_txn_op(
        seeded["admin"]["ledger_id"], cat["id"], amount=9999, day="2026-12-18", record_id=txn_id, op_id=op_id
    )
    reused = push(client, admin, [changed])
    assert reused.status_code == 200
    err = reused.json()["results"][0]
    assert err["status"] == "error" and err["code"] == "OP_ID_REUSED"
    records, _ = pull_all(client, admin)
    assert [r["amount_cents"] for r in records if r["table"] == "txns"] == [2350]

    # The same op_id from another user is a separate namespace.
    bob = login(client, "bob", "bobpass12")
    bob_cat = category_by_name(pull_categories(client, bob), "外卖")
    bob_op = make_txn_op(
        seeded["bob"]["ledger_id"], bob_cat["id"], amount=1000, day="2026-12-18", record_id=str(uuid.uuid4()), op_id=op_id
    )
    assert push_one(client, bob, bob_op)["status"] == "ok"


def test_offline_ten_txns_sync_without_duplicates(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "小吃")
    ops = [
        make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=1000 + i * 111, day=f"2026-12-{10 + i:02d}", note=f"离线{i}")
        for i in range(10)
    ]
    first = push(client, admin, ops)
    assert first.status_code == 200
    results = first.json()["results"]
    assert all(r["status"] == "ok" for r in results)
    assert len({r["seq"] for r in results}) == 10

    # Network dropped the response: the client retries the very same batch.
    retry = push(client, admin, ops)
    assert retry.status_code == 200
    assert retry.json()["results"] == results
    assert "seq" not in retry.json()

    records, _ = pull_all(client, login(client, "bob", "bobpass12"))
    txns = [r for r in records if r["table"] == "txns"]
    assert len(txns) == 10
    assert sorted(t["amount_cents"] for t in txns) == sorted(1000 + i * 111 for i in range(10))
    assert len({t["id"] for t in txns}) == 10


def test_ten_offline_txns_pushed_one_by_one_out_of_order(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "零食")
    ops = [make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=500 + i, day="2026-12-12") for i in range(10)]
    for op in reversed(ops):
        assert push_one(client, admin, op)["status"] == "ok"
    records, _ = pull_all(client, login(client, "bob", "bobpass12"))
    assert len([r for r in records if r["table"] == "txns"]) == 10


def test_txn_field_validation(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cats = pull_categories(client, admin)
    expense = category_by_name(cats, "打车")
    income = category_by_name(cats, "工资", kind="income")
    ledger = seeded["admin"]["ledger_id"]

    def attempt(**kw):
        op = make_txn_op(ledger, kw.pop("category_id", expense["id"]), **kw)
        return push_one(client, admin, op)

    cases = [
        attempt(amount=0),
        attempt(amount=-100),
        attempt(amount=12.5),
        attempt(amount=True),
        attempt(amount=100_000_000_001),
        attempt(category_id=income["id"]),  # kind mismatch: expense vs income category
        attempt(category_id=str(uuid.uuid4())),
        attempt(day="2026-02-30"),
        attempt(day="2026-12-1"),
        attempt(occurred_at=-1),
        attempt(note="长" * 501),
    ]
    for res in cases:
        assert res["status"] == "error", res
        assert res["code"] == "VALIDATION_ERROR"

    bad_kind = make_txn_op(ledger, expense["id"])
    bad_kind["data"]["kind"] = "transfer"
    assert push_one(client, admin, bad_kind)["code"] == "VALIDATION_ERROR"

    bad_source = make_txn_op(ledger, expense["id"], amount=800, source="hacked")
    ok = push_one(client, admin, bad_source)
    assert ok["status"] == "ok"
    row = next(r for r in pull_all(client, admin)[0] if r.get("id") == bad_source["data"]["id"])
    assert row["source"] == "manual"  # unknown source falls back, never stored raw

    # Zero-amount and float records never reached the database.
    records, _ = pull_all(client, admin)
    assert [r["amount_cents"] for r in records if r["table"] == "txns"] == [800]


def test_income_txn_accepts_income_category_and_matches_total(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cats = pull_categories(client, admin)
    salary = category_by_name(cats, "工资", kind="income")
    bonus = category_by_name(cats, "奖金", kind="income")
    op = make_txn_op(seeded["admin"]["ledger_id"], salary["id"], kind="income", amount=1_200_000, day="2026-12-10")
    assert push_one(client, admin, op)["status"] == "ok"
    wrong = make_txn_op(seeded["admin"]["ledger_id"], bonus["id"], kind="expense", amount=100, day="2026-12-10")
    assert push_one(client, admin, wrong)["code"] == "VALIDATION_ERROR"


def test_push_payload_shape_errors(client, seeded):
    admin = login(client, "admin", "adminpass1")
    h = _headers(admin)
    assert client.post("/api/sync/push", json={"ops": []}, headers=h).status_code == 400
    assert client.post("/api/sync/push", json={"ops": "nope"}, headers=h).status_code == 400
    assert client.post("/api/sync/push", json=[], headers=h).status_code == 400
    too_many = [{"op_id": str(i), "table": "txns", "action": "upsert", "base_rev": 0, "data": {"id": "x"}} for i in range(201)]
    assert client.post("/api/sync/push", json={"ops": too_many}, headers=h).status_code == 400

    bad_table = {"op_id": str(uuid.uuid4()), "table": "users", "action": "upsert", "base_rev": 0, "data": {"id": "x"}}
    r = push_one(client, admin, bad_table)
    assert r["status"] == "error" and r["code"] == "BAD_TABLE"
    bad_action = make_txn_op(seeded["admin"]["ledger_id"], "c", amount=100)
    bad_action["action"] = "delete"
    assert push_one(client, admin, bad_action)["code"] == "BAD_ACTION"
    no_id = {"op_id": str(uuid.uuid4()), "table": "txns", "action": "upsert", "base_rev": 0, "data": {}}
    assert push_one(client, admin, no_id)["code"] == "VALIDATION_ERROR"
    negative_base = make_txn_op(seeded["admin"]["ledger_id"], "c", amount=100, base_rev=-1)
    assert push_one(client, admin, negative_base)["code"] == "VALIDATION_ERROR"


def test_whitelist_ignores_client_supplied_group_rev_seq(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "日用")
    op = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=1500, day="2026-12-05")
    op["data"].update({"group_id": "attacker-group", "rev": 99, "seq": 424242, "id": op["data"]["id"], "ledger_id": seeded["admin"]["ledger_id"]})
    res = push_one(client, admin, op)
    assert res["status"] == "ok" and res["rev"] == 1
    row = next(r for r in pull_all(client, admin)[0] if r.get("id") == op["data"]["id"])
    assert row["group_id"] == seeded["admin"]["group_id"]
    assert row["rev"] == 1 and row["seq"] == res["seq"]


# ---------------------------------------------------------------------------
# Permissions (red lines)
# ---------------------------------------------------------------------------


def test_member_cannot_edit_or_create_txn_in_other_ledger(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cats = pull_categories(client, bob)
    cat = category_by_name(cats, "买菜")
    admin_ledger = seeded["admin"]["ledger_id"]
    bob_ledger = seeded["bob"]["ledger_id"]

    created = make_txn_op(admin_ledger, cat["id"], amount=4200, day="2026-12-08", record_id=str(uuid.uuid4()))
    ok = push_one(client, admin, created)
    assert ok["status"] == "ok"

    # 1) bob modifies admin's txn (keeping it in admin's ledger) → 403.
    tamper = make_txn_op(admin_ledger, cat["id"], amount=1, day="2026-12-08", record_id=created["data"]["id"], base_rev=1, note="改成1分")
    r = push_one(client, bob, tamper)
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"

    # 2) bob creates a brand-new txn inside admin's ledger → 403.
    fake = make_txn_op(admin_ledger, cat["id"], amount=500, day="2026-12-08")
    r = push_one(client, bob, fake)
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"

    # 3) bob tries to "move" admin's txn into his own ledger → 403 (old ledger is not his).
    steal = make_txn_op(bob_ledger, cat["id"], amount=4200, day="2026-12-08", record_id=created["data"]["id"], base_rev=1)
    r = push_one(client, bob, steal)
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"

    # 4) admin's record is untouched; bob's ledger stays empty.
    records, _ = pull_all(client, admin)
    txns = [t for t in records if t["table"] == "txns"]
    assert len(txns) == 1
    assert txns[0]["id"] == created["data"]["id"]
    assert txns[0]["amount_cents"] == 4200 and txns[0]["rev"] == 1
    assert txns[0]["ledger_id"] == admin_ledger

    # 5) bob CAN write in his own ledger.
    own = make_txn_op(bob_ledger, cat["id"], amount=700, day="2026-12-09")
    assert push_one(client, bob, own)["status"] == "ok"


def test_cannot_move_own_txn_into_someone_elses_ledger(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cat = category_by_name(pull_categories(client, admin), "娱乐")
    created = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=8800, day="2026-12-06")
    assert push_one(client, admin, created)["status"] == "ok"

    moved = make_txn_op(
        seeded["bob"]["ledger_id"], cat["id"], amount=8800, day="2026-12-06", record_id=created["data"]["id"], base_rev=1
    )
    r = push_one(client, admin, moved)
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"

    # Even with a stale base_rev the ownership check runs first (no leak of bob's ledger).
    moved_stale = make_txn_op(
        seeded["bob"]["ledger_id"], cat["id"], amount=8800, day="2026-12-06", record_id=created["data"]["id"], base_rev=0
    )
    r2 = push_one(client, admin, moved_stale)
    assert r2["status"] == "error" and r2["code"] == "FORBIDDEN"

    # Editing the same txn but keeping it in my own ledger works.
    edited = make_txn_op(
        seeded["admin"]["ledger_id"], cat["id"], amount=9000, day="2026-12-06", record_id=created["data"]["id"], base_rev=1
    )
    ok = push_one(client, admin, edited)
    assert ok["status"] == "ok" and ok["rev"] == 2
    row = next(r for r in pull_all(client, admin)[0] if r.get("id") == created["data"]["id"])
    assert row["ledger_id"] == seeded["admin"]["ledger_id"] and row["amount_cents"] == 9000 and row["rev"] == 2


def test_cross_group_access_is_denied_everywhere(client, seeded):
    """A user from another group can never touch this group's rows."""
    with write_lock:
        conn = get_conn()
        try:
            with transaction(conn):
                other = create_user(conn, "zoe", hash_password("zoepass12"), display_name="Zoe", is_admin=1, group_name="另一家")
        finally:
            conn.close()
    zoe = login(client, "zoe", "zoepass12")
    admin = login(client, "admin", "adminpass1")
    admin_cat = category_by_name(pull_categories(client, admin), "买菜")
    created = make_txn_op(seeded["admin"]["ledger_id"], admin_cat["id"], amount=1200, day="2026-12-04")
    assert push_one(client, admin, created)["status"] == "ok"
    zoe_cat = category_by_name(pull_categories(client, zoe), "买菜")
    zoe_ledger = other["ledger_id"]

    # zoe cannot modify the other group's txn by id …
    r = push_one(client, zoe, make_txn_op(zoe_ledger, zoe_cat["id"], amount=1, day="2026-12-04", record_id=created["data"]["id"], base_rev=1))
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"
    # … nor reference the other group's ledger or category …
    r = push_one(client, zoe, make_txn_op(seeded["admin"]["ledger_id"], zoe_cat["id"], amount=100, day="2026-12-04"))
    assert r["status"] == "error" and r["code"] in ("FORBIDDEN", "VALIDATION_ERROR")
    r = push_one(client, zoe, make_txn_op(zoe_ledger, admin_cat["id"], amount=100, day="2026-12-04"))
    assert r["status"] == "error" and r["code"] == "VALIDATION_ERROR"
    r = push_one(client, zoe, make_txn_op(zoe_ledger, zoe_cat["id"], amount=100, day="2026-12-04"))
    assert r["status"] == "ok"
    # … nor rename the other group's ledger / group / category.
    r = push_one(client, zoe, make_ledger_op(seeded["admin"]["ledger_id"], name="黑", owner_id=seeded["admin"]["id"], base_rev=1))
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"
    r = push_one(client, zoe, make_group_op(seeded["admin"]["group_id"], name="黑", base_rev=1))
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"
    r = push_one(client, zoe, make_category_op("改名", record_id=admin_cat["id"], base_rev=1))
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"

    # Pulls only contain zoe's group.
    records, _ = pull_all(client, zoe)
    assert all(r.get("group_id", other["group_id"]) == other["group_id"] for r in records)
    assert records and any(r["table"] == "groups" and r["id"] == other["group_id"] for r in records)
    assert not any(r.get("id") == created["data"]["id"] for r in records)


def test_ledgers_cannot_be_created_or_deleted_only_own_renamed(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    admin_ledger = seeded["admin"]["ledger_id"]
    bob_ledger = seeded["bob"]["ledger_id"]

    # No user-created ledgers in v1.
    r = push_one(client, admin, make_ledger_op(str(uuid.uuid4()), name="新账本", owner_id=seeded["admin"]["id"], base_rev=0))
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"
    # Ledgers cannot be deleted.
    r = push_one(client, admin, make_ledger_op(admin_ledger, name="林夏", owner_id=seeded["admin"]["id"], base_rev=1, deleted=1))
    assert r["status"] == "error" and r["code"] == "VALIDATION_ERROR"
    # Only the owner may rename their ledger.
    r = push_one(client, bob, make_ledger_op(admin_ledger, name="被改名", owner_id=seeded["admin"]["id"], base_rev=1))
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"
    r = push_one(client, admin, make_ledger_op(admin_ledger, name="被改名", owner_id=seeded["bob"]["id"], base_rev=1))
    assert r["status"] == "error" and r["code"] == "FORBIDDEN"

    # Renaming my own ledger bumps rev + seq and propagates to everyone.
    r = push_one(client, admin, make_ledger_op(admin_ledger, name="林夏的小金库", avatar="🍀", owner_id=seeded["admin"]["id"], base_rev=1))
    assert r["status"] == "ok" and r["rev"] == 2
    records, _ = pull_all(client, bob, since=r["seq"] - 1)
    led = next(x for x in records if x["table"] == "ledgers" and x["id"] == admin_ledger)
    assert led["name"] == "林夏的小金库" and led["avatar"] == "🍀" and led["rev"] == 2 and led["deleted"] == 0
    # bob's ledger is untouched.
    members = client.get("/api/group/members", headers=_headers(bob)).json()["members"]
    names = {m["username"]: m["ledger_name"] for m in members}
    assert names == {"admin": "林夏的小金库", "bob": "周屿"}

    # Stale base_rev on a ledger → conflict, not overwrite.
    stale = push_one(client, admin, make_ledger_op(admin_ledger, name="旧版本覆盖", owner_id=seeded["admin"]["id"], base_rev=1))
    assert stale["status"] == "conflict" and stale["server"]["name"] == "林夏的小金库" and stale["server"]["rev"] == 2

    # Group profile: any member may rename the group, only their own group.
    g = push_one(client, bob, make_group_op(seeded["admin"]["group_id"], name="我们的新家", avatar="🏠", base_rev=1))
    assert g["status"] == "ok" and g["rev"] == 2
    records, _ = pull_all(client, admin, since=g["seq"] - 1)
    grp = next(x for x in records if x["table"] == "groups")
    assert grp["id"] == seeded["admin"]["group_id"] and grp["name"] == "我们的新家" and grp["seq"] == g["seq"]
    me = client.get("/api/me", headers=_headers(admin)).json()
    assert me["group_name"] == "我们的新家" and me["group_avatar"] == "🏠"
    assert push_one(client, admin, make_group_op(str(uuid.uuid4()), name="别人的家", base_rev=0))["code"] == "FORBIDDEN"

    # 上传的图片头像（data URL）远长于 512 字符，账本和总账本都应接受。
    image = "data:image/jpeg;base64," + "A" * 130_000
    r = push_one(client, admin, make_ledger_op(admin_ledger, name="带图账本", avatar=image, owner_id=seeded["admin"]["id"], base_rev=2))
    assert r["status"] == "ok"
    r = push_one(client, bob, make_group_op(seeded["admin"]["group_id"], name="带图的家", avatar=image, base_rev=2))
    assert r["status"] == "ok"
    for bad in ("data:image/jpeg;base64," + "A" * 160_000, "x" * 513):
        r = push_one(client, admin, make_ledger_op(admin_ledger, name="超限", avatar=bad, owner_id=seeded["admin"]["id"], base_rev=3))
        assert r["status"] == "error"


# ---------------------------------------------------------------------------
# Categories
# ---------------------------------------------------------------------------


def test_category_create_rename_rules_and_propagation(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cats = pull_categories(client, admin)
    daily = category_by_name(cats, "日用")

    # Any member can create a shared category.
    new_op = make_category_op("宠物", icon="other", kind="expense", sort=50)
    created = push_one(client, bob, new_op)
    assert created["status"] == "ok" and created["rev"] == 1
    records, _ = pull_all(client, admin, since=created["seq"] - 1)
    row = next(r for r in records if r["table"] == "categories")
    assert row["name"] == "宠物" and row["kind"] == "expense" and row["icon"] == "other" and row["group_id"] == seeded["admin"]["group_id"]

    # Duplicate (non-deleted) name in the same kind is rejected; other kind is fine.
    dup = make_category_op("宠物", kind="expense")
    assert push_one(client, admin, dup)["code"] == "VALIDATION_ERROR"
    assert push_one(client, admin, make_category_op("宠物", kind="income"))["status"] == "ok"
    assert push_one(client, admin, make_category_op("", kind="expense"))["code"] == "VALIDATION_ERROR"
    assert push_one(client, admin, make_category_op("名" * 25, kind="expense"))["code"] == "VALIDATION_ERROR"

    # Kind is immutable; baselines still apply.
    r = push_one(client, admin, make_category_op("日用", kind="income", record_id=daily["id"], base_rev=1))
    assert r["status"] == "error" and r["code"] == "VALIDATION_ERROR"

    # Rename propagates to every device; txns keep pointing at the same category id.
    txn_op = make_txn_op(seeded["admin"]["ledger_id"], daily["id"], amount=2500, day="2026-12-03", note="拖把")
    assert push_one(client, admin, txn_op)["status"] == "ok"
    assert daily["rev"] == 1
    rename = make_category_op("家居日用", icon="daily", sort=daily["sort"], record_id=daily["id"], base_rev=daily["rev"])
    ren = push_one(client, bob, rename)
    assert ren["status"] == "ok" and ren["rev"] == 2
    bob_records, _ = pull_all(client, bob, since=ren["seq"] - 1)
    renamed = next(r for r in bob_records if r["table"] == "categories")
    assert renamed["id"] == daily["id"] and renamed["name"] == "家居日用" and renamed["rev"] == 2
    txn_row = next(r for r in pull_all(client, admin)[0] if r["table"] == "txns")
    assert txn_row["category_id"] == daily["id"] and txn_row["note"] == "拖把"

    # Stale category rev → conflict (and no overwrite).
    stale = push_one(client, admin, make_category_op("旧名", record_id=daily["id"], base_rev=1))
    assert stale["status"] == "conflict" and stale["server"]["name"] == "家居日用" and stale["server"]["rev"] == 2
    cats_now = {c["id"]: c for c in pull_categories(client, admin)}
    assert cats_now[daily["id"]]["name"] == "家居日用" and cats_now[daily["id"]]["rev"] == 2

    # Category mutations are audited (create + rename); notes never enter the audit log.
    cat_audit = [(a["action"], a["entity"]) for a in _audit_rows() if a["entity"] == "category"]
    assert ("create", "category") in cat_audit and ("update", "category") in cat_audit


def test_archived_or_deleted_category_rules(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cats = pull_categories(client, admin)
    treat = category_by_name(cats, "零食")
    snack = category_by_name(cats, "小吃")

    # Put one existing txn on 零食 before archiving it.
    txn_op = make_txn_op(seeded["admin"]["ledger_id"], treat["id"], amount=900, day="2026-12-02")
    assert push_one(client, admin, txn_op)["status"] == "ok"

    arch = make_category_op("零食", icon="treat", sort=treat["sort"], record_id=treat["id"], base_rev=1, archived=1)
    assert push_one(client, admin, arch)["status"] == "ok"

    # New txns cannot use an archived category …
    bad = make_txn_op(seeded["admin"]["ledger_id"], treat["id"], amount=500, day="2026-12-02")
    r = push_one(client, admin, bad)
    assert r["status"] == "error" and r["code"] == "VALIDATION_ERROR"

    # … but editing an old txn that already used it is still allowed.
    edit = make_txn_op(
        seeded["admin"]["ledger_id"], treat["id"], amount=950, day="2026-12-02", record_id=txn_op["data"]["id"], base_rev=1, note="补记"
    )
    ok = push_one(client, admin, edit)
    assert ok["status"] == "ok" and ok["rev"] == 2

    # Soft-deleting a category also blocks new references (e.g. from an old device).
    delete = make_category_op("小吃", icon="snack", sort=snack["sort"], record_id=snack["id"], base_rev=1, deleted=1)
    assert push_one(client, admin, delete)["status"] == "ok"
    r = push_one(client, admin, make_txn_op(seeded["admin"]["ledger_id"], snack["id"], amount=100, day="2026-12-02"))
    assert r["status"] == "error" and r["code"] == "VALIDATION_ERROR"
    # A deleted category id cannot be edited back to life unless base_rev matches, and never changes kind.
    revive = make_category_op("小吃", icon="snack", sort=snack["sort"], record_id=snack["id"], base_rev=2, deleted=0)
    back = push_one(client, admin, revive)
    assert back["status"] == "ok" and back["rev"] == 3

    # Restoring a category name that collides with a live one is rejected.
    live = category_by_name(cats, "外卖")
    clash = make_category_op("外卖", icon="takeout", sort=live["sort"], record_id=snack["id"], base_rev=3)
    assert push_one(client, admin, clash)["code"] == "VALIDATION_ERROR"


# ---------------------------------------------------------------------------
# Splits
# ---------------------------------------------------------------------------


def test_split_validation_and_persistence(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cat = category_by_name(pull_categories(client, admin), "大餐")
    ledger = seeded["admin"]["ledger_id"]
    a, b = seeded["admin"]["id"], seeded["bob"]["id"]

    # 100 元 3 人: remainder cents 3334 + 3333 + 3333 = 10000. Carol joins first.
    inv = client.post("/api/invites", headers=_headers(admin)).json()["code"]
    carol = client.post("/api/invites/accept", json={"code": inv, "username": "carol", "password": "carolpass1"}, headers=NATIVE).json()
    c = carol["user"]["id"]
    spread = {a: 3334, b: 3333, c: 3333}
    op = make_txn_op(ledger, cat["id"], amount=10000, day="2026-12-11", note="火锅", split=spread)
    res = push_one(client, admin, op)
    assert res["status"] == "ok"
    row = next(r for r in pull_all(client, bob)[0] if r["table"] == "txns")
    assert row["split"] == {a: 3334, b: 3333, c: 3333}
    assert sum(row["split"].values()) == row["amount_cents"] == 10000

    # A new member joining later never rewrites historical shares.
    inv2 = client.post("/api/invites", headers=_headers(admin)).json()["code"]
    client.post("/api/invites/accept", json={"code": inv2, "username": "dave", "password": "davepass1"}, headers=NATIVE)
    row_again = next(r for r in pull_all(client, admin)[0] if r["table"] == "txns")
    assert row_again["split"] == {a: 3334, b: 3333, c: 3333} and row_again["rev"] == 1

    bad_cases = [
        {a: 5000, b: 4000},  # sum mismatch
        {a: 10001},  # too much
        {a: 10000, "stranger": 0},  # not a group member
        {a: 12000, b: -2000},  # negative share
        {a: 9999.5, b: 0.5},  # non-integer share
    ]
    for split in bad_cases:
        r = push_one(client, admin, make_txn_op(ledger, cat["id"], amount=10000, day="2026-12-11", split=split))
        assert r["status"] == "error" and r["code"] == "VALIDATION_ERROR", (split, r)

    # Income cannot be split.
    salary = category_by_name(pull_categories(client, admin), "工资", kind="income")
    r = push_one(client, admin, make_txn_op(ledger, salary["id"], kind="income", amount=5000, day="2026-12-11", split={a: 5000}))
    assert r["status"] == "error" and r["code"] == "VALIDATION_ERROR"

    # Un-splitting (split null) is allowed and preserves history for the edit.
    unsplit = make_txn_op(ledger, cat["id"], amount=10000, day="2026-12-11", note="火锅", split=None, record_id=op["data"]["id"], base_rev=1)
    r = push_one(client, admin, unsplit)
    assert r["status"] == "ok" and r["rev"] == 2
    row2 = next(r for r in pull_all(client, bob)[0] if r["table"] == "txns")
    assert row2["split"] is None


# ---------------------------------------------------------------------------
# Conflicts, batches, deletes, pagination, checksum
# ---------------------------------------------------------------------------


def test_revision_conflict_returns_server_row(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "停车费")
    created = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=1000, day="2026-12-07", note="A")
    ok = push_one(client, admin, created)
    txn_id = created["data"]["id"]

    # Device 1 edits note.
    d1 = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=1000, day="2026-12-07", note="B", record_id=txn_id, base_rev=1)
    r1 = push_one(client, admin, d1)
    assert r1["status"] == "ok" and r1["rev"] == 2

    # Device 2 (stale rev) edits amount → conflict carrying the full server record.
    d2 = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=2000, day="2026-12-07", note="C", record_id=txn_id, base_rev=1)
    r2 = push_one(client, admin, d2)
    assert r2["status"] == "conflict"
    server = r2["server"]
    assert server["id"] == txn_id and server["rev"] == 2 and server["note"] == "B" and server["amount_cents"] == 1000
    assert server["split"] is None and server["deleted"] == 0

    # Re-sending the same conflicting op is idempotent (same cached result).
    assert push_one(client, admin, d2) == r2

    # Resolving with base_rev=2 succeeds → rev 3.
    d3 = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=2000, day="2026-12-07", note="C", record_id=txn_id, base_rev=2)
    r3 = push_one(client, admin, d3)
    assert r3["status"] == "ok" and r3["rev"] == 3
    row = next(r for r in pull_all(client, admin)[0] if r.get("id") == txn_id)
    assert row["amount_cents"] == 2000 and row["note"] == "C" and row["rev"] == 3


def test_non_batch_push_isolates_failures(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "话费")
    good1 = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=5000, day="2026-12-01")
    bad = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=0, day="2026-12-01")
    good2 = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=6000, day="2026-12-02")
    r = push(client, admin, [good1, bad, good2])
    assert r.status_code == 200
    results = r.json()["results"]
    assert [x["status"] for x in results] == ["ok", "error", "ok"]
    assert results[1]["code"] == "VALIDATION_ERROR"
    assert r.json()["seq"] == results[2]["seq"]
    txns = [t for t in pull_all(client, admin)[0] if t["table"] == "txns"]
    assert sorted(t["amount_cents"] for t in txns) == [5000, 6000]


def test_batch_push_is_atomic_and_returns_per_op_results(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cat = category_by_name(pull_categories(client, admin), "服饰")
    ledger = seeded["admin"]["ledger_id"]
    seq_before = client.get("/api/sync/head", headers=_headers(admin)).json()["seq"]
    checksum_before = client.get("/api/sync/checksum", headers=_headers(admin)).json()["checksum"]

    good = [make_txn_op(ledger, cat["id"], amount=1000 + i, day="2026-12-01") for i in range(3)]
    bad = make_txn_op(ledger, str(uuid.uuid4()), amount=1000, day="2026-12-01")  # unknown category
    batch_id = str(uuid.uuid4())
    r = push(client, admin, good + [bad], batch_id=batch_id)
    assert r.status_code == 409
    body = r.json()
    assert body["error"]["code"] == "IMPORT_INVALID"
    results = body["error"]["details"]["results"]
    assert len(results) == 4
    assert all(x["status"] == "error" for x in results)
    assert [x["code"] for x in results[:3]] == ["BATCH_ABORTED"] * 3
    assert results[3]["code"] == "VALIDATION_ERROR"

    # Nothing was written: seq, checksum, txns and applied_ops all untouched.
    assert client.get("/api/sync/head", headers=_headers(admin)).json()["seq"] == seq_before
    assert client.get("/api/sync/checksum", headers=_headers(admin)).json()["checksum"] == checksum_before
    assert not [t for t in pull_all(client, bob)[0] if t["table"] == "txns"]
    conn = get_conn()
    try:
        assert conn.execute("SELECT COUNT(*) FROM applied_ops").fetchone()[0] == 0
    finally:
        conn.close()

    # A batch with a stale revision aborts as REVISION_CONFLICT.
    created = make_txn_op(ledger, cat["id"], amount=3300, day="2026-12-03")
    first = push_one(client, admin, created)
    assert first["status"] == "ok"
    stale = make_txn_op(ledger, cat["id"], amount=3400, day="2026-12-03", record_id=created["data"]["id"], base_rev=0)
    fresh = make_txn_op(ledger, cat["id"], amount=4400, day="2026-12-04")
    r = push(client, admin, [fresh, stale], batch_id=str(uuid.uuid4()))
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "REVISION_CONFLICT"
    codes = [x["code"] for x in r.json()["error"]["details"]["results"]]
    assert codes == ["BATCH_ABORTED", "REVISION_CONFLICT"]
    assert len([t for t in pull_all(client, admin)[0] if t["table"] == "txns"]) == 1

    # A failed retry with the same batch_id can be fixed and submitted again.
    retry = push(client, admin, [fresh], batch_id=batch_id)
    assert retry.status_code == 200
    assert retry.json()["results"][0]["status"] == "ok"
    assert len([t for t in pull_all(client, bob)[0] if t["table"] == "txns"]) == 2

    # Valid multi-op batch applies everything.
    more = [make_txn_op(ledger, cat["id"], amount=500 + i, day="2026-12-05") for i in range(5)]
    ok = push(client, admin, more, batch_id=str(uuid.uuid4()))
    assert ok.status_code == 200
    assert all(x["status"] == "ok" for x in ok.json()["results"])
    assert len([t for t in pull_all(client, bob)[0] if t["table"] == "txns"]) == 7


def test_soft_delete_restore_and_audit_log(client, seeded):
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cat = category_by_name(pull_categories(client, admin), "汽车")
    created = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=20000, day="2026-12-09", note="保养")
    ok = push_one(client, admin, created)
    txn_id = created["data"]["id"]

    # Delete = upsert with deleted=1 carrying the record.
    delete = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=20000, day="2026-12-09", note="保养", record_id=txn_id, base_rev=1, deleted=1)
    d = push_one(client, admin, delete)
    assert d["status"] == "ok" and d["rev"] == 2
    records, _ = pull_all(client, bob, since=d["seq"] - 1)
    row = next(r for r in records if r["table"] == "txns")
    assert row["deleted"] == 1 and row["rev"] == 2 and row["id"] == txn_id

    # Deleted rows still count towards the checksum.
    bob_records, _ = pull_all(client, bob)
    lines = sorted(f"{r['id']}:{r['rev']}" for r in bob_records)
    expected = hashlib.sha256("\n".join(lines).encode()).hexdigest()
    assert client.get("/api/sync/checksum", headers=_headers(bob)).json()["checksum"] == expected

    # Restore from the recycle bin.
    restore = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=20000, day="2026-12-09", note="保养", record_id=txn_id, base_rev=2, deleted=0)
    rr = push_one(client, admin, restore)
    assert rr["status"] == "ok" and rr["rev"] == 3
    row = next(r for r in pull_all(client, bob)[0] if r.get("id") == txn_id)
    assert row["deleted"] == 0 and row["rev"] == 3

    # A deleted row can still be edited (e.g. note changed while in trash) but not counted as restored.
    audit = _audit_rows()
    txn_actions = [(a["action"], a["entity"]) for a in audit if a["entity"] == "txn"]
    assert txn_actions == [("delete", "txn"), ("restore", "txn")]
    first = next(a for a in audit if a["entity"] == "txn" and a["action"] == "delete")
    import json as _json

    before, after = _json.loads(first["before_json"]), _json.loads(first["after_json"])
    assert before["deleted"] == 0 and after["deleted"] == 1
    assert "note" not in after  # notes are not copied into audit logs
    assert after["note_len"] == len("保养")


def _audit_rows() -> list[dict]:
    conn = get_conn()
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM audit_logs ORDER BY id ASC")]
    finally:
        conn.close()


def test_pull_pagination_and_group_profile_seq(client, seeded):
    admin = login(client, "admin", "adminpass1")
    cat = category_by_name(pull_categories(client, admin), "人情")
    ops = [make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=100 + i, day="2026-12-15") for i in range(12)]
    pushed = push(client, admin, ops)
    results = pushed.json()["results"]
    start_seq = results[0]["seq"]
    end_seq = results[-1]["seq"]
    assert end_seq - start_seq == 11

    # Full paginated pull: every record once, in seq order, cursor lands on head.
    seen: list[tuple[int, str]] = []
    cursor = start_seq - 1
    pages = 0
    while True:
        page = client.get(f"/api/sync/pull?since={cursor}&limit=5", headers=_headers(admin)).json()
        pages += 1
        assert page["records"], "a page with has_more must not be empty"
        for rec in page["records"]:
            assert rec["seq"] > cursor
            seen.append((rec["seq"], rec["id"]))
        cursor = page["next"]
        if not page["has_more"]:
            break
        assert pages < 20
    assert pages == 3  # 12 records / 5 per page
    assert [s for s, _ in seen] == sorted(s for s, _ in seen)
    assert {i for _, i in seen} == {op["data"]["id"] for op in ops}
    assert cursor == end_seq

    # The group profile has its own seq: a group rename only re-emits the group row.
    grp = push_one(client, admin, make_group_op(seeded["admin"]["group_id"], name="拾光小屋", base_rev=1))
    assert grp["status"] == "ok" and grp["seq"] == end_seq + 1
    page = client.get(f"/api/sync/pull?since={end_seq}&limit=50", headers=_headers(admin)).json()
    assert len(page["records"]) == 1
    assert page["records"][0]["table"] == "groups"
    assert page["records"][0]["seq"] == grp["seq"] and page["records"][0]["name"] == "拾光小屋"
    assert page["next"] == grp["seq"] and page["has_more"] is False

    # Increasing limit above the remaining rows also reports has_more correctly.
    page = client.get(f"/api/sync/pull?since={start_seq - 1}&limit=12", headers=_headers(admin)).json()
    assert len(page["records"]) == 12 and page["has_more"] is True and page["next"] == end_seq
    page = client.get(f"/api/sync/pull?since={start_seq - 1}&limit=13", headers=_headers(admin)).json()
    assert len(page["records"]) == 13 and page["has_more"] is False and page["next"] == grp["seq"]
    assert page["records"][-1]["table"] == "groups"


def test_pull_limit_is_clamped_and_validated(client, seeded):
    admin = login(client, "admin", "adminpass1")
    h = _headers(admin)
    assert client.get("/api/sync/pull?since=0&limit=0", headers=h).json()["records"]
    assert client.get("/api/sync/pull?since=0&limit=999999", headers=h).status_code == 200
    bad = client.get("/api/sync/pull?since=-1", headers=h)
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "VALIDATION_ERROR"
    bad2 = client.get("/api/sync/pull?since=abc", headers=h)
    assert bad2.status_code == 422


def test_delete_then_rename_category_then_other_device_consistent(client, seeded):
    """Two 'devices' (admin & bob tokens) observe deletion and category rename in order."""
    admin = login(client, "admin", "adminpass1")
    bob = login(client, "bob", "bobpass12")
    cats = pull_categories(client, admin)
    cat = category_by_name(cats, "医疗")
    cursor_bob = client.get("/api/sync/head", headers=_headers(bob)).json()["seq"]

    txn = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=6800, day="2026-12-13", note="感冒药")
    t1 = push_one(client, admin, txn)
    rename = make_category_op("看病买药", icon="medical", sort=cat["sort"], record_id=cat["id"], base_rev=1)
    t2 = push_one(client, bob, rename)
    delete = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=6800, day="2026-12-13", note="感冒药", record_id=txn["data"]["id"], base_rev=1, deleted=1)
    t3 = push_one(client, admin, delete)
    assert t1["status"] == t2["status"] == t3["status"] == "ok"

    # `seq` is the position of the row's *current* state: the txn was created at
    # seq S+1 and deleted at S+3, so a lagging device pulls its latest state once
    # (deleted, rev 2) instead of replaying intermediate versions.
    page = client.get(f"/api/sync/pull?since={cursor_bob}&limit=100", headers=_headers(admin)).json()
    kinds = [(r["table"], r.get("deleted"), r.get("name")) for r in page["records"]]
    assert kinds == [("categories", 0, "看病买药"), ("txns", 1, None)]
    renamed, deleted = page["records"]
    assert renamed["id"] == cat["id"] and renamed["rev"] == 2
    assert deleted["id"] == txn["data"]["id"] and deleted["rev"] == 2 and deleted["category_id"] == cat["id"]
    assert deleted["note"] == "感冒药" and deleted["amount_cents"] == 6800
    assert page["next"] == t3["seq"] and page["has_more"] is False

    # Bob's device (the other one) sees the very same result.
    page_b = client.get(f"/api/sync/pull?since={cursor_bob}&limit=100", headers=_headers(bob)).json()
    assert page_b == page

    # A device that already synced the creation only receives rows whose seq is newer.
    page_a = client.get(f"/api/sync/pull?since={t1['seq']}&limit=100", headers=_headers(admin)).json()
    assert [(r["table"], r["id"]) for r in page_a["records"]] == [("categories", cat["id"]), ("txns", txn["data"]["id"])]


def test_checksum_changes_with_every_mutation(client, seeded):
    admin = login(client, "admin", "adminpass1")
    h = _headers(admin)
    c0 = client.get("/api/sync/checksum", headers=h).json()
    cat = category_by_name(pull_categories(client, admin), "网购")
    txn = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=1990, day="2026-12-14")
    push_one(client, admin, txn)
    c1 = client.get("/api/sync/checksum", headers=h).json()
    assert c1["checksum"] != c0["checksum"] and c1["count"] == c0["count"] + 1 and c1["seq"] > c0["seq"]

    # Editing the same row keeps count, changes checksum.
    edit = dict(txn)
    edit = {**txn, "op_id": str(uuid.uuid4()), "base_rev": 1}
    edit["data"] = {**txn["data"], "amount_cents": 2990}
    assert push_one(client, admin, edit)["status"] == "ok"
    c2 = client.get("/api/sync/checksum", headers=h).json()
    assert c2["count"] == c1["count"] and c2["checksum"] != c1["checksum"]

    # A conflicting push does not change seq or checksum.
    conflict = {**txn, "op_id": str(uuid.uuid4()), "base_rev": 1}
    assert push_one(client, admin, conflict)["status"] == "conflict"
    c3 = client.get("/api/sync/checksum", headers=h).json()
    assert c3 == c2


def test_push_and_pull_work_with_cookie_session_and_csrf(client, seeded):
    """The web client authenticates with cookies and echoes the CSRF cookie."""
    r = client.post("/api/auth/login", json={"username": "admin", "password": "adminpass1"})
    assert r.status_code == 200
    csrf = client.cookies.get("bill_csrf")
    headers = {"X-CSRF-Token": csrf}
    pulled = client.get("/api/sync/pull?since=0&limit=1000")
    assert pulled.status_code == 200
    cat = category_by_name(pulled.json()["records"], "外卖")
    op = make_txn_op(seeded["admin"]["ledger_id"], cat["id"], amount=1234, day="2026-12-16")
    # Without the CSRF header the write is rejected before touching the database.
    denied = client.post("/api/sync/push", json={"ops": [op]})
    assert denied.status_code == 403 and denied.json()["error"]["code"] == "CSRF_FAILED"
    ok = client.post("/api/sync/push", json={"ops": [op]}, headers=headers)
    assert ok.status_code == 200 and ok.json()["results"][0]["status"] == "ok"
    assert client.get("/api/sync/head").status_code == 200


def test_db_schema_uses_wal_and_indexes(client, seeded):
    conn = get_conn()
    try:
        mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
        assert str(mode).lower() == "wal"
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        assert version == 2
        indexes = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}
        assert {"idx_txn_cat", "idx_txn_seq", "idx_txn_day", "idx_categories_group", "idx_ledgers_group"} <= indexes
        # Unique constraints that protect invariants.
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute("INSERT INTO txns(id, group_id, ledger_id, kind, amount_cents, category_id, note, occurred_at, day, source, rev, seq, deleted) VALUES('x','g','l','expense',0,'c','',0,'2026-12-01','manual',1,1,0)")
    finally:
        conn.close()


def test_trash_purge_manual_and_expired(client, seeded):
    from app import sync as sync_module

    admin = login(client, "admin", "adminpass1")
    conn = get_conn()
    try:
        cat = conn.execute("SELECT id FROM categories WHERE name = '外卖'").fetchone()["id"]
    finally:
        conn.close()
    ledger = seeded["admin"]["ledger_id"]

    def row(record_id):
        c = get_conn()
        try:
            return dict(c.execute("SELECT * FROM txns WHERE id = ?", (record_id,)).fetchone())
        finally:
            c.close()

    ids = []
    for _ in range(2):
        op = make_txn_op(ledger, cat, amount=100, day="2026-12-16")
        op["data"]["note"] = "备注"
        assert push_one(client, admin, op)["status"] == "ok"
        trash = {**op, "op_id": str(uuid.uuid4()), "base_rev": 1, "data": {**op["data"], "deleted": 1}}
        assert push_one(client, admin, trash)["status"] == "ok"
        ids.append(op["data"]["id"])
    assert row(ids[0])["deleted_at"] is not None

    # 手动彻底删除：清掉备注；旧版本号的设备无法把它恢复。
    purge = {**trash, "op_id": str(uuid.uuid4()), "base_rev": 2, "data": {**trash["data"], "id": ids[0], "deleted": 2}}
    assert push_one(client, admin, purge)["status"] == "ok"
    assert row(ids[0])["deleted"] == 2 and row(ids[0])["note"] == ""
    stale = {**purge, "op_id": str(uuid.uuid4()), "data": {**purge["data"], "deleted": 0}}
    assert push_one(client, admin, stale)["status"] == "conflict"

    # 自动清理：未到 72 小时保留，超过后彻底删除。
    deleted_at = row(ids[1])["deleted_at"]
    assert sync_module.purge_expired(deleted_at + 71 * 3_600_000) == {}
    assert sync_module.purge_expired(deleted_at + 73 * 3_600_000)
    after = row(ids[1])
    assert after["deleted"] == 2 and after["note"] == "" and after["rev"] == 3
