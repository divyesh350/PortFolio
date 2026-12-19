"""
File: jarvis.py
Description: JARVIS Chat, Skills, Artifacts endpoints (single-user).

Routes:
    - GET  /api/jarvis/messages              - Get chat history
    - POST /api/jarvis/messages              - Send message
    - GET  /api/jarvis/skills                - List skills
    - POST /api/jarvis/skills                - Create skill
    - GET  /api/jarvis/skills/{slug}         - Get skill
    - PATCH /api/jarvis/skills/{slug}        - Update skill
    - DELETE /api/jarvis/skills/{slug}       - Delete skill
    - POST /api/jarvis/skills/{slug}/run     - Run skill
    - GET  /api/jarvis/artifacts             - List artifacts
    - POST /api/jarvis/artifacts             - Create artifact
    - GET  /api/jarvis/artifacts/{id}        - Get artifact
    - PATCH /api/jarvis/artifacts/{id}       - Update artifact
    - DELETE /api/jarvis/artifacts/{id}      - Delete artifact
    - GET  /api/jarvis/proposals             - List proposals
    - POST /api/jarvis/proposals/{id}/decide - Decide proposal

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import redis_get_str, redis_set_str
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import (
    GmailTriageItem,
    GoogleOAuthCredential,
    JarvisChatSession,
    JarvisExecutionRun,
    JarvisMessage,
    JarvisProposal,
    JarvisSettings,
    JarvisToolCallEvent,
    KnowledgeEmbedding,
    PersonaConfig,
)
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    Reminder,
    ScheduleWindow,
)
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.models.settings import AppSettings
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill
from app.db.session import get_db_session
from app.services.agent_registry import serialize_agents
from app.services.datetime_parser import local_day_bounds_utc, resolve_settings_timezone
from app.services.gmail_monitor import serialize_triage_item, sync_and_triage_gmail
from app.services.llm_router import list_available_models
from app.services.media_controller import (
    get_media_state,
    handle_media_intent,
    persist_media_state,
)
from app.services.orchestrator import (
    decide_proposal_with_side_effect,
    execute_skill_run,
    run_neural_turn,
)
from app.services.proactive_assistant import (
    build_daily_briefing_payload,
    list_recent_notifications,
    run_proactive_tick,
)
from app.services.telemetry_bus import (
    LIVE_EVENTS_CHANNEL,
    load_recent_snapshot,
    request_run_cancel,
    serialize_event,
    serialize_run,
)
from app.services.tool_registry import build_connected_tools_snapshot
from app.services.voice.types import merge_voice_fallback_config

IST = timezone(timedelta(hours=5, minutes=30))

router = APIRouter(prefix="/api/jarvis", tags=["jarvis"])


# ---------------------------------------------------------------------------
# Request/Response Models
# ---------------------------------------------------------------------------


class MessageCreate(BaseModel):
    role: str
    content: str
    metadata: dict[str, Any] | None = None


class SkillCreate(BaseModel):
    slug: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    description: str
    category: str = "ops"
    vaultPath: str
    referenceFilesJson: list[str] = []
    defaultModel: str = "auto"
    defaultEffort: str = "medium"
    outputKind: str = "markdown"
    requiresApproval: bool = False
    isPinnedToDeck: bool = True
    isSystemTemplate: bool = False


class SkillUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    category: str | None = None
    vaultPath: str | None = None
    referenceFilesJson: list[str] | None = None
    defaultModel: str | None = None
    defaultEffort: str | None = None
    outputKind: str | None = None
    requiresApproval: bool | None = None
    isPinnedToDeck: bool | None = None
    isSystemTemplate: bool | None = None


class SkillRunRequest(BaseModel):
    model: str = "auto"
    effort: str = "medium"
    inputParams: dict[str, Any] | None = None


class ArtifactCreate(BaseModel):
    title: str
    kind: str
    sourceType: str
    sourceRefId: str | None = None
    tagsJson: list[str] = []
    summary: str | None = None
    contentText: str | None = None
    b2ObjectKey: str | None = None
    obsidianPath: str | None = None
    isPinnedApp: bool = False
    isArchived: bool = False


class ArtifactUpdate(BaseModel):
    title: str | None = None
    kind: str | None = None
    tagsJson: list[str] | None = None
    summary: str | None = None
    contentText: str | None = None
    isPinnedApp: bool | None = None
    isArchived: bool | None = None


class ProposalDecision(BaseModel):
    action: str  # "approve" | "reject"
    reason: str | None = None


class BatchProposalDecision(BaseModel):
    proposalIds: list[str]
    action: str  # "approve" | "reject"


class TurnRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=4000)
    saveMessages: bool = True
    agentId: str = "auto"
    providerOverride: str | None = None
    modelOverride: str | None = None
    browserProvider: str | None = None
    sessionId: str | None = None
    turnId: str | None = None


class MediaStatePatchRequest(BaseModel):
    status: str | None = None
    volume: int | None = None
    muted: bool | None = None
    progressSec: float | None = None
    durationSec: float | None = None
    autoplayBlocked: bool | None = None
    lastEvent: str | None = None
    currentIndex: int | None = None
    sessionId: str | None = None


class MediaCommandRequest(BaseModel):
    command: str = Field(..., min_length=1, max_length=300)
    sessionId: str | None = None


class ChatSessionCreateRequest(BaseModel):
    title: str = Field(default="New Chat", min_length=1, max_length=120)
    agentId: str = Field(default="auto", min_length=1, max_length=40)


class ChatSessionUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    pinned: bool | None = None
    archived: bool | None = None
    agentId: str | None = Field(default=None, min_length=1, max_length=40)


def _get_redis(request: Request) -> Any:
    return getattr(request.app.state, "redis", None)


@router.get("/tools")
async def get_connected_tools(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return live status and 24h run telemetry for every connected JARVIS tool."""
    return await build_connected_tools_snapshot(db)


@router.get("/runs")
async def list_execution_runs(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=20, ge=1, le=100),
) -> list[dict[str, Any]]:
    """List recent Neural Core execution runs with nested events."""
    runs = (
        (
            await db.execute(
                select(JarvisExecutionRun).order_by(desc(JarvisExecutionRun.startedAt)).limit(limit)
            )
        )
        .scalars()
        .all()
    )
    out: list[dict[str, Any]] = []
    for run in runs:
        await db.refresh(run, ["events"])
        out.append(
            {
                **serialize_run(run),
                "events": [
                    serialize_event(ev) for ev in sorted(run.events, key=lambda e: e.sequence)
                ],
            }
        )
    return out


@router.get("/runs/{run_id}/events")
async def replay_run_events(
    run_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    after_sequence: int = Query(default=0, alias="afterSequence", ge=0),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, Any]:
    """Recover committed events for a single execution from its last seen sequence."""
    run = await db.get(JarvisExecutionRun, run_id)
    if run is None:
        raise HTTPException(404, "Execution run not found")
    events = (
        await db.scalars(
            select(JarvisToolCallEvent)
            .where(
                JarvisToolCallEvent.runId == run_id,
                JarvisToolCallEvent.sequence > after_sequence,
            )
            .order_by(JarvisToolCallEvent.sequence)
            .limit(limit + 1)
        )
    ).all()
    page = events[:limit]
    return {
        "run": serialize_run(run),
        "events": [serialize_event(event) for event in page],
        "nextSequence": page[-1].sequence if page else after_sequence,
        "hasMore": len(events) > limit,
    }


@router.post("/runs/cancel-active")
async def cancel_active_runs(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Cancel all currently running JARVIS execution runs."""
    cancelled = await request_run_cancel(db, _get_redis(request), run_id=None)
    return {"ok": True, "cancelledCount": len(cancelled), "runs": cancelled}


@router.post("/runs/{run_id}/cancel")
async def cancel_run_by_id(
    run_id: str,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Cancel a specific active JARVIS execution run by ID."""
    cancelled = await request_run_cancel(db, _get_redis(request), run_id=run_id)
    return {"ok": True, "runId": run_id, "cancelled": len(cancelled) > 0, "runs": cancelled}


@router.get("/events/stream")
async def stream_telemetry_events(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> StreamingResponse:
    """Stream live Neural Core tool & execution events via SSE."""
    redis_client = _get_redis(request)

    async def snapshot_frame() -> str:
        snapshot = await load_recent_snapshot(db, limit_events=40)
        await db.rollback()
        return f"event: snapshot\ndata: {json.dumps(snapshot, default=str)}\n\n"

    async def event_generator() -> AsyncIterator[str]:
        if redis_client is None:
            yield await snapshot_frame()
            return

        pubsub = redis_client.pubsub()
        try:
            # Subscribe first so events committed during the snapshot are also queued.
            await pubsub.subscribe(LIVE_EVENTS_CHANNEL)
            yield await snapshot_frame()
            while True:
                if await request.is_disconnected():
                    break
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                if msg and isinstance(msg.get("data"), str):
                    raw_data = msg["data"]
                    if '"kind": "token"' in raw_data or '"kind":"token"' in raw_data:
                        evt_name = "token"
                    elif (
                        '"kind": "skill_suggestion"' in raw_data
                        or '"kind":"skill_suggestion"' in raw_data
                    ):
                        evt_name = "skill_suggestion"
                    else:
                        evt_name = "telemetry"
                    yield f"event: {evt_name}\ndata: {raw_data}\n\n"
                else:
                    yield ": ping\n\n"
                    await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            pass
        finally:
            with contextlib.suppress(Exception):
                await pubsub.unsubscribe(LIVE_EVENTS_CHANNEL)
                await pubsub.aclose()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/background")
async def background_tasks(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> list[dict[str, Any]]:
    from app.services.background_agents import recent_tasks

    return await recent_tasks(db)


@router.post("/background/{task_id}/cancel")
async def stop_background_task(
    task_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    from app.services.background_agents import ACTIVE, TAG

    row = await db.get(JarvisArtifact, task_id, with_for_update=True)
    if not row or TAG not in (row.tagsJson or []) or row.summary not in ACTIVE:
        raise HTTPException(409, "Task no longer active")
    row.summary = "Cancelled"
    await db.commit()
    return {"ok": True}


@router.post("/turn")
async def execute_neural_turn(
    payload: TurnRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Run one Neural Core turn through routing, tools, and live telemetry with optional idempotency."""
    redis_client = _get_redis(request)
    hdrs = getattr(request, "headers", None)
    idemp_key = (
        payload.turnId
        or (hdrs.get("x-idempotency-key") if hdrs else None)
        or (hdrs.get("idempotency-key") if hdrs else None)
    )
    if idemp_key:
        cache_key = f"jarvis:turn:idemp:{idemp_key}"
        cached = await redis_get_str(redis_client, cache_key)
        if cached:
            with contextlib.suppress(json.JSONDecodeError, TypeError):
                parsed = json.loads(cached)
                if isinstance(parsed, dict):
                    return {**parsed, "deduplicated": True}

    result = await run_neural_turn(
        db,
        redis_client,
        prompt=payload.prompt,
        save_messages=payload.saveMessages,
        agent_id=payload.agentId,
        provider_override=payload.providerOverride,
        model_override=payload.modelOverride,
        browser_provider=payload.browserProvider,
        session_id=payload.sessionId,
        disconnect_check=request.is_disconnected,
    )
    if idemp_key and isinstance(result, dict) and not result.get("cancelled"):
        await redis_set_str(
            redis_client,
            f"jarvis:turn:idemp:{idemp_key}",
            json.dumps(result, default=str),
            ex=600,
        )
    return result


@router.get("/agents-and-models")
async def get_agents_and_models(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return specialist agent roster and dynamically unlocked LLM providers/models."""
    models_data = await list_available_models(db)
    settings_row = (await db.execute(select(JarvisSettings).limit(1))).scalar_one_or_none()
    return {
        "agents": serialize_agents(),
        "rotationPolicy": settings_row.llmRotationPolicy if settings_row else "free_first_best",
        "agentModelOverrides": (settings_row.agentModelOverrides or {}) if settings_row else {},
        **models_data,
    }


@router.get("/workspace/check")
async def check_workspace(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Probe granted access without returning mailbox, calendar or task contents."""
    import httpx

    from app.services.gmail_monitor import get_valid_google_access_token

    try:
        token, _cred = await get_valid_google_access_token(db)
    except (httpx.HTTPError, ValueError):
        raise HTTPException(
            502, "Google token refresh failed. Check your OAuth client and reconnect."
        ) from None
    if not token:
        raise HTTPException(409, "Reconnect Google Workspace in Settings to refresh access.")
    endpoints = {
        "Gmail": "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress",
        "Calendar": "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1&fields=kind",
        "Tasks": "https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=1&fields=kind",
    }
    async with httpx.AsyncClient(timeout=8) as client:

        async def probe(url: str) -> str:
            try:
                response = await client.get(url, headers={"Authorization": f"Bearer {token}"})
                return "OK" if response.is_success else f"HTTP {response.status_code}"
            except httpx.HTTPError:
                return "Unavailable"

        values = await asyncio.gather(*(probe(url) for url in endpoints.values()))
    return {"checks": dict(zip(endpoints, values, strict=True))}


@router.get("/gmail/attention")
async def get_gmail_attention(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return unread Gmail triage items requiring attention & connection status."""
    cred = (
        await db.execute(
            select(GoogleOAuthCredential).order_by(desc(GoogleOAuthCredential.updatedAt)).limit(1)
        )
    ).scalar_one_or_none()
    rows = (
        (
            await db.execute(
                select(GmailTriageItem)
                .where(
                    GmailTriageItem.requiresAttention.is_(True),
                    GmailTriageItem.status == "unread",
                )
                .order_by(desc(GmailTriageItem.receivedAt))
                .limit(20)
            )
        )
        .scalars()
        .all()
    )
    scopes = list(cred.scopes or []) if cred else []
    return {
        "connected": cred is not None and any("gmail" in s for s in scopes),
        "email": cred.email if cred else None,
        "lastSyncAt": cred.lastGmailSyncAt.isoformat() if cred and cred.lastGmailSyncAt else None,
        "scopes": scopes,
        "services": {
            "profile": any(s in ("openid", "email", "profile") or "userinfo" in s for s in scopes),
            "gmailRead": any("gmail.readonly" in s or "mail.google.com" in s for s in scopes),
            "gmailCompose": any(
                "gmail.compose" in s or "gmail.send" in s or "mail.google.com" in s for s in scopes
            ),
            "calendar": any("calendar" in s for s in scopes),
            "tasks": any("tasks" in s for s in scopes),
        },
        "items": [serialize_triage_item(r) for r in rows],
    }


@router.post("/gmail/sync")
async def trigger_gmail_sync(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Trigger immediate Gmail inbox sync & AI urgency triage."""
    return await sync_and_triage_gmail(db, _get_redis(request), max_messages=15)


@router.post("/gmail/items/{item_id}/dismiss")
async def dismiss_gmail_item(
    item_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    row = (
        await db.execute(select(GmailTriageItem).where(GmailTriageItem.id == item_id))
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Gmail triage item not found")
    row.status = "resolved"
    await db.commit()
    return {"success": True}


@router.get("/today")
async def get_today_overview(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return unified Today Neural Core snapshot (pulse, routines, tools, orbit, telemetry)."""
    settings_row = (await db.execute(select(JarvisSettings).limit(1))).scalar_one_or_none()
    tz_name = resolve_settings_timezone(settings_row)
    now_local, start, end = local_day_bounds_utc(datetime.now(UTC), tz_name=tz_name)
    today_date = now_local.date()
    month_start = now_local.replace(day=1, hour=0, minute=0, second=0, microsecond=0).astimezone(
        UTC
    )
    due = JarvisTask.dueDate
    pending = JarvisTask.status.not_in(("done", "completed", "cancelled", "canceled"))
    reminder_count = (
        select(func.count(Reminder.id))
        .where(
            Reminder.isCompleted.is_(False),
            Reminder.isPaused.is_(False),
            Reminder.dueAt >= start,
            Reminder.dueAt < end,
        )
        .scalar_subquery()
    )
    counts = await db.execute(
        select(
            func.count(JarvisTask.id).label("task_total"),
            func.count().filter(JarvisTask.status.in_(("done", "completed"))),
            func.count().filter(pending, due < start),
            func.count().filter(pending, due >= start, due < end),
            func.count().filter(pending, due >= end, due < end + timedelta(days=2)),
            reminder_count,
        )
    )
    tasks_total, tasks_done, overdue, due_today, upcoming, reminders = counts.one()

    habits_active = (
        (await db.execute(select(HabitDefinition).where(HabitDefinition.isActive.is_(True))))
        .scalars()
        .all()
    )
    habit_logs_today = (
        (
            await db.execute(
                select(HabitLog).where(HabitLog.logDate == today_date, HabitLog.completed.is_(True))
            )
        )
        .scalars()
        .all()
    )

    active_names = {habit.name for habit in habits_active}
    habit_logs_today = [log for log in habit_logs_today if log.habitName in active_names]
    budgets = (
        (await db.execute(select(FinanceBudget).where(FinanceBudget.isActive.is_(True))))
        .scalars()
        .all()
    )
    budget_limit_paise = sum(b.monthlyLimitPaise for b in budgets)
    month_spent_paise = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(FinanceEntry.amountPaise), 0)).where(
                    FinanceEntry.voidedAt.is_(None),
                    FinanceEntry.type == "expense",
                    FinanceEntry.date >= month_start,
                )
            )
        ).scalar()
        or 0
    )

    active_memories = int(
        (
            await db.execute(
                select(func.count(KnowledgeEmbedding.id)).where(
                    KnowledgeEmbedding.isActive.is_(True)
                )
            )
        ).scalar()
        or 0
    )
    indexed_notes = int((await db.execute(select(func.count(ObsidianNoteIndex.id)))).scalar() or 0)
    pending_proposals_rows = (
        (
            await db.execute(
                select(JarvisProposal)
                .where(JarvisProposal.status == "pending")
                .order_by(desc(JarvisProposal.createdAt))
                .limit(10)
            )
        )
        .scalars()
        .all()
    )

    schedules = (
        (await db.execute(select(ScheduleWindow).where(ScheduleWindow.isActive.is_(True))))
        .scalars()
        .all()
    )
    routines: list[dict[str, Any]] = [
        {
            "id": "sys-storage-guard",
            "name": "Storage Guard",
            "timeIst": "02:15",
            "kind": "system",
            "isSystem": True,
            "skillSlug": None,
            "lastRunAt": None,
            "lastRunStatus": None,
        },
        {
            "id": "sys-memory-compactor",
            "name": "Memory Compactor",
            "timeIst": "02:30",
            "kind": "system",
            "isSystem": True,
            "skillSlug": None,
            "lastRunAt": None,
            "lastRunStatus": None,
        },
        {
            "id": "sys-b2-backup",
            "name": "Nightly B2 Backup",
            "timeIst": "03:30",
            "kind": "system",
            "isSystem": True,
            "skillSlug": None,
            "lastRunAt": None,
            "lastRunStatus": None,
        },
    ]
    for sch in schedules:
        routines.append(
            {
                "id": sch.id,
                "name": sch.name,
                "timeIst": sch.startTime,
                "kind": sch.kind,
                "isSystem": False,
                "skillSlug": sch.skillSlug,
                "lastRunAt": sch.lastRunAt.isoformat() if sch.lastRunAt else None,
                "lastRunStatus": sch.lastRunStatus,
            }
        )
    routines.sort(key=lambda r: r["timeIst"])

    pinned_skills = (
        (
            await db.execute(
                select(JarvisSkill)
                .where(JarvisSkill.isPinnedToDeck.is_(True))
                .order_by(JarvisSkill.createdAt.desc())
                .limit(12)
            )
        )
        .scalars()
        .all()
    )
    active_resume = (
        await db.execute(
            select(ResumeDocument)
            .where(ResumeDocument.isActive.is_(True))
            .order_by(ResumeDocument.version.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    recent_artifacts = (
        (
            await db.execute(
                select(JarvisArtifact)
                .where(JarvisArtifact.isArchived.is_(False))
                .order_by(desc(JarvisArtifact.createdAt))
                .limit(6)
            )
        )
        .scalars()
        .all()
    )

    tools_snapshot = await build_connected_tools_snapshot(db)
    telemetry_snapshot = await load_recent_snapshot(db, limit_events=40)

    orbit_items: list[dict[str, Any]] = [
        {
            "id": "vault",
            "label": "Vault",
            "title": "Obsidian Vault",
            "category": "Knowledge",
            "description": f"{indexed_notes} indexed Markdown notes with wikilinks & watchdog.",
            "href": "/obsidian",
            "toolId": "obsidian",
            "actionKind": "vault_sync",
            "branches": [
                {"label": "Index", "items": [f"{indexed_notes} notes", "Watchdog live"]},
                {"label": "Tools", "items": ["Capture thought", "Daily journal", "Search"]},
                {"label": "Links", "items": ["Brain graph", "Obsidian viewer"]},
            ],
        },
        {
            "id": "brain",
            "label": "Brain",
            "title": "Memory & RAG Graph",
            "category": "Memory",
            "description": f"{active_memories} active memories with pgvector + FTS hybrid links.",
            "href": "/brain",
            "toolId": "brain_rag",
            "actionKind": "brain_compact",
            "branches": [
                {"label": "Vectors", "items": [f"{active_memories} active", "gemini-embedding-2"]},
                {"label": "Edges", "items": ["Provenance refs", "Wikilinks", "Cosine >= 0.74"]},
                {"label": "Actions", "items": ["Explore graph", "Test retrieval"]},
            ],
        },
        {
            "id": "tasks",
            "label": "Tasks",
            "title": "Life OS & Routines",
            "category": "Operations",
            "description": f"{tasks_done}/{tasks_total} tasks complete · {len(habit_logs_today)}/{len(habits_active)} habits today.",
            "href": "/life-os",
            "toolId": "life_os",
            "actionKind": None,
            "branches": [
                {
                    "label": "Today",
                    "items": [
                        f"{tasks_total - tasks_done} open tasks",
                        f"{len(habits_active)} habits",
                    ],
                },
                {"label": "Routines", "items": [f"{len(routines)} scheduled IST"]},
                {"label": "Workspace", "items": ["Open Life OS"]},
            ],
        },
        {
            "id": "money",
            "label": "Money",
            "title": "Finance & Approvals",
            "category": "Finance",
            "description": f"{len(pending_proposals_rows)} pending proposals · ₹{month_spent_paise / 100:,.0f} spent this month.",
            "href": "/life-os",
            "toolId": "finance",
            "actionKind": None,
            "branches": [
                {
                    "label": "Month",
                    "items": [f"₹{month_spent_paise / 100:,.0f} spent", f"{len(budgets)} budgets"],
                },
                {
                    "label": "Guard",
                    "items": [f"{len(pending_proposals_rows)} pending", "24h expiry"],
                },
                {"label": "Ledger", "items": ["Proposal-gated writes"]},
            ],
        },
        {
            "id": "browser",
            "label": "Browser",
            "title": "Browser Automation",
            "category": "Execution",
            "description": "Playwright / cloud browser sessions & site health checks.",
            "href": "/browser",
            "toolId": "browser",
            "actionKind": None,
            "branches": [
                {"label": "Runtime", "items": ["CDP & Cloud providers", "SSRF guarded"]},
                {"label": "Vault", "items": ["Encrypted cookies", "Submit gated"]},
                {"label": "Console", "items": ["Open Browser Dock"]},
            ],
        },
        {
            "id": "resume",
            "label": "Resume",
            "title": f"Resume v{active_resume.version}" if active_resume else "Resume Studio",
            "category": "Career",
            "description": "Active portfolio resume synced with CMS and Recruiter AI.",
            "href": "/recruiter",
            "toolId": "providers",
            "actionKind": None,
            "branches": [
                {
                    "label": "Version",
                    "items": [
                        f"v{active_resume.version} active" if active_resume else "No active PDF"
                    ],
                },
                {"label": "Used By", "items": ["Recruiter AI", "Portfolio download"]},
                {"label": "Manage", "items": ["Test Recruiter AI"]},
            ],
        },
        {
            "id": "google",
            "label": "Google",
            "title": "Google Workspace",
            "category": "Integrations",
            "description": (
                f"Connected as {settings_row.googleConnectedEmail}"
                if settings_row and settings_row.googleConnectedEmail
                else "Google SSO, Calendar & Tasks sync."
            ),
            "href": "/settings",
            "toolId": "google",
            "actionKind": None,
            "branches": [
                {
                    "label": "Account",
                    "items": [
                        settings_row.googleConnectedEmail
                        if settings_row and settings_row.googleConnectedEmail
                        else "SSO OAuth"
                    ],
                },
                {"label": "Sync", "items": ["Tasks two-way", "Calendar ID"]},
                {"label": "Config", "items": ["Open Settings"]},
            ],
        },
        {
            "id": "telegram",
            "label": "Telegram",
            "title": "Telegram Channel",
            "category": "Channels",
            "description": "Bot webhook & outbound briefings to your personal chat.",
            "href": "/settings",
            "toolId": "telegram",
            "actionKind": None,
            "branches": [
                {"label": "Transport", "items": ["Bot API", "Webhook secret"]},
                {"label": "Alerts", "items": ["Briefings", "Approvals"]},
                {"label": "Status", "items": ["Check settings"]},
            ],
        },
        {
            "id": "skills",
            "label": "Skills",
            "title": "Skills & Artifacts",
            "category": "Automation",
            "description": f"{len(pinned_skills)} pinned skills · {len(recent_artifacts)} recent artifacts.",
            "href": "/skills",
            "toolId": "skills",
            "actionKind": None,
            "branches": [
                {
                    "label": "Pinned",
                    "items": [s.name for s in pinned_skills[:3]] or ["No pinned skills"],
                },
                {
                    "label": "Outputs",
                    "items": [a.title[:26] for a in recent_artifacts[:3]] or ["No artifacts yet"],
                },
                {"label": "Studio", "items": ["Open Skills"]},
            ],
        },
        {
            "id": "models",
            "label": "Models",
            "title": "AI & Search Providers",
            "category": "Compute",
            "description": "Configured LLM, embedding, voice, and web search keys.",
            "href": "/settings",
            "toolId": "providers",
            "actionKind": None,
            "branches": [
                {"label": "Models", "items": ["Gemini Flash", "Groq / OpenRouter"]},
                {"label": "Embeddings", "items": ["gemini-embedding-2 768d"]},
                {"label": "Search", "items": ["Firecrawl web"]},
            ],
        },
        {
            "id": "backup",
            "label": "Backup",
            "title": "B2 Storage & Neon DR",
            "category": "Infrastructure",
            "description": "Nightly 02:15 storage guard & 03:30 Backblaze B2 / Neon DR.",
            "href": "/settings",
            "toolId": "backup_infra",
            "actionKind": None,
            "branches": [
                {"label": "Schedule", "items": ["02:15 Storage Guard", "03:30 B2 Backup"]},
                {"label": "Policy", "items": ["<= 1 GB Postgres cap"]},
                {"label": "Target", "items": ["Backblaze B2", "Neon DR"]},
            ],
        },
    ]

    return {
        "assistantName": settings_row.assistantName if settings_row else "JARVIS",
        "timezones": (
            settings_row.dashboardTimezonesJson
            if settings_row and isinstance(settings_row.dashboardTimezonesJson, list)
            else ["Asia/Kolkata", "America/Los_Angeles", "America/New_York"]
        ),
        "briefing": {
            "day": today_date.isoformat(),
            "timezone": tz_name,
            "overdue": overdue,
            "dueToday": due_today,
            "upcoming": upcoming,
            "reminders": reminders,
        },
        "pulse": {
            "tasks": {"completed": tasks_done, "total": tasks_total},
            "habits": {"completed": len(habit_logs_today), "total": len(habits_active)},
            "budget": {
                "spentPaise": month_spent_paise,
                "limitPaise": budget_limit_paise,
                "percent": (
                    min(100, round(month_spent_paise / budget_limit_paise * 100))
                    if budget_limit_paise > 0
                    else 0
                ),
            },
            "memory": {
                "activeMemories": active_memories,
                "indexedNotes": indexed_notes,
                "pendingProposals": len(pending_proposals_rows),
            },
        },
        "routines": routines,
        "tools": tools_snapshot,
        "skills": [
            {
                "id": s.id,
                "slug": s.slug,
                "name": s.name,
                "category": s.category,
                "description": s.description,
                "lastRunAt": s.lastRunAt.isoformat() if s.lastRunAt else None,
                "lastRunStatus": s.lastRunStatus,
            }
            for s in pinned_skills
        ],
        "pendingProposals": [
            {
                "id": p.id,
                "source": p.source,
                "kind": p.kind,
                "summary": p.summary,
                "payload": p.payload,
                "status": p.status,
                "expiresAt": p.expiresAt.isoformat() if p.expiresAt else None,
                "createdAt": p.createdAt.isoformat() if p.createdAt else None,
            }
            for p in pending_proposals_rows
        ],
        "gmailAttention": [
            serialize_triage_item(g)
            for g in (
                await db.execute(
                    select(GmailTriageItem)
                    .where(
                        GmailTriageItem.requiresAttention.is_(True),
                        GmailTriageItem.status == "unread",
                    )
                    .order_by(desc(GmailTriageItem.receivedAt))
                    .limit(6)
                )
            )
            .scalars()
            .all()
        ],
        "orbitItems": orbit_items,
        "telemetry": telemetry_snapshot,
    }


# ---------------------------------------------------------------------------
# Chat Messages
# ---------------------------------------------------------------------------


@router.get("/chat/sessions")
async def list_chat_sessions(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    include_archived: bool = Query(default=False, alias="includeArchived"),
) -> list[dict[str, Any]]:
    """List JARVIS chat sessions ordered by pinned status and recent activity."""
    stmt = select(JarvisChatSession).where(JarvisChatSession.agentId != "browser_copilot")
    if not include_archived:
        stmt = stmt.where(JarvisChatSession.archived.is_(False))
    rows = (
        (
            await db.execute(
                stmt.order_by(desc(JarvisChatSession.pinned), desc(JarvisChatSession.lastMessageAt))
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return []
    session_ids = [r.id for r in rows]
    counts_rows = (
        await db.execute(
            select(JarvisMessage.sessionId, func.count(JarvisMessage.id))
            .where(JarvisMessage.sessionId.in_(session_ids))
            .group_by(JarvisMessage.sessionId)
        )
    ).all()
    counts = {sid: int(cnt) for sid, cnt in counts_rows if sid}
    return [
        {
            "id": s.id,
            "title": s.title,
            "agentId": s.agentId,
            "pinned": s.pinned,
            "archived": s.archived,
            "messageCount": counts.get(s.id, 0),
            "lastMessageAt": s.lastMessageAt.isoformat(),
            "createdAt": s.createdAt.isoformat(),
        }
        for s in rows
    ]


@router.post("/chat/sessions", status_code=201)
async def create_chat_session(
    payload: ChatSessionCreateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Create a new JARVIS chat session."""
    session = JarvisChatSession(title=payload.title.strip(), agentId=payload.agentId)
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return {
        "id": session.id,
        "title": session.title,
        "agentId": session.agentId,
        "pinned": session.pinned,
        "archived": session.archived,
        "messageCount": 0,
        "lastMessageAt": session.lastMessageAt.isoformat(),
        "createdAt": session.createdAt.isoformat(),
    }


@router.patch("/chat/sessions/{session_id}")
async def update_chat_session(
    session_id: str,
    payload: ChatSessionUpdateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Rename, pin, archive, or update default agent on a chat session."""
    session = await db.get(JarvisChatSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found")
    if payload.title is not None:
        session.title = payload.title.strip()
    if payload.pinned is not None:
        session.pinned = payload.pinned
    if payload.archived is not None:
        session.archived = payload.archived
    if payload.agentId is not None:
        session.agentId = payload.agentId
    await db.commit()
    await db.refresh(session)
    return {
        "id": session.id,
        "title": session.title,
        "agentId": session.agentId,
        "pinned": session.pinned,
        "archived": session.archived,
        "lastMessageAt": session.lastMessageAt.isoformat(),
        "createdAt": session.createdAt.isoformat(),
    }


@router.delete("/chat/sessions/{session_id}")
async def delete_chat_session(
    session_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Delete a chat session and all of its messages."""
    session = await db.get(JarvisChatSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found")
    await db.delete(session)
    await db.commit()
    return {"ok": True, "deletedId": session_id}


@router.get("/messages")
async def list_messages(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=50, ge=1, le=200),
    before: datetime | None = None,
    session_id: str | None = Query(default=None, alias="sessionId"),
) -> list[dict[str, Any]]:
    query = select(JarvisMessage).order_by(desc(JarvisMessage.createdAt)).limit(limit)
    if session_id:
        query = query.where(JarvisMessage.sessionId == session_id)
    if before:
        query = query.where(JarvisMessage.createdAt < before)
    rows = (await db.execute(query)).scalars().all()

    proposal_ids: set[str] = set()
    for m in rows:
        meta = m.metadataJson if isinstance(m.metadataJson, dict) else None
        if not meta:
            continue
        for p in meta.get("proposals") or []:
            if isinstance(p, dict) and p.get("proposalId"):
                proposal_ids.add(str(p["proposalId"]))
        skill_sug = meta.get("skillSuggestion")
        if isinstance(skill_sug, dict) and skill_sug.get("proposalId"):
            proposal_ids.add(str(skill_sug["proposalId"]))

    live_statuses: dict[str, str] = {}
    if proposal_ids:
        status_rows = (
            await db.execute(
                select(JarvisProposal.id, JarvisProposal.status).where(
                    JarvisProposal.id.in_(proposal_ids)
                )
            )
        ).all()
        live_statuses = {pid: st for pid, st in status_rows}

    result: list[dict[str, Any]] = []
    for m in reversed(rows):  # Return oldest first
        meta = dict(m.metadataJson) if isinstance(m.metadataJson, dict) else m.metadataJson
        if isinstance(meta, dict) and live_statuses and isinstance(meta.get("proposals"), list):
            meta["proposals"] = [
                {
                    **p,
                    "status": live_statuses.get(str(p.get("proposalId")), p.get("status")),
                }
                if isinstance(p, dict)
                else p
                for p in meta["proposals"]
            ]
        result.append(
            {
                "id": m.id,
                "role": m.role,
                "content": m.content,
                "metadata": meta,
                "createdAt": m.createdAt.isoformat(),
            }
        )
    return result


@router.post("/messages")
async def create_message(
    payload: MessageCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    msg = JarvisMessage(
        role=payload.role,
        content=payload.content,
        metadataJson=payload.metadata,
    )
    db.add(msg)
    await db.commit()
    await db.refresh(msg)
    return {
        "id": msg.id,
        "role": msg.role,
        "content": msg.content,
        "metadata": msg.metadataJson,
        "createdAt": msg.createdAt.isoformat(),
    }


# ---------------------------------------------------------------------------
# Skills
# ---------------------------------------------------------------------------


@router.get("/skills")
async def list_skills(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    pinned_only: bool = False,
) -> list[dict[str, Any]]:
    query = select(JarvisSkill).order_by(JarvisSkill.createdAt.desc())
    if pinned_only:
        query = query.where(JarvisSkill.isPinnedToDeck.is_(True))
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": s.id,
            "slug": s.slug,
            "name": s.name,
            "description": s.description,
            "category": s.category,
            "vaultPath": s.vaultPath,
            "referenceFilesJson": s.referenceFilesJson,
            "defaultModel": s.defaultModel,
            "defaultEffort": s.defaultEffort,
            "outputKind": s.outputKind,
            "requiresApproval": s.requiresApproval,
            "isPinnedToDeck": s.isPinnedToDeck,
            "isSystemTemplate": s.isSystemTemplate,
            "lastRunAt": s.lastRunAt.isoformat() if s.lastRunAt else None,
            "lastRunStatus": s.lastRunStatus,
            "lifecycleStage": s.lifecycleStage,
            "testSuccessCount": s.testSuccessCount,
            "testFixCount": s.testFixCount,
            "createdAt": s.createdAt.isoformat(),
        }
        for s in rows
    ]


@router.post("/skills", status_code=201)
async def create_skill(
    payload: SkillCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    existing = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == payload.slug))
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail=f"Skill with slug '{payload.slug}' already exists"
        )
    skill = JarvisSkill(
        slug=payload.slug,
        name=payload.name,
        description=payload.description,
        category=payload.category,
        vaultPath=payload.vaultPath,
        referenceFilesJson=payload.referenceFilesJson,
        defaultModel=payload.defaultModel,
        defaultEffort=payload.defaultEffort,
        outputKind=payload.outputKind,
        requiresApproval=payload.requiresApproval,
        isPinnedToDeck=payload.isPinnedToDeck,
        isSystemTemplate=payload.isSystemTemplate,
    )
    db.add(skill)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.get("/skills/{slug}")
async def get_skill(
    slug: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    return {
        "id": skill.id,
        "slug": skill.slug,
        "name": skill.name,
        "description": skill.description,
        "category": skill.category,
        "vaultPath": skill.vaultPath,
        "referenceFilesJson": skill.referenceFilesJson,
        "defaultModel": skill.defaultModel,
        "defaultEffort": skill.defaultEffort,
        "outputKind": skill.outputKind,
        "requiresApproval": skill.requiresApproval,
        "isPinnedToDeck": skill.isPinnedToDeck,
        "isSystemTemplate": skill.isSystemTemplate,
        "lastRunAt": skill.lastRunAt.isoformat() if skill.lastRunAt else None,
        "lastRunStatus": skill.lastRunStatus,
        "lifecycleStage": skill.lifecycleStage,
        "testSuccessCount": skill.testSuccessCount,
        "testFixCount": skill.testFixCount,
        "createdAt": skill.createdAt.isoformat(),
    }


@router.patch("/skills/{slug}")
async def update_skill(
    slug: str,
    payload: SkillUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(skill, field, val)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.delete("/skills/{slug}")
async def delete_skill(
    slug: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    await db.delete(skill)
    await db.commit()
    return {"success": True}


@router.post("/skills/{slug}/run")
async def run_skill(
    slug: str,
    payload: SkillRunRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")

    return await execute_skill_run(
        db,
        _get_redis(request),
        skill=skill,
        model_requested=payload.model,
        effort=payload.effort,
        input_params=payload.inputParams,
        disconnect_check=request.is_disconnected,
    )


# ---------------------------------------------------------------------------
# Artifacts
# ---------------------------------------------------------------------------


@router.get("/artifacts")
async def list_artifacts(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    archived: bool = False,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    query = (
        select(JarvisArtifact)
        .where(JarvisArtifact.isArchived == archived)
        .order_by(desc(JarvisArtifact.createdAt))
        .limit(limit)
    )
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": a.id,
            "title": a.title,
            "kind": a.kind,
            "sourceType": a.sourceType,
            "sourceRefId": a.sourceRefId,
            "tagsJson": a.tagsJson,
            "summary": a.summary,
            "contentText": a.contentText,
            "sizeBytes": a.sizeBytes,
            "b2ObjectKey": a.b2ObjectKey,
            "obsidianPath": a.obsidianPath,
            "isPinnedApp": a.isPinnedApp,
            "isArchived": a.isArchived,
            "createdAt": a.createdAt.isoformat(),
        }
        for a in rows
    ]


@router.post("/artifacts", status_code=201)
async def create_artifact(
    payload: ArtifactCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = JarvisArtifact(
        title=payload.title,
        kind=payload.kind,
        sourceType=payload.sourceType,
        sourceRefId=payload.sourceRefId,
        tagsJson=payload.tagsJson,
        summary=payload.summary,
        contentText=payload.contentText,
        b2ObjectKey=payload.b2ObjectKey,
        obsidianPath=payload.obsidianPath,
        isPinnedApp=payload.isPinnedApp,
        isArchived=payload.isArchived,
    )
    db.add(artifact)
    await db.commit()
    await db.refresh(artifact)
    return {"id": artifact.id, "title": artifact.title}


@router.get("/artifacts/{artifact_id}")
async def get_artifact(
    artifact_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    return {
        "id": artifact.id,
        "title": artifact.title,
        "kind": artifact.kind,
        "sourceType": artifact.sourceType,
        "sourceRefId": artifact.sourceRefId,
        "tagsJson": artifact.tagsJson,
        "summary": artifact.summary,
        "contentText": artifact.contentText,
        "sizeBytes": artifact.sizeBytes,
        "b2ObjectKey": artifact.b2ObjectKey,
        "obsidianPath": artifact.obsidianPath,
        "isPinnedApp": artifact.isPinnedApp,
        "isArchived": artifact.isArchived,
        "createdAt": artifact.createdAt.isoformat(),
    }


@router.patch("/artifacts/{artifact_id}")
async def update_artifact(
    artifact_id: str,
    payload: ArtifactUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(artifact, field, val)
    await db.commit()
    await db.refresh(artifact)
    return {"id": artifact.id, "title": artifact.title}


@router.delete("/artifacts/{artifact_id}")
async def delete_artifact(
    artifact_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    await db.delete(artifact)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Proposals
# ---------------------------------------------------------------------------


@router.get("/proposals")
async def list_proposals(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    status: str | None = None,
) -> list[dict[str, Any]]:
    query = select(JarvisProposal).order_by(desc(JarvisProposal.createdAt))
    if status:
        query = query.where(JarvisProposal.status == status)
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": p.id,
            "source": p.source,
            "kind": p.kind,
            "summary": p.summary,
            "payload": p.payload,
            "payloadHash": p.payloadHash,
            "executionReceipt": p.executionReceipt,
            "status": p.status,
            "expiresAt": p.expiresAt.isoformat(),
            "resolvedAt": p.resolvedAt.isoformat() if p.resolvedAt else None,
            "createdAt": p.createdAt.isoformat(),
        }
        for p in rows
    ]


@router.post("/proposals/{proposal_id}/decide")
async def decide_proposal(
    proposal_id: str,
    payload: ProposalDecision,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    proposal = (
        await db.execute(select(JarvisProposal).where(JarvisProposal.id == proposal_id))
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Proposal not found")
    if proposal.status != "pending":
        raise HTTPException(status_code=409, detail=f"Proposal already {proposal.status}")
    if payload.action not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail="Invalid action. Use 'approve' or 'reject'")

    return await decide_proposal_with_side_effect(
        db,
        _get_redis(request),
        proposal=proposal,
        action=payload.action,
    )


@router.post("/proposals/batch-decide")
async def batch_decide_proposals(
    payload: BatchProposalDecision,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Approve or reject multiple pending proposals in sequence."""
    if payload.action not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail="Invalid action. Use 'approve' or 'reject'")
    results: list[dict[str, Any]] = []
    if (
        payload.action == "approve"
        and (
            await db.execute(
                select(JarvisProposal.id)
                .where(
                    JarvisProposal.id.in_(payload.proposalIds[:20]),
                    JarvisProposal.kind == "browser_apply_submit",
                )
                .limit(1)
            )
        ).scalar_one_or_none()
    ):
        raise HTTPException(409, "Review each browser submission individually.")
    for pid in payload.proposalIds[:20]:
        prop = (
            await db.execute(select(JarvisProposal).where(JarvisProposal.id == pid))
        ).scalar_one_or_none()
        if prop and prop.status == "pending":
            res = await decide_proposal_with_side_effect(
                db, _get_redis(request), proposal=prop, action=payload.action
            )
            results.append(res)
    return {"success": True, "count": len(results), "results": results}


# ---------------------------------------------------------------------------
# Settings & Persona
# ---------------------------------------------------------------------------


@router.get("/settings")
async def get_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    settings = (await db.execute(select(JarvisSettings))).scalar_one_or_none()
    if not settings:
        settings = JarvisSettings()
        db.add(settings)
        await db.commit()
        await db.refresh(settings)
    return {
        "assistantName": settings.assistantName,
        "activeVoiceProvider": settings.activeVoiceProvider,
        "activeVoiceId": settings.activeVoiceId,
        "voiceCallAutoSend": settings.voiceCallAutoSend,
        "modelPreferences": settings.modelPreferences,
        "orchestrationMode": settings.orchestrationMode,
        "maxParallelAgents": settings.maxParallelAgents,
        "ragTopK": settings.ragTopK,
        "murfMonthlyCharCap": settings.murfMonthlyCharCap,
        "reserveMurfForLiveCall": settings.reserveMurfForLiveCall,
        "pairedEdgeVoiceId": settings.pairedEdgeVoiceId,
        "behaviorStyleTone": settings.behaviorStyleTone,
        "behaviorWarmth": settings.behaviorWarmth,
        "behaviorEnthusiasm": settings.behaviorEnthusiasm,
        "behaviorEmoji": settings.behaviorEmoji,
        "behaviorVisualAnswers": settings.behaviorVisualAnswers,
        "behaviorHeadersLists": settings.behaviorHeadersLists,
        "voiceEngineMode": settings.voiceEngineMode,
        "liveVoiceStandbySec": settings.liveVoiceStandbySec,
        "runtimePreset": settings.runtimePreset,
        "wikiAutoCompileEnabled": settings.wikiAutoCompileEnabled,
        "tier1FastReadsEnabled": settings.tier1FastReadsEnabled,
        "llmRotationPolicy": settings.llmRotationPolicy,
        "agentModelOverrides": settings.agentModelOverrides,
        "gmailMonitorEnabled": settings.gmailMonitorEnabled,
        "gmailPollMinutes": settings.gmailPollMinutes,
        "requireApprovalForCrud": settings.requireApprovalForCrud,
        "defaultBrowserProvider": settings.defaultBrowserProvider,
        "primaryTimezone": getattr(settings, "primaryTimezone", "Asia/Kolkata"),
        "quietHoursEnabled": getattr(settings, "quietHoursEnabled", False),
        "quietHoursStart": getattr(settings, "quietHoursStart", "22:00"),
        "quietHoursEnd": getattr(settings, "quietHoursEnd", "08:00"),
        "proactiveBriefingEnabled": getattr(settings, "proactiveBriefingEnabled", True),
        "proactiveBriefingTime": getattr(settings, "proactiveBriefingTime", "08:30"),
        "proactiveOverdueNudgeEnabled": getattr(settings, "proactiveOverdueNudgeEnabled", True),
        "proactiveJobFollowupEnabled": getattr(settings, "proactiveJobFollowupEnabled", True),
        "proactiveTelegramEnabled": getattr(settings, "proactiveTelegramEnabled", False),
        "googleConnectedEmail": settings.googleConnectedEmail,
        "voiceFallbackConfig": merge_voice_fallback_config(
            (settings.modelPreferences or {}).get("voice")
        ),
    }


@router.patch("/settings")
async def update_settings(
    payload: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    settings = (await db.execute(select(JarvisSettings))).scalar_one_or_none()
    if not settings:
        settings = JarvisSettings()
        db.add(settings)

    allowed_fields = {
        "assistantName",
        "activeVoiceProvider",
        "activeVoiceId",
        "voiceCallAutoSend",
        "modelPreferences",
        "orchestrationMode",
        "maxParallelAgents",
        "ragTopK",
        "murfMonthlyCharCap",
        "reserveMurfForLiveCall",
        "pairedEdgeVoiceId",
        "behaviorStyleTone",
        "behaviorWarmth",
        "behaviorEnthusiasm",
        "behaviorEmoji",
        "behaviorVisualAnswers",
        "behaviorHeadersLists",
        "voiceEngineMode",
        "liveVoiceStandbySec",
        "runtimePreset",
        "wikiAutoCompileEnabled",
        "tier1FastReadsEnabled",
        "llmRotationPolicy",
        "agentModelOverrides",
        "gmailMonitorEnabled",
        "gmailPollMinutes",
        "requireApprovalForCrud",
        "defaultBrowserProvider",
        "primaryTimezone",
        "quietHoursEnabled",
        "quietHoursStart",
        "quietHoursEnd",
        "proactiveBriefingEnabled",
        "proactiveBriefingTime",
        "proactiveOverdueNudgeEnabled",
        "proactiveJobFollowupEnabled",
        "proactiveTelegramEnabled",
    }
    assistant_name_updated: str | None = None
    for field, val in payload.items():
        if field in allowed_fields:
            setattr(settings, field, val)
            if field == "assistantName" and isinstance(val, str) and val.strip():
                assistant_name_updated = val.strip()
        elif field == "voiceFallbackConfig" and isinstance(val, dict):
            existing_prefs = (
                dict(settings.modelPreferences)
                if isinstance(settings.modelPreferences, dict)
                else {}
            )
            existing_prefs["voice"] = merge_voice_fallback_config(val)
            settings.modelPreferences = existing_prefs

    if assistant_name_updated is not None:
        app_settings = (await db.execute(select(AppSettings))).scalar_one_or_none()
        if not app_settings:
            app_settings = AppSettings()
            db.add(app_settings)
        app_settings.assistantName = assistant_name_updated

    await db.commit()
    await db.refresh(settings)
    return {"success": True, "settings": await get_settings(None, db)}


@router.get("/persona")
async def get_persona(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    persona = (
        await db.execute(select(PersonaConfig).order_by(desc(PersonaConfig.version)))
    ).scalar_one_or_none()
    if not persona:
        return {"systemPrompt": "", "changeSummary": "", "isActive": True, "version": 0}
    return {
        "id": persona.id,
        "version": persona.version,
        "systemPrompt": persona.systemPrompt,
        "changeSummary": persona.changeSummary,
        "isActive": persona.isActive,
        "createdAt": persona.createdAt.isoformat(),
    }


@router.post("/persona", status_code=201)
async def create_persona(
    payload: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    latest = (
        await db.execute(select(PersonaConfig).order_by(desc(PersonaConfig.version)))
    ).scalar_one_or_none()
    next_version = (latest.version + 1) if latest else 1

    # Deactivate previous
    if latest:
        latest.isActive = False

    persona = PersonaConfig(
        version=next_version,
        systemPrompt=payload.get("systemPrompt", ""),
        changeSummary=payload.get("changeSummary", ""),
        isActive=True,
    )
    db.add(persona)
    await db.commit()
    await db.refresh(persona)
    return {"id": persona.id, "version": persona.version}


# ---------------------------------------------------------------------------
# Proactive Assistant & Shared Media State
# ---------------------------------------------------------------------------


@router.get("/briefing")
async def get_daily_briefing(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return timezone-aware Daily Briefing with overdue tasks, reminders, routines & job follow-ups."""
    return await build_daily_briefing_payload(db)


@router.post("/proactive/run")
async def trigger_proactive_tick(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    force: bool = False,
) -> dict[str, Any]:
    """Run proactive assistant notifications pass cleanly (respecting quiet hours unless `force=true`)."""
    return await run_proactive_tick(db, _get_redis(request), force=force)


@router.get("/proactive/notifications")
async def get_proactive_notifications(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=25, ge=1, le=100),
) -> dict[str, Any]:
    """Return active non-dismissed notifications alongside current daily briefing."""
    items = await list_recent_notifications(db, limit=limit)
    briefing = await build_daily_briefing_payload(db)
    return {"notifications": items, "briefing": briefing}


@router.get("/media")
async def get_shared_media_state(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    sessionId: str | None = None,
) -> dict[str, Any]:
    """Return shared media player state across chat, voice, and UI bar."""
    return await get_media_state(db, _get_redis(request), session_id=sessionId)


@router.post("/media/state")
async def update_shared_media_state(
    payload: MediaStatePatchRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Sync real frontend player events (play/pause/progress/volume/autoplay) back into Redis."""
    redis_client = _get_redis(request)
    cur = await get_media_state(db, redis_client, session_id=payload.sessionId)
    patch = payload.model_dump(exclude_none=True, exclude={"sessionId"})
    if "currentIndex" in patch and isinstance(cur.get("queue"), list):
        q = cur["queue"]
        idx = int(patch["currentIndex"])
        if 0 <= idx < len(q):
            patch["currentTrack"] = q[idx]
    return await persist_media_state(
        db, redis_client, {**cur, **patch}, session_id=payload.sessionId
    )


@router.post("/media/command")
async def run_media_command(
    payload: MediaCommandRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Execute a natural-language or control media command and return updated state."""
    res = await handle_media_intent(
        db,
        _get_redis(request),
        prompt=payload.command,
        session_id=payload.sessionId,
    )
    if res is None:
        return {"ok": False, "reply": "Command not recognized as a media action."}
    return {"ok": True, **res}
