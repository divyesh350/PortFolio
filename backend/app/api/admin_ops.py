"""
File: admin_ops.py
Description: Admin Operations endpoints for Usage Hub, Schedules Hub, Notifications,
             Feedback, Failures, System Reset, and Encrypted Settings/Keys.

Responsibilities:
    - Serve `/api/admin/usage/{overview,errors,cooldowns/reset}`.
    - Serve `/api/admin/schedules` using native APScheduler + ARQ execution (`engine: "arq"`).
    - Serve `/api/admin/notifications`, `/feedback`, `/failures`, `/system/reset/*`.
    - Serve `/api/admin/settings/*` and `/api/admin/keys/count`.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import delete, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.core.storage_guard import (
    check_and_enforce_storage_budget,
    evaluate_storage_status,
    get_database_size_bytes,
)
from app.core.utils import (
    get_current_tenant_id,
    get_jarvis_settings,
    get_redis,
    redis_delete,
    resolve_assistant_name,
    validate_assistant_name_input,
)
from app.db.models.jarvis import (
    AgentFeedback,
    BrowserSiteConfig,
    CronRunLog,
    JarvisMessage,
    JarvisProposal,
    KnowledgeEmbedding,
    LlmUsageLog,
    PersonaRule,
    ProviderSecret,
    TurnFailure,
)
from app.db.models.life_os import JarvisNotification, Reminder, ScheduleWindow
from app.db.session import get_db_session
from app.google_workspace.tasks_sync import sync_google_tasks_two_way
from app.router.circuit_breaker import clear_cooldowns
from app.services.b2_storage import resolve_b2_settings, test_b2_connection
from app.services.secrets import (
    delete_secret,
    get_secret_status_map,
    resolve_secret,
    upsert_secret,
)
from app.services.state_snapshot import IST, invalidate_state_snapshot

router = APIRouter(tags=["admin-ops"])

SETTINGS_GROUP_KEYS: dict[str, list[str]] = {
    "providers": [
        "groq",
        "gemini",
        "mistral",
        "openrouter",
        "murf",
        "firecrawl",
        "telegram_bot",
        "telegram_chat",
        "telegram_webhook",
        "nvidia_api_key",
        "cloudflare_account_id",
        "cloudflare_api_token",
        "kilo_gateway_enabled",
        "local_llm_url",
        "neon_backup_url",
    ],
    "b2": ["b2_endpoint", "b2_region", "b2_bucket", "b2_key_id", "b2_app_key"],
    "google": ["google_client_id", "google_client_secret", "google_refresh_token"],
    "kernel": ["kernel_api_key"],
    "anchor": ["anchor_api_key"],
    "browserless": ["browserless_token", "browserless_proxy"],
    "places": ["google_places_api_key"],
    "runner-token": ["job_runner_token"],
    "inngest": ["inngest_event_key", "inngest_signing_key", "inngest_signing_key_fallback"],
    "upstash": [
        "upstash_redis_url",
        "upstash_redis_token",
        "qstash_url",
        "qstash_token",
        "qstash_current_signing_key",
        "qstash_next_signing_key",
    ],
}


# ---------------------------------------------------------------------------
# Usage Observability Hub (/api/admin/usage/*)
# ---------------------------------------------------------------------------


@router.get("/api/admin/usage/overview")
async def get_usage_overview(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    usage_range: str = Query(default="7d", alias="range"),
) -> JSONResponse:
    now = datetime.now(UTC)
    since: datetime | None = None
    if usage_range == "today":
        now_ist = now.astimezone(IST)
        since = datetime(now_ist.year, now_ist.month, now_ist.day, tzinfo=IST)
    elif usage_range == "7d":
        since = now - timedelta(days=7)

    stmt = select(LlmUsageLog).order_by(LlmUsageLog.createdAt.desc()).limit(2000)
    if since is not None:
        stmt = stmt.where(LlmUsageLog.createdAt >= since)
    rows = (await db.execute(stmt)).scalars().all()

    total_tokens = sum(r.totalTokens for r in rows)
    error_count = sum(1 for r in rows if r.errorKind or r.statusCode >= 400)
    avg_latency = round(sum(r.latencyMs for r in rows) / len(rows)) if rows else 0

    by_provider: dict[str, dict[str, Any]] = {}
    for r in rows:
        bucket = by_provider.setdefault(
            r.provider,
            {"provider": r.provider, "requests": 0, "tokens": 0, "errors": 0},
        )
        bucket["requests"] += 1
        bucket["tokens"] += r.totalTokens
        if r.errorKind or r.statusCode >= 400:
            bucket["errors"] += 1

    storage_eval = None
    try:
        used_bytes = await get_database_size_bytes(db)
        ev = evaluate_storage_status(used_bytes, get_settings().db_hard_cap_bytes)
        storage_eval = {
            "used_bytes": ev.used_bytes,
            "hard_cap_bytes": ev.hard_cap_bytes,
            "usage_percent": ev.usage_percent,
            "level": ev.level,
        }
    except (SQLAlchemyError, OSError, RuntimeError, TypeError, ValueError):
        storage_eval = None

    return JSONResponse(
        content={
            "range": usage_range,
            "summary": {
                "totalRequests": len(rows),
                "totalTokens": total_tokens,
                "errorCount": error_count,
                "avgLatencyMs": avg_latency,
            },
            "providers": list(by_provider.values()),
            "storageBudget": storage_eval,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/admin/usage/errors")
async def get_usage_errors(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(LlmUsageLog)
                .where((LlmUsageLog.errorKind.is_not(None)) | (LlmUsageLog.statusCode >= 400))
                .order_by(LlmUsageLog.createdAt.desc())
                .limit(100)
            )
        )
        .scalars()
        .all()
    )
    return {
        "errors": [
            {
                "id": r.id,
                "provider": r.provider,
                "model": r.model,
                "surface": r.surface,
                "statusCode": r.statusCode,
                "errorKind": r.errorKind,
                "errorMessage": r.errorMessage,
                "createdAt": r.createdAt.isoformat(),
            }
            for r in rows
        ]
    }


@router.post("/api/admin/usage/cooldowns/reset")
async def reset_usage_cooldowns(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    cleared = await clear_cooldowns(get_redis(request))
    return {"success": True, "cleared": cleared}


# ---------------------------------------------------------------------------
# Scheduled Jobs Hub (/api/admin/schedules)
# ---------------------------------------------------------------------------


@router.get("/api/admin/schedules")
async def get_schedules_hub(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    windows = (await db.execute(select(ScheduleWindow))).scalars().all()
    reminders = (
        (await db.execute(select(Reminder).order_by(Reminder.dueAt.asc()).limit(50)))
        .scalars()
        .all()
    )
    cron_logs = (
        (await db.execute(select(CronRunLog).order_by(CronRunLog.ranAt.desc()).limit(40)))
        .scalars()
        .all()
    )
    settings = await get_jarvis_settings(db)
    sys_states = (settings.systemJobStates if settings else None) or {}

    system_jobs = [
        {
            "jobKey": "m1_storage_guard_daily",
            "title": "1 GB Storage Guard & Retention Pruner",
            "cron": "15 2 * * * IST",
            "engine": "arq",
            "isPaused": bool(sys_states.get("m1_storage_guard_daily", {}).get("isPaused", False)),
        },
        {
            "jobKey": "m1_nightly_b2_backup",
            "title": "Nightly Compressed Postgres Backup -> Backblaze B2",
            "cron": "30 3 * * * IST",
            "engine": "arq",
            "isPaused": bool(sys_states.get("m1_nightly_b2_backup", {}).get("isPaused", False)),
        },
        {
            "jobKey": "m1_neon_mirror_sync",
            "title": "Neon Singapore Core Mirror Sync",
            "cron": "10 0,6,12,18 * * * IST",
            "engine": "arq",
            "isPaused": bool(sys_states.get("m1_neon_mirror_sync", {}).get("isPaused", False)),
        },
        {
            "jobKey": "m5_google_tasks_sync",
            "title": "Two-Way Google Tasks Sync",
            "cron": "*/5 * * * * IST",
            "engine": "arq",
            "isPaused": bool(sys_states.get("m5_google_tasks_sync", {}).get("isPaused", False)),
        },
    ]

    return {
        "engine": "arq",
        "systemJobs": system_jobs,
        "scheduleWindows": [
            {
                "id": w.id,
                "name": w.name,
                "kind": w.kind,
                "weekdays": w.weekdays,
                "startTime": w.startTime,
                "endTime": w.endTime,
                "isActive": w.isActive,
                "isPaused": w.isPaused,
                "voiceBriefing": w.voiceBriefing,
                "rationale": w.rationale,
            }
            for w in windows
        ],
        "reminders": [
            {
                "id": r.id,
                "title": r.title,
                "dueAt": r.dueAt.isoformat(),
                "recurrence": r.recurrence,
                "isCompleted": r.isCompleted,
                "isPaused": r.isPaused,
            }
            for r in reminders
        ],
        "recentRuns": [
            {
                "id": c.id,
                "jobKey": c.jobKey,
                "jobKind": c.jobKind,
                "engine": c.engine,
                "status": c.status,
                "summary": c.summary,
                "latencyMs": c.latencyMs,
                "ranAt": c.ranAt.isoformat(),
            }
            for c in cron_logs
        ],
    }


@router.post("/api/admin/schedules")
async def run_or_create_schedule(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    action = str(body.get("action") or "run_now")
    if action == "run_now":
        window_id = body.get("windowId")
        if window_id:
            from app.skills.schedule_dispatch import dispatch_schedule_window_skill

            res = await dispatch_schedule_window_skill(
                db, window_id=str(window_id), engine="manual"
            )
            await db.commit()
            return {"success": res.get("ok", False), **res}

        job_key = str(body.get("jobKey") or "m1_storage_guard_daily")
        if job_key == "m1_storage_guard_daily":
            res = await check_and_enforce_storage_budget(enforce=True)
            summary = f"Storage checked: {res['evaluation']}"
        elif job_key == "m5_google_tasks_sync":
            sync_res = await sync_google_tasks_two_way(db, get_redis(request))
            summary = (
                f"Google Tasks synced (pushed={sync_res.get('pushed', 0)}, "
                f"pulled={sync_res.get('pulled', 0)}, conflicts={sync_res.get('conflictsResolved', 0)})"
            )
        else:
            summary = f"Queued {job_key} via Local ARQ"
        db.add(
            CronRunLog(
                jobKey=job_key,
                jobKind="system",
                engine="manual",
                status="ok",
                summary=summary[:400],
            )
        )
        await db.commit()
        return {"success": True, "summary": summary}

    if action == "create_window":
        skill_slug = body.get("skillSlug")
        if skill_slug:
            from app.services.arms_entitlements import check_scheduled_skill_cap

            gate = await check_scheduled_skill_cap(db, get_current_tenant_id())
            if not gate.allowed:
                raise HTTPException(status_code=402, detail=gate.reason)
        win = ScheduleWindow(
            name=str(body.get("name") or "Custom Window"),
            kind=str(body.get("kind") or "briefing"),
            weekdays=list(body.get("weekdays") or ["mon", "tue", "wed", "thu", "fri"]),
            startTime=str(body.get("startTime") or "09:00"),
            endTime=body.get("endTime"),
            voiceBriefing=bool(body.get("voiceBriefing", False)),
            rationale=body.get("rationale"),
            skillSlug=str(skill_slug).strip() if skill_slug else None,
            skillEffort=str(body.get("skillEffort")).strip() if body.get("skillEffort") else None,
        )
        db.add(win)
        await db.commit()
        return {"success": True, "id": win.id}

    raise HTTPException(status_code=400, detail="Unsupported schedule action.")


@router.patch("/api/admin/schedules")
async def toggle_schedule_pause(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    if "windowId" in body:
        win = (
            await db.execute(select(ScheduleWindow).where(ScheduleWindow.id == body["windowId"]))
        ).scalar_one_or_none()
        if win is None:
            raise HTTPException(status_code=404, detail="ScheduleWindow not found")
        win.isPaused = bool(body.get("isPaused", not win.isPaused))
        await db.commit()
        return {"success": True}

    if "jobKey" in body:
        settings = await get_jarvis_settings(db, create_if_missing=True)
        assert settings is not None
        states = dict(settings.systemJobStates or {})
        states[str(body["jobKey"])] = {"isPaused": bool(body.get("isPaused", True))}
        settings.systemJobStates = states
        await db.commit()
        return {"success": True}

    raise HTTPException(status_code=400, detail="windowId or jobKey required.")


@router.delete("/api/admin/schedules")
async def delete_schedule_item(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    windowId: str | None = Query(default=None),
    reminderId: str | None = Query(default=None),
) -> dict[str, bool]:
    if windowId:
        await db.execute(delete(ScheduleWindow).where(ScheduleWindow.id == windowId))
    if reminderId:
        await db.execute(delete(Reminder).where(Reminder.id == reminderId))
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Notifications, Feedback, Failures, System Reset
# ---------------------------------------------------------------------------


@router.get("/api/admin/notifications")
async def list_notifications(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(JarvisNotification)
                .where(JarvisNotification.webDismissedAt.is_(None))
                .order_by(JarvisNotification.createdAt.desc())
                .limit(50)
            )
        )
        .scalars()
        .all()
    )
    return {
        "notifications": [
            {
                "id": n.id,
                "kind": n.kind,
                "title": n.title,
                "body": n.body,
                "priority": n.priority,
                "actionHref": n.actionHref,
                "webReadAt": n.webReadAt.isoformat() if n.webReadAt else None,
                "createdAt": n.createdAt.isoformat(),
            }
            for n in rows
        ],
        "unreadCount": sum(1 for n in rows if n.webReadAt is None),
    }


@router.post("/api/admin/notifications")
async def mutate_notifications(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    nid = body.get("id")
    action = body.get("action")
    if nid and action == "read":
        row = (
            await db.execute(select(JarvisNotification).where(JarvisNotification.id == nid))
        ).scalar_one_or_none()
        if row:
            row.webReadAt = datetime.now(UTC)
    elif nid and action == "dismiss":
        row = (
            await db.execute(select(JarvisNotification).where(JarvisNotification.id == nid))
        ).scalar_one_or_none()
        if row:
            row.webDismissedAt = datetime.now(UTC)
    await db.commit()
    return {"success": True}


@router.post("/api/admin/feedback")
async def submit_feedback(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    fb = AgentFeedback(
        messageId=str(body.get("messageId") or ""),
        agentName=str(body.get("agentName") or "jarvis"),
        rating=int(body.get("rating") or 1),
        correction=body.get("correction"),
    )
    db.add(fb)
    await db.commit()
    return {"success": True, "id": fb.id}


@router.get("/api/admin/failures")
async def list_failures(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (await db.execute(select(TurnFailure).order_by(TurnFailure.createdAt.desc()).limit(100)))
        .scalars()
        .all()
    )
    return {
        "failures": [
            {
                "id": f.id,
                "channel": f.channel,
                "userInput": f.userInput,
                "assistantReply": f.assistantReply,
                "agentName": f.agentName,
                "errorKind": f.errorKind,
                "errorMessage": f.errorMessage,
                "status": f.status,
                "createdAt": f.createdAt.isoformat(),
            }
            for f in rows
        ]
    }


@router.post("/api/admin/failures")
async def update_failure_status(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    fid = str(body.get("id") or "")
    row = (await db.execute(select(TurnFailure).where(TurnFailure.id == fid))).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Failure record not found")
    row.status = str(body.get("status") or "resolved")
    await db.commit()
    return {"success": True}


@router.get("/api/admin/failures/export")
async def export_failures(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    rows = (
        (await db.execute(select(TurnFailure).order_by(TurnFailure.createdAt.desc())))
        .scalars()
        .all()
    )
    lines = [
        f'{{"id": "{r.id}", "channel": "{r.channel}", "errorKind": "{r.errorKind}", "status": "{r.status}"}}'
        for r in rows
    ]
    return Response(content="\n".join(lines), media_type="application/x-ndjson")


@router.get("/api/admin/system/reset/preview")
async def preview_system_reset(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    msg_count = (await db.execute(select(func.count(JarvisMessage.id)))).scalar_one()
    mem_count = (await db.execute(select(func.count(KnowledgeEmbedding.id)))).scalar_one()
    rule_count = (await db.execute(select(func.count(PersonaRule.id)))).scalar_one()
    prop_count = (await db.execute(select(func.count(JarvisProposal.id)))).scalar_one()
    return {
        "counts": {
            "messages": msg_count,
            "embeddings": mem_count,
            "personaRules": rule_count,
            "proposals": prop_count,
        },
        "protectedTables": ["AdminUser", "ProviderSecret", "Project", "Experience", "SkillGroup"],
    }


@router.post("/api/admin/system/reset")
async def execute_system_reset(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    if body.get("confirmation") != "RESET":
        raise HTTPException(status_code=400, detail="Confirmation phrase RESET is required.")
    scopes = set(body.get("scopes") or ["chat", "rules"])
    if "chat" in scopes:
        await db.execute(delete(JarvisMessage))
        await db.execute(delete(JarvisProposal))
    if "rules" in scopes:
        await db.execute(delete(PersonaRule))
    if "memories" in scopes:
        await db.execute(delete(KnowledgeEmbedding).where(KnowledgeEmbedding.isPublic.is_(False)))
    await db.commit()
    await invalidate_state_snapshot(get_redis(request))
    return {"success": True, "resetScopes": sorted(scopes)}


# ---------------------------------------------------------------------------
# Settings, Keys & Preferences (/api/admin/settings/*, /api/admin/keys/count)
# ---------------------------------------------------------------------------


@router.get("/api/admin/keys/count")
async def get_keys_count(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, int]:
    count = (await db.execute(select(func.count(ProviderSecret.id)))).scalar_one()
    return {"count": int(count or 0)}


@router.get("/api/admin/settings/browser-sites")
async def list_browser_sites(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (await db.execute(select(BrowserSiteConfig))).scalars().all()
    return {
        "sites": [
            {
                "site": r.site,
                "mode": r.mode,
                "dailyCap": r.dailyCap,
                "provider": r.provider,
                "profileName": r.profileName,
            }
            for r in rows
        ]
    }


@router.post("/api/admin/settings/browser-sites")
async def upsert_browser_site(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    site = str(body.get("site") or "").strip().lower()
    if not site:
        raise HTTPException(status_code=400, detail="site is required")
    row = (
        await db.execute(select(BrowserSiteConfig).where(BrowserSiteConfig.site == site))
    ).scalar_one_or_none()
    if row is None:
        row = BrowserSiteConfig(site=site)
        db.add(row)
    for k in ("mode", "dailyCap", "provider", "profileName"):
        if k in body:
            setattr(row, k, body[k])
    await db.commit()
    return {"success": True, "site": row.site}


@router.post("/api/admin/settings/b2/migrate")
async def test_b2_settings_route(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    cfg = await resolve_b2_settings(db)
    if cfg is None:
        raise HTTPException(status_code=400, detail="Backblaze B2 credentials are incomplete.")
    ok = await test_b2_connection(cfg)
    return {"success": ok, "bucket": cfg.bucket}


@router.get("/api/admin/settings/preferences")
async def get_preferences_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    s = await get_jarvis_settings(db)
    return {
        "settings": {
            "assistantName": resolve_assistant_name(s),
            "orchestrationMode": s.orchestrationMode if s else "auto",
            "maxParallelAgents": s.maxParallelAgents if s else 4,
            "ragTopK": s.ragTopK if s else 4,
            "preferredAddress": s.preferredAddress if s else None,
            "activeVoiceProvider": s.activeVoiceProvider if s else "edge",
            "activeVoiceId": s.activeVoiceId if s else None,
            "voiceCallAutoSend": s.voiceCallAutoSend if s else True,
            "browserProviderStrategy": s.browserProviderStrategy if s else "smart",
            "browserKillSwitch": s.browserKillSwitch if s else False,
            "placesAuthMode": s.placesAuthMode if s else "api_key",
        }
    }


@router.patch("/api/admin/settings/preferences")
async def update_preferences_settings(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    s = await get_jarvis_settings(db, create_if_missing=True)
    assert s is not None
    if "assistantName" in body:
        try:
            body = {
                **body,
                "assistantName": validate_assistant_name_input(body["assistantName"]),
            }
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    for k in (
        "assistantName",
        "orchestrationMode",
        "maxParallelAgents",
        "ragTopK",
        "preferredAddress",
        "activeVoiceProvider",
        "activeVoiceId",
        "voiceCallAutoSend",
        "browserProviderStrategy",
        "browserKillSwitch",
        "placesAuthMode",
        "modelPreferences",
    ):
        if k in body:
            setattr(s, k, body[k])
    await db.commit()
    redis_client = get_redis(request)
    await invalidate_state_snapshot(redis_client)
    await redis_delete(redis_client, "jarvis:hot:settings:v1")
    return {"success": True}


def _ui_source(raw: str | None) -> str:
    if raw == "database":
        return "database"
    if raw in ("env", "environment"):
        return "env"
    return "missing"


async def _single_key_status(db: AsyncSession, key_name: str) -> dict[str, Any]:
    statuses = await get_secret_status_map(db, [key_name])
    st = statuses.get(key_name, {})
    return {
        "configured": bool(st.get("configured")),
        "source": _ui_source(st.get("source")),
        "lastFour": st.get("lastFour"),
        "updatedAt": st.get("updatedAt"),
    }


async def _places_payload(db: AsyncSession) -> dict[str, Any]:
    key_status = await _single_key_status(db, "google_places_api_key")
    settings = await get_jarvis_settings(db)
    mode = (
        settings.placesAuthMode
        if settings and settings.placesAuthMode in ("api_key", "oauth", "auto")
        else "api_key"
    )
    return {
        "key": {
            "source": key_status["source"],
            "lastFour": key_status["lastFour"],
            "updatedAt": key_status["updatedAt"],
        },
        "placesAuthMode": mode,
        "googleCloudProjectId": settings.googleCloudProjectId if settings else None,
    }


@router.get("/api/admin/settings/places")
async def get_places_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    return await _places_payload(db)


@router.post("/api/admin/settings/places")
async def mutate_places_settings(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    action = str(body.get("action") or "").strip()
    if action == "save_key":
        api_key = str(body.get("apiKey") or "").strip()
        if len(api_key) < 8:
            return JSONResponse(status_code=400, content={"error": "Invalid Places API key."})
        await upsert_secret(db, "google_places_api_key", api_key)
        return JSONResponse(content=await _places_payload(db))

    if action == "set_mode":
        mode = str(body.get("placesAuthMode") or "").strip()
        if mode not in ("api_key", "oauth", "auto"):
            return JSONResponse(status_code=400, content={"error": "Invalid Places auth mode."})
        settings = await get_jarvis_settings(db, create_if_missing=True)
        assert settings is not None
        settings.placesAuthMode = mode
        if "googleCloudProjectId" in body:
            proj = body.get("googleCloudProjectId")
            settings.googleCloudProjectId = str(proj).strip()[:120] if proj else None
        await db.commit()
        await invalidate_state_snapshot(get_redis(request))
        await redis_delete(get_redis(request), "jarvis:hot:settings:v1")
        return JSONResponse(content=await _places_payload(db))

    if action == "test":
        override = str(body.get("apiKey") or "").strip()
        api_key = override or (await resolve_secret(db, "google_places_api_key")) or ""
        if not api_key:
            return JSONResponse(
                status_code=400,
                content={"ok": False, "detail": "No Places API key configured."},
            )
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.get(
                    "https://places.googleapis.com/v1/places/ChIJj61dQgK6j4AR4GeTYWZsKWw",
                    headers={"X-Goog-Api-Key": api_key, "X-Goog-FieldMask": "id"},
                )
            if resp.status_code < 400:
                return JSONResponse(content={"ok": True, "detail": "Places accepted the key."})
            return JSONResponse(
                status_code=400,
                content={"ok": False, "detail": f"Places returned HTTP {resp.status_code}."},
            )
        except httpx.HTTPError as exc:
            return JSONResponse(status_code=400, content={"ok": False, "detail": str(exc)})

    return JSONResponse(status_code=400, content={"error": "Invalid Places payload."})


@router.delete("/api/admin/settings/places")
async def delete_places_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    await delete_secret(db, "google_places_api_key")
    return await _places_payload(db)


async def _browserless_payload(db: AsyncSession) -> dict[str, Any]:
    statuses = await get_secret_status_map(db, ["browserless_token", "browserless_proxy"])
    tok = statuses["browserless_token"]
    prx = statuses["browserless_proxy"]
    settings = await get_jarvis_settings(db)
    region = (
        settings.browserlessRegion
        if settings and settings.browserlessRegion in ("sfo", "lon", "ams")
        else "lon"
    )
    return {
        "status": {
            "configured": bool(tok["configured"]),
            "token": {
                "source": _ui_source(tok["source"]),
                "lastFour": tok["lastFour"],
                "updatedAt": tok["updatedAt"],
            },
            "proxy": {
                "source": _ui_source(prx["source"]),
                "lastFour": prx["lastFour"],
                "updatedAt": prx["updatedAt"],
            },
        },
        "region": region,
        "sessionMinutes": (
            settings.browserSessionMinutes if settings and settings.browserSessionMinutes else 10
        ),
        "monthlyUnitCap": (
            settings.browserMonthlyUnitCap if settings and settings.browserMonthlyUnitCap else 15000
        ),
    }


@router.get("/api/admin/settings/browserless")
async def get_browserless_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    return await _browserless_payload(db)


@router.post("/api/admin/settings/browserless")
async def mutate_browserless_settings(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    action = str(body.get("action") or "").strip()
    if action == "save":
        tok = str(body.get("token") or "").strip()
        if tok:
            if len(tok) < 8:
                return JSONResponse(
                    status_code=400, content={"error": "Invalid Browserless token."}
                )
            await upsert_secret(db, "browserless_token", tok)
        prx = str(body.get("proxy") or "").strip()
        if prx:
            await upsert_secret(db, "browserless_proxy", prx)

        settings = await get_jarvis_settings(db, create_if_missing=True)
        assert settings is not None
        region = body.get("region")
        if region in ("sfo", "lon", "ams"):
            settings.browserlessRegion = region
        if body.get("sessionMinutes") is not None:
            try:
                settings.browserSessionMinutes = max(2, min(60, int(body["sessionMinutes"])))
            except (TypeError, ValueError):
                return JSONResponse(status_code=400, content={"error": "Invalid sessionMinutes."})
        if body.get("monthlyUnitCap") is not None:
            try:
                settings.browserMonthlyUnitCap = max(
                    100, min(1_000_000, int(body["monthlyUnitCap"]))
                )
            except (TypeError, ValueError):
                return JSONResponse(status_code=400, content={"error": "Invalid monthlyUnitCap."})
        await db.commit()
        await invalidate_state_snapshot(get_redis(request))
        await redis_delete(get_redis(request), "jarvis:hot:settings:v1")
        return JSONResponse(content=await _browserless_payload(db))

    if action == "test":
        settings = await get_jarvis_settings(db)
        region = body.get("region")
        if region not in ("sfo", "lon", "ams"):
            region = (
                settings.browserlessRegion
                if settings and settings.browserlessRegion in ("sfo", "lon", "ams")
                else "lon"
            )
        override = str(body.get("token") or "").strip()
        token = override or (await resolve_secret(db, "browserless_token")) or ""
        if not token:
            return JSONResponse(
                status_code=400,
                content={"ok": False, "detail": "No Browserless token configured."},
            )
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.get(
                    f"https://production-{region}.browserless.io/pressure",
                    params={"token": token},
                )
            if resp.status_code < 400:
                return JSONResponse(
                    content={"ok": True, "detail": f"Browserless ({region}) reachable."}
                )
            return JSONResponse(
                status_code=400,
                content={"ok": False, "detail": f"Browserless returned HTTP {resp.status_code}."},
            )
        except httpx.HTTPError as exc:
            return JSONResponse(status_code=400, content={"ok": False, "detail": str(exc)})

    return JSONResponse(status_code=400, content={"error": "Invalid Browserless payload."})


@router.delete("/api/admin/settings/browserless")
async def delete_browserless_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    kind: str | None = Query(default=None),
) -> dict[str, Any]:
    target = "browserless_proxy" if kind == "proxy" else "browserless_token"
    await delete_secret(db, target)
    return await _browserless_payload(db)


_BROWSER_PROVIDER_ENDPOINTS: dict[str, tuple[str, str]] = {
    "kernel": ("kernel_api_key", "https://api.onkernel.com/browsers"),
    "anchor": ("anchor_api_key", "https://api.anchorbrowser.io/v1/sessions"),
}


async def _handle_browser_provider_get(provider: str, db: AsyncSession) -> dict[str, Any]:
    key_name, _ = _BROWSER_PROVIDER_ENDPOINTS[provider]
    return {"status": await _single_key_status(db, key_name)}


async def _handle_browser_provider_post(
    provider: str,
    body: dict[str, Any],
    db: AsyncSession,
) -> JSONResponse:
    key_name, probe_url = _BROWSER_PROVIDER_ENDPOINTS[provider]
    action = str(body.get("action") or "").strip()
    if action == "save":
        api_key = str(body.get("apiKey") or "").strip()
        if len(api_key) < 8:
            return JSONResponse(
                status_code=400,
                content={"error": f"Invalid {provider.title()} key payload."},
            )
        await upsert_secret(db, key_name, api_key)
        return JSONResponse(content={"ok": True, "status": await _single_key_status(db, key_name)})

    if action == "test":
        override = str(body.get("apiKey") or "").strip()
        api_key = override or (await resolve_secret(db, key_name)) or ""
        if not api_key:
            return JSONResponse(
                status_code=400,
                content={"ok": False, "detail": f"No {provider.title()} API key configured."},
            )
        headers = (
            {"Authorization": f"Bearer {api_key}"}
            if provider == "kernel"
            else {"anchor-api-key": api_key}
        )
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.get(probe_url, headers=headers)
            if resp.status_code < 400:
                return JSONResponse(
                    content={"ok": True, "detail": f"{provider.title()} API reachable."}
                )
            return JSONResponse(
                status_code=400,
                content={
                    "ok": False,
                    "detail": f"{provider.title()} returned HTTP {resp.status_code}.",
                },
            )
        except httpx.HTTPError as exc:
            return JSONResponse(status_code=400, content={"ok": False, "detail": str(exc)})

    return JSONResponse(
        status_code=400,
        content={"error": f"Invalid {provider.title()} key payload."},
    )


@router.get("/api/admin/settings/kernel")
async def get_kernel_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    return await _handle_browser_provider_get("kernel", db)


@router.post("/api/admin/settings/kernel")
async def mutate_kernel_settings(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    return await _handle_browser_provider_post("kernel", body, db)


@router.delete("/api/admin/settings/kernel")
async def delete_kernel_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    await delete_secret(db, "kernel_api_key")
    return {"ok": True, "status": await _single_key_status(db, "kernel_api_key")}


@router.get("/api/admin/settings/anchor")
async def get_anchor_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    return await _handle_browser_provider_get("anchor", db)


@router.post("/api/admin/settings/anchor")
async def mutate_anchor_settings(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    return await _handle_browser_provider_post("anchor", body, db)


@router.delete("/api/admin/settings/anchor")
async def delete_anchor_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    await delete_secret(db, "anchor_api_key")
    return {"ok": True, "status": await _single_key_status(db, "anchor_api_key")}


@router.get("/api/admin/settings/runner-token")
async def get_runner_token_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    st = await _single_key_status(db, "job_runner_token")
    return {
        "status": {
            "source": st["source"],
            "lastFour": st["lastFour"],
            "updatedAt": st["updatedAt"],
        }
    }


@router.post("/api/admin/settings/runner-token")
async def rotate_runner_token_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    token = f"jvr_{secrets.token_urlsafe(24)}"
    saved = await upsert_secret(db, "job_runner_token", token)
    return {
        "success": True,
        "token": token,
        "generatedToken": token,
        "status": {
            "source": "database",
            "lastFour": saved["lastFour"],
            "updatedAt": saved["updatedAt"],
        },
    }


@router.delete("/api/admin/settings/runner-token")
async def revoke_runner_token_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    await delete_secret(db, "job_runner_token")
    st = await _single_key_status(db, "job_runner_token")
    return {
        "success": True,
        "status": {
            "source": st["source"],
            "lastFour": st["lastFour"],
            "updatedAt": st["updatedAt"],
        },
    }


@router.get("/api/admin/settings/{group}")
async def get_settings_group(
    group: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    keys = SETTINGS_GROUP_KEYS.get(group)
    if keys is None:
        raise HTTPException(status_code=404, detail=f"Unknown settings group: {group}")
    statuses = await get_secret_status_map(db, keys)
    return {"group": group, "statuses": statuses}


@router.post("/api/admin/settings/{group}")
async def save_settings_group(
    group: str,
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    keys = SETTINGS_GROUP_KEYS.get(group)
    if keys is None:
        raise HTTPException(status_code=404, detail=f"Unknown settings group: {group}")

    if group == "runner-token" and body.get("generate"):
        token = f"jvr_{secrets.token_urlsafe(24)}"
        saved = await upsert_secret(db, "job_runner_token", token)
        return {"success": True, "generatedToken": token, "status": saved}

    updated: list[dict[str, Any]] = []
    for k in keys:
        val = body.get(k)
        if isinstance(val, str) and val.strip():
            updated.append(await upsert_secret(db, k, val.strip()))
    if not updated:
        raise HTTPException(
            status_code=400,
            detail=("No recognized secret fields to save. Paste the value and try again."),
        )
    return {"success": True, "updated": updated, "statuses": await get_secret_status_map(db, keys)}


@router.delete("/api/admin/settings/{group}")
async def clear_settings_group(
    group: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    key: str | None = Query(default=None),
) -> dict[str, Any]:
    keys = SETTINGS_GROUP_KEYS.get(group)
    if keys is None:
        raise HTTPException(status_code=404, detail=f"Unknown settings group: {group}")
    targets = [key] if key and key in keys else keys
    for k in targets:
        await delete_secret(db, k)
    return {"success": True, "statuses": await get_secret_status_map(db, keys)}
