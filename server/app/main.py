"""FastAPI application: routers, error envelope, security headers, CORS, SPA hosting."""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi.concurrency import run_in_threadpool
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__, ai, auth, ocr, sync
from .config import get_settings
from .db import init_db
from .errors import ApiError
from .security import csrf_header_ok

logger = logging.getLogger("bill")

# Endpoints reachable without an existing session (no CSRF token can exist yet).
CSRF_EXEMPT = {"/api/auth/login", "/api/invites/accept"}

_LOGGING_READY = False


def _setup_logging() -> None:
    global _LOGGING_READY
    if _LOGGING_READY:
        return
    root = logging.getLogger()
    if not root.handlers:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    _LOGGING_READY = True


def _request_id(request: Request) -> str:
    rid = getattr(request.state, "request_id", None)
    if not rid:
        rid = uuid.uuid4().hex[:16]
        try:
            request.state.request_id = rid
        except AttributeError:  # pragma: no cover
            pass
    return rid


def error_json(
    request: Request,
    status: int,
    code: str,
    message: str,
    *,
    details: Any = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    rid = _request_id(request)
    body: dict[str, Any] = {"error": {"code": code, "message": message, "request_id": rid}}
    if details is not None:
        body["error"]["details"] = details
    merged = {"X-Request-ID": rid}
    if headers:
        merged.update(headers)
    return JSONResponse(body, status_code=status, headers=merged)


async def _sweep_trash() -> None:
    """启动时及之后每 10 分钟清理一次过期的回收站账单。"""
    while True:
        try:
            for group_id, seq in (await run_in_threadpool(sync.purge_expired)).items():
                await sync.hub.broadcast(group_id, seq)
        except Exception:  # noqa: BLE001 - 清理失败不影响服务，下一轮重试
            logger.exception("trash sweep failed")
        await asyncio.sleep(600)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    logger.info("bill-app server %s ready (db=%s)", get_settings().version, get_settings().db_path)
    sweeper = asyncio.create_task(_sweep_trash())
    try:
        yield
    finally:
        sweeper.cancel()
        await sync.hub.reset()


def create_app() -> FastAPI:
    _setup_logging()
    settings = get_settings()

    app = FastAPI(
        title="好记账 API",
        version=settings.version or __version__,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )

    # Added first → outermost, so error responses also receive CORS headers.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.origin_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-CSRF-Token",
            "X-Client-Mode",
            "If-None-Match",
            "Accept",
            "X-Device-Name",
        ],
        expose_headers=["ETag", "Retry-After", "X-Request-ID"],
        max_age=600,
    )

    @app.middleware("http")
    async def request_context(request: Request, call_next: Any) -> Response:
        rid = uuid.uuid4().hex[:16]
        request.state.request_id = rid
        start = time.perf_counter()
        method = request.method
        path = request.url.path

        # CSRF: cookie-authenticated state-changing requests must echo the CSRF cookie.
        if method in ("POST", "PUT", "PATCH", "DELETE") and path not in CSRF_EXEMPT:
            has_bearer = (request.headers.get("authorization") or "")[:7].lower() == "bearer "
            has_cookie = bool(request.cookies.get("bill_access") or request.cookies.get("bill_refresh"))
            if has_cookie and not has_bearer and not csrf_header_ok(request):
                resp = error_json(request, 403, "CSRF_FAILED", "请求校验失败，请刷新页面后重试")
                logger.info("%s %s 403 %.1fms rid=%s", method, path, (time.perf_counter() - start) * 1000, rid)
                return resp

        try:
            response: Response = await call_next(request)
        except Exception:  # noqa: BLE001 - never leak stack traces to clients
            logger.exception("unhandled error %s %s rid=%s", method, path, rid)
            response = error_json(request, 500, "INTERNAL_ERROR", "服务器内部错误，请稍后重试")
        response.headers.setdefault("X-Request-ID", rid)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        duration_ms = (time.perf_counter() - start) * 1000
        logger.info("%s %s %s %.1fms rid=%s", method, path, response.status_code, duration_ms, rid)
        return response

    # ---- exception handlers: one error envelope for everything ----

    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        return error_json(request, exc.status, exc.code, exc.message, details=exc.details, headers=exc.headers)

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        status = int(exc.status_code)
        if status == 404:
            code, message = "NOT_FOUND", "接口不存在"
        elif status == 405:
            code, message = "METHOD_NOT_ALLOWED", "不支持的请求方法"
        elif status == 413:
            code, message = "PAYLOAD_TOO_LARGE", "请求内容过大"
        else:
            code = f"HTTP_{status}"
            message = exc.detail if isinstance(exc.detail, str) and exc.detail else "请求失败"
        return error_json(request, status, code, message, headers=dict(getattr(exc, "headers", None) or {}))

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = []
        for err in exc.errors()[:5]:
            loc = [str(p) for p in err.get("loc", []) if p not in ("body", "query", "path")]
            fields.append(".".join(loc) or "body")
        return error_json(request, 422, "VALIDATION_ERROR", "请求参数不正确", details={"fields": fields})

    @app.exception_handler(Exception)
    async def handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
        logger.error("unhandled %s: %s (rid=%s)", type(exc).__name__, exc.__class__.__name__, _request_id(request))
        return error_json(request, 500, "INTERNAL_ERROR", "服务器内部错误，请稍后重试")

    # ---- API routers ----
    app.include_router(auth.router)
    app.include_router(sync.router)
    app.include_router(ai.router)
    app.include_router(ocr.router)

    # ---- Built web app (same-origin deployment behind Caddy) ----
    static_root: Path | None = settings.resolved_static_dir
    if static_root is not None:
        resolved_root = static_root.resolve()

        @app.get("/{full_path:path}", include_in_schema=False)
        async def spa(full_path: str) -> Response:
            if full_path == "api" or full_path.startswith("api/"):
                raise ApiError(404, "NOT_FOUND", "接口不存在")
            candidate: Path | None = None
            if full_path:
                try:
                    p = (resolved_root / full_path).resolve()
                    if p.is_file() and (p == resolved_root or resolved_root in p.parents):
                        candidate = p
                except (OSError, ValueError):
                    candidate = None
            if candidate is not None:
                rel = candidate.relative_to(resolved_root).as_posix()
                if rel.startswith("assets/"):
                    cache = "public, max-age=31536000, immutable"
                elif rel in ("sw.js", "index.html", "manifest.webmanifest", "registerSW.js"):
                    cache = "no-cache"
                else:
                    cache = "public, max-age=3600"
                return FileResponse(candidate, headers={"Cache-Control": cache})
            index = resolved_root / "index.html"
            if not index.is_file():  # pragma: no cover - guarded by resolved_static_dir
                raise ApiError(404, "NOT_FOUND", "页面不存在")
            return FileResponse(index, media_type="text/html", headers={"Cache-Control": "no-cache"})
    else:

        @app.get("/{full_path:path}", include_in_schema=False)
        async def no_spa(full_path: str) -> Response:
            raise ApiError(404, "NOT_FOUND", "接口不存在")

    return app


app = create_app()
