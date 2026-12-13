"""
File: main.py
Description: FastAPI application entrypoint and lifespan manager for Project JARVIS v11.

Responsibilities:
    - Initialize async Postgres pools (Local PG17 + Neon DR), Local Redis 7 client,
      and native APScheduler jobs (storage guard, Neon mirror sync, nightly B2 backup).
    - Register API routers preserving `/api/*` URL contracts.
    - Cleanly release Redis and SQLAlchemy pools on shutdown.

Dependencies:
    - fastapi
    - redis.asyncio
    - apscheduler

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
import psycopg
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI
from redis.asyncio import Redis
from sqlalchemy.exc import SQLAlchemyError

from app.api.admin_ops import router as admin_ops_router
from app.api.artifacts import router as artifacts_router
from app.api.auth import obsidian_auth_router
from app.api.auth import router as auth_router
from app.api.billing import router as billing_router
from app.api.brain_jobs_browser import router as brain_jobs_browser_router
from app.api.candidate_browser import router as candidate_browser_router
from app.api.cms import router as cms_router
from app.api.command_center import router as command_center_router
from app.api.google_workspace import router as google_workspace_router
from app.api.health import router as health_router
from app.api.inbox_triage import router as inbox_triage_router
from app.api.jarvis import router as jarvis_router
from app.api.life_os import router as life_os_router
from app.api.onboarding import router as onboarding_router
from app.api.privacy import router as privacy_router
from app.api.skills import router as skills_router
from app.api.telegram_mt import router as telegram_mt_router
from app.api.v15_flagship import router as v15_flagship_router
from app.api.vault_routers import router as vault_routers_router
from app.core.config import get_settings
from app.core.storage_guard import check_and_enforce_storage_budget
from app.core.utils import close_arq_pools
from app.db.neon_sync import run_nightly_b2_backup, sync_core_tables_to_neon
from app.db.session import get_db_manager
from app.google_workspace.tasks_sync import sync_google_tasks_two_way
from app.obsidian.vault_watcher import ObsidianVaultWatcher
from app.rag.memory_compactor import run_memory_compactor
from app.rag.training_compiler import run_training_compiler
from app.router.quota_rotator import hydrate_quota_counters_from_db

logger = logging.getLogger(__name__)


async def _scheduled_storage_guard() -> None:
    try:
        await check_and_enforce_storage_budget(enforce=True)
    except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
        logger.error("Scheduled storage_guard failed: %s", exc)


async def _scheduled_neon_sync() -> None:
    try:
        await asyncio.to_thread(sync_core_tables_to_neon)
    except (psycopg.Error, OSError, RuntimeError) as exc:
        logger.error("Scheduled Neon mirror sync failed: %s", exc)


async def _scheduled_b2_backup() -> None:
    try:
        await asyncio.to_thread(run_nightly_b2_backup)
    except (psycopg.Error, OSError, RuntimeError) as exc:
        logger.error("Scheduled B2 backup failed: %s", exc)


async def _scheduled_memory_compactor() -> None:
    try:
        maker = get_db_manager().get_active_session_maker()
        async with maker() as session:
            await run_memory_compactor(session)
    except (SQLAlchemyError, OSError, RuntimeError) as exc:
        logger.error("Scheduled memory compactor failed: %s", exc)


async def _scheduled_training_compiler(redis_client: Redis) -> None:
    try:
        maker = get_db_manager().get_active_session_maker()
        async with maker() as session:
            await run_training_compiler(session, redis_client)
    except (SQLAlchemyError, OSError, RuntimeError) as exc:
        logger.error("Scheduled training compiler failed: %s", exc)


async def _scheduled_google_tasks_sync(redis_client: Redis) -> None:
    try:
        maker = get_db_manager().get_active_session_maker()
        async with maker() as session:
            await sync_google_tasks_two_way(session, redis_client)
    except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
        logger.error("Scheduled Google Tasks sync failed: %s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage startup and shutdown for DB pools, Redis, and APScheduler."""
    settings = get_settings()
    db_mgr = get_db_manager()
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    app.state.redis = redis_client

    # Hydrate today's IST RPD/TPD quota counters from Postgres on startup
    try:
        local_maker = db_mgr.get_active_session_maker()
        async with local_maker() as session:
            await hydrate_quota_counters_from_db(session, redis_client)
    except (SQLAlchemyError, OSError) as exc:
        logger.debug("Startup quota hydration skipped: %s", exc)

    scheduler = AsyncIOScheduler(timezone="Asia/Kolkata")
    scheduler.add_job(
        _scheduled_storage_guard,
        CronTrigger(hour=2, minute=15, timezone="Asia/Kolkata"),
        id="m1_storage_guard_daily",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_b2_backup,
        CronTrigger(hour=3, minute=30, timezone="Asia/Kolkata"),
        id="m1_nightly_b2_backup",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_memory_compactor,
        CronTrigger(hour=2, minute=30, timezone="Asia/Kolkata"),
        id="m4_memory_compactor_nightly",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_training_compiler,
        CronTrigger(hour=3, minute=0, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="m4_self_trainer_nightly",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_neon_sync,
        CronTrigger(hour="0,6,12,18", minute=10, timezone="Asia/Kolkata"),
        id="m1_neon_mirror_sync",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_google_tasks_sync,
        IntervalTrigger(minutes=5, timezone="Asia/Kolkata"),
        args=[redis_client],
        id="m5_google_tasks_sync",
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
        await close_arq_pools()
        await redis_client.aclose()
        await db_mgr.close()


def create_app() -> FastAPI:
    """Construct the FastAPI application instance."""
    application = FastAPI(
        title="JARVIS v11 Sovereign Backend",
        version="11.0.0",
        lifespan=lifespan,
    )
    application.include_router(health_router)
    application.include_router(auth_router)
    application.include_router(obsidian_auth_router)
    application.include_router(cms_router)
    application.include_router(life_os_router)
    application.include_router(jarvis_router)
    application.include_router(v15_flagship_router)
    application.include_router(command_center_router)
    application.include_router(artifacts_router)
    application.include_router(skills_router)
    application.include_router(inbox_triage_router)
    application.include_router(vault_routers_router)
    application.include_router(google_workspace_router)
    application.include_router(admin_ops_router)
    application.include_router(candidate_browser_router)
    application.include_router(brain_jobs_browser_router)
    application.include_router(onboarding_router)
    application.include_router(billing_router)
    application.include_router(telegram_mt_router)
    application.include_router(privacy_router)
    return application


app = create_app()
