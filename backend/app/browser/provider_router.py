"""
File: provider_router.py
Description: Hybrid v11 Browser Provider Router prioritizing `local_indian_ip` ($0 cost,
             Indian IP Playwright/Chromium) with automatic failover to `kernel`, `anchor`,
             and `browserless` on RAM pressure (> 80%), slot contention, blocks, or breakers.

Responsibilities:
    - Measure host memory usage percentage safely (`get_system_memory_usage_pct`).
    - Enforce `JarvisSettings.browserKillSwitch` before any session launch.
    - Respect local concurrency cap (`max 1` active local session on old CPUs),
      85% monthly cloud budget cutoff, and Redis circuit breakers.
    - Select optimal provider (`local_indian_ip` -> `kernel` -> `anchor` -> `browserless`).

Dependencies:
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_jarvis_settings, redis_get_str, redis_set_str
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    BrowserSiteConfig,
)
from app.services.secrets import resolve_secret

MAX_LOCAL_RAM_PERCENT = 80.0
MAX_LOCAL_CONCURRENT_SESSIONS = 1
CLOUD_BUDGET_CUTOFF_RATIO = 0.85

CLOUD_FALLBACK_ORDER: tuple[str, ...] = ("kernel", "anchor", "browserless")

PROVIDER_SECRET_MAP: dict[str, str] = {
    "kernel": "kernel_api_key",
    "anchor": "anchor_api_key",
    "browserless": "browserless_token",
}


class BrowserRouterError(RuntimeError):
    """Raised when no browser execution provider can safely run."""


@dataclass(frozen=True, slots=True)
class BrowserRouteDecision:
    """Result of provider routing decision for a `BrowserSession`."""

    provider: str
    reason: str
    execution_mode: str  # "cdp" | "remote_exec"


def get_system_memory_usage_pct() -> float:
    """Return host RAM utilization percentage from `/proc/meminfo` (Linux/Docker)."""
    meminfo = Path("/proc/meminfo")
    if not meminfo.exists():
        return 35.0
    try:
        total_kb = 0
        avail_kb = 0
        for line in meminfo.read_text(encoding="utf-8").splitlines():
            if line.startswith("MemTotal:"):
                total_kb = int(line.split()[1])
            elif line.startswith("MemAvailable:"):
                avail_kb = int(line.split()[1])
        if total_kb > 0:
            used_pct = ((total_kb - avail_kb) / total_kb) * 100.0
            return round(max(0.0, min(100.0, used_pct)), 1)
    except (OSError, ValueError, IndexError):
        return 35.0
    return 35.0


async def _is_provider_tripped(redis_client: Redis | None, provider: str) -> bool:
    return bool(await redis_get_str(redis_client, f"jarvis:browser:breaker:{provider}"))


async def mark_browser_provider_tripped(
    redis_client: Redis | None,
    provider: str,
    *,
    ttl_seconds: int = 900,
) -> None:
    """Open 15m Redis circuit breaker on a failing browser provider."""
    await redis_set_str(redis_client, f"jarvis:browser:breaker:{provider}", "1", ex=ttl_seconds)


async def _has_cloud_key(db: AsyncSession, provider: str) -> bool:
    secret_name = PROVIDER_SECRET_MAP.get(provider)
    if not secret_name:
        return False
    if await resolve_secret(db, secret_name):
        return True
    env_map = {
        "kernel": "KERNEL_API_KEY",
        "anchor": "ANCHOR_API_KEY",
        "browserless": "BROWSERLESS_TOKEN",
    }
    return bool((os.getenv(env_map.get(provider, "")) or "").strip())


async def select_browser_provider(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    site: str = "web",
    requested_provider: str | None = None,
    exclude_providers: set[str] | None = None,
    ram_usage_pct: float | None = None,
) -> BrowserRouteDecision:
    """Select optimal browser runtime honoring local Indian-IP priority & cloud fallbacks."""
    excluded = exclude_providers or set()
    settings = await get_jarvis_settings(db)
    if settings and settings.browserKillSwitch:
        raise BrowserRouterError("Browser automation kill switch is enabled in /admin/preferences.")

    site_cfg = (
        await db.execute(select(BrowserSiteConfig).where(BrowserSiteConfig.site == site.lower()))
    ).scalar_one_or_none()
    site_pin = requested_provider or (
        site_cfg.provider if site_cfg and site_cfg.provider != "browserless" else None
    )

    ram_pct = ram_usage_pct if ram_usage_pct is not None else get_system_memory_usage_pct()
    active_local = (
        await db.execute(
            select(func.count(BrowserSession.id)).where(
                BrowserSession.providerUsed == "local_indian_ip",
                BrowserSession.status.in_(["queued", "running", "paused", "takeover", "review"]),
            )
        )
    ).scalar_one() or 0

    # 1. Primary: Local Indian-IP Playwright Chromium ($0 cost)
    local_tripped = await _is_provider_tripped(redis_client, "local_indian_ip")
    if (
        "local_indian_ip" not in excluded
        and (not site_pin or site_pin == "local_indian_ip")
        and not local_tripped
        and ram_pct <= MAX_LOCAL_RAM_PERCENT
        and int(active_local) < MAX_LOCAL_CONCURRENT_SESSIONS
    ):
        return BrowserRouteDecision(
            provider="local_indian_ip",
            reason="Primary $0 local Indian-IP Playwright runtime selected",
            execution_mode="cdp",
        )

    # 2. Cloud Fallbacks: kernel -> anchor -> browserless
    provider_rows = (
        (
            await db.execute(
                select(BrowserProviderConfig).order_by(BrowserProviderConfig.priority.asc())
            )
        )
        .scalars()
        .all()
    )
    by_name = {r.provider: r for r in provider_rows}

    order = (
        [site_pin, *[p for p in CLOUD_FALLBACK_ORDER if p != site_pin]]
        if site_pin and site_pin in CLOUD_FALLBACK_ORDER
        else list(CLOUD_FALLBACK_ORDER)
    )
    now = datetime.now(UTC)

    for candidate in order:
        if candidate in excluded:
            continue
        if await _is_provider_tripped(redis_client, candidate):
            continue
        row = by_name.get(candidate)
        if row is not None:
            if not row.enabled:
                continue
            if row.breakerUntil and row.breakerUntil > now:
                continue
            if (
                row.monthlyBudgetMicros > 0
                and (row.spentMicros / row.monthlyBudgetMicros) >= CLOUD_BUDGET_CUTOFF_RATIO
            ):
                continue
        if not await _has_cloud_key(db, candidate):
            continue
        return BrowserRouteDecision(
            provider=candidate,
            reason=(
                f"Cloud fallback ({candidate}): local RAM={ram_pct}%, active_local={active_local}"
            ),
            execution_mode="remote_exec" if candidate == "kernel" else "cdp",
        )

    # Last-resort local allowance if no cloud keys are configured but RAM is under hard ceiling (<92%)
    if (
        "local_indian_ip" not in excluded
        and not local_tripped
        and ram_pct < 92.0
        and int(active_local) < 1
    ):
        return BrowserRouteDecision(
            provider="local_indian_ip",
            reason="Local Indian-IP runtime fallback (no cloud browser keys configured)",
            execution_mode="cdp",
        )

    raise BrowserRouterError(
        "No healthy browser runtime available (local RAM/concurrency cap reached and cloud providers unavailable or over 85% budget)."
    )


async def list_v11_provider_statuses(
    db: AsyncSession,
    redis_client: Redis | None,
) -> list[dict[str, Any]]:
    """Return status list covering `local_indian_ip` plus cloud providers."""
    ram_pct = get_system_memory_usage_pct()
    rows = (
        (
            await db.execute(
                select(BrowserProviderConfig).order_by(BrowserProviderConfig.priority.asc())
            )
        )
        .scalars()
        .all()
    )
    by_name = {r.provider: r for r in rows}

    statuses: list[dict[str, Any]] = [
        {
            "provider": "local_indian_ip",
            "label": "Local Indian-IP Chromium",
            "configured": True,
            "budgetUsedPct": 0,
            "spentMicros": 0,
            "monthlyBudgetMicros": 0,
            "lastLatencyMs": None,
            "breakerUntil": None,
            "ramUsagePct": ram_pct,
        }
    ]
    labels = {
        "kernel": "Kernel Cloud",
        "anchor": "Anchor Browser",
        "browserless": "Browserless v2",
    }
    for provider in CLOUD_FALLBACK_ORDER:
        row = by_name.get(provider)
        budget = row.monthlyBudgetMicros if row else 5000000
        spent = row.spentMicros if row else 0
        pct = round((spent / budget) * 100) if budget > 0 else 0
        statuses.append(
            {
                "provider": provider,
                "label": labels[provider],
                "configured": await _has_cloud_key(db, provider),
                "budgetUsedPct": pct,
                "spentMicros": spent,
                "monthlyBudgetMicros": budget,
                "lastLatencyMs": row.lastLatencyMs if row else None,
                "breakerUntil": row.breakerUntil.isoformat() if row and row.breakerUntil else None,
            }
        )
    return statuses
