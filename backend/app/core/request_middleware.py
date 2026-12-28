"""Request correlation IDs and safe access-log redaction."""

from __future__ import annotations

import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from urllib.parse import urlsplit

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

_SENSITIVE_QUERY = re.compile(
    r"(code|state|access_token|refresh_token|token|api_key|api-key)=([^&\s]+)",
    re.IGNORECASE,
)

_STATE_CHANGING_METHODS: frozenset[str] = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_AUTH_COOKIES: tuple[str, ...] = ("portfolio_admin_session", "__Host-jv_t")
_CSRF_EXEMPT_PREFIXES: tuple[str, ...] = (
    "/api/telegram/webhook",
    "/api/auth/google/callback",
    "/api/health",
)
_DEV_HOSTS: frozenset[str] = frozenset({"localhost", "127.0.0.1", "::1"})


def _origin_host(raw: str) -> str | None:
    if not raw or not raw.strip():
        return None
    try:
        host = urlsplit(raw.strip()).hostname
        return host.lower() if host else None
    except ValueError:
        return None


class CsrfOriginMiddleware(BaseHTTPMiddleware):
    """Verify Origin/Referer matches allowed hosts on cookie-authenticated mutations."""

    async def dispatch(
        self,
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        if request.method not in _STATE_CHANGING_METHODS:
            return await call_next(request)
        path = request.url.path
        if any(path.startswith(prefix) for prefix in _CSRF_EXEMPT_PREFIXES):
            return await call_next(request)
        if not any(cookie in request.cookies for cookie in _AUTH_COOKIES):
            return await call_next(request)
        # Skip only when an explicit non-cookie bearer header authenticates the call.
        if request.headers.get("authorization", "").lower().startswith("bearer "):
            return await call_next(request)

        source_url = request.headers.get("origin") or request.headers.get("referer") or ""
        if not source_url:
            # Allow internal server-to-server requests that pass no browser Origin/Referer.
            return await call_next(request)

        source_host = _origin_host(source_url)
        from app.core.config import get_settings

        settings = get_settings()
        allowed_hosts = {
            h.strip().lower()
            for h in (
                settings.public_host,
                settings.jarvis_host,
                request.headers.get("x-forwarded-host", "").split(",")[0].split(":")[0],
                request.headers.get("host", "").split(":")[0],
            )
            if h and h.strip()
        }
        if settings.node_env != "production":
            allowed_hosts.update(_DEV_HOSTS)

        if source_host is None or source_host not in allowed_hosts:
            return JSONResponse(
                status_code=403,
                content={
                    "error": {
                        "code": "CSRF_ORIGIN_MISMATCH",
                        "message": "Request origin does not match an allowed host.",
                    }
                },
            )
        return await call_next(request)


class RequestIdMiddleware(BaseHTTPMiddleware):
    async def dispatch(
        self,
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        request_id = request.headers.get("x-request-id", "").strip() or uuid.uuid4().hex[:16]
        request.state.request_id = request_id
        response = await call_next(request)
        response.headers["X-Request-Id"] = request_id
        return response


class RedactingAccessLogFilter(logging.Filter):
    """Strip OAuth codes and bearer material from uvicorn access lines."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
        except Exception:
            return True
        redacted = _SENSITIVE_QUERY.sub(r"\1=[REDACTED]", msg)
        if redacted != msg:
            record.msg = redacted
            record.args = ()
        return True
