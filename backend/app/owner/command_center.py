"""Owner HQ command center + personal bridge routes (owner_api :8001)."""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.session_manager import TERMINAL_SESSION_STATUSES
from app.command_center.hydration import build_tenant_command_center_payload, load_settings
from app.command_center.owner_defaults import OWNER_HQ_WIDGET_IDS, owner_hq_default_layout
from app.core.auth import require_owner
from app.core.security import OwnerSessionPayload
from app.core.storage_guard import check_and_enforce_storage_budget
from app.core.utils import get_redis, redis_get_str, redis_set_str, set_current_tenant_id
from app.db.models.jarvis import BrowserSession, CronRunLog
from app.db.models.owner_ops import OwnerDashboardConfig, OwnerOpsArtifact, OwnerOpsSkill
from app.db.models.platform import Invite
from app.db.models.tenant import Tenant
from app.db.session import get_db_session
from app.owner.skills_registry import seed_owner_ops_skills
from app.services.billing import get_saas_founder_metrics

router = APIRouter(prefix="/api/owner", tags=["owner-command-center"])

PERSONAL_BRIDGE_TENANT = "default"


class OwnerLayoutPatch(BaseModel):
    ownerHqLayoutJson: dict[str, Any] | None = None
    pinnedOpsAppsJson: list[dict[str, Any]] | None = None


def _validate_owner_layout(layout: dict[str, Any]) -> None:
    enabled = layout.get("enabledWidgets") or []
    for wid in enabled:
        if wid not in OWNER_HQ_WIDGET_IDS:
            raise HTTPException(status_code=400, detail=f"Unknown HQ widget: {wid}")


async def _owner_config(db: AsyncSession) -> OwnerDashboardConfig:
    row = (
        await db.execute(select(OwnerDashboardConfig).where(OwnerDashboardConfig.id == "singleton"))
    ).scalar_one_or_none()
    if row:
        return row
    row = OwnerDashboardConfig(id="singleton")
    db.add(row)
    await db.flush()
    return row


@router.get("/personal/command-center")
async def personal_command_center(
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Hydrate default-tenant Command Center without exposing tenant API cookies on HQ."""
    _ = owner
    set_current_tenant_id(PERSONAL_BRIDGE_TENANT)
    payload = await build_tenant_command_center_payload(
        db, tenant_id=PERSONAL_BRIDGE_TENANT, redis_client=get_redis(request)
    )
    payload["plane"] = "owner_personal"
    return payload


@router.patch("/personal/command-center/layout")
async def personal_layout_patch(
    payload: dict[str, Any],
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    _ = owner
    set_current_tenant_id(PERSONAL_BRIDGE_TENANT)
    settings = await load_settings(db, PERSONAL_BRIDGE_TENANT)
    layout = payload.get("commandCenterLayoutJson")
    if layout is not None:
        settings.commandCenterLayoutJson = layout
    await db.commit()
    return {"ok": True}


@router.get("/command-center")
async def owner_hq_command_center(
    request: Request,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    _ = owner
    cfg = await _owner_config(db)
    await seed_owner_ops_skills(db)
    layout = cfg.ownerHqLayoutJson or owner_hq_default_layout()

    redis_client = get_redis(request)
    pulse_key = "owner:hq:pulse:v1"
    cached = await redis_get_str(redis_client, pulse_key)
    pulse: dict[str, Any]
    if cached:
        try:
            pulse = json.loads(cached)
        except json.JSONDecodeError:
            pulse = {}
    else:
        storage = await check_and_enforce_storage_budget(enforce=False)
        metrics = await get_saas_founder_metrics(db)
        active_browsers = (
            await db.execute(
                select(func.count(BrowserSession.id)).where(
                    BrowserSession.status.not_in(tuple(TERMINAL_SESSION_STATUSES))
                )
            )
        ).scalar_one()
        waitlist = (
            await db.execute(select(func.count(Invite.id)).where(Invite.status == "pending"))
        ).scalar_one()
        eval_obj = storage.get("evaluation")
        pulse = {
            "pg17StoragePct": getattr(eval_obj, "usage_percent", None),
            "pg17Evaluation": str(eval_obj) if eval_obj else None,
            "activeBrowserSessions": int(active_browsers or 0),
            "mrrInrPaise": int(metrics.get("mrrInr", 0)) * 100,
            "pendingWaitlist": int(waitlist or 0),
            "tierBreakdown": metrics.get("tierBreakdown", {}),
        }
        await redis_set_str(redis_client, pulse_key, json.dumps(pulse), ex=60)

    artifacts = (
        (
            await db.execute(
                select(OwnerOpsArtifact)
                .where(OwnerOpsArtifact.isArchived.is_(False))
                .order_by(OwnerOpsArtifact.createdAt.desc())
                .limit(24)
            )
        )
        .scalars()
        .all()
    )
    skills = (
        (
            await db.execute(
                select(OwnerOpsSkill)
                .where(OwnerOpsSkill.isPinnedToDeck.is_(True))
                .order_by(OwnerOpsSkill.name.asc())
            )
        )
        .scalars()
        .all()
    )
    browsers = (
        (
            await db.execute(
                select(BrowserSession)
                .where(BrowserSession.status.not_in(tuple(TERMINAL_SESSION_STATUSES)))
                .order_by(BrowserSession.startedAt.desc())
                .limit(12)
            )
        )
        .scalars()
        .all()
    )
    cron_logs = (
        (await db.execute(select(CronRunLog).order_by(CronRunLog.ranAt.desc()).limit(8)))
        .scalars()
        .all()
    )

    return {
        "plane": "owner_hq",
        "layout": layout,
        "pinnedOpsApps": cfg.pinnedOpsAppsJson or [],
        "platformPulse": pulse,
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
        "ownerSkills": [
            {
                "slug": s.slug,
                "name": s.name,
                "defaultModel": s.defaultModel,
                "defaultEffort": s.defaultEffort,
                "lastRunStatus": s.lastRunStatus,
            }
            for s in skills
        ],
        "browserFleet": [
            {
                "id": s.id,
                "tenantId": s.tenantId,
                "site": s.site,
                "status": s.status,
                "startedAt": s.startedAt.isoformat(),
            }
            for s in browsers
        ],
        "routines": [
            {
                "id": c.id,
                "name": c.jobKey,
                "kind": c.jobKind,
                "startTime": c.ranAt.isoformat(),
                "isPaused": False,
                "lastRunStatus": c.status,
            }
            for c in cron_logs
        ],
        "tenantFunnel": {
            "totalTenants": len((await db.execute(select(Tenant))).scalars().all()),
            "pendingWaitlist": pulse.get("pendingWaitlist", 0),
            "tierBreakdown": pulse.get("tierBreakdown", {}),
        },
    }


@router.patch("/command-center/layout")
async def owner_hq_layout_patch(
    payload: OwnerLayoutPatch,
    owner: Annotated[OwnerSessionPayload, Depends(require_owner)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    _ = owner
    cfg = await _owner_config(db)
    if payload.ownerHqLayoutJson is not None:
        _validate_owner_layout(payload.ownerHqLayoutJson)
        cfg.ownerHqLayoutJson = payload.ownerHqLayoutJson
    if payload.pinnedOpsAppsJson is not None:
        cfg.pinnedOpsAppsJson = payload.pinnedOpsAppsJson
    await db.commit()
    return {"ok": True}
