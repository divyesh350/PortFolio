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
from app.rag.memory_compactor import run_memory_compactor
from app.services.gmail_delivery import dispatch_queued_gmail, recover_abandoned_gmail
from app.services.gmail_monitor import sync_and_triage_gmail
from app.services.research_archive import sync_next_research_note
from app.services.telemetry_bus import start_run

logger = logging.getLogger(__name__)


async def _scheduled_job_scout(redis_client: Redis | None = None) -> None:
    from app.services.job_workflow import assess_candidate_readiness, discover_and_rank_jobs

    if redis_client is None:
        return
    key = "jarvis:scout"
    if await redis_client.get(key) not in ("1", b"1"):
        return
    today = datetime.now(UTC).date()
    if not await redis_client.set(f"{key}:{today}", "1", nx=True, ex=172800):
        return
    result = "Search interrupted"
    try:
        maker = get_db_manager().get_active_session_maker()
        async with maker() as db:
            ready = await assess_candidate_readiness(db)
            roles = ready["targetRoles"]
            cities = ready["preferredLocations"]
            gaps = ready["missingCoreFields"] + ready["missingPreferenceFields"]
            if gaps or not roles or not cities:
                result = "Profile incomplete: " + ", ".join(gaps)
                return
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


async def _scheduled_memory_compactor(redis_client: Redis | None = None) -> None:
    try:
        maker = get_db_manager().get_active_session_maker()
        async with maker() as session:
            handle = await start_run(
                session,
                redis_client,
                trigger_type="schedule",
                trigger_ref_id="sys-memory-compactor",
                title="Routine · Memory Compactor",
                active_region="rag",
            )
            await handle.emit(
                "schedule_fired",
                "rag",
                "Compacting near-duplicate memory clusters (>= 0.82 cosine)",
                tool_id="brain_rag",
                tool_name="memory_compactor",
                orbit_id="brain",
                status="running",
            )
            res = await run_memory_compactor(session)
            await handle.emit(
                "tool_done",
                "rag",
                f"Merged {res.get('merged_clusters', 0)} clusters · superseded {res.get('superseded_chunks', 0)}",
                tool_id="brain_rag",
                tool_name="memory_compactor",
                orbit_id="brain",
                status="ok",
                payload=res,
            )
            await handle.finish("completed", "Memory compactor finished")
    except (SQLAlchemyError, OSError, RuntimeError) as exc:
        logger.error("Scheduled memory compactor failed: %s", exc)


async def _scheduled_research_archive(redis_client: Redis | None = None) -> None:
    from app.services.research_archive import classify_archive_error

    maker = get_db_manager().get_active_session_maker()
    settings = get_settings()
    try:
        async with maker() as session:
            await sync_next_research_note(session, settings.obsidian_vault_path)
    except (SQLAlchemyError, OSError, RuntimeError, ValueError) as exc:
        kind = classify_archive_error(exc)
        logger.warning("Research archive pending: %s", kind)
        if redis_client is not None and kind == "integrity":
            backoff_key = "jarvis:research_archive:integrity_backoff"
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
    maker = get_db_manager().get_active_session_maker()
    try:
        async with maker() as session:
            await recover_abandoned_gmail(session)
            await dispatch_queued_gmail(session, redis_client)
    except (SQLAlchemyError, OSError, RuntimeError) as exc:
        logger.error("Scheduled Gmail delivery failed: %s", type(exc).__name__)


async def _scheduled_gmail_monitor(redis_client: Redis | None = None) -> None:
    maker = get_db_manager().get_active_session_maker()
    try:
        async with maker() as session:
            from app.core.utils import account_context

            enabled = (
                await session.execute(
                    select(JarvisSettings.tenantId, JarvisSettings.ownerId).where(
                        JarvisSettings.gmailMonitorEnabled.is_(True),
                        JarvisSettings.quarantineReason.is_(None),
                    )
                )
            ).all()
        for tenant, owner in enabled:
            if tenant and owner:
                with account_context(tenant, owner):
                    async with maker() as session:
                        await sync_and_triage_gmail(session, redis_client, max_messages=10)
    except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
        logger.error("Scheduled Gmail monitor failed: %s", exc)


async def _scheduled_proactive_tick(redis_client: Redis | None = None) -> None:
    from app.services.proactive_assistant import run_proactive_tick

    maker = get_db_manager().get_active_session_maker()
    try:
        async with maker() as session:
            await run_proactive_tick(session, redis_client)
    except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
        logger.error("Scheduled proactive assistant tick failed: %s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage startup and shutdown for DB pools, Redis, and APScheduler."""
    settings = get_settings()
    db_mgr = get_db_manager()
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    app.state.redis = redis_client
    app.state.http_client = get_http_client()

    scheduler = AsyncIOScheduler(timezone="Asia/Kolkata")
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
        _scheduled_memory_compactor,
        CronTrigger(hour=2, minute=30, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="memory_compactor_nightly",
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
        await close_http_clients()
        await close_arq_pools()
        await redis_client.aclose()
        await db_mgr.close()


def create_app() -> FastAPI:
    """Construct the FastAPI application instance."""
    from app.core.request_middleware import RedactingAccessLogFilter, RequestIdMiddleware

    logging.getLogger("uvicorn.access").addFilter(RedactingAccessLogFilter())
    application = FastAPI(
        title="JARVIS Platform API",
        version="1.0.0",
        lifespan=lifespan,
    )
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
    application.include_router(browser_router)
    application.include_router(obsidian_router)
    application.include_router(telegram_router)
    application.include_router(recruiter_router)
    return application


app = create_app()
