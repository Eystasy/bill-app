"""Auth, invites, members and public config endpoints (doc §2, §6.2, §13.3)."""

from __future__ import annotations

import secrets
import sqlite3
from typing import Any

from fastapi import APIRouter, Body, Depends, Request, Response

from .config import get_settings
from .db import get_conn, new_id, now_s, transaction, write_lock
from .errors import ApiError
from .ocr import ocr_available
from .security import (
    CSRF_COOKIE,
    REFRESH_COOKIE,
    ACCESS_COOKIE,
    clear_session_cookies,
    client_ip,
    current_user,
    device_label,
    dummy_verify,
    hash_password,
    is_native_request,
    issue_tokens,
    limiter,
    load_session_user,
    rate_limited,
    require_admin,
    revoke_session_for_token,
    set_session_cookies,
    sha256_hex,
    verify_password,
)

router = APIRouter()

INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
INVITE_CODE_LEN = 10


def _bad(message: str, field: str | None = None) -> ApiError:
    return ApiError(400, "VALIDATION_ERROR", message, details={"field": field} if field else None)


def _access_token_from_request(request: Request) -> str | None:
    raw = request.headers.get("authorization") or ""
    if raw[:7].lower() == "bearer ":
        token = raw[7:].strip()
        if token:
            return token
    return request.cookies.get(ACCESS_COOKIE)


def _auth_response(request: Request, response: Response, user_session: dict[str, Any], tokens: dict[str, Any]) -> dict[str, Any]:
    """Native clients receive bearer tokens; the web gets HttpOnly cookies + CSRF cookie."""
    if is_native_request(request):
        return {
            "user": user_session,
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "expires_in": tokens["expires_in"],
        }
    set_session_cookies(response, tokens)
    return {"user": user_session}


# ---------------------------------------------------------------------------
# Public endpoints
# ---------------------------------------------------------------------------


@router.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "version": get_settings().version}


@router.get("/api/config")
def public_config() -> dict[str, Any]:
    s = get_settings()
    return {
        "ai_enabled": s.ai_enabled,
        "ocr_enabled": ocr_available(),
        "version": s.version,
        "max_upload_bytes": s.max_upload_bytes,
        "max_avatar_bytes": s.max_avatar_bytes,
    }


# ---------------------------------------------------------------------------
# Login / refresh / logout
# ---------------------------------------------------------------------------


@router.post("/api/auth/login")
def login(request: Request, response: Response, body: Any = Body(...)) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise _bad("请求格式不正确")
    username = body.get("username")
    password = body.get("password")
    if not isinstance(username, str) or not isinstance(password, str):
        raise _bad("请输入用户名和密码")
    username = username.strip()
    if not username or not password:
        raise _bad("请输入用户名和密码")
    if len(username) > 64 or len(password) > 256:
        raise ApiError(401, "INVALID_CREDENTIALS", "用户名或密码错误")

    ip = client_ip(request)
    key_user = f"login:u:{ip}:{username.lower()}"
    key_ip = f"login:ip:{ip}"
    wait = limiter.retry_after(key_user, 10, 300) or limiter.retry_after(key_ip, 50, 300)
    if wait:
        raise rate_limited(wait, "登录尝试过于频繁，请稍后再试")

    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT id, pw_hash, is_admin FROM users WHERE username = ?", (username,)
        ).fetchone()
        if row is None:
            dummy_verify(password)
            ok = False
        else:
            ok = verify_password(row["pw_hash"], password)
        if not ok:
            limiter.record(key_user, 300)
            limiter.record(key_ip, 300)
            raise ApiError(401, "INVALID_CREDENTIALS", "用户名或密码错误")

        with write_lock:
            conn.execute("BEGIN IMMEDIATE")
            try:
                tokens = issue_tokens(conn, row["id"], device=device_label(request))
                user_session = load_session_user(conn, row["id"])
                conn.execute("COMMIT")
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
        if user_session is None:  # pragma: no cover - user vanished mid-login
            raise ApiError(401, "INVALID_CREDENTIALS", "用户名或密码错误")
        return _auth_response(request, response, user_session, tokens)
    finally:
        conn.close()


@router.post("/api/auth/refresh")
def refresh(request: Request, response: Response, body: Any = Body(default=None)) -> dict[str, Any]:
    from .security import rotate_refresh_token

    native = is_native_request(request)
    token: str | None = None
    if native:
        if isinstance(body, dict) and isinstance(body.get("refresh_token"), str):
            token = body["refresh_token"]
    else:
        token = request.cookies.get(REFRESH_COOKIE)
    tokens = rotate_refresh_token(token, device=device_label(request))
    if tokens is None:
        raise ApiError(401, "INVALID_REFRESH", "登录已过期，请重新登录")
    if native:
        return {
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "expires_in": tokens["expires_in"],
        }
    set_session_cookies(response, tokens)
    return {"ok": True}


@router.post("/api/auth/logout")
def logout(request: Request, response: Response, body: Any = Body(default=None)) -> dict[str, Any]:
    candidates: list[str] = []
    bearer = _access_token_from_request(request)
    if bearer:
        candidates.append(bearer)
    for cookie_name in (REFRESH_COOKIE, ACCESS_COOKIE):
        value = request.cookies.get(cookie_name)
        if value:
            candidates.append(value)
    if isinstance(body, dict) and isinstance(body.get("refresh_token"), str):
        candidates.append(body["refresh_token"])

    if candidates:
        with write_lock:
            conn = get_conn()
            try:
                with transaction(conn):
                    for token in candidates:
                        revoke_session_for_token(conn, token)
            finally:
                conn.close()
    if not is_native_request(request) or request.cookies:
        clear_session_cookies(response)
    return {"ok": True}


@router.get("/api/me")
def me(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return user


# ---------------------------------------------------------------------------
# Members
# ---------------------------------------------------------------------------


@router.get("/api/group/members")
def group_members(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.avatar, u.is_admin,
                   l.id AS ledger_id, l.name AS ledger_name, l.avatar AS ledger_avatar
            FROM users u
            LEFT JOIN ledgers l ON l.owner_id = u.id AND l.deleted = 0
            WHERE u.group_id = ?
            ORDER BY u.created_at ASC, u.username ASC
            """,
            (user["group_id"],),
        ).fetchall()
    finally:
        conn.close()
    members = [
        {
            "id": r["id"],
            "username": r["username"],
            "display_name": r["display_name"] or r["username"],
            "avatar": r["avatar"],
            "is_admin": int(r["is_admin"]),
            "ledger_id": r["ledger_id"] or "",
            "ledger_name": r["ledger_name"] or "",
            "ledger_avatar": r["ledger_avatar"],
        }
        for r in rows
    ]
    return {"members": members}


# ---------------------------------------------------------------------------
# Invites (admin only, 72h, single use; no public registration)
# ---------------------------------------------------------------------------


def _new_invite_code() -> str:
    return "".join(secrets.choice(INVITE_ALPHABET) for _ in range(INVITE_CODE_LEN))


@router.post("/api/invites")
def create_invite(admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    wait = limiter.check_and_record(f"invite-create:{admin['id']}", 20, 3600)
    if wait:
        raise rate_limited(wait, "创建邀请过于频繁，请稍后再试")
    settings = get_settings()
    now = now_s()
    expires_at = now + settings.invite_ttl
    conn = get_conn()
    try:
        with write_lock:
            with transaction(conn):
                code = ""
                for _ in range(5):
                    code = _new_invite_code()
                    try:
                        conn.execute(
                            "INSERT INTO invites(hash, group_id, expires_at, used_at, created_at, created_by) VALUES(?,?,?,NULL,?,?)",
                            (sha256_hex(code), admin["group_id"], expires_at, now, admin["id"]),
                        )
                        break
                    except sqlite3.IntegrityError:
                        continue
                else:  # pragma: no cover - practically unreachable
                    raise ApiError(500, "INTERNAL_ERROR", "邀请码生成失败，请重试")
    finally:
        conn.close()
    return {"code": code, "expires_at": expires_at}


@router.get("/api/invites")
def list_invites(admin: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    now = now_s()
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT expires_at, used_at, created_at FROM invites WHERE group_id = ? ORDER BY created_at DESC LIMIT 30",
            (admin["group_id"],),
        ).fetchall()
    finally:
        conn.close()
    invites = []
    for r in rows:
        used_at = int(r["used_at"]) if r["used_at"] is not None else None
        expires_at = int(r["expires_at"])
        if used_at is not None:
            state = "used"
        elif expires_at > now:
            state = "active"
        else:
            state = "expired"
        invites.append(
            {
                "expires_at": expires_at,
                "used_at": used_at,
                "created_at": int(r["created_at"]),
                "state": state,
            }
        )
    return {"invites": invites}


def _validate_username(username: str) -> str:
    if not (2 <= len(username) <= 24):
        raise _bad("用户名需为 2–24 个字符", "username")
    for ch in username:
        if not (ch.isalnum() or ch in "_-."):
            raise _bad("用户名只能包含文字、字母、数字、下划线、短横线或点", "username")
    return username


@router.post("/api/invites/accept")
def accept_invite(request: Request, response: Response, body: Any = Body(...)) -> dict[str, Any]:
    ip = client_ip(request)
    wait = limiter.check_and_record(f"invite-accept:{ip}", 20, 600)
    if wait:
        raise rate_limited(wait, "尝试过于频繁，请稍后再试")
    if not isinstance(body, dict):
        raise _bad("请求格式不正确")
    code = body.get("code")
    username = body.get("username")
    password = body.get("password")
    display_name = body.get("display_name")
    if not isinstance(code, str) or not code.strip():
        raise _bad("请输入邀请码", "code")
    if not isinstance(username, str) or not isinstance(password, str):
        raise _bad("请填写用户名和密码")
    username = username.strip()
    _validate_username(username)
    if len(password) < 8 or len(password) > 128:
        raise _bad("密码长度需为 8–128 位", "password")
    if display_name is not None:
        if not isinstance(display_name, str):
            raise _bad("昵称格式不正确", "display_name")
        display_name = display_name.strip() or None
        if display_name is not None and len(display_name) > 24:
            raise _bad("昵称过长（最多 24 字）", "display_name")

    normalized_code = code.strip().upper()
    if len(normalized_code) > 64:
        raise ApiError(400, "INVITE_INVALID", "邀请码无效")
    code_hash = sha256_hex(normalized_code)
    pw_hash = hash_password(password)
    now = now_s()

    conn = get_conn()
    try:
        with write_lock:
            conn.execute("BEGIN IMMEDIATE")
            try:
                inv = conn.execute("SELECT * FROM invites WHERE hash = ?", (code_hash,)).fetchone()
                if inv is None:
                    raise ApiError(400, "INVITE_INVALID", "邀请码无效")
                if inv["used_at"] is not None:
                    raise ApiError(400, "INVITE_USED", "邀请码已被使用")
                if int(inv["expires_at"]) < now:
                    raise ApiError(400, "INVITE_EXPIRED", "邀请码已过期，请联系管理员重新创建")
                exists = conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone()
                if exists is not None:
                    raise ApiError(409, "USERNAME_TAKEN", "用户名已被占用")
                from .db import create_user

                created = create_user(
                    conn,
                    username,
                    pw_hash,
                    display_name=display_name,
                    is_admin=0,
                    group_id=inv["group_id"],
                )
                cur = conn.execute(
                    "UPDATE invites SET used_at = ? WHERE hash = ? AND used_at IS NULL", (now, code_hash)
                )
                if cur.rowcount != 1:  # pragma: no cover - guarded by write_lock
                    raise ApiError(400, "INVITE_USED", "邀请码已被使用")
                tokens = issue_tokens(conn, created["id"], device=device_label(request))
                user_session = load_session_user(conn, created["id"])
                conn.execute("COMMIT")
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
        if user_session is None:  # pragma: no cover
            raise ApiError(500, "INTERNAL_ERROR", "注册失败，请重试")
        return _auth_response(request, response, user_session, tokens)
    finally:
        conn.close()


__all__ = ["router", "CSRF_COOKIE"]
