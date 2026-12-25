"""Prompt-free LlmUsageEvent writers and empirical ranking helpers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import resolve_account_scope, stamp_scope
from app.db.models.workflow import LlmUsageEvent

TIER_COST_RANK = {"free": 0, "low_cost": 1, "flagship": 2}


@dataclass(slots=True)
class UsageStats:
    ok: int = 0
    err: int = 0
    latency_ms: float = 0.0


async def record_llm_usage_event(
    db: AsyncSession | None,
    *,
    provider: str,
    model: str,
    surface: str = "chat",
    latency_ms: int | None = None,
    status: str = "ok",
    prompt_tokens_est: int | None = None,
    prompt_tokens_actual: int | None = None,
    completion_tokens_actual: int | None = None,
    run_id: str | None = None,
    rate_limit_reason: str | None = None,
) -> LlmUsageEvent | None:
    if db is None:
        return None
    row = stamp_scope(
        LlmUsageEvent(
            surface=surface[:40],
            provider=provider[:80],
            model=model[:120],
            promptTokensEst=prompt_tokens_est,
            promptTokensActual=prompt_tokens_actual,
            completionTokensActual=completion_tokens_actual,
            latencyMs=latency_ms,
            rateLimitReason=rate_limit_reason,
            status=status[:40],
            runId=run_id,
        ),
        resolve_account_scope(),
    )
    try:
        nested = getattr(db, "begin_nested", None)
        if nested is None:
            db.add(row)
            await db.flush()
        else:
            async with nested():
                db.add(row)
                await db.flush()
    except Exception:
        return None
    return row


MIN_USAGE_SAMPLES = 3


def usage_sample_count(stats: Any) -> int:
    if stats is None:
        return 0
    return int(getattr(stats, "ok", 0) or 0) + int(getattr(stats, "err", 0) or 0)


def empirical_failure_penalty(stats: Any) -> float:
    ok_n = float(getattr(stats, "ok", 0) or 0)
    err_n = float(getattr(stats, "err", 0) or 0)
    total = ok_n + err_n
    if total < MIN_USAGE_SAMPLES:
        return 0.0
    fail_rate = err_n / total
    return fail_rate * 40.0


async def load_usage_metrics(
    db: AsyncSession | None,
) -> dict[tuple[str, str], UsageStats]:
    if db is None:
        return {}
    scope = resolve_account_scope()
    try:
        rows = (
            (
                await db.execute(
                    select(LlmUsageEvent)
                    .where(
                        LlmUsageEvent.tenantId == scope.tenant_id,
                        LlmUsageEvent.ownerId == scope.owner_id,
                    )
                    .order_by(LlmUsageEvent.createdAt.desc())
                    .limit(500)
                )
            )
            .scalars()
            .all()
        )
    except Exception:
        return {}
    grouped: dict[tuple[str, str], UsageStats] = {}
    latency_sum: dict[tuple[str, str], float] = {}
    latency_n: dict[tuple[str, str], int] = {}
    for row in rows:
        if getattr(row, "tenantId", scope.tenant_id) != scope.tenant_id:
            continue
        if getattr(row, "ownerId", scope.owner_id) != scope.owner_id:
            continue
        key = (str(row.provider), str(row.model))
        stats = grouped.setdefault(key, UsageStats())
        if str(row.status or "") == "ok":
            stats.ok += 1
            if row.latencyMs is not None:
                latency_sum[key] = latency_sum.get(key, 0.0) + float(row.latencyMs)
                latency_n[key] = latency_n.get(key, 0) + 1
        else:
            stats.err += 1
    for key, stats in grouped.items():
        count = latency_n.get(key, 0)
        stats.latency_ms = (latency_sum.get(key, 0.0) / count) if count else 0.0
    return grouped


def rank_eligible_models(
    candidates: list[Any],
    *,
    policy: str,
    usage: dict[tuple[str, str], Any] | None = None,
) -> list[Any]:
    metrics = usage or {}

    def sort_key(model: Any) -> tuple[int, float, int, float]:
        cost = 0 if policy == "best_quality" else TIER_COST_RANK.get(str(model.tier), 9)
        stats = metrics.get((model.provider, model.model_id))
        samples = usage_sample_count(stats)
        penalty = empirical_failure_penalty(stats) if samples >= MIN_USAGE_SAMPLES else 0.0
        quality = float(getattr(model, "quality_score", 0) or 0) - penalty
        unseen = 0 if samples >= MIN_USAGE_SAMPLES else 1
        return (cost, -quality, unseen, penalty)

    return sorted(candidates, key=sort_key)


def summarize_provider_health(
    usage: dict[tuple[str, str], UsageStats],
) -> list[dict[str, Any]]:
    by_provider: dict[str, UsageStats] = {}
    for (provider, _model), stats in usage.items():
        bucket = by_provider.setdefault(provider, UsageStats())
        bucket.ok += stats.ok
        bucket.err += stats.err
        total = bucket.ok + bucket.err
        if total:
            bucket.latency_ms = (
                (bucket.latency_ms * (total - (stats.ok + stats.err)))
                + stats.latency_ms * (stats.ok + stats.err)
            ) / total
    rows: list[dict[str, Any]] = []
    for provider, stats in sorted(by_provider.items()):
        total = stats.ok + stats.err
        rows.append(
            {
                "provider": provider,
                "ok": stats.ok,
                "err": stats.err,
                "latencyMs": round(stats.latency_ms, 1),
                "healthy": total == 0 or (stats.ok / total) >= 0.7,
            }
        )
    return rows
