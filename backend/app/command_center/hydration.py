"""Shared tenant command-center hydration (api:8000 + owner personal bridge)."""

from __future__ import annotations

import asyncio
import contextlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from redis.asyncio import Redis
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.command_center.defaults import default_layout_payload
from app.core.utils import redis_get_str, redis_set_str
from app.db.models.jarvis import JarvisSettings
from app.db.models.life_os import ScheduleWindow
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill
from app.services.arms_entitlements import merge_entitlement_summary, resolve_arms_tier
from app.services.state_snapshot import get_ui_state_summary

IST = ZoneInfo("Asia/Kolkata")
STATE_CACHE_TTL_SECONDS = 30

# (id, name, "HH:MM" IST, engine)
SYSTEM_ROUTINES: tuple[tuple[str, str, str, str], ...] = (
    ("sys-storage-guard", "Storage Guard", "02:15", "APScheduler"),
    ("sys-compactor", "Compactor", "02:30", "APScheduler"),
    ("sys-wiki-compiler", "Wiki Compiler", "02:45", "APScheduler"),
    ("sys-self-trainer", "Self-Trainer", "03:00", "APScheduler"),
    ("sys-job-scout", "Job Scout", "08:30", "APScheduler"),
)


def next_fire_ist(hhmm: str, now: datetime | None = None) -> datetime:
    """Next IST firing instant for a daily HH:MM schedule."""
    current = (now or datetime.now(UTC)).astimezone(IST)
    try:
        hour, minute = (int(x) for x in hhmm.split(":")[:2])
    except ValueError:
        hour, minute = 0, 0
    fire = current.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if fire <= current:
        fire += timedelta(days=1)
    return fire


def _routine_timing(hhmm: str) -> dict[str, Any]:
    fire = next_fire_ist(hhmm)
    mins = int((fire - datetime.now(UTC).astimezone(IST)).total_seconds() // 60)
    return {"nextFireIso": fire.isoformat(), "nextInMinutes": max(0, mins)}


async def _redis_json(redis_client: Redis | None, key: str) -> Any:
    raw = await redis_get_str(redis_client, key)
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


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
    skill_count = (
        await db.execute(select(func.count(JarvisSkill.id)).where(JarvisSkill.tenantId == tid))
    ).scalar_one()
    if not skill_count:
        with contextlib.suppress(OSError):
            from app.skills.registry import seed_starter_skills

            await seed_starter_skills(db, tenant_id=tid)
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
    # Redis snapshots are read concurrently; external feeds never block the render.
    inbox_cache, calendar_cache, state_cache = await asyncio.gather(
        _redis_json(redis_client, f"t:{tid}:jarvis:inbox:triage:v1"),
        _redis_json(redis_client, f"t:{tid}:jarvis:calendar:agenda:v1"),
        _redis_json(redis_client, f"t:{tid}:jarvis:state:v1"),
    )
    inbox: list[dict[str, Any]] = (
        list(inbox_cache.get("items", [])) if isinstance(inbox_cache, dict) else []
    )
    agenda: list[dict[str, Any]] = (
        list(calendar_cache.get("events", [])) if isinstance(calendar_cache, dict) else []
    )
    if isinstance(state_cache, dict):
        pulse = state_cache
    else:
        pulse = await get_ui_state_summary(db, include_health=True, include_setup=True)
        with contextlib.suppress(TypeError, ValueError):
            await redis_set_str(
                redis_client,
                f"t:{tid}:jarvis:state:v1",
                json.dumps(pulse, default=str),
                ex=STATE_CACHE_TTL_SECONDS,
            )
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
                "lifecycleStage": s.lifecycleStage,
                "testSuccessCount": s.testSuccessCount,
                "description": s.description,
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
                "engine": "APScheduler",
                "source": "user",
                **_routine_timing(r.startTime),
            }
            for r in routines
        ]
        + [
            {
                "id": rid,
                "name": name,
                "kind": "system",
                "startTime": hhmm,
                "isPaused": False,
                "engine": engine,
                "source": "system",
                **_routine_timing(hhmm),
            }
            for rid, name, hhmm, engine in SYSTEM_ROUTINES
        ],
        "calendarAgenda": agenda[:3],
        "inboxTriage": inbox,
        "todayPulse": pulse,
    }
