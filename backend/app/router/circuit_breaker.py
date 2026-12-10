"""
File: circuit_breaker.py
Description: Redis-backed LLM/TTS cooldown circuit breaker with local fallback.

Responsibilities:
    - Track per-(provider, model) cooldowns (`30s`, `60s`, `3600s`, or LA midnight for RPD).
    - Track schema breakers and expose `is_cooling_down()` / `set_cooldown()` helpers.

Dependencies:
    - redis.asyncio

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import contextlib
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.core.utils import get_current_tenant_id, redis_get_str, redis_set_str

_LOCAL_COOLDOWNS: dict[str, float] = {}
_LA_TZ = ZoneInfo("America/Los_Angeles")


def get_cooldown_key(provider: str, model: str, tenant_id: str | None = None) -> str:
    """Build tenant-namespaced Redis cooldown key (`t:{tid}:cooldown:{provider}:{model}`)."""
    tid = (tenant_id if tenant_id is not None else get_current_tenant_id()).strip() or "default"
    if tid == "default" and tenant_id is None:
        return f"jarvis:cooldown:{provider}:{model}"
    return f"t:{tid}:cooldown:{provider}:{model}"


def seconds_until_la_midnight(now: datetime | None = None) -> int:
    """Compute seconds until next Pacific midnight for daily RPD reset."""
    current = (now or datetime.now(_LA_TZ)).astimezone(_LA_TZ)
    next_day = (current + timedelta(days=1)).replace(hour=0, minute=0, second=5, microsecond=0)
    return max(60, int((next_day - current).total_seconds()))


def calculate_cooldown_seconds(status_code: int, error_message: str = "") -> int:
    """Determine cooldown duration based on HTTP status and quota message."""
    lower = error_message.lower()
    if status_code == 429 and ("daily" in lower or "rpd" in lower or "per day" in lower):
        return seconds_until_la_midnight()
    if status_code in (401, 403):
        return 3600
    if status_code == 429:
        return 60
    if status_code >= 500:
        return 30
    return 45


async def is_cooling_down(
    redis_client: Redis | None,
    key: str,
) -> bool:
    """Check whether a cooldown key is active in Redis or process-local fallback."""
    now = time.monotonic()
    local_until = _LOCAL_COOLDOWNS.get(key)
    if local_until is not None:
        if local_until > now:
            return True
        _LOCAL_COOLDOWNS.pop(key, None)

    if redis_client is not None:
        return (await redis_get_str(redis_client, key)) is not None
    return False


async def set_cooldown(
    redis_client: Redis | None,
    key: str,
    seconds: int,
    reason: str = "rate_limit",
) -> None:
    """Record cooldown in both process-local cache and Redis."""
    ttl = max(5, int(seconds))
    _LOCAL_COOLDOWNS[key] = time.monotonic() + ttl
    await redis_set_str(redis_client, key, reason, ex=ttl)


async def clear_cooldowns(redis_client: Redis | None, keys: list[str] | None = None) -> int:
    """Clear tracked cooldowns for admin reset."""
    cleared = 0
    if keys:
        for k in keys:
            if _LOCAL_COOLDOWNS.pop(k, None) is not None:
                cleared += 1
        if redis_client is not None:
            with contextlib.suppress(RedisError, OSError):
                cleared += int(await redis_client.delete(*keys))
    else:
        cleared = len(_LOCAL_COOLDOWNS)
        _LOCAL_COOLDOWNS.clear()
        if redis_client is not None:
            with contextlib.suppress(RedisError, OSError):
                found = [k async for k in redis_client.scan_iter("jarvis:cooldown:*", count=200)]
                found.extend([k async for k in redis_client.scan_iter("t:*:cooldown:*", count=200)])
                if found:
                    cleared += int(await redis_client.delete(*found))
    return cleared
