"""JARVIS briefing."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query, Request

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis
from app.services.proactive_assistant import (
    build_daily_briefing_payload,
    list_recent_notifications,
    run_proactive_tick,
)

router = APIRouter()


@router.get("/briefing")
async def get_daily_briefing(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Return timezone-aware Daily Briefing with overdue tasks, reminders, routines & job follow-ups."""
    return await build_daily_briefing_payload(db)


@router.post("/proactive/run")
async def trigger_proactive_tick(
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
    force: bool = False,
) -> dict[str, Any]:
    """Run proactive assistant notifications pass cleanly (respecting quiet hours unless `force=true`)."""
    return await run_proactive_tick(db, get_redis(request), force=force)


@router.get("/proactive/notifications")
async def get_proactive_notifications(
    _: SignedInAdmin,
    db: DatabaseSession,
    limit: int = Query(default=25, ge=1, le=100),
) -> dict[str, Any]:
    """Return active non-dismissed notifications alongside current daily briefing."""
    items = await list_recent_notifications(db, limit=limit)
    briefing = await build_daily_briefing_payload(db)
    return {"notifications": items, "briefing": briefing}
