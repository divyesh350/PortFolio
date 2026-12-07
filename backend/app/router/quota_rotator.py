"""
File: quota_rotator.py
Description: Proactive 85% TPM/RPM/RPD/TPD quota tracking, balanced ranking, and DB hydration.

Responsibilities:
    - Define per-model rate/token ceilings (`MODEL_QUOTA_LIMITS`) across all v11 providers.
    - Track live usage counters in Redis (`jarvis:quota:{tpm,rpm,rpd,tpd}:<provider>:<model>:<bucket>`).
    - Proactively rotate past candidates hitting >= 85% headroom before 429 errors occur.
    - Rank eligible candidates by lowest quota pressure (`rank_balanced_candidates`).
    - Hydrate daily RPD/TPD counters from `LlmUsageLog` on process startup.

Dependencies:
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import contextlib
import logging
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

QUOTA_ROTATION_THRESHOLD = 0.85
_IST = timezone(timedelta(hours=5, minutes=30))
_LOCAL_QUOTAS: dict[str, tuple[int, float]] = {}


@dataclass(frozen=True, slots=True)
class ModelQuotaLimits:
    """Per-model rate and token limits across minute and daily windows."""

    tpm_limit: int | None
    rpm_limit: int | None
    rpd_limit: int | None
    tpd_limit: int | None


MODEL_QUOTA_LIMITS: dict[str, ModelQuotaLimits] = {
    "groq:openai/gpt-oss-120b": ModelQuotaLimits(8000, 30, 1000, 200000),
    "groq:openai/gpt-oss-20b": ModelQuotaLimits(8000, 30, 1000, 200000),
    "groq:qwen/qwen3.8-27b": ModelQuotaLimits(6000, 30, 1000, 200000),
    "groq:llama-3.1-8b-instant": ModelQuotaLimits(6000, 30, 14400, 500000),
    "gemini:gemini-4-hydrogen": ModelQuotaLimits(250000, 10, 500, 2000000),
    "gemini:gemini-2.5-flash": ModelQuotaLimits(250000, 10, 250, 2000000),
    "gemini:gemini-2.5-flash-lite": ModelQuotaLimits(250000, 15, 1000, 2000000),
    "mistral:mistral-small-2603": ModelQuotaLimits(500000, 60, 10000, 5000000),
    "openrouter:openrouter/free": ModelQuotaLimits(None, 20, 200, None),
    # v11 expanded providers
    "nvidia:nemotron-3-ultra-550b-a55b": ModelQuotaLimits(100000, 40, 2000, None),
    "nvidia:deepseek-v4.1-flash": ModelQuotaLimits(100000, 40, 2000, None),
    "cloudflare:@cf/meta/llama-4-scout-17b-16e-instruct": ModelQuotaLimits(None, 60, 10000, None),
    "cloudflare:@cf/google/gemma-4-26b-a4b-it": ModelQuotaLimits(None, 60, 10000, None),
    "kilo:nemotron-3.5-lightning:free": ModelQuotaLimits(None, 30, 1000, None),
    "local_llm:local-cpu": ModelQuotaLimits(None, None, None, None),
}


def estimate_request_tokens(messages: list[dict[str, str]]) -> int:
    """Roughly estimate prompt tokens (~4 chars/token + message framing)."""
    chars = sum(len(str(m.get("content", ""))) for m in messages)
    return max(32, chars // 4 + len(messages) * 8)


def _minute_bucket(now: datetime) -> str:
    return now.astimezone(_IST).strftime("%Y-%m-%dT%H:%M")


def _day_bucket(now: datetime) -> str:
    return now.astimezone(_IST).strftime("%Y-%m-%d")


async def _get_counter(redis_client: Redis | None, key: str) -> int:
    if redis_client is not None:
        try:
            val = await redis_client.get(key)
            return int(val or 0)
        except (RedisError, OSError, ValueError):
            pass
    entry = _LOCAL_QUOTAS.get(key)
    if entry and entry[1] > time.monotonic():
        return entry[0]
    return 0


async def _incr_counter(redis_client: Redis | None, key: str, delta: int, ttl_sec: int) -> None:
    now = time.monotonic()
    prev = _LOCAL_QUOTAS.get(key)
    cur_val = prev[0] if (prev and prev[1] > now) else 0
    _LOCAL_QUOTAS[key] = (cur_val + delta, now + ttl_sec)
    if redis_client is not None:
        try:
            pipe = redis_client.pipeline()
            pipe.incrby(key, delta)
            pipe.expire(key, ttl_sec)
            await pipe.execute()
        except (RedisError, OSError):
            pass


async def get_candidate_utilization_ratio(
    redis_client: Redis | None,
    provider: str,
    model: str,
    estimated_tokens: int,
) -> tuple[float, float, str]:
    """Return `(current_used_ratio, projected_ratio_with_inc, blocking_metric_or_ok)`."""
    limits = MODEL_QUOTA_LIMITS.get(f"{provider}:{model}")
    if limits is None:
        return 0.0, 0.0, "ok"

    now = datetime.now(UTC)
    mb = _minute_bucket(now)
    db = _day_bucket(now)
    max_used_ratio = 0.0
    max_proj_ratio = 0.0
    blocking = "ok"

    checks = [
        ("tpm", limits.tpm_limit, f"jarvis:quota:tpm:{provider}:{model}:{mb}", estimated_tokens),
        ("rpm", limits.rpm_limit, f"jarvis:quota:rpm:{provider}:{model}:{mb}", 1),
        ("rpd", limits.rpd_limit, f"jarvis:quota:rpd:{provider}:{model}:{db}", 1),
        ("tpd", limits.tpd_limit, f"jarvis:quota:tpd:{provider}:{model}:{db}", estimated_tokens),
    ]
    for metric, limit, key, inc in checks:
        if limit is None or limit <= 0:
            continue
        used = await _get_counter(redis_client, key)
        max_used_ratio = max(max_used_ratio, used / limit)
        proj_ratio = (used + inc) / limit
        max_proj_ratio = max(max_proj_ratio, proj_ratio)
        if proj_ratio >= QUOTA_ROTATION_THRESHOLD and blocking == "ok":
            blocking = f"{metric}_headroom"
    return max_used_ratio, max_proj_ratio, blocking


async def has_quota_headroom(
    redis_client: Redis | None,
    provider: str,
    model: str,
    estimated_tokens: int,
) -> tuple[bool, str]:
    """Return `(True, 'ok')` if candidate is below 85% across all tracked windows."""
    _, proj_ratio, blocking = await get_candidate_utilization_ratio(
        redis_client, provider, model, estimated_tokens
    )
    return proj_ratio < QUOTA_ROTATION_THRESHOLD, blocking


async def rank_balanced_candidates[T](
    redis_client: Redis | None,
    candidates: list[T],
    estimated_tokens: int,
    *,
    preserve_primary: bool = True,
) -> list[T]:
    """Sort candidates below 85% cap; preserve cascade order among unused candidates."""
    scored: list[tuple[int, float, int, T]] = []
    for idx, cand in enumerate(candidates):
        provider = str(getattr(cand, "provider", ""))
        model = str(getattr(cand, "model", ""))
        used_ratio, proj_ratio, _ = await get_candidate_utilization_ratio(
            redis_client, provider, model, estimated_tokens
        )
        if proj_ratio >= QUOTA_ROTATION_THRESHOLD:
            continue
        bucket = 0 if (preserve_primary and idx == 0 and used_ratio < 0.65) else 1
        scored.append((bucket, round(used_ratio, 3), idx, cand))

    scored.sort(key=lambda item: (item[0], item[1], item[2]))
    return [item[3] for item in scored]


async def record_model_quota_usage(
    redis_client: Redis | None,
    provider: str,
    model: str,
    total_tokens: int,
) -> None:
    """Increment live TPM/RPM/RPD/TPD counters after a completion."""
    now = datetime.now(UTC)
    mb = _minute_bucket(now)
    db = _day_bucket(now)
    tok = max(1, int(total_tokens))
    await _incr_counter(redis_client, f"jarvis:quota:tpm:{provider}:{model}:{mb}", tok, 120)
    await _incr_counter(redis_client, f"jarvis:quota:rpm:{provider}:{model}:{mb}", 1, 120)
    await _incr_counter(redis_client, f"jarvis:quota:rpd:{provider}:{model}:{db}", 1, 172800)
    await _incr_counter(redis_client, f"jarvis:quota:tpd:{provider}:{model}:{db}", tok, 172800)


async def hydrate_quota_counters_from_db(
    db: AsyncSession,
    redis_client: Redis | None,
) -> int:
    """Hydrate today's IST RPD/TPD usage counters from `LlmUsageLog` on startup."""
    day_ist = _day_bucket(datetime.now(UTC))
    hydrated = 0
    try:
        rows = (
            await db.execute(
                text(
                    """
                    SELECT provider, model,
                           COUNT(*)::int AS reqs,
                           COALESCE(SUM("totalTokens"), 0)::int AS tokens
                    FROM "LlmUsageLog"
                    WHERE TO_CHAR(("createdAt" AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') = :day_ist
                    GROUP BY provider, model
                    """
                ),
                {"day_ist": day_ist},
            )
        ).fetchall()
        for row in rows:
            rpd_key = f"jarvis:quota:rpd:{row.provider}:{row.model}:{day_ist}"
            tpd_key = f"jarvis:quota:tpd:{row.provider}:{row.model}:{day_ist}"
            _LOCAL_QUOTAS[rpd_key] = (int(row.reqs), time.monotonic() + 86400)
            _LOCAL_QUOTAS[tpd_key] = (int(row.tokens), time.monotonic() + 86400)
            if redis_client is not None:
                with contextlib.suppress(RedisError, OSError):
                    await redis_client.set(rpd_key, int(row.reqs), ex=172800)
                    await redis_client.set(tpd_key, int(row.tokens), ex=172800)
            hydrated += 1
    except (SQLAlchemyError, OSError) as exc:
        logger.debug("Quota hydration skipped: %s", exc)
    return hydrated
