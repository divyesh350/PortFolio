"""Shared tenant command-center hydration (api:8000 + owner personal bridge)."""

from __future__ import annotations

import json
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.command_center.defaults import default_layout_payload
from app.core.utils import redis_get_str
from app.db.models.jarvis import JarvisSettings
from app.db.models.life_os import ScheduleWindow
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill
from app.services.arms_entitlements import merge_entitlement_summary, resolve_arms_tier
from app.services.state_snapshot import get_ui_state_summary


async def load_settings(db: AsyncSession, tid: str) -> JarvisSettings:
    row = (
        await db.execute(select(JarvisSettings).where(JarvisSettings.tenantId == tid))
    ).scalar_one_or_none()
    if row:
        return row
    row = JarvisSettings(tenantId=tid, id=tid)
    db.add(row)
    await db.flush()
    return row


async def build_tenant_command_center_payload(
    db: AsyncSession,
    *,
    tenant_id: str,
    redis_client: Redis | None,
) -> dict[str, Any]:
    tid = tenant_id.strip() or "default"
    settings = await load_settings(db, tid)
    layout = settings.commandCenterLayoutJson or default_layout_payload()
    artifacts = (
        (
            await db.execute(
                select(JarvisArtifact)
                .where(JarvisArtifact.tenantId == tid, JarvisArtifact.isArchived.is_(False))
                .order_by(JarvisArtifact.createdAt.desc())
                .limit(24)
            )
        )
        .scalars()
        .all()
    )
    skills = (
        (
            await db.execute(
                select(JarvisSkill)
                .where(JarvisSkill.tenantId == tid, JarvisSkill.isPinnedToDeck.is_(True))
                .limit(20)
            )
        )
        .scalars()
        .all()
    )
    routines = (
        (
            await db.execute(
                select(ScheduleWindow)
                .where(ScheduleWindow.tenantId == tid, ScheduleWindow.isActive.is_(True))
                .order_by(ScheduleWindow.startTime.asc())
                .limit(8)
            )
        )
        .scalars()
        .all()
    )
    inbox_raw = await redis_get_str(redis_client, f"t:{tid}:jarvis:inbox:triage:v1")
    inbox: list[dict[str, Any]] = []
    if inbox_raw:
        try:
            inbox = json.loads(inbox_raw).get("items", [])
        except json.JSONDecodeError:
            inbox = []

    pulse = await get_ui_state_summary(db, include_health=True, include_setup=True)
    tier = await resolve_arms_tier(db, tid)

    return {
        "plane": "tenant",
        "layout": layout,
        "dashboardTimezones": settings.dashboardTimezonesJson or ["Asia/Kolkata", "UTC"],
        "pinnedMicroApps": settings.pinnedMicroAppsJson or [],
        "entitlements": merge_entitlement_summary(tier),
        "artifacts": [
            {
                "id": a.id,
                "title": a.title,
                "kind": a.kind,
                "summary": a.summary,
                "createdAt": a.createdAt.isoformat(),
            }
            for a in artifacts
        ],
        "skills": [
            {
                "slug": s.slug,
                "name": s.name,
                "defaultModel": s.defaultModel,
                "defaultEffort": s.defaultEffort,
                "lastRunStatus": s.lastRunStatus,
            }
            for s in skills
        ],
        "routines": [
            {
                "id": r.id,
                "name": r.name,
                "kind": r.kind,
                "startTime": r.startTime,
                "skillSlug": r.skillSlug,
                "skillEffort": r.skillEffort,
                "isPaused": r.isPaused,
                "lastRunStatus": r.lastRunStatus,
            }
            for r in routines
        ],
        "inboxTriage": inbox,
        "todayPulse": pulse,
    }
