"""Sync engine: push/pull/head/checksum + WebSocket notifications (doc §6).

Design notes
------------
* `groups.seq` is the group-wide version counter. Every accepted write bumps it
  and stamps the written row with that exact number, so `seq` is unique across
  all syncable rows of a group (including the group profile row, which uses
  `profile_seq`). That makes pull pagination exact: `next` = last returned seq.
* Every pushed op is idempotent through `applied_ops(user_id, op_id)` storing a
  hash of the request and the JSON result. Same op + different payload → 409.
* Permissions are enforced here on the server (red line): txns only into the
  caller's own ledger, ledgers are never created/deleted through sync, the
  total ledger is read-only by construction (it is only ever derived client-side).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import sqlite3
from typing import Any, AsyncIterator

from fastapi import APIRouter, Body, Depends, Header, Query, Response, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from .config import get_settings
from .dates import is_valid_day
from .db import get_conn, new_id, next_seq, now_ms, savepoint, write_lock
from .errors import ApiError
from .security import client_ip, current_user, limiter, origin_allowed, rate_limited, sha256_hex, user_by_access_token

router = APIRouter()

TABLES = ("txns", "categories", "ledgers", "groups")
MAX_OPS = 200
MAX_AMOUNT_CENTS = 100_000_000_000  # ¥1,000,000,000.00
MAX_OCCURRED_MS = 4_102_444_800_000  # 2100-01-01T00:00:00Z
SOURCES = ("manual", "ocr", "import", "shortcut")
MAX_NOTE_LEN = 500

TXN_COLS = [
    "id",
    "group_id",
    "ledger_id",
    "kind",
    "amount_cents",
    "category_id",
    "note",
    "occurred_at",
    "day",
    "source",
    "split",
    "rev",
    "seq",
    "deleted",
]
CATEGORY_COLS = [
    "id",
    "group_id",
    "kind",
    "name",
    "icon",
    "sort",
    "is_split",
    "archived",
    "rev",
    "seq",
    "deleted",
]
LEDGER_COLS = ["id", "group_id", "owner_id", "name", "avatar", "rev", "seq", "deleted"]


def canonical_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _bad(message: str, field: str | None = None) -> ApiError:
    return ApiError(400, "VALIDATION_ERROR", message, details={"field": field} if field else None)


def _as_int(value: Any) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return None


def _as_flag(value: Any, default: int | None = None) -> int | None:
    if value is None:
        return default
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, (int, float)) and value in (0, 1):
        return int(value)
    return None


# ---------------------------------------------------------------------------
# Row serialisation
# ---------------------------------------------------------------------------


PURGED = 2  # txns.deleted：0 正常，1 回收站，2 已彻底删除


def _purge_at(row: sqlite3.Row) -> int | None:
    hours = get_settings().trash_retention_hours
    if hours <= 0 or int(row["deleted"]) != 1 or row["deleted_at"] is None:
        return None
    return int(row["deleted_at"]) + hours * 3_600_000


def row_to_sync(table: str, row: sqlite3.Row) -> dict[str, Any]:
    """Wire format shared by pull records and conflict snapshots (no `table` key)."""
    if table == "groups":
        return {
            "id": row["id"],
            "name": row["name"],
            "avatar": row["avatar"],
            "rev": int(row["rev"]),
            "seq": int(row["profile_seq"]),
            "deleted": 0,
        }
    if table == "txns":
        split_raw = row["split"]
        split: Any = None
        if split_raw:
            try:
                split = json.loads(split_raw)
            except (TypeError, ValueError):
                split = None
        return {
            "id": row["id"],
            "group_id": row["group_id"],
            "ledger_id": row["ledger_id"],
            "kind": row["kind"],
            "amount_cents": int(row["amount_cents"]),
            "category_id": row["category_id"],
            "note": row["note"] or "",
            "occurred_at": int(row["occurred_at"]),
            "day": row["day"],
            "source": row["source"] or "manual",
            "split": split,
            "rev": int(row["rev"]),
            "seq": int(row["seq"]),
            "deleted": int(row["deleted"]),
            "purge_at": _purge_at(row),
        }
    if table == "categories":
        return {
            "id": row["id"],
            "group_id": row["group_id"],
            "kind": row["kind"],
            "name": row["name"],
            "icon": row["icon"] or "other",
            "sort": int(row["sort"] or 0),
            "is_split": int(row["is_split"] or 0),
            "archived": int(row["archived"] or 0),
            "rev": int(row["rev"]),
            "seq": int(row["seq"]),
            "deleted": int(row["deleted"]),
        }
    return {
        "id": row["id"],
        "group_id": row["group_id"],
        "owner_id": row["owner_id"],
        "name": row["name"],
        "avatar": row["avatar"],
        "rev": int(row["rev"]),
        "seq": int(row["seq"]),
        "deleted": int(row["deleted"]),
    }


def _audit(
    conn: sqlite3.Connection,
    user_id: str,
    action: str,
    entity: str,
    entity_id: str,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
) -> None:
    conn.execute(
        "INSERT INTO audit_logs(user_id, action, entity, entity_id, before_json, after_json, at) VALUES(?,?,?,?,?,?,?)",
        (
            user_id,
            action,
            entity,
            entity_id,
            canonical_json(before) if before is not None else None,
            canonical_json(after) if after is not None else None,
            now_ms(),
        ),
    )


def _audit_category(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "kind": row["kind"],
        "name": row["name"],
        "icon": row["icon"],
        "sort": row["sort"],
        "is_split": row["is_split"],
        "archived": row["archived"],
        "deleted": row["deleted"],
    }


def _audit_txn(row: dict[str, Any]) -> dict[str, Any]:
    # Full notes are intentionally not copied into the audit log (doc §13.3).
    return {
        "ledger_id": row["ledger_id"],
        "kind": row["kind"],
        "amount_cents": row["amount_cents"],
        "category_id": row["category_id"],
        "day": row["day"],
        "deleted": row["deleted"],
        "note_len": len(row.get("note") or ""),
    }


# ---------------------------------------------------------------------------
# Op parsing / hashing
# ---------------------------------------------------------------------------


def parse_op(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise _bad("操作格式不正确")
    op_id = raw.get("op_id")
    if not isinstance(op_id, str) or not op_id.strip() or len(op_id) > 80:
        raise _bad("操作编号无效", "op_id")
    table = raw.get("table")
    if not isinstance(table, str) or table not in TABLES:
        raise ApiError(400, "BAD_TABLE", "不支持的同步表")
    action = raw.get("action")
    if action != "upsert":
        raise ApiError(400, "BAD_ACTION", "不支持的同步操作")
    base_rev = _as_int(raw.get("base_rev"))
    if base_rev is None or base_rev < 0:
        raise _bad("base_rev 无效", "base_rev")
    data = raw.get("data")
    if not isinstance(data, dict):
        raise _bad("操作数据格式不正确", "data")
    data_id = data.get("id")
    if not isinstance(data_id, str) or not data_id.strip() or len(data_id) > 80:
        raise _bad("记录编号无效", "id")
    return {
        "op_id": op_id,
        "table": table,
        "action": "upsert",
        "base_rev": base_rev,
        "data": data,
        "raw": raw,
    }


def op_request_hash(op: dict[str, Any]) -> str:
    raw = op["raw"]
    return sha256_hex(
        canonical_json(
            {
                "op_id": op["op_id"],
                "table": op["table"],
                "action": raw.get("action"),
                "base_rev": raw.get("base_rev"),
                "data": raw.get("data"),
            }
        )
    )


def _remember_op(conn: sqlite3.Connection, user_id: str, op_id: str, req_hash: str, result: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO applied_ops(user_id, op_id, req_hash, result, at) VALUES(?,?,?,?,?)",
        (user_id, op_id, req_hash, canonical_json(result), now_ms()),
    )


# ---------------------------------------------------------------------------
# Permission + content validation
# ---------------------------------------------------------------------------


def _assert_own_ledger(conn: sqlite3.Connection, ledger_id: Any, user: dict[str, Any]) -> str:
    if not isinstance(ledger_id, str) or not ledger_id.strip():
        raise _bad("账本无效", "ledger_id")
    row = conn.execute("SELECT id, group_id, owner_id, deleted FROM ledgers WHERE id = ?", (ledger_id,)).fetchone()
    if row is None or row["group_id"] != user["group_id"] or int(row["deleted"]):
        raise _bad("账本不存在", "ledger_id")
    if row["owner_id"] != user["id"]:
        raise ApiError(403, "FORBIDDEN", "只能在自己的账本中记账")
    return ledger_id


def _validate_txn(
    conn: sqlite3.Connection,
    user: dict[str, Any],
    data: dict[str, Any],
    ledger_id: str,
    old: sqlite3.Row | None,
) -> dict[str, Any]:
    kind = data.get("kind")
    if kind not in ("expense", "income"):
        raise _bad("收支类型无效", "kind")
    amount = _as_int(data.get("amount_cents"))
    if amount is None or amount <= 0:
        raise _bad("金额必须大于 0", "amount_cents")
    if amount > MAX_AMOUNT_CENTS:
        raise _bad("金额超出允许范围", "amount_cents")
    category_id = data.get("category_id")
    if not isinstance(category_id, str) or not category_id:
        raise _bad("请选择分类", "category_id")
    cat = conn.execute("SELECT * FROM categories WHERE id = ?", (category_id,)).fetchone()
    if cat is None or cat["group_id"] != user["group_id"] or int(cat["deleted"]):
        raise _bad("分类不存在或不属于当前群组", "category_id")
    changed_category = old is None or old["category_id"] != category_id
    if changed_category and int(cat["archived"]):
        raise _bad("分类已停用，请选择其他分类", "category_id")
    if cat["kind"] != kind:
        raise _bad("分类与收支类型不一致", "category_id")
    note = data.get("note")
    if note is None:
        note = ""
    if not isinstance(note, str):
        raise _bad("备注格式不正确", "note")
    note = note.replace("\x00", "")
    if len(note) > MAX_NOTE_LEN:
        raise _bad(f"备注过长（最多 {MAX_NOTE_LEN} 字）", "note")
    occurred_at = _as_int(data.get("occurred_at"))
    if occurred_at is None or occurred_at < 0 or occurred_at > MAX_OCCURRED_MS:
        raise _bad("记账时间无效", "occurred_at")
    day = data.get("day")
    if not is_valid_day(day):
        raise _bad("日期格式应为 YYYY-MM-DD", "day")
    source = data.get("source")
    if source not in SOURCES:
        source = "manual"
    deleted = _as_flag(data.get("deleted", 0), 0)
    if deleted is None:
        raise _bad("删除标记无效", "deleted")

    raw_split = data.get("split")
    if isinstance(raw_split, str):
        try:
            raw_split = json.loads(raw_split)
        except ValueError:
            raise _bad("平摊数据格式不正确", "split") from None
    split: dict[str, int] | None = None
    if raw_split is not None:
        if not isinstance(raw_split, dict):
            raise _bad("平摊数据格式不正确", "split")
        if len(raw_split) > 0:
            if kind != "expense":
                raise _bad("只有支出可以平摊", "split")
            member_ids = {r[0] for r in conn.execute("SELECT id FROM users WHERE group_id = ?", (user["group_id"],))}
            norm: dict[str, int] = {}
            total = 0
            for member, share in raw_split.items():
                if not isinstance(member, str) or member not in member_ids:
                    raise _bad("平摊成员必须是本群组成员", "split")
                iv = _as_int(share)
                if iv is None or iv < 0:
                    raise _bad("平摊金额必须是非负整数", "split")
                norm[member] = iv
                total += iv
            if total != amount:
                raise _bad("平摊金额合计必须等于账单金额", "split")
            split = norm

    return {
        "ledger_id": ledger_id,
        "kind": kind,
        "amount_cents": amount,
        "category_id": category_id,
        "note": note,
        "occurred_at": occurred_at,
        "day": day,
        "source": source,
        "split": split,
        "deleted": deleted,
    }


def _validate_category(conn: sqlite3.Connection, user: dict[str, Any], data: dict[str, Any], old: sqlite3.Row | None) -> dict[str, Any]:
    kind = data.get("kind")
    if kind not in ("expense", "income"):
        raise _bad("收支类型无效", "kind")
    if old is not None and old["kind"] != kind:
        raise _bad("分类的收支类型不可修改", "kind")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise _bad("分类名称不能为空", "name")
    name = name.strip()
    if len(name) > 24:
        raise _bad("分类名称过长（最多 24 字）", "name")
    icon = data.get("icon")
    if icon is None or icon == "":
        icon = "other"
    if not isinstance(icon, str) or len(icon) > 32:
        raise _bad("图标无效", "icon")
    sort = _as_int(data.get("sort", 0))
    if sort is None or sort < 0 or sort > 1_000_000:
        raise _bad("排序值无效", "sort")
    is_split = _as_flag(data.get("is_split", 0), 0)
    archived = _as_flag(data.get("archived", 0), 0)
    deleted = _as_flag(data.get("deleted", 0), 0)
    if is_split is None or archived is None or deleted is None:
        raise _bad("分类字段无效")
    dup = conn.execute(
        "SELECT id FROM categories WHERE group_id = ? AND kind = ? AND name = ? AND deleted = 0 AND id <> ?",
        (user["group_id"], kind, name, data["id"]),
    ).fetchone()
    if dup is not None:
        raise _bad("已存在同名分类", "name")
    return {
        "kind": kind,
        "name": name,
        "icon": icon,
        "sort": sort,
        "is_split": is_split,
        "archived": archived,
        "deleted": deleted,
    }


# 与前端 validateAvatar 一致：图片头像是 data URL（压缩后不超过 100KB，base64 约 137K 字符）
MAX_AVATAR_IMAGE_LEN = 160_000
AVATAR_IMAGE_PREFIXES = ("data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,")


def _clean_avatar(avatar: Any) -> str | None:
    if avatar is None or avatar == "":
        return None
    if isinstance(avatar, str):
        limit = MAX_AVATAR_IMAGE_LEN if avatar.startswith(AVATAR_IMAGE_PREFIXES) else 512
        if len(avatar) <= limit:
            return avatar
    raise _bad("头像无效", "avatar")


def _validate_ledger(user: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    if "owner_id" in data and data.get("owner_id") not in (None, user["id"]):
        raise ApiError(403, "FORBIDDEN", "不能把账本转让给他人")
    deleted = _as_flag(data.get("deleted", 0), 0)
    if deleted is None:
        raise _bad("删除标记无效", "deleted")
    if deleted:
        raise _bad("不能删除账本", "deleted")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise _bad("账本名称不能为空", "name")
    name = name.strip()
    if len(name) > 24:
        raise _bad("账本名称过长（最多 24 字）", "name")
    avatar = _clean_avatar(data.get("avatar"))
    return {"owner_id": user["id"], "name": name, "avatar": avatar, "deleted": 0}


def _validate_group(data: dict[str, Any]) -> dict[str, Any]:
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise _bad("群组名称不能为空", "name")
    name = name.strip()
    if len(name) > 32:
        raise _bad("群组名称过长（最多 32 字）", "name")
    avatar = _clean_avatar(data.get("avatar"))
    return {"name": name, "avatar": avatar}


# ---------------------------------------------------------------------------
# apply_op — must run inside an open write transaction
# ---------------------------------------------------------------------------


def apply_op(conn: sqlite3.Connection, user: dict[str, Any], raw_op: Any) -> tuple[dict[str, Any], int | None]:
    """Apply one op. Returns (result, new_seq_or_None). Raises ApiError on rejection.

    Uses a SAVEPOINT so a rejected op never leaves partial writes behind even
    when the caller keeps using the same transaction (non-batch push loop).
    """
    op = parse_op(raw_op)
    req_hash = op_request_hash(op)
    existing = conn.execute(
        "SELECT req_hash, result FROM applied_ops WHERE user_id = ? AND op_id = ?",
        (user["id"], op["op_id"]),
    ).fetchone()
    if existing is not None:
        if existing["req_hash"] != req_hash:
            raise ApiError(409, "OP_ID_REUSED", "操作编号被重复使用")
        return json.loads(existing["result"]), None

    table: str = op["table"]
    data: dict[str, Any] = op["data"]
    record_id: str = data["id"]
    base_rev: int = op["base_rev"]

    if table == "groups":
        if record_id != user["group_id"]:
            raise ApiError(403, "FORBIDDEN", "无权修改其他群组")
        old = conn.execute("SELECT * FROM groups WHERE id = ?", (record_id,)).fetchone()
        if old is None:  # pragma: no cover - group always exists for a valid user
            raise ApiError(403, "FORBIDDEN", "群组不存在")
        owned_ledger: str | None = None
    else:
        old = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (record_id,)).fetchone()
        if old is not None and old["group_id"] != user["group_id"]:
            raise ApiError(403, "FORBIDDEN", "无权访问其他群组的数据")
        owned_ledger = None
        if table == "txns":
            # New ledger must be mine; an existing txn in someone else's ledger can never be touched.
            owned_ledger = _assert_own_ledger(conn, data.get("ledger_id"), user)
            if old is not None:
                _assert_own_ledger(conn, old["ledger_id"], user)
        elif table == "ledgers":
            if old is None:
                raise ApiError(403, "FORBIDDEN", "不能创建新的账本")
            if old["owner_id"] != user["id"]:
                raise ApiError(403, "FORBIDDEN", "只能修改自己的账本")

    # Optimistic concurrency: stale base_rev → conflict with the server row.
    if old is not None and base_rev != int(old["rev"]):
        result = {"status": "conflict", "server": row_to_sync(table, old)}
        _remember_op(conn, user["id"], op["op_id"], req_hash, result)
        return result, None

    seq = next_seq(conn, user["group_id"])
    rev = (int(old["rev"]) if old is not None else 0) + 1

    if table == "txns":
        assert owned_ledger is not None
        purge = data.get("deleted") == PURGED
        if purge and old is not None:
            # 彻底删除：保留记录作为同步标记，清掉备注和平摊；忽略客户端的其他改动
            v = {k: old[k] for k in ("ledger_id", "kind", "amount_cents", "category_id", "occurred_at", "day", "source")}
        else:
            # old 为空：离线时新建后又删除并清除，仍按回收站记录校验
            v = _validate_txn(conn, user, {**data, "deleted": 1} if purge else data, owned_ledger, old)
        if purge:
            v.update(note="", split=None, deleted=PURGED)
        split_json = canonical_json(v["split"]) if v["split"] is not None else None
        if old is None:
            conn.execute(
                "INSERT INTO txns(id, group_id, ledger_id, kind, amount_cents, category_id, note, occurred_at, day, source, split, rev, seq, deleted)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    record_id,
                    user["group_id"],
                    v["ledger_id"],
                    v["kind"],
                    v["amount_cents"],
                    v["category_id"],
                    v["note"],
                    v["occurred_at"],
                    v["day"],
                    v["source"],
                    split_json,
                    rev,
                    seq,
                    v["deleted"],
                ),
            )
        else:
            conn.execute(
                "UPDATE txns SET ledger_id=?, kind=?, amount_cents=?, category_id=?, note=?, occurred_at=?, day=?, source=?, split=?, rev=?, seq=?, deleted=? WHERE id=?",
                (
                    v["ledger_id"],
                    v["kind"],
                    v["amount_cents"],
                    v["category_id"],
                    v["note"],
                    v["occurred_at"],
                    v["day"],
                    v["source"],
                    split_json,
                    rev,
                    seq,
                    v["deleted"],
                    record_id,
                ),
            )
        was_deleted = int(old["deleted"]) if old is not None else 0
        # 进入回收站时开始计时（以服务器时间为准），离开回收站时清除
        if v["deleted"] != 1:
            conn.execute("UPDATE txns SET deleted_at = NULL WHERE id = ?", (record_id,))
        elif was_deleted != 1:
            conn.execute("UPDATE txns SET deleted_at = ? WHERE id = ?", (now_ms(), record_id))
        if purge:
            _audit(conn, user["id"], "purge", "txn", record_id, None, None)
        elif v["deleted"] and not was_deleted:
            before = _audit_txn(row_to_sync("txns", old)) if old is not None else None
            after = {**_audit_txn(row_to_sync("txns", conn.execute("SELECT * FROM txns WHERE id = ?", (record_id,)).fetchone()))}
            _audit(conn, user["id"], "delete", "txn", record_id, before, after)
        elif was_deleted and not v["deleted"]:
            before = _audit_txn(row_to_sync("txns", old))
            after = _audit_txn(row_to_sync("txns", conn.execute("SELECT * FROM txns WHERE id = ?", (record_id,)).fetchone()))
            _audit(conn, user["id"], "restore", "txn", record_id, before, after)

    elif table == "categories":
        v = _validate_category(conn, user, data, old)
        if old is None:
            conn.execute(
                "INSERT INTO categories(id, group_id, kind, name, icon, sort, is_split, archived, rev, seq, deleted, created_at)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    record_id,
                    user["group_id"],
                    v["kind"],
                    v["name"],
                    v["icon"],
                    v["sort"],
                    v["is_split"],
                    v["archived"],
                    rev,
                    seq,
                    v["deleted"],
                    now_ms(),
                ),
            )
            new_row = conn.execute("SELECT * FROM categories WHERE id = ?", (record_id,)).fetchone()
            _audit(conn, user["id"], "create", "category", record_id, None, _audit_category(row_to_sync("categories", new_row)))
        else:
            before = _audit_category(row_to_sync("categories", old))
            conn.execute(
                "UPDATE categories SET kind=?, name=?, icon=?, sort=?, is_split=?, archived=?, rev=?, seq=?, deleted=? WHERE id=?",
                (v["kind"], v["name"], v["icon"], v["sort"], v["is_split"], v["archived"], rev, seq, v["deleted"], record_id),
            )
            after = _audit_category(row_to_sync("categories", conn.execute("SELECT * FROM categories WHERE id = ?", (record_id,)).fetchone()))
            if before != after:
                _audit(conn, user["id"], "update", "category", record_id, before, after)

    elif table == "ledgers":
        v = _validate_ledger(user, data)
        before = row_to_sync("ledgers", old)
        conn.execute(
            "UPDATE ledgers SET name=?, avatar=?, owner_id=?, rev=?, seq=?, deleted=0 WHERE id=?",
            (v["name"], v["avatar"], v["owner_id"], rev, seq, record_id),
        )
        after = row_to_sync("ledgers", conn.execute("SELECT * FROM ledgers WHERE id = ?", (record_id,)).fetchone())
        if before != after:
            _audit(
                conn,
                user["id"],
                "update",
                "ledger",
                record_id,
                {"name": before["name"], "avatar": before["avatar"]},
                {"name": after["name"], "avatar": after["avatar"]},
            )

    else:  # groups
        v = _validate_group(data)
        before = row_to_sync("groups", old)
        conn.execute(
            "UPDATE groups SET name=?, avatar=?, rev=?, seq=?, profile_seq=? WHERE id=?",
            (v["name"], v["avatar"], rev, seq, seq, record_id),
        )
        after = row_to_sync("groups", conn.execute("SELECT * FROM groups WHERE id = ?", (record_id,)).fetchone())
        if before["name"] != after["name"] or before["avatar"] != after["avatar"]:
            _audit(
                conn,
                user["id"],
                "update",
                "group",
                record_id,
                {"name": before["name"], "avatar": before["avatar"]},
                {"name": after["name"], "avatar": after["avatar"]},
            )

    result = {"status": "ok", "rev": rev, "seq": seq}
    _remember_op(conn, user["id"], op["op_id"], req_hash, result)
    return result, seq


# ---------------------------------------------------------------------------
# Push
# ---------------------------------------------------------------------------


def validate_push_payload(body: Any) -> tuple[list[Any], str | None]:
    if not isinstance(body, dict):
        raise _bad("请求格式不正确")
    ops = body.get("ops")
    if not isinstance(ops, list) or len(ops) == 0:
        raise _bad("ops 不能为空")
    if len(ops) > MAX_OPS:
        raise _bad(f"单次最多提交 {MAX_OPS} 条操作")
    batch_id = body.get("batch_id")
    if batch_id is not None:
        if not isinstance(batch_id, str) or not batch_id.strip() or len(batch_id) > 80:
            raise _bad("batch_id 无效")
        batch_id = batch_id.strip()
    return ops, batch_id


def _error_result(err: ApiError) -> dict[str, Any]:
    if err.code == "REVISION_CONFLICT":
        return {"status": "error", "code": "REVISION_CONFLICT", "message": err.message or "版本冲突"}
    return {"status": "error", "code": err.code, "message": err.message}


def process_push(user: dict[str, Any], ops: list[Any], batch_id: str | None) -> tuple[dict[str, Any], int | None]:
    """Run a push request atomically. Returns (response, new_group_seq_or_None).

    Non-batch: every op is independent (its own savepoint); failures become
    per-op error results and the rest still apply.
    Batch (xlsx import): all-or-nothing. If any op is not ok, the transaction is
    rolled back and a 409 is raised with per-op results in error.details.results.
    """
    conn = get_conn()
    try:
        with write_lock:
            conn.execute("BEGIN IMMEDIATE")
            try:
                results: list[dict[str, Any]] = []
                any_fail = False
                first_error: tuple[str, str] | None = None
                changed: int | None = None
                for idx, raw in enumerate(ops):
                    try:
                        with savepoint(conn, f"op_{idx}"):
                            res, seq = apply_op(conn, user, raw)
                    except ApiError as err:
                        res = _error_result(err)
                        seq = None
                    results.append(res)
                    if res.get("status") == "ok":
                        if seq is not None and (changed is None or seq > changed):
                            changed = seq
                    else:
                        any_fail = True
                        if first_error is None:
                            if res.get("status") == "conflict":
                                first_error = ("REVISION_CONFLICT", "记录已在其他设备修改，请先同步后重试")
                            else:
                                first_error = (str(res.get("code") or "VALIDATION_ERROR"), str(res.get("message") or "导入失败"))

                if batch_id is not None and any_fail:
                    conn.execute("ROLLBACK")
                    out: list[dict[str, Any]] = []
                    for r in results:
                        status = r.get("status")
                        if status == "ok":
                            out.append(
                                {
                                    "status": "error",
                                    "code": "BATCH_ABORTED",
                                    "message": "同一批次中存在错误，整批未写入",
                                }
                            )
                        elif status == "conflict":
                            out.append(
                                {
                                    "status": "error",
                                    "code": "REVISION_CONFLICT",
                                    "message": "记录版本冲突，整批未写入",
                                }
                            )
                        else:
                            out.append(r)
                    assert first_error is not None
                    code, msg = first_error
                    envelope_code = code if code in ("REVISION_CONFLICT", "OP_ID_REUSED") else "IMPORT_INVALID"
                    raise ApiError(
                        409,
                        envelope_code,
                        f"整批导入未写入：{msg}",
                        details={"results": out},
                    )

                conn.execute("COMMIT")
                response: dict[str, Any] = {"results": results}
                if changed is not None:
                    response["seq"] = changed
                return response, changed
            except BaseException:
                if conn.in_transaction:
                    try:
                        conn.execute("ROLLBACK")
                    except sqlite3.Error:
                        pass
                raise
    finally:
        conn.close()


def purge_expired(now: int | None = None) -> dict[str, int]:
    """彻底删除超过保留时长的回收站账单。返回 {group_id: 最新 seq}。"""
    hours = get_settings().trash_retention_hours
    if hours <= 0:
        return {}
    cutoff = (now_ms() if now is None else now) - hours * 3_600_000
    changed: dict[str, int] = {}
    conn = get_conn()
    try:
        with write_lock:
            conn.execute("BEGIN IMMEDIATE")
            try:
                rows = conn.execute(
                    "SELECT id, group_id FROM txns WHERE deleted = 1 AND deleted_at <= ?", (cutoff,)
                ).fetchall()
                for row in rows:
                    seq = next_seq(conn, row["group_id"])
                    conn.execute(
                        "UPDATE txns SET deleted = ?, note = '', split = NULL, deleted_at = NULL, rev = rev + 1, seq = ? WHERE id = ?",
                        (PURGED, seq, row["id"]),
                    )
                    changed[row["group_id"]] = seq
                conn.execute("COMMIT")
            except BaseException:
                conn.execute("ROLLBACK")
                raise
    finally:
        conn.close()
    return changed


# ---------------------------------------------------------------------------
# WebSocket hub
# ---------------------------------------------------------------------------


class WsHub:
    """Tracks authenticated sockets per group and pushes `{type:'seq', seq}`."""

    def __init__(self) -> None:
        self._conns: dict[str, list[tuple[asyncio.AbstractEventLoop, WebSocket]]] = {}
        self._lock = asyncio.Lock()

    async def register(self, group_id: str, ws: WebSocket) -> None:
        loop = asyncio.get_running_loop()
        async with self._lock:
            self._conns.setdefault(group_id, []).append((loop, ws))

    async def unregister(self, group_id: str, ws: WebSocket) -> None:
        async with self._lock:
            items = self._conns.get(group_id)
            if not items:
                return
            kept = [(lp, w) for (lp, w) in items if w is not ws]
            if kept:
                self._conns[group_id] = kept
            else:
                self._conns.pop(group_id, None)

    async def broadcast(self, group_id: str, seq: int) -> None:
        async with self._lock:
            items = list(self._conns.get(group_id, ()))
        dead: list[WebSocket] = []
        for loop, ws in items:
            try:
                fut = asyncio.run_coroutine_threadsafe(ws.send_json({"type": "seq", "seq": seq}), loop)
                await asyncio.wrap_future(fut)
            except Exception:  # noqa: BLE001 - drop broken sockets
                dead.append(ws)
        for ws in dead:
            await self.unregister(group_id, ws)

    def connection_count(self, group_id: str) -> int:
        return len(self._conns.get(group_id, ()))

    async def reset(self) -> None:
        async with self._lock:
            self._conns.clear()


hub = WsHub()


# ---------------------------------------------------------------------------
# HTTP routes
# ---------------------------------------------------------------------------


@router.get("/api/sync/head")
def sync_head(
    if_none_match: str | None = Header(default=None, alias="If-None-Match"),
    user: dict[str, Any] = Depends(current_user),
) -> Response:
    conn = get_conn()
    try:
        row = conn.execute("SELECT seq FROM groups WHERE id = ?", (user["group_id"],)).fetchone()
        seq = int(row["seq"]) if row is not None else 0
    finally:
        conn.close()
    etag = f'"{seq}"'
    headers = {"ETag": etag, "Cache-Control": "no-store"}
    if if_none_match:
        candidates = [c.strip() for c in if_none_match.split(",")]
        normalized = {c[2:].strip() if c.startswith("W/") else c for c in candidates}
        if "*" in normalized or etag in normalized:
            return Response(status_code=304, headers=headers)
    return JSONResponse({"seq": seq}, headers=headers)


def _pull_page(conn: sqlite3.Connection, group_id: str, since: int, limit: int) -> dict[str, Any]:
    grow = conn.execute("SELECT * FROM groups WHERE id = ?", (group_id,)).fetchone()
    if grow is None:
        raise ApiError(404, "NOT_FOUND", "群组不存在")
    upto = int(grow["seq"])
    profile_seq = int(grow["profile_seq"])

    items: list[tuple[int, int, str, dict[str, Any]]] = []
    if upto > since:
        for order, table in enumerate(("ledgers", "categories", "txns")):
            rows = conn.execute(
                f"SELECT * FROM {table} WHERE group_id = ? AND seq > ? AND seq <= ? ORDER BY seq ASC LIMIT ?",
                (group_id, since, upto, limit),
            ).fetchall()
            for r in rows:
                items.append((int(r["seq"]), order, table, row_to_sync(table, r)))
        if profile_seq > since and profile_seq <= upto:
            items.append((profile_seq, 9, "groups", row_to_sync("groups", grow)))

    items.sort(key=lambda it: (it[0], it[1]))
    total = len(items)
    page = items[:limit]
    records: list[dict[str, Any]] = []
    for eff_seq, _order, table, rec in page:
        rec = dict(rec)
        rec["table"] = table
        # keep seq as the effective seq for groups (row_to_sync already used profile_seq)
        rec["seq"] = eff_seq
        records.append(rec)

    if total > limit:
        has_more = True
        next_seq = page[-1][0] if page else since
    elif total == limit and page:
        next_seq = page[-1][0]
        has_more = _exists_after(conn, group_id, next_seq, upto, profile_seq)
    else:
        next_seq = upto if total > 0 else upto
        has_more = False

    if not page:
        next_seq = upto
    return {"records": records, "next": int(next_seq), "has_more": bool(has_more), "seq": upto}


def _exists_after(conn: sqlite3.Connection, group_id: str, after: int, upto: int, profile_seq: int) -> bool:
    if profile_seq > after and profile_seq <= upto:
        return True
    for table in ("ledgers", "categories", "txns"):
        row = conn.execute(
            f"SELECT 1 FROM {table} WHERE group_id = ? AND seq > ? AND seq <= ? LIMIT 1",
            (group_id, after, upto),
        ).fetchone()
        if row is not None:
            return True
    return False


@router.get("/api/sync/pull")
def sync_pull(
    since: int = Query(default=0, ge=0),
    limit: int = Query(default=500),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    lim = max(1, min(int(limit), 2000))
    conn = get_conn()
    try:
        return _pull_page(conn, user["group_id"], int(since), lim)
    finally:
        conn.close()


@router.post("/api/sync/push")
async def sync_push(
    body: Any = Body(...),
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    ops, batch_id = validate_push_payload(body)
    if batch_id is not None:
        wait = limiter.check_and_record(f"import:{user['id']}", 30, 600)
        if wait:
            raise rate_limited(wait, "导入过于频繁，请稍后再试")
    response, changed = await run_in_threadpool(process_push, user, ops, batch_id)
    if changed is not None:
        await hub.broadcast(user["group_id"], changed)
    return response


@router.get("/api/sync/checksum")
def sync_checksum(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    conn = get_conn()
    try:
        group_id = user["group_id"]
        rows: list[tuple[str, int]] = []
        grow = conn.execute("SELECT id, rev, seq FROM groups WHERE id = ?", (group_id,)).fetchone()
        if grow is not None:
            rows.append((grow["id"], int(grow["rev"])))
            seq = int(grow["seq"])
        else:
            seq = 0
        for table in ("ledgers", "categories", "txns"):
            for r in conn.execute(f"SELECT id, rev FROM {table} WHERE group_id = ?", (group_id,)):
                rows.append((r["id"], int(r["rev"])))
        rows.sort(key=lambda item: item[0])
        text = "\n".join(f"{rid}:{rev}" for rid, rev in rows)
        checksum = hashlib.sha256(text.encode("utf-8")).hexdigest()
        return {"checksum": checksum, "seq": seq, "count": len(rows)}
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# WebSocket: first frame authenticates, then only `{type:'seq', seq}` is pushed
# ---------------------------------------------------------------------------


async def _ws_authenticate(ws: WebSocket, first_frame: str) -> dict[str, Any] | None:
    try:
        msg = json.loads(first_frame)
    except ValueError:
        return None
    if not isinstance(msg, dict) or msg.get("type") != "auth":
        return None
    token = msg.get("token")
    if isinstance(token, str) and token:
        return await run_in_threadpool(user_by_access_token, token)
    # Web: HttpOnly cookie + Origin check (doc §6.2).
    origin = ws.headers.get("origin")
    if not origin_allowed(origin, ws.headers.get("host")):
        return None
    cookie_token = ws.cookies.get("bill_access")
    return await run_in_threadpool(user_by_access_token, cookie_token)


@router.websocket("/api/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    try:
        first = await asyncio.wait_for(ws.receive_text(), timeout=15.0)
    except (asyncio.TimeoutError, WebSocketDisconnect, RuntimeError):
        try:
            await ws.close(code=4401)
        except RuntimeError:
            pass
        return
    try:
        user = await _ws_authenticate(ws, first)
    except Exception:  # noqa: BLE001 - auth failures are reported, never crash
        user = None
    if user is None:
        try:
            await ws.send_json({"type": "auth_error"})
            await ws.close(code=4401)
        except RuntimeError:
            pass
        return

    group_id = user["group_id"]
    await hub.register(group_id, ws)
    try:
        await ws.send_json({"type": "ready"})
        while True:
            text = await ws.receive_text()
            try:
                msg = json.loads(text)
            except ValueError:
                continue
            if isinstance(msg, dict) and msg.get("type") == "ping":
                await ws.send_json({"type": "pong"})
    except WebSocketDisconnect:
        pass
    except RuntimeError:
        pass
    finally:
        await hub.unregister(group_id, ws)


# Re-exported for auth routes/tests that need the same helpers.
__all__ = ["router", "hub", "apply_op", "process_push", "WsHub", "row_to_sync", "canonical_json", "client_ip"]
