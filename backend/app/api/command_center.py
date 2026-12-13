"""Aggregated `/admin` Command Center hydration + layout persistence."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.command_center.defaults import DEFAULT_WIDGET_IDS, default_layout_payload
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_current_tenant_id, get_redis, redis_get_str
from app.db.models.jarvis import JarvisSettings
from app.db.models.life_os import ScheduleWindow
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill
from app.db.session import get_db_session
from app.services.state_snapshot import get_ui_state_summary

router = APIRouter(tags=["jarvis-command-center"])

WIDGET_IDS = frozenset(DEFAULT_WIDGET_IDS)


class LayoutPatchPayload(BaseModel):
    commandCenterLayoutJson: dict[str, Any] | None = None
    dashboardTimezonesJson: list[str] | None = None
    pinnedMicroAppsJson: list[dict[str, Any]] | None = None

    @field_validator("dashboardTimezonesJson")
    @classmethod
    def validate_zones(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        if not 1 <= len(value) <= 4:
            raise ValueError("dashboardTimezonesJson must include 1-4 zones.")
        return value


def _validate_layout(layout: dict[str, Any]) -> None:
    enabled = layout.get("enabledWidgets") or []
    if not isinstance(enabled, list):
        raise HTTPException(status_code=400, detail="enabledWidgets must be a list.")
    if len(enabled) != len(set(enabled)):
        raise HTTPException(status_code=400, detail="Duplicate widget ids.")
    for wid in enabled:
        if wid not in WIDGET_IDS:
            raise HTTPException(status_code=400, detail=f"Unknown widget: {wid}")
    for bp in ("lg", "md", "sm"):
        items = layout.get(bp) or []
        if not isinstance(items, list):
            raise HTTPException(status_code=400, detail=f"{bp} layout must be a list.")
        for item in items:
            w = int(item.get("w", 0))
            h = int(item.get("h", 0))
            if not (2 <= w <= 12 and 2 <= h <= 12):
                raise HTTPException(status_code=400, detail="Widget w/h must be 2..12.")


async def _load_settings(db: AsyncSession, tid: str) -> JarvisSettings:
    row = (
        await db.execute(select(JarvisSettings).where(JarvisSettings.tenantId == tid))
    ).scalar_one_or_none()
    if row:
        return row
    row = JarvisSettings(tenantId=tid, id=tid)
    db.add(row)
    await db.flush()
    return row


@router.get("/api/jarvis/command-center")
async def get_command_center(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    settings = await _load_settings(db, tid)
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
    inbox_raw = await redis_get_str(get_redis(request), f"t:{tid}:jarvis:inbox:triage:v1")
    inbox = []
    if inbox_raw:
        try:
            import json

            inbox = json.loads(inbox_raw).get("items", [])
        except json.JSONDecodeError:
            inbox = []

    pulse = await get_ui_state_summary(db, include_health=True, include_setup=True)

    return {
        "layout": layout,
        "dashboardTimezones": settings.dashboardTimezonesJson or ["Asia/Kolkata", "UTC"],
        "pinnedMicroApps": settings.pinnedMicroAppsJson or [],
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


@router.patch("/api/jarvis/command-center/layout")
async def patch_command_center_layout(
    payload: LayoutPatchPayload,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, bool]:
    tid = get_current_tenant_id()
    settings = await _load_settings(db, tid)
    if payload.commandCenterLayoutJson is not None:
        _validate_layout(payload.commandCenterLayoutJson)
        settings.commandCenterLayoutJson = payload.commandCenterLayoutJson
    if payload.dashboardTimezonesJson is not None:
        settings.dashboardTimezonesJson = payload.dashboardTimezonesJson
    if payload.pinnedMicroAppsJson is not None:
        settings.pinnedMicroAppsJson = payload.pinnedMicroAppsJson
    await db.commit()
    return {"ok": True}
