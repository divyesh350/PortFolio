"""
File: worker.py
Description: ARQ background worker executing Docker Chromium / cloud CDP browser
             automation jobs and periodic background tasks.

Run:
    arq app.browser.worker.WorkerSettings

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import logging
from typing import Any, ClassVar

from arq.connections import RedisSettings
from redis.asyncio import Redis

from app.browser.providers import execute_browser_session
from app.core.config import get_settings
from app.db.session import get_db_manager

logger = logging.getLogger(__name__)


async def startup(ctx: dict[str, Any]) -> None:
    settings = get_settings()
    ctx["redis"] = Redis.from_url(settings.redis_url, decode_responses=True)


async def shutdown(ctx: dict[str, Any]) -> None:
    redis_client = ctx.get("redis")
    if redis_client is not None:
        await redis_client.aclose()


async def execute_browser_session_job(ctx: dict[str, Any], session_id: str) -> dict[str, Any]:
    """Execute a queued `BrowserSession` inside the worker container."""
    maker = get_db_manager().get_active_session_maker()
    redis_client = ctx.get("redis")
    async with maker() as db:
        return await execute_browser_session(db, redis_client, session_id)


def _redis_settings() -> RedisSettings:
    return RedisSettings.from_dsn(get_settings().redis_url)


class WorkerSettings:
    functions: ClassVar[list[Any]] = [execute_browser_session_job]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = _redis_settings()
    max_jobs = 4
    job_timeout = 660
