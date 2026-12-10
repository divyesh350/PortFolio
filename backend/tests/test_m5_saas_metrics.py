"""M5 tests: Founder SaaS Funnel & MRR analytics endpoint."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from tests.fakes import FakeResult


@pytest.mark.asyncio
async def test_founder_saas_metrics_aggregation() -> None:
    from app.db.models.jarvis import OnboardingDraft
    from app.db.models.tenant import Tenant
    from app.services.billing import get_saas_founder_metrics

    tenants = [
        Tenant(
            id="t1",
            slug="t1",
            planTier="starter",
            billingStatus="trialing",
            onboardingStage=2,
            browserMinutesUsed=0,
        ),
        Tenant(
            id="t2",
            slug="t2",
            planTier="pro",
            billingStatus="active",
            onboardingStage=5,
            onboardingCompletedAt=datetime.now(UTC),
            browserMinutesUsed=45,
        ),
        Tenant(
            id="t3",
            slug="t3",
            planTier="ultra",
            billingStatus="active",
            onboardingStage=5,
            onboardingCompletedAt=datetime.now(UTC),
            browserMinutesUsed=110,
        ),
    ]
    drafts = [
        OnboardingDraft(
            id="d1", tenantId="t2", userId="u2", lifeSetupJson={"voiceCopilotUsed": True}
        ),
        OnboardingDraft(id="d2", tenantId="t3", userId="u3", lifeSetupJson={}),
    ]

    class MetricsDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "Tenant"' in sql:
                return FakeResult(scalars_list=tenants)
            if 'FROM "OnboardingDraft"' in sql:
                return FakeResult(scalars_list=drafts)
            return FakeResult(scalars_list=[])

    db: Any = MetricsDb()
    metrics = await get_saas_founder_metrics(db)

    assert metrics["totalTenants"] == 3
    assert metrics["activePaidTenants"] == 2
    assert metrics["paidConversionPct"] == 66.7
    assert metrics["mrrUsd"] == 68  # 19 + 49
    assert metrics["mrrInr"] == 3998  # 999 + 2999
    assert metrics["tierBreakdown"] == {"starter": 1, "pro": 1, "ultra": 1}
    assert metrics["totalBrowserMinutesUsed"] == 155
    assert metrics["voiceCopilotUsed"] == 1
    assert metrics["onboardingFunnel"]["stage_1_keys"] == 3
    assert metrics["onboardingFunnel"]["completed"] == 2
