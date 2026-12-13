"""Aggregated Command Center hydration + layout persistence."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.command_center.defaults import DEFAULT_WIDGET_IDS
from app.command_center.hydration import build_tenant_command_center_payload, load_settings
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_current_tenant_id, get_redis
from app.db.session import get_db_session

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


@router.get("/api/jarvis/command-center")
async def get_command_center(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    return await build_tenant_command_center_payload(
        db, tenant_id=tid, redis_client=get_redis(request)
    )


@router.patch("/api/jarvis/command-center/layout")
async def patch_command_center_layout(
    payload: LayoutPatchPayload,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, bool]:
    tid = get_current_tenant_id()
    settings = await load_settings(db, tid)
    if payload.commandCenterLayoutJson is not None:
        _validate_layout(payload.commandCenterLayoutJson)
        settings.commandCenterLayoutJson = payload.commandCenterLayoutJson
    if payload.dashboardTimezonesJson is not None:
        settings.dashboardTimezonesJson = payload.dashboardTimezonesJson
    if payload.pinnedMicroAppsJson is not None:
        settings.pinnedMicroAppsJson = payload.pinnedMicroAppsJson
    await db.commit()
    return {"ok": True}
