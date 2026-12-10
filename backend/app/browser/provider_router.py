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

import asyncio
import os
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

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
WORKER_HEARTBEAT_KEY = "jarvis:worker:heartbeat"
PREFLIGHT_TIMEOUT_SECONDS = 0.5

CLOUD_FALLBACK_ORDER: tuple[str, ...] = ("kernel", "anchor", "browserless")

PROVIDER_SECRET_MAP: dict[str, str] = {
    "kernel": "kernel_api_key",
    "anchor": "anchor_api_key",
    "browserless": "browserless_token",
}


class BrowserRouterError(RuntimeError):
    """Raised when no browser execution provider can safely run."""


class BrowserPreflightError(RuntimeError):
    """Structured diagnostic error raised during browser launch pre-flight checks."""

    def __init__(
        self,
        *,
        code: str,
        title: str,
        explanation: str,
        status_code: int = 503,
        remediation_action: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(explanation)
        self.code = code
        self.title = title
        self.explanation = explanation
        self.status_code = status_code
        self.remediation_action = remediation_action

    def to_diagnostic(self) -> dict[str, Any]:
        """Serialize diagnostic payload compatible with `error_diagnostic` SSE & JSON."""
        payload: dict[str, Any] = {
            "code": self.code,
            "title": self.title,
            "explanation": self.explanation,
        }
        if self.remediation_action is not None:
            payload["remediationAction"] = self.remediation_action
        return payload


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


async def preflight_browser_launch(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    url: str,
    site: str | None = None,
    requested_provider: str | None = None,
) -> BrowserRouteDecision:
    """Run <=500ms SSRF, kill-switch, concurrency, and worker-heartbeat pre-flight checks."""
    from app.browser.session_manager import validate_safe_target_url_async

    try:
        safe_url = await validate_safe_target_url_async(url)
    except ValueError as exc:
        raise BrowserPreflightError(
            code="BROWSER_SSRF_BLOCKED",
            title="Blocked Unsafe Browser Target",
            explanation=str(exc),
            status_code=400,
            remediation_action={
                "label": "Check Browser Settings",
                "type": "navigate",
                "route": "/admin/settings",
            },
        ) from exc

    resolved_site = (site or urlparse(safe_url).hostname or "web").lower()

    settings = await get_jarvis_settings(db)
    if settings and settings.browserKillSwitch:
        raise BrowserPreflightError(
            code="BROWSER_KILL_SWITCH_ACTIVE",
            title="Browser Automation Paused",
            explanation="The browser automation kill switch is enabled in Browser Settings.",
            status_code=409,
            remediation_action={
                "label": "Open in My Browser",
                "type": "open_external",
                "url": safe_url,
            },
        )

    try:
        decision = await select_browser_provider(
            db,
            redis_client,
            site=resolved_site,
            requested_provider=requested_provider,
        )
    except BrowserRouterError as exc:
        raise BrowserPreflightError(
            code="BROWSER_CONCURRENCY_LIMIT",
            title="Browser Worker Busy",
            explanation=str(exc),
            status_code=409,
            remediation_action={
                "label": "Open in My Browser",
                "type": "open_external",
                "url": safe_url,
            },
        ) from exc

    if decision.provider == "local_indian_ip" and redis_client is not None:
        try:
            hb = await asyncio.wait_for(
                redis_get_str(redis_client, WORKER_HEARTBEAT_KEY),
                timeout=PREFLIGHT_TIMEOUT_SECONDS,
            )
        except TimeoutError:
            hb = None

        if not hb:
            # Check if a cloud fallback provider is available before failing
            try:
                cloud_decision = await select_browser_provider(
                    db,
                    redis_client,
                    site=resolved_site,
                    requested_provider=requested_provider,
                    exclude_providers={"local_indian_ip"},
                )
                return cloud_decision
            except BrowserRouterError:
                raise BrowserPreflightError(
                    code="BROWSER_WORKER_OFFLINE",
                    title="Docker Browser Worker Offline",
                    explanation=(
                        "Your Docker browser worker isn't responding right now and no cloud "
                        "browser fallback key is configured. Open this link directly in your own "
                        "browser instead or check Browser Settings."
                    ),
                    status_code=503,
                    remediation_action={
                        "label": "Open in My Browser",
                        "type": "open_external",
                        "url": safe_url,
                    },
                ) from None

    from app.core.utils import get_current_tenant_id
    from app.db.models.platform import TenantUsageDaily
    from app.db.models.tenant import Tenant
    from app.services.abuse_rules import check_browser_launch_allowed
    from app.services.plans_ledger import get_entitlements

    tid = get_current_tenant_id().strip()
    if tid and tid != "default":
        entitlements = await get_entitlements(db, redis_client, tid)
        usage_row = (
            await db.execute(
                select(TenantUsageDaily)
                .where(TenantUsageDaily.tenantId == tid)
                .order_by(TenantUsageDaily.day.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        minutes_today = int(usage_row.browserMinutes if usage_row else 0)
        tenant_row = (await db.execute(select(Tenant).where(Tenant.id == tid))).scalar_one_or_none()
        if usage_row is None and tenant_row is not None:
            minutes_today = int(tenant_row.browserMinutesUsed or 0)
        abuse = await check_browser_launch_allowed(
            redis_client,
            tenant_id=tid,
            entitlements=entitlements,
            minutes_used_today=minutes_today,
        )
        if not abuse.allowed:
            raise BrowserPreflightError(
                code="BROWSER_ABUSE_THROTTLE",
                title="Browser Usage Paused",
                explanation=abuse.message,
                status_code=429,
                remediation_action={
                    "label": "Open in My Browser",
                    "type": "open_external",
                    "url": safe_url,
                },
            )
    return decision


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
