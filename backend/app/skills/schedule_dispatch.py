"""Dispatch ScheduleWindow.skillSlug headless runs from schedulers / admin UI."""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_current_tenant_id
from app.db.models.jarvis import CronRunLog
from app.db.models.life_os import ScheduleWindow
from app.db.models.skills_artifacts import JarvisSkill
from app.services.arms_entitlements import check_scheduled_skill_cap


async def dispatch_schedule_window_skill(
    db: AsyncSession,
    *,
    window_id: str,
    engine: str = "manual",
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    win = (
        await db.execute(
            select(ScheduleWindow).where(
                ScheduleWindow.id == window_id, ScheduleWindow.tenantId == tid
            )
        )
    ).scalar_one_or_none()
    if win is None:
        return {"ok": False, "reason": "Schedule window not found."}
    if not win.skillSlug:
        return {"ok": False, "reason": "No skill bound to this window."}

    cap = await check_scheduled_skill_cap(db, tid)
    if not cap.allowed:
        return {"ok": False, "reason": cap.reason, "code": cap.code}

    skill = (
        await db.execute(
            select(JarvisSkill).where(
                JarvisSkill.tenantId == tid, JarvisSkill.slug == win.skillSlug
            )
        )
    ).scalar_one_or_none()
    if skill is None:
        return {"ok": False, "reason": "Skill slug not registered."}

    db.add(
        CronRunLog(
            jobKey=f"skill:{win.skillSlug}",
            jobKind="skill_routine",
            engine=engine,
            status="queued",
            summary=json.dumps(
                {
                    "windowId": win.id,
                    "skillSlug": win.skillSlug,
                    "effort": win.skillEffort or skill.defaultEffort,
                }
            )[:400],
        )
    )
    await db.commit()
    return {
        "ok": True,
        "skillSlug": win.skillSlug,
        "effort": win.skillEffort or skill.defaultEffort,
    }
