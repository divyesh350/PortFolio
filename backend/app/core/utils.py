"""
File: utils.py
Description: Shared lightweight DRY helpers for FastAPI request state, Redis operations,
             singleton `JarvisSettings` access, and cached ARQ job enqueueing.

Responsibilities:
    - Provide `get_redis(request)` dependency/extractor replacing repeated `_redis` helpers.
    - Provide fail-open `redis_get_str`, `redis_set_str`, `redis_delete`, and `redis_incr`.
    - Provide `get_jarvis_settings(db, create_if_missing=False)` singleton helper.
    - Maintain a per-loop reusable ARQ Redis pool (`enqueue_arq_job`) for fast enqueueing.

Dependencies:
    - arq
    - fastapi
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import contextlib
import re
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

import httpx
from arq import create_pool
from arq.connections import ArqRedis, RedisSettings
from fastapi import Request
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.jarvis import JarvisSettings

_ARQ_POOLS: dict[int, ArqRedis] = {}
_HTTP_CLIENTS: dict[int, httpx.AsyncClient] = {}
CURRENT_TENANT_ID: ContextVar[str] = ContextVar("current_tenant_id", default="default")
CURRENT_OWNER_ID: ContextVar[str] = ContextVar("current_owner_id", default="default")
DEFAULT_ASSISTANT_NAME = "JARVIS"
ASSISTANT_NAME_MIN_LENGTH = 1
ASSISTANT_NAME_MAX_LENGTH = 24
MAX_TURN_CHARS = 24_000
MAX_TURN_UTF8_BYTES = 120_000
WARN_PASTE_CHARS = 12_000
IMPORT_CHUNK_CHARS = 8_000
MAX_IMPORT_BYTES = 500_000
MAX_IMPORT_CHUNKS = 40
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
_HTML_TAG_RE = re.compile(r"<[^>]*>")
_WHITESPACE_RE = re.compile(r"\s+")


@dataclass(frozen=True, slots=True)
class AccountScope:
    """Isolated owner + workspace scope attached to every DB read, write, cache key, and stream."""

    tenant_id: str = "default"
    owner_id: str = "default"


@contextmanager
def account_context(tenant_id: str, owner_id: str):
    """Workers have no authenticated request. Restore scope even on cancellation."""
    if not tenant_id or not owner_id:
        raise ValueError("Account required")
    tenant_token = CURRENT_TENANT_ID.set(tenant_id)
    owner_token = CURRENT_OWNER_ID.set(owner_id)
    try:
        yield
    finally:
        CURRENT_OWNER_ID.reset(owner_token)
        CURRENT_TENANT_ID.reset(tenant_token)


def owned(model: Any, scope: AccountScope | None = None):
    resolved = scope or resolve_account_scope()
    return (
        model.tenantId == resolved.tenant_id,
        model.ownerId == resolved.owner_id,
        model.quarantineReason.is_(None),
    )


def stamp_scope(row: Any, scope: AccountScope | None = None) -> Any:
    """Set tenantId and ownerId from the current account. Leave quarantineReason unchanged."""
    resolved = scope or resolve_account_scope()
    row.tenantId = resolved.tenant_id
    row.ownerId = resolved.owner_id
    return row


def owned_or_legacy_owner(model: Any, scope: AccountScope | None = None):
    """Danger Zone only: owned rows plus leftover rows for this tenant."""
    resolved = scope or resolve_account_scope()
    return (
        model.tenantId == resolved.tenant_id,
        or_(
            model.ownerId == resolved.owner_id,
            model.ownerId.is_(None),
            model.quarantineReason.is_not(None),
        ),
    )


def resolve_account_scope(admin: Any | None = None) -> AccountScope:
    """Derive strict `(tenant_id, owner_id)` scope from an authenticated session payload.

    Legacy single-owner password logins (`sub="admin"`, `role="owner"`, `tenant_id="default"`)
    map to `owner_id="default"` so pre-upgrade rows stay accessible without leaking across
    distinct accounts (`sub` values).
    """
    if admin is None:
        return AccountScope(
            tenant_id=get_current_tenant_id(),
            owner_id=get_current_owner_id(),
        )
    raw_tid = getattr(admin, "tenant_id", None) or "default"
    tid = str(raw_tid).strip() or "default"
    raw_sub = getattr(admin, "sub", None)
    role = str(getattr(admin, "role", "") or "").strip().lower()
    email = str(getattr(admin, "email", "") or "").strip().lower()
    if tid == "default" and role == "owner":
        from app.core.config import get_settings

        admin_email = get_settings().admin_email.strip().lower()
        if raw_sub == "admin" or (admin_email and email == admin_email):
            oid = "default"
        elif isinstance(raw_sub, str) and raw_sub.strip():
            oid = raw_sub.strip()
        else:
            oid = "default"
    elif isinstance(raw_sub, str) and raw_sub.strip():
        oid = raw_sub.strip()
    else:
        oid = "default"
    return AccountScope(tenant_id=tid, owner_id=oid)


def get_current_owner_id() -> str:
    """Return the active owner ID from contextvars (defaults to 'default')."""
    oid = CURRENT_OWNER_ID.get()
    return oid.strip() if isinstance(oid, str) and oid.strip() else "default"


def set_current_owner_id(owner_id: str | None) -> Any:
    """Bind owner_id into CURRENT_OWNER_ID and return the ContextVar reset token."""
    oid = (owner_id or "default").strip() or "default"
    return CURRENT_OWNER_ID.set(oid)


def scope_redis_key(scope: AccountScope | None, suffix: str) -> str:
    """Prefix any Redis key with `t:{tenantId}:u:{ownerId}:` for strict account isolation."""
    active = (
        scope
        if scope is not None
        else AccountScope(
            tenant_id=get_current_tenant_id(),
            owner_id=get_current_owner_id(),
        )
    )
    clean_suffix = suffix.lstrip(":")
    prefix = f"t:{active.tenant_id}:u:{active.owner_id}:"
    if clean_suffix.startswith(prefix):
        return clean_suffix
    return f"{prefix}{clean_suffix}"


def get_current_tenant_id() -> str:
    """Return the active tenant ID from contextvars (defaults to 'default')."""
    tid = CURRENT_TENANT_ID.get()
    return tid.strip() if isinstance(tid, str) and tid.strip() else "default"


def set_current_tenant_id(tenant_id: str | None) -> Any:
    """Bind tenant_id into CURRENT_TENANT_ID and return the ContextVar reset token."""
    tid = (tenant_id or "default").strip() or "default"
    return CURRENT_TENANT_ID.set(tid)


def tenant_redis_key(tenant_id: str | None, suffix: str) -> str:
    """Prefix any Redis key with `t:{tenantId}:` for strict multi-tenant namespace isolation."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    clean_suffix = suffix.lstrip(":")
    if clean_suffix.startswith(f"t:{tid}:"):
        return clean_suffix
    return f"t:{tid}:{clean_suffix}"


def strip_assistant_name_unsafe_chars(raw: str) -> str:
    """Strip control characters, HTML tags/angle brackets, and normalize whitespace."""
    cleaned = _CONTROL_CHAR_RE.sub("", raw)
    cleaned = _HTML_TAG_RE.sub("", cleaned)
    cleaned = cleaned.replace("<", "").replace(">", "")
    return _WHITESPACE_RE.sub(" ", cleaned).strip()


def validate_assistant_name_input(raw: Any) -> str:
    """Validate and sanitize an explicit assistant display name (1-24 clean characters)."""
    if not isinstance(raw, str):
        raise ValueError("Assistant name must be 1 to 24 characters.")
    cleaned = strip_assistant_name_unsafe_chars(raw)
    if len(cleaned) < ASSISTANT_NAME_MIN_LENGTH:
        raise ValueError("Assistant name must be 1 to 24 characters.")
    if len(cleaned) > ASSISTANT_NAME_MAX_LENGTH:
        raise ValueError(f"Assistant name must be {ASSISTANT_NAME_MAX_LENGTH} characters or fewer.")
    return cleaned


def resolve_assistant_name(source: Any = None) -> str:
    """Resolve the active assistant display name from settings or string, defaulting to JARVIS."""
    candidate = source.assistantName if hasattr(source, "assistantName") else source
    if not isinstance(candidate, str):
        return DEFAULT_ASSISTANT_NAME
    cleaned = strip_assistant_name_unsafe_chars(candidate)
    if not cleaned:
        return DEFAULT_ASSISTANT_NAME
    return cleaned[:ASSISTANT_NAME_MAX_LENGTH].strip() or DEFAULT_ASSISTANT_NAME


def format_assistant_identity_directive(assistant_name: Any = None) -> str:
    """Return the canonical identity directive prepended to prompts."""
    resolved = resolve_assistant_name(assistant_name)
    return (
        f"Your display name is {resolved}. "
        f"Always refer to yourself as {resolved} when asked your name."
    )


def interpolate_assistant_name(text: str, assistant_name: Any = None) -> str:
    """Interpolate {{ASSISTANT_NAME}} tokens using the resolved assistant display name."""
    if not text:
        return ""
    resolved = resolve_assistant_name(assistant_name)
    return text.replace("{{ASSISTANT_NAME}}", resolved)


def get_redis(request: Request) -> Redis | None:
    """Return the shared app-level Redis client attached during lifespan, or `None`."""
    return getattr(request.app.state, "redis", None)


async def redis_get_str(redis_client: Redis | None, key: str) -> str | None:
    """Safely fetch a string key from Redis, normalizing bytes and failing open."""
    if redis_client is None or not key:
        return None
    with contextlib.suppress(RedisError, OSError):
        raw = await redis_client.get(key)
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="ignore")
        if isinstance(raw, str):
            trimmed = raw.strip()
            return trimmed if trimmed else None
    return None


async def redis_set_str(
    redis_client: Redis | None,
    key: str,
    value: str,
    *,
    ex: int | None = None,
) -> bool:
    """Safely store a string value in Redis with optional TTL, failing open."""
    if redis_client is None or not key:
        return False
    with contextlib.suppress(RedisError, OSError):
        await redis_client.set(key, value, ex=ex)
        return True
    return False


async def redis_delete(redis_client: Redis | None, *keys: str) -> None:
    """Safely delete one or more keys from Redis, failing open."""
    if redis_client is None or not keys:
        return
    with contextlib.suppress(RedisError, OSError):
        await redis_client.delete(*keys)


async def redis_incr(
    redis_client: Redis | None,
    key: str,
    amount: int = 1,
    *,
    ex: int | None = None,
) -> int | None:
    """Safely increment an integer counter in Redis with optional TTL."""
    if redis_client is None or not key:
        return None
    with contextlib.suppress(RedisError, OSError):
        val = (
            await redis_client.incr(key) if amount == 1 else await redis_client.incrby(key, amount)
        )
        if ex is not None:
            await redis_client.expire(key, ex)
        return int(val)
    return None


async def get_jarvis_settings(
    db: AsyncSession,
    *,
    create_if_missing: bool = False,
    tenant_id: str | None = None,
) -> JarvisSettings | None:
    """Load the singleton `JarvisSettings` row, optionally staging one."""
    from uuid import uuid4

    scope = resolve_account_scope()
    if tenant_id and tenant_id != scope.tenant_id:
        raise ValueError("Tenant mismatch")
    row = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings, scope)))
    ).scalar_one_or_none()
    if row is None and create_if_missing:
        row = JarvisSettings(
            id="singleton" if scope == AccountScope() else uuid4().hex,
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
        )
        db.add(row)
    return row


async def enqueue_arq_job(job_name: str, *args: Any) -> bool:
    """Enqueue an ARQ background job using a cached per-loop connection pool."""
    try:
        loop_id = id(asyncio.get_running_loop())
        pool = _ARQ_POOLS.get(loop_id)
        if pool is None:
            pool = await create_pool(RedisSettings.from_dsn(get_settings().redis_url))
            _ARQ_POOLS[loop_id] = pool
        await pool.enqueue_job(job_name, *args)
        return True
    except (RedisError, OSError, RuntimeError, ValueError):
        _ARQ_POOLS.clear()
        return False


async def close_arq_pools() -> None:
    """Close cached ARQ producer pools cleanly during application shutdown."""
    pools = list(_ARQ_POOLS.values())
    _ARQ_POOLS.clear()
    for pool in pools:
        with contextlib.suppress(RedisError, OSError, RuntimeError):
            await pool.aclose()


def get_http_client() -> httpx.AsyncClient:
    """Return a shared per-event-loop `httpx.AsyncClient` for LLM, research, STT, and TTS I/O."""
    loop_id = id(asyncio.get_running_loop())
    client = _HTTP_CLIENTS.get(loop_id)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(35.0, connect=10.0),
            limits=httpx.Limits(max_connections=100, max_keepalive_connections=30),
        )
        _HTTP_CLIENTS[loop_id] = client
    return client


async def close_http_clients() -> None:
    """Close all shared `httpx.AsyncClient` pools cleanly during shutdown."""
    clients = list(_HTTP_CLIENTS.values())
    _HTTP_CLIENTS.clear()
    for client in clients:
        with contextlib.suppress(httpx.HTTPError, OSError, RuntimeError):
            if not client.is_closed:
                await client.aclose()
