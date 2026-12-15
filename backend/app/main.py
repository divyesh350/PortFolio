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

import httpx
import psycopg
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from fastapi import FastAPI
from redis.asyncio import Redis
from sqlalchemy.exc import SQLAlchemyError

from app.api.auth import router as auth_router
from app.api.browser import router as browser_router
from app.api.cms import router as cms_router
from app.api.health import router as health_router
from app.api.jarvis import router as jarvis_router
from app.api.life_os import router as life_os_router
from app.api.obsidian import router as obsidian_router
from app.api.portfolio import router as portfolio_router
from app.api.recruiter import router as recruiter_router
from app.api.resume import router as resume_router
from app.api.settings import router as settings_router
from app.api.telegram import router as telegram_router
from app.core.config import get_settings
from app.core.storage_guard import check_and_enforce_storage_budget
from app.core.utils import close_arq_pools
from app.db.neon_sync import run_nightly_b2_backup
from app.db.session import get_db_manager
from app.obsidian.vault_watcher import ObsidianVaultWatcher
from app.rag.memory_compactor import run_memory_compactor

logger = logging.getLogger(__name__)


async def _scheduled_storage_guard() -> None:
    try:
        await check_and_enforce_storage_budget(enforce=True)
    except (SQLAlchemyError, httpx.HTTPError, OSError, RuntimeError) as exc:
        logger.error("Scheduled storage_guard failed: %s", exc)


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


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage startup and shutdown for DB pools, Redis, and APScheduler."""
    settings = get_settings()
    db_mgr = get_db_manager()
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    app.state.redis = redis_client

    scheduler = AsyncIOScheduler(timezone="Asia/Kolkata")
    scheduler.add_job(
        _scheduled_storage_guard,
        CronTrigger(hour=2, minute=15, timezone="Asia/Kolkata"),
        id="storage_guard_daily",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_b2_backup,
        CronTrigger(hour=3, minute=30, timezone="Asia/Kolkata"),
        id="nightly_b2_backup",
        replace_existing=True,
    )
    scheduler.add_job(
        _scheduled_memory_compactor,
        CronTrigger(hour=2, minute=30, timezone="Asia/Kolkata"),
        id="memory_compactor_nightly",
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
        title="JARVIS Platform API",
        version="1.0.0",
        lifespan=lifespan,
    )
    # Core
    application.include_router(health_router)
    application.include_router(auth_router)
    # Portfolio CMS
    application.include_router(cms_router)
    application.include_router(portfolio_router)
    application.include_router(resume_router)
    # JARVIS Platform
    application.include_router(jarvis_router)
    application.include_router(settings_router)
    application.include_router(life_os_router)
    application.include_router(browser_router)
    application.include_router(obsidian_router)
    application.include_router(telegram_router)
    application.include_router(recruiter_router)
    return application


app = create_app()
