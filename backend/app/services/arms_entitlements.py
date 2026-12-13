"""JARVIS v14 ARMS tier gates (skills, effort, routines, artifacts, micro-apps)."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.life_os import ScheduleWindow
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill
from app.services.entitlements import get_or_create_tenant

EFFORT_BY_TIER: dict[str, frozenset[str]] = {
    "starter": frozenset({"low", "medium"}),
    "pro": frozenset({"low", "medium", "high"}),
    "ultra": frozenset({"low", "medium", "high", "xhigh"}),
}

SKILL_COUNT_CAP: dict[str, int | None] = {
    "starter": 3,
    "pro": 15,
    "ultra": None,
}

ARTIFACT_BYTES_CAP: dict[str, int | None] = {
    "starter": 50 * 1024 * 1024,
    "pro": 250 * 1024 * 1024,
    "ultra": 1024 * 1024 * 1024,
}

PINNED_MICRO_APP_CAP: dict[str, int] = {
    "starter": 0,
    "pro": 5,
    "ultra": 9999,
}

SCHEDULED_SKILL_CAP: dict[str, int | None] = {
    "starter": 0,
    "pro": 5,
    "ultra": None,
}


@dataclass(frozen=True, slots=True)
class ArmsGate:
    allowed: bool
    code: str
    reason: str
    upgrade_cta: str | None = None


async def resolve_arms_tier(db: AsyncSession, tenant_id: str) -> str:
    tenant = await get_or_create_tenant(db, tenant_id)
    if tenant.id == "default":
        return "ultra"
    return (tenant.planTier or "starter").lower()


async def check_custom_skill_cap(db: AsyncSession, tenant_id: str) -> ArmsGate:
    tier = await resolve_arms_tier(db, tenant_id)
    cap = SKILL_COUNT_CAP.get(tier, SKILL_COUNT_CAP["starter"])
    if cap is None:
        return ArmsGate(True, "OK", "Unlimited skills.")
    count = (
        await db.execute(
            select(func.count(JarvisSkill.id)).where(
                JarvisSkill.tenantId == tenant_id,
                JarvisSkill.isSystemTemplate.is_(False),
            )
        )
    ).scalar_one()
    if int(count) >= cap:
        return ArmsGate(
            False,
            "SKILL_CAP",
            f"Plan allows up to {cap} custom skills.",
            upgrade_cta="/admin/settings#billing",
        )
    return ArmsGate(True, "OK", "Within skill cap.")


def check_effort_level(tier: str, effort: str) -> ArmsGate:
    allowed = EFFORT_BY_TIER.get(tier, EFFORT_BY_TIER["starter"])
    if effort not in allowed:
        return ArmsGate(
            False,
            "EFFORT_CAP",
            f"Thinking effort '{effort}' requires a higher plan.",
            upgrade_cta="/admin/settings#billing",
        )
    return ArmsGate(True, "OK", "Effort allowed.")


async def check_scheduled_skill_cap(db: AsyncSession, tenant_id: str) -> ArmsGate:
    tier = await resolve_arms_tier(db, tenant_id)
    cap = SCHEDULED_SKILL_CAP.get(tier, 0)
    if cap is None:
        return ArmsGate(True, "OK", "Unlimited scheduled skills.")
    if cap == 0:
        return ArmsGate(
            False,
            "ROUTINE_SKILL_LOCKED",
            "Scheduled skills require Pro or Ultra.",
            upgrade_cta="/admin/settings#billing",
        )
    bound = (
        await db.execute(
            select(func.count(ScheduleWindow.id)).where(
                ScheduleWindow.tenantId == tenant_id,
                ScheduleWindow.skillSlug.isnot(None),
                ScheduleWindow.isActive.is_(True),
            )
        )
    ).scalar_one()
    if int(bound) >= cap:
        return ArmsGate(False, "ROUTINE_SKILL_CAP", f"Up to {cap} scheduled skills on Pro.")
    return ArmsGate(True, "OK", "Within routine cap.")


async def tenant_artifact_bytes(db: AsyncSession, tenant_id: str) -> int:
    total = (
        await db.execute(
            select(func.coalesce(func.sum(JarvisArtifact.sizeBytes), 0)).where(
                JarvisArtifact.tenantId == tenant_id,
                JarvisArtifact.isArchived.is_(False),
            )
        )
    ).scalar_one()
    return int(total or 0)


async def check_artifact_quota(
    db: AsyncSession, tenant_id: str, *, additional_bytes: int
) -> ArmsGate:
    tier = await resolve_arms_tier(db, tenant_id)
    cap = ARTIFACT_BYTES_CAP.get(tier)
    if cap is None:
        return ArmsGate(True, "OK", "Unlimited artifact storage.")
    used = await tenant_artifact_bytes(db, tenant_id)
    if used + additional_bytes > cap:
        return ArmsGate(
            False,
            "ARTIFACT_QUOTA",
            "Artifact storage quota exceeded for your plan.",
            upgrade_cta="/admin/settings#billing",
        )
    return ArmsGate(True, "OK", "Within artifact quota.")


async def check_pin_micro_app(db: AsyncSession, tenant_id: str, *, pinning: bool) -> ArmsGate:
    if not pinning:
        return ArmsGate(True, "OK", "Unpin allowed.")
    tier = await resolve_arms_tier(db, tenant_id)
    cap = PINNED_MICRO_APP_CAP.get(tier, 0)
    if cap <= 0:
        return ArmsGate(
            False,
            "MICRO_APP_PIN",
            "Pinned HTML micro-apps require Pro or Ultra.",
            upgrade_cta="/admin/settings#billing",
        )
    pinned = (
        await db.execute(
            select(func.count(JarvisArtifact.id)).where(
                JarvisArtifact.tenantId == tenant_id,
                JarvisArtifact.isPinnedApp.is_(True),
                JarvisArtifact.isArchived.is_(False),
            )
        )
    ).scalar_one()
    if int(pinned) >= cap:
        return ArmsGate(False, "MICRO_APP_CAP", f"Up to {cap} pinned micro-apps on your plan.")
    return ArmsGate(True, "OK", "Pin allowed.")


def merge_entitlement_summary(tier: str) -> dict[str, object]:
    """Compact entitlement summary for command-center hydration."""
    return {
        "planTier": tier,
        "skillCountCap": SKILL_COUNT_CAP.get(tier),
        "effortLevels": sorted(EFFORT_BY_TIER.get(tier, EFFORT_BY_TIER["starter"])),
        "artifactBytesCap": ARTIFACT_BYTES_CAP.get(tier),
        "pinnedMicroAppCap": PINNED_MICRO_APP_CAP.get(tier, 0),
        "scheduledSkillCap": SCHEDULED_SKILL_CAP.get(tier),
    }
