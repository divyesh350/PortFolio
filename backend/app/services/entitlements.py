"""
File: entitlements.py
Description: Single-user runtime limits and browser minute tracking helpers.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.jarvis import BrowserProviderConfig


@dataclass(frozen=True, slots=True)
class EntitlementResult:
    allowed: bool
    max_concurrent_browsers: int = 3
    reason: str = ""


async def check_tenant_entitlement(
    db: AsyncSession, tenant_id: str | None = None, feature: str = "docker_browser"
) -> EntitlementResult:
    """Single-user deployment allows concurrent browser sessions within safety cap."""
    del db, tenant_id, feature
    return EntitlementResult(allowed=True, max_concurrent_browsers=3)


async def record_browser_minutes(
    db: AsyncSession,
    tenant_id: str | None = None,
    minutes: int = 1,
    provider: str = "docker_chromium",
) -> None:
    """Record browser runtime usage against provider config if tracked."""
    del tenant_id
    row = (
        await db.execute(
            select(BrowserProviderConfig).where(BrowserProviderConfig.provider == provider)
        )
    ).scalar_one_or_none()
    if row is not None:
        row.spentMicros = int(row.spentMicros or 0) + max(1, minutes) * 1000
        await db.commit()


def format_provider_budget(cfg: BrowserProviderConfig) -> dict[str, Any]:
    return {
        "provider": cfg.provider,
        "spentMicros": cfg.spentMicros,
        "monthlyBudgetMicros": cfg.monthlyBudgetMicros,
    }
