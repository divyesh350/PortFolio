"""
File: main.py
Description: FastAPI application entrypoint for single-user Portfolio + JARVIS Platform.

Responsibilities:
    - Initialize async Postgres pools, Redis client, and APScheduler jobs.
    - Register API routers for portfolio CMS, JARVIS chat, Telegram, Obsidian, Life OS, Browser.

Dependencies:
    - fastapi
    - redis.asyncio
    - apscheduler

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import httpx
import psycopg
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.api.auth import router as auth_router
from app.api.brain import router as brain_router
from app.api.browser import router as browser_router
from app.api.cms import router as cms_router
from app.api.health import router as health_router
from app.api.jarvis import router as jarvis_router
from app.api.life_os import router as life_os_router
from app.api.obsidian import router as obsidian_router
from app.api.portfolio import router as portfolio_router
from app.api.qa_workspace import router as qa_router
from app.api.recruiter import router as recruiter_router
from app.api.resume import router as resume_router
from app.api.settings import router as settings_router
from app.api.telegram import router as telegram_router
from app.api.unified_voice import router as unified_voice_router
from app.api.voice import router as voice_router
from app.core.config import get_settings
from app.core.storage_guard import check_and_enforce_storage_budget
from app.core.utils import close_arq_pools, close_http_clients, get_http_client
from app.db.models.jarvis import JarvisSettings
from app.db.neon_sync import run_nightly_b2_backup
from app.db.session import get_db_manager
from app.obsidian.vault_watcher import ObsidianVaultWatcher
from app.services.gmail_delivery import dispatch_queued_gmail, recover_abandoned_gmail
from app.services.gmail_monitor import sync_and_triage_gmail
from app.services.research_archive import sync_next_research_note
from app.services.telemetry_bus import start_run

logger = logging.getLogger(__name__)


async def _iter_active_scopes(
    maker: Any, *, filter_expr: Any | None = None
) -> list[tuple[str, str]]:
    """Return distinct active (tenantId, ownerId) pairs from JarvisSettings."""
    from app.db.models.jarvis import JarvisSettings

    async with maker() as session:
        query = select(JarvisSettings.tenantId, JarvisSettings.ownerId).where(
            JarvisSettings.quarantineReason.is_(None)
        )
        if filter_expr is not None:
            query = query.where(filter_expr)
        rows = (await session.execute(query)).all()
    seen: set[tuple[str, str]] = set()
    scopes: list[tuple[str, str]] = []
    for tid, oid in rows:
        if tid and oid and (tid, oid) not in seen:
            seen.add((tid, oid))
            scopes.append((str(tid), str(oid)))
    return scopes


async def _scheduled_job_scout(redis_client: Redis | None = None) -> None:
    from app.core.utils import AccountScope, account_context, scope_redis_key
    from app.services.job_workflow import assess_candidate_readiness, discover_and_rank_jobs

    if redis_client is None:
        return
    maker = get_db_manager().get_active_session_maker()
    scopes = await _iter_active_scopes(maker)
    today = datetime.now(UTC).date()
    for tenant, owner in scopes:
        scope = AccountScope(tenant_id=tenant, owner_id=owner)
        key = scope_redis_key(scope, "jarvis:scout")
        if await redis_client.get(key) not in ("1", b"1"):
            continue
        if not await redis_client.set(f"{key}:{today}", "1", nx=True, ex=172800):
            continue
        result = "Search interrupted"
        try:
            with account_context(tenant, owner):
                async with maker() as db:
                    ready = await assess_candidate_readiness(db)
                    roles = ready["targetRoles"]
                    cities = ready["preferredLocations"]
                    gaps = ready["missingCoreFields"] + ready["missingPreferenceFields"]
                    if gaps or not roles or not cities:
                        result = "Profile incomplete: " + ", ".join(gaps)
                        continue
                    slot = today.toordinal()
                    outcome = await discover_and_rank_jobs(
                        db,
                        role_query=roles[slot % len(roles)],
                        location_query=cities[(slot // len(roles)) % len(cities)],
                        limit=5,
                    )
                    count = len(outcome.get("jobs") or [])
                    result = f"{count} matches" if outcome.get("ok") else "Search unavailable"
        finally:
            await redis_client.set(f"{key}:last", f"{today} · {result}")


async def _scheduled_memory_compactor(redis_client: Redis | None = None) -> None:
    from app.core.utils import account_context
    from app.db.session import apply_rls_scope
    from app.rag.memory_compactor import run_memory_compactor

    if redis_client is not None:
        today_key = f"jarvis:leader:memory_compactor:{datetime.now(UTC).date()}"
        if not await redis_client.set(today_key, "1", nx=True, ex=3600):
            return
    maker = get_db_manager().get_active_session_maker()
    for tenant, owner in await _iter_active_scopes(maker):
        with account_context(tenant, owner):
            async with maker() as db:
                await apply_rls_scope(db, tenant_id=tenant, owner_id=owner)
                await run_memory_compactor(db)


async def _scheduled_event_retention_prune(redis_client: Redis | None = None) -> None:
    from datetime import timedelta

    from sqlalchemy import delete

    from app.db.models.workflow import JarvisEventJournal

    if redis_client is not None:
        today_key = f"jarvis:leader:event_prune:{datetime.now(UTC).date()}"
        if not await redis_client.set(today_key, "1", nx=True, ex=3600):
            return
    days = get_settings().jarvis_event_retention_days
    cutoff = datetime.now(UTC) - timedelta(days=days)
    maker = get_db_manager().get_active_session_maker()
    async with maker() as db:
        await db.execute(delete(JarvisEventJournal).where(JarvisEventJournal.occurredAt < cutoff))
        await db.commit()


async def _scheduled_routines_tick(redis_client: Redis | None = None) -> None:
    """Record deduplicated `RoutineOccurrence` entries for active scheduled windows."""
    from zoneinfo import ZoneInfo

    from sqlalchemy import select
    from sqlalchemy.exc import IntegrityError

    from app.core.utils import AccountScope, account_context, get_jarvis_settings, owned
    from app.db.models.base import new_id
    from app.db.models.life_os import ScheduleWindow
    from app.db.models.workflow import RoutineOccurrence
    from app.db.session import apply_rls_scope
    from app.services.datetime_parser import is_within_quiet_hours

    now_utc = datetime.now(UTC)
    if redis_client is not None:
        minute_key = f"jarvis:leader:routines:{now_utc.strftime('%Y%m%d%H%M')}"
        if not await redis_client.set(minute_key, "1", nx=True, ex=120):
            return
    maker = get_db_manager().get_active_session_maker()
    for tenant, owner in await _iter_active_scopes(maker):
        scope = AccountScope(tenant_id=tenant, owner_id=owner)
        with account_context(tenant, owner):
            async with maker() as db:
                await apply_rls_scope(db, tenant_id=tenant, owner_id=owner)
                prefs = await get_jarvis_settings(db, create_if_missing=False)
                tz_name = (
                    getattr(prefs, "primaryTimezone", None) or "Asia/Kolkata"
                    if prefs is not None
                    else "Asia/Kolkata"
                )
                if (
                    prefs is not None
                    and getattr(prefs, "quietHoursEnabled", False)
                    and is_within_quiet_hours(
                        getattr(prefs, "quietHoursStart", "22:00"),
                        getattr(prefs, "quietHoursEnd", "08:00"),
                        tz_name=tz_name,
                    )
                ):
                    continue
                local_now = now_utc.astimezone(ZoneInfo(tz_name))
                hhmm = local_now.strftime("%H:%M")
                day_str = local_now.strftime("%Y-%m-%d")
                windows = (
                    (
                        await db.execute(
                            select(ScheduleWindow).where(
                                ScheduleWindow.isActive.is_(True),
                                ScheduleWindow.startTime == hhmm,
                                *owned(ScheduleWindow, scope),
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                for win in windows:
                    occ_key = f"{tenant}:{owner}:{win.id}:{day_str}:{hhmm}"
                    try:
                        async with db.begin_nested():
                            db.add(
                                RoutineOccurrence(
                                    id=new_id(),
                                    tenantId=tenant,
                                    ownerId=owner,
                                    scheduleId=win.id,
                                    occurrenceKey=occ_key,
                                    scheduledForUtc=now_utc,
                                    status="pending",
                                )
                            )
                            await db.flush()
                    except IntegrityError:
                        continue
                await db.commit()


async def _scheduled_storage_guard(redis_client: Redis | None = None) -> None:
    maker = get_db_manager().get_active_session_maker()
    try:
        async with maker() as session:
            handle = await start_run(
                session,
                redis_client,
                trigger_type="schedule",
                trigger_ref_id="sys-storage-guard",
                title="Routine · Storage Guard",
                active_region="tools",
            )
            await handle.emit(
                "schedule_fired",
                "tools",
                "Storage guard check started",
                tool_id="backup_infra",
                tool_name="storage_guard",
                orbit_id="backup",
                status="running",
            )
            res = await check_and_enforce_storage_budget(enforce=True)
            await handle.emit(
                "tool_done",
                "tools",
                "Storage guard check complete",
                tool_id="backup_infra",
                tool_name="storage_guard",
                orbit_id="backup",
                status="ok",
                payload=res if isinstance(res, dict) else None,
            )
            await handle.finish("completed", "Storage guard complete")
    except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
        logger.error("Scheduled storage_guard failed: %s", exc)


async def _scheduled_b2_backup(redis_client: Redis | None = None) -> None:
    maker = get_db_manager().get_active_session_maker()
    try:
        async with maker() as session:
            handle = await start_run(
                session,
                redis_client,
                trigger_type="schedule",
                trigger_ref_id="sys-b2-backup",
                title="Routine · Nightly B2 Backup",
                active_region="tools",
            )
            await handle.emit(
                "schedule_fired",
                "tools",
                "Running pg_dump + Backblaze B2 upload",
                tool_id="backup_infra",
                tool_name="nightly_b2_backup",
                orbit_id="backup",
                status="running",
            )
            await asyncio.to_thread(run_nightly_b2_backup)
            await handle.emit(
                "tool_done",
                "tools",
                "Nightly B2 backup completed",
                tool_id="backup_infra",
                tool_name="nightly_b2_backup",
                orbit_id="backup",
                status="ok",
            )
            await handle.finish("completed", "Nightly B2 backup completed")
    except (psycopg.Error, OSError, RuntimeError) as exc:
        logger.error("Scheduled B2 backup failed: %s", exc)


async def _scheduled_research_archive(redis_client: Redis | None = None) -> None:
    from app.core.utils import AccountScope, account_context, scope_redis_key
    from app.services.research_archive import classify_archive_error

    maker = get_db_manager().get_active_session_maker()
    settings = get_settings()
    for tenant, owner in await _iter_active_scopes(maker):
        scope = AccountScope(tenant_id=tenant, owner_id=owner)
        try:
            with account_context(tenant, owner):
                async with maker() as session:
                    await sync_next_research_note(session, settings.obsidian_vault_path)
        except (SQLAlchemyError, OSError, RuntimeError, ValueError) as exc:
            kind = classify_archive_error(exc)
            logger.warning("Research archive pending: %s", kind)
            if redis_client is not None and kind == "integrity":
                backoff_key = scope_redis_key(scope, "jarvis:research_archive:integrity_backoff")
                try:
                    count = await redis_client.incr(backoff_key)
                    if count == 1:
                        await redis_client.expire(backoff_key, 300)
                    if count > 8:
                        logger.error(
                            "Research archive integrity failures exceeded backoff; check Obsidian index scope"
                        )
                except (OSError, RuntimeError):
                    pass


async def _scheduled_gmail_delivery(redis_client: Redis | None = None) -> None:
    from app.core.utils import account_context

    maker = get_db_manager().get_active_session_maker()
    for tenant, owner in await _iter_active_scopes(maker):
        try:
            with account_context(tenant, owner):
                async with maker() as session:
                    await recover_abandoned_gmail(session)
                    await dispatch_queued_gmail(session, redis_client)
        except (SQLAlchemyError, OSError, RuntimeError) as exc:
            logger.error("Scheduled Gmail delivery failed: %s", type(exc).__name__)


async def _scheduled_gmail_monitor(redis_client: Redis | None = None) -> None:
    from app.core.utils import account_context

    maker = get_db_manager().get_active_session_maker()
    try:
        scopes = await _iter_active_scopes(
            maker, filter_expr=JarvisSettings.gmailMonitorEnabled.is_(True)
        )
        for tenant, owner in scopes:
            with account_context(tenant, owner):
                async with maker() as session:
                    await sync_and_triage_gmail(session, redis_client, max_messages=10)
    except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
        logger.error("Scheduled Gmail monitor failed: %s", exc)


async def _scheduled_proactive_tick(redis_client: Redis | None = None) -> None:
    from app.core.utils import account_context
    from app.services.proactive_assistant import run_proactive_tick

    maker = get_db_manager().get_active_session_maker()
    for tenant, owner in await _iter_active_scopes(maker):
        try:
            with account_context(tenant, owner):
                async with maker() as session:
                    await run_proactive_tick(session, redis_client)
        except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
            logger.error("Scheduled proactive assistant tick failed: %s", exc)


async def _scheduled_task_review_recovery() -> None:
    from app.core.utils import account_context
    from app.services.approvals.task_review_graph import recover_pending_task_reviews
    from app.services.feature_flags import langgraph_task_review_enabled

    if not langgraph_task_review_enabled():
        return
    maker = get_db_manager().get_active_session_maker()
    for tenant, owner in await _iter_active_scopes(maker):
        try:
            with account_context(tenant, owner):
                async with maker() as session:
                    await recover_pending_task_reviews(session)
        except (SQLAlchemyError, OSError, RuntimeError) as exc:
            logger.error("Scheduled task review recovery failed: %s", type(exc).__name__)


async def _dispatch_research():
    from app.services.agent_runtime.jobs import dispatch
    from app.services.feature_flags import agent_v2_enabled

    if agent_v2_enabled():
        maker = get_db_manager().get_active_session_maker()
        await dispatch(maker, await _iter_active_scopes(maker), get_settings().redis_url)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage startup and shutdown for DB pools, Redis, and APScheduler."""
    from app.core.config import load_repo_dotenv

    load_repo_dotenv()
    settings = get_settings()
    db_mgr = get_db_manager()
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    app.state.redis = redis_client
    app.state.http_client = get_http_client()

    from app.services.approvals.task_review_graph import start_graph_runtime

    await start_graph_runtime(settings.normalized_sync_database_url())

    from app.rag.backfill import backfill_embeddings
    from app.services.background_agents import sweep_tasks
    from app.services.swarm.runner import sweep_swarms

    scheduler = AsyncIOScheduler(timezone="Asia/Kolkata")
    scheduler.add_job(
        _dispatch_research,
        "interval",
        seconds=5,
        id="research_outbox",
        max_instances=1,
        coalesce=True,
    )
    scheduler.add_job(
        sweep_tasks,
        "interval",
        seconds=30,
        id="agent_heartbeat_sweep",
        max_instances=1,
        coalesce=True,
    )
    scheduler.add_job(
        sweep_swarms,
        "interval",
        seconds=30,
        id="swarm_heartbeat_sweep",
        max_instances=1,
        coalesce=True,
    )
    scheduler.add_job(
        backfill_embeddings,
        "interval",
        minutes=5,
        id="embedding_backfill",
        max_instances=1,
        coalesce=True,
    )
    scheduler.add_job(
        _scheduled_job_scout,
        CronTrigger(day_of_week="mon-fri", hour=8, minute=30, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="weekday_job_scout",
        misfire_grace_time=900,
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_storage_guard,
        CronTrigger(hour=2, minute=15, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="storage_guard_daily",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_b2_backup,
        CronTrigger(hour=3, minute=30, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="nightly_b2_backup",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_gmail_monitor,
        IntervalTrigger(minutes=15),
        args=[redis_client],
        id="gmail_monitor_poll",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_proactive_tick,
        IntervalTrigger(minutes=15),
        args=[redis_client],
        id="proactive_assistant_tick",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_gmail_delivery,
        IntervalTrigger(seconds=15),
        args=[redis_client],
        id="gmail_delivery",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_research_archive,
        IntervalTrigger(seconds=30),
        args=[redis_client],
        id="research_archive",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_task_review_recovery,
        IntervalTrigger(seconds=30),
        id="task_review_recovery",
        max_instances=1,
        coalesce=True,
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_memory_compactor,
        CronTrigger(hour=2, minute=30, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="memory_compactor_daily",
        max_instances=1,
        coalesce=True,
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_event_retention_prune,
        CronTrigger(hour=3, minute=15, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="event_journal_retention_daily",
        max_instances=1,
        coalesce=True,
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_routines_tick,
        IntervalTrigger(minutes=1),
        args=[redis_client],
        id="scheduled_routines_tick",
        max_instances=1,
        coalesce=True,
        replace_existing=True,
    )
    scheduler.start()
    app.state.scheduler = scheduler

    vault_watcher = ObsidianVaultWatcher(
        settings.obsidian_vault_path,
        db_mgr.get_active_session_maker(),
        redis_client,
    )
    vault_watcher.start(asyncio.get_running_loop())
    app.state.vault_watcher = vault_watcher

    try:
        yield
    finally:
        vault_watcher.stop()
        scheduler.shutdown(wait=False)
        from app.services.approvals.task_review_graph import stop_graph_runtime

        await stop_graph_runtime()
        await close_http_clients()
        await close_arq_pools()
        await redis_client.aclose()
        await db_mgr.close()


def create_app() -> FastAPI:
    """Construct the FastAPI application instance."""
    from app.core.request_middleware import (
        CsrfOriginMiddleware,
        RedactingAccessLogFilter,
        RequestIdMiddleware,
    )

    logging.getLogger("uvicorn.access").addFilter(RedactingAccessLogFilter())
    application = FastAPI(
        title="JARVIS Platform API",
        version="1.0.0",
        lifespan=lifespan,
    )
    application.add_middleware(CsrfOriginMiddleware)
    application.add_middleware(RequestIdMiddleware)
    # Core
    application.include_router(health_router)
    application.include_router(auth_router)
    application.include_router(qa_router)
    # Portfolio CMS
    application.include_router(cms_router)
    application.include_router(portfolio_router)
    application.include_router(resume_router)
    # JARVIS Platform
    application.include_router(jarvis_router)
    application.include_router(voice_router)
    application.include_router(unified_voice_router)
    application.include_router(brain_router)
    application.include_router(settings_router)
    application.include_router(life_os_router)
    from app.api.personal_chrome import browser_agent

    application.add_api_websocket_route("/ws/browser-agent", browser_agent)
    application.include_router(browser_router)
    application.include_router(obsidian_router)
    application.include_router(telegram_router)
    application.include_router(recruiter_router)
    return application


app = create_app()
