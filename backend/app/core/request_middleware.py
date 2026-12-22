"""Request correlation IDs and safe access-log redaction."""

from __future__ import annotations

import logging
import re
import uuid
from collections.abc import Awaitable, Callable

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

_SENSITIVE_QUERY = re.compile(
    r"(code|state|access_token|refresh_token|token|api_key|api-key)=([^&\s]+)",
    re.IGNORECASE,
)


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
