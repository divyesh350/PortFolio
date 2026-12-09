"""
File: auth.py
Description: FastAPI authentication dependencies, Redis-backed rate limiting, and Bearer guards.

Responsibilities:
    - Extract and verify `portfolio_admin_session` cookie (matching v10 proxy.ts & session.ts).
    - Provide `require_admin` dependency returning 401 when unauthenticated.
    - Provide `require_runner_bearer` dependency verifying `job_runner_token` via `timingSafeEqual`.
    - Enforce fixed-window rate limits via local Redis (`INCR` + `PEXPIRE`) with memory fallback.

Dependencies:
    - fastapi
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import time
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import (
    SESSION_COOKIE_NAME,
    AdminSessionPayload,
    verify_bearer_secret,
    verify_session_token,
)
from app.core.utils import set_current_tenant_id
from app.db.session import get_db_session
from app.services.secrets import resolve_secret

_LOCAL_RATE_STORE: dict[str, tuple[int, float]] = {}
_MAX_LOCAL_RATE_KEYS = 2000


def get_trusted_client_ip(request: Request) -> str:
    """Extract client IP from Cloudflare / Caddy forwarded headers."""
    cf_ip = request.headers.get("cf-connecting-ip")
    if cf_ip and cf_ip.strip():
        return cf_ip.strip()
    xff = request.headers.get("x-forwarded-for")
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    real_ip = request.headers.get("x-real-ip")
    if real_ip and real_ip.strip():
        return real_ip.strip()
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


async def check_distributed_rate_limit(
    request: Request,
    key: str,
    limit: int = 5,
    window_ms: int = 15 * 60 * 1000,
) -> tuple[bool, int]:
    """Enforce fixed-window rate limit using Redis `INCR`+`PEXPIRE` with memory fallback."""
    redis_client = getattr(request.app.state, "redis", None)
    redis_key = f"jarvis:ratelimit:{key}"
    if redis_client is not None:
        try:
            count = int(await redis_client.incr(redis_key))
            if count == 1:
                await redis_client.pexpire(redis_key, window_ms)
            remaining = max(0, limit - count)
            return count <= limit, remaining
        except (RedisError, OSError):
            pass

    now = time.monotonic() * 1000.0
    if len(_LOCAL_RATE_STORE) >= _MAX_LOCAL_RATE_KEYS:
        expired = [k for k, (_, reset_at) in _LOCAL_RATE_STORE.items() if reset_at <= now]
        for k in expired:
            _LOCAL_RATE_STORE.pop(k, None)
        if len(_LOCAL_RATE_STORE) >= _MAX_LOCAL_RATE_KEYS:
            _LOCAL_RATE_STORE.clear()

    entry = _LOCAL_RATE_STORE.get(redis_key)
    if entry is None or entry[1] <= now:
        _LOCAL_RATE_STORE[redis_key] = (1, now + window_ms)
        return True, max(0, limit - 1)

    new_count = entry[0] + 1
    _LOCAL_RATE_STORE[redis_key] = (new_count, entry[1])
    return new_count <= limit, max(0, limit - new_count)


async def get_current_admin(request: Request) -> AdminSessionPayload | None:
    """Return decoded AdminSessionPayload from `portfolio_admin_session` cookie, or None."""
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    secret = get_settings().auth_secret or None
    session = verify_session_token(token, secret_override=secret)
    if session is not None:
        set_current_tenant_id(session.tenant_id)
    return session


async def require_admin(
    session: Annotated[AdminSessionPayload | None, Depends(get_current_admin)],
) -> AdminSessionPayload:
    """FastAPI dependency enforcing authenticated admin session (HTTP 401 otherwise)."""
    if session is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
        )
    return session


async def require_runner_or_admin(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> str:
    """Allow either admin session cookie OR valid `job_runner_token` Bearer header."""
    admin = await get_current_admin(request)
    if admin is not None:
        return f"admin:{admin.sub}"

    auth_header = request.headers.get("authorization")
    if auth_header and auth_header.startswith("Bearer "):
        expected = await resolve_secret(db, "job_runner_token")
        if verify_bearer_secret(auth_header, expected):
            return "runner:bearer"

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Unauthorized",
    )
