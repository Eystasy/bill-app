"""Authentication, session tokens, cookies/CSRF and rate limiting (doc §13.3)."""

from __future__ import annotations

import hashlib
import secrets
import threading
import time
from collections import deque
from typing import Any

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import Depends, Request, Response

from .config import get_settings
from .db import get_conn, new_id, now_s, transaction, write_lock
from .errors import ApiError

# Argon2id (OWASP minimum parameters). Tuned to stay responsive on a small VPS.
_hasher = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2, hash_len=32, salt_len=16)
_DUMMY_HASH = _hasher.hash("timing-equaliser-not-a-real-password")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(pw_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(pw_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def dummy_verify(password: str) -> None:
    """Burn roughly the same CPU time when the username does not exist."""
    try:
        _hasher.verify(_DUMMY_HASH, password)
    except Exception:  # noqa: BLE001 - timing equaliser only
        pass


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _hash_token(token: str) -> str:
    return sha256_hex(token)


# ---------------------------------------------------------------------------
# Tokens
# ---------------------------------------------------------------------------

ACCESS_COOKIE = "bill_access"
REFRESH_COOKIE = "bill_refresh"
CSRF_COOKIE = "bill_csrf"


def issue_tokens(conn: Any, user_id: str, session_id: str | None = None, device: str | None = None) -> dict[str, Any]:
    """Create an access + refresh token pair. Stores only hashes."""
    settings = get_settings()
    now = now_s()
    sid = session_id or new_id()
    access = "at_" + secrets.token_urlsafe(32)
    refresh = "rt_" + secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO tokens(hash, user_id, device, kind, session_id, used_at, expires_at, created_at)"
        " VALUES(?,?,?,?,?,NULL,?,?)",
        (_hash_token(access), user_id, device, "access", sid, now + settings.access_ttl, now),
    )
    conn.execute(
        "INSERT INTO tokens(hash, user_id, device, kind, session_id, used_at, expires_at, created_at)"
        " VALUES(?,?,?,?,?,NULL,?,?)",
        (_hash_token(refresh), user_id, device, "refresh", sid, now + settings.refresh_ttl, now),
    )
    return {
        "access_token": access,
        "refresh_token": refresh,
        "expires_in": settings.access_ttl,
        "session_id": sid,
    }


def rotate_refresh_token(refresh_token: str | None, device: str | None = None) -> dict[str, Any] | None:
    """Rotate a refresh token. Reuse of an already rotated token revokes the session."""
    if not refresh_token:
        return None
    now = now_s()
    with write_lock:
        conn = get_conn()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                row = conn.execute(
                    "SELECT * FROM tokens WHERE hash = ? AND kind = 'refresh'", (_hash_token(refresh_token),)
                ).fetchone()
                if row is None or int(row["expires_at"]) < now:
                    conn.execute("ROLLBACK")
                    return None
                if row["used_at"] is not None:
                    # Replay of a rotated token → assume theft, revoke every token in the session.
                    conn.execute("DELETE FROM tokens WHERE session_id = ?", (row["session_id"],))
                    conn.execute("COMMIT")
                    return None
                conn.execute("UPDATE tokens SET used_at = ? WHERE hash = ?", (now, row["hash"]))
                tokens = issue_tokens(conn, row["user_id"], session_id=row["session_id"], device=device)
                conn.execute("COMMIT")
                return tokens
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except Exception:  # noqa: BLE001
                    pass
                raise
        finally:
            conn.close()


def revoke_session_for_token(conn: Any, token: str | None) -> None:
    if not token:
        return
    row = conn.execute("SELECT session_id FROM tokens WHERE hash = ?", (_hash_token(token),)).fetchone()
    if row is not None:
        conn.execute("DELETE FROM tokens WHERE session_id = ?", (row["session_id"],))


def load_session_user(conn: Any, user_id: str) -> dict[str, Any] | None:
    row = conn.execute(
        "SELECT u.id, u.username, u.display_name, u.avatar, u.is_admin, u.group_id,"
        " g.name AS group_name, g.avatar AS group_avatar"
        " FROM users u JOIN groups g ON g.id = u.group_id WHERE u.id = ?",
        (user_id,),
    ).fetchone()
    if row is None:
        return None
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "avatar": row["avatar"],
        "is_admin": int(row["is_admin"]),
        "group_id": row["group_id"],
        "group_name": row["group_name"],
        "group_avatar": row["group_avatar"],
    }


def user_by_access_token(token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT user_id, expires_at FROM tokens WHERE hash = ? AND kind = 'access'",
            (_hash_token(token),),
        ).fetchone()
        if row is None or int(row["expires_at"]) < now_s():
            return None
        return load_session_user(conn, row["user_id"])
    finally:
        conn.close()


def _bearer_token(request: Request) -> str | None:
    raw = request.headers.get("authorization") or ""
    if raw[:7].lower() == "bearer ":
        token = raw[7:].strip()
        return token or None
    return None


def current_user(request: Request) -> dict[str, Any]:
    bearer = _bearer_token(request)
    token = bearer or request.cookies.get(ACCESS_COOKIE)
    user = user_by_access_token(token)
    if user is None:
        raise ApiError(401, "UNAUTHENTICATED", "登录已过期，请重新登录")
    request.state.auth_mode = "bearer" if bearer else "cookie"
    return user


def require_admin(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if not int(user.get("is_admin") or 0):
        raise ApiError(403, "FORBIDDEN", "仅管理员可以执行此操作")
    return user


def is_native_request(request: Request) -> bool:
    return (request.headers.get("x-client-mode") or "").strip().lower() == "native"


def client_ip(request: Request) -> str:
    host = request.client.host if request.client else ""
    return host or "unknown"


def device_label(request: Request) -> str:
    raw = request.headers.get("x-device-name") or request.headers.get("user-agent") or ""
    return raw[:160]


# ---------------------------------------------------------------------------
# Cookies / CSRF
# ---------------------------------------------------------------------------


def set_session_cookies(response: Response, tokens: dict[str, Any]) -> None:
    settings = get_settings()
    secure = bool(settings.cookie_secure)
    response.set_cookie(
        ACCESS_COOKIE,
        tokens["access_token"],
        max_age=settings.access_ttl,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )
    response.set_cookie(
        REFRESH_COOKIE,
        tokens["refresh_token"],
        max_age=settings.refresh_ttl,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/api/auth",
    )
    csrf = secrets.token_urlsafe(24)
    response.set_cookie(
        CSRF_COOKIE,
        csrf,
        max_age=settings.refresh_ttl,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
    )


def clear_session_cookies(response: Response) -> None:
    secure = bool(get_settings().cookie_secure)
    response.delete_cookie(ACCESS_COOKIE, path="/", httponly=True, secure=secure, samesite="lax")
    response.delete_cookie(REFRESH_COOKIE, path="/api/auth", httponly=True, secure=secure, samesite="lax")
    response.delete_cookie(CSRF_COOKIE, path="/", httponly=False, secure=secure, samesite="lax")


def csrf_header_ok(request: Request) -> bool:
    cookie = request.cookies.get(CSRF_COOKIE) or ""
    header = request.headers.get("x-csrf-token") or ""
    if not cookie or not header:
        return False
    return secrets.compare_digest(cookie, header)


# ---------------------------------------------------------------------------
# Origin helpers (WebSocket handshake + CORS)
# ---------------------------------------------------------------------------


def origin_allowed(origin: str | None, host: str | None, *, allow_localhost_any_port: bool = True) -> bool:
    """Allowed if listed explicitly, same-origin as the Host header, or a local dev origin."""
    if not origin:
        return False
    allowed = get_settings().origin_list
    normalized = origin.rstrip("/")
    if normalized in allowed or origin in allowed:
        return True
    if host:
        from urllib.parse import urlparse

        try:
            if urlparse(normalized).netloc.lower() == host.lower():
                return True
        except ValueError:
            pass
    if allow_localhost_any_port:
        from urllib.parse import urlparse

        try:
            parsed = urlparse(normalized)
            if parsed.scheme in ("http", "https") and parsed.hostname in ("localhost", "127.0.0.1"):
                return True
        except ValueError:
            pass
    return False


# ---------------------------------------------------------------------------
# In-process sliding-window rate limiter
# ---------------------------------------------------------------------------


class RateLimiter:
    def __init__(self) -> None:
        self._events: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _prune(self, key: str, window: float, now: float) -> deque[float] | None:
        dq = self._events.get(key)
        if dq is None:
            return None
        cutoff = now - window
        while dq and dq[0] <= cutoff:
            dq.popleft()
        if not dq:
            self._events.pop(key, None)
            return None
        return dq

    def retry_after(self, key: str, limit: int, window: float) -> int:
        """Seconds to wait if the key is already at its limit, else 0 (does not record)."""
        now = time.monotonic()
        with self._lock:
            dq = self._prune(key, window, now)
            if dq is not None and len(dq) >= limit:
                return max(1, int(window - (now - dq[0])) + 1)
            return 0

    def record(self, key: str, window: float) -> None:
        now = time.monotonic()
        with self._lock:
            dq = self._prune(key, window, now)
            if dq is None:
                dq = deque()
                self._events[key] = dq
            dq.append(now)

    def check_and_record(self, key: str, limit: int, window: float) -> int:
        """Record one event; return seconds to wait if it exceeds the limit."""
        now = time.monotonic()
        with self._lock:
            dq = self._prune(key, window, now)
            if dq is not None and len(dq) >= limit:
                return max(1, int(window - (now - dq[0])) + 1)
            if dq is None:
                dq = deque()
                self._events[key] = dq
            dq.append(now)
            return 0

    def reset(self) -> None:
        with self._lock:
            self._events.clear()


limiter = RateLimiter()


def rate_limited(retry_after: int, message: str = "操作过于频繁，请稍后再试") -> ApiError:
    return ApiError(429, "RATE_LIMITED", message, headers={"Retry-After": str(max(1, retry_after))})
