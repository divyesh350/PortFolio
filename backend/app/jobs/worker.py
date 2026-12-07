"""
File: worker.py
Description: Persistent ARQ worker configuration for JARVIS v11 background durable jobs.

Responsibilities:
    - Maintain a single shared Redis client across ARQ job invocations via lifecycle hooks.
    - Expose ARQ task handlers for M1-M6 (storage guard, B2 backup, Neon mirror sync,
      Obsidian vault sync, Memory Compactor, Self-Trainer, Google Tasks sync/push/delete,
      and local Indian-IP Playwright browser execution).

Dependencies:
    - arq
    - redis.asyncio

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any, ClassVar

from arq.connections import RedisSettings
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.local_runner import execute_local_browser_session
from app.core.config import get_settings
from app.core.storage_guard import check_and_enforce_storage_budget
from app.db.neon_sync import run_nightly_b2_backup, sync_core_tables_to_neon
from app.db.session import get_db_manager
from app.google_workspace.tasks_sync import (
    DEFAULT_GOOGLE_TASKLIST_ID,
    delete_google_task_remote,
    push_task_to_google,
    sync_google_tasks_two_way,
)
from app.obsidian.vault_watcher import scan_and_sync_vault
from app.rag.memory_compactor import run_memory_compactor
from app.rag.training_compiler import run_training_compiler


async def on_worker_startup(ctx: dict[str, Any]) -> None:
    """Open one persistent decoded Redis client shared across all ARQ jobs."""
    ctx["redis"] = Redis.from_url(get_settings().redis_url, decode_responses=True)


async def on_worker_shutdown(ctx: dict[str, Any]) -> None:
    """Close shared ARQ worker Redis client cleanly."""
    redis_client = ctx.pop("redis", None)
    if redis_client is not None:
        await redis_client.aclose()


@asynccontextmanager
async def _worker_deps(ctx: dict[str, Any]) -> AsyncIterator[tuple[AsyncSession, Redis]]:
    """Yield `(db_session, redis_client)` reusing persistent worker Redis when available."""
    owns_redis = "redis" not in ctx or ctx["redis"] is None
    redis_client: Redis = (
        Redis.from_url(get_settings().redis_url, decode_responses=True)
        if owns_redis
        else ctx["redis"]
    )
    try:
        maker = get_db_manager().get_active_session_maker()
        async with maker() as session:
            yield session, redis_client
    finally:
        if owns_redis:
            await redis_client.aclose()


async def _run_db_job(
    ctx: dict[str, Any],
    runner: Callable[[AsyncSession, Redis], Awaitable[dict[str, Any]]],
) -> dict[str, Any]:
    async with _worker_deps(ctx) as (session, redis_client):
        return await runner(session, redis_client)


async def task_storage_guard(ctx: dict[str, Any], *, enforce: bool = True) -> dict[str, object]:
    """Run 1 GB storage check and retention pruning inside the ARQ worker."""
    return await check_and_enforce_storage_budget(enforce=enforce)


async def task_nightly_b2_backup(ctx: dict[str, Any]) -> dict[str, object]:
    """Run compressed pg_dump backup to Backblaze B2."""
    return await asyncio.to_thread(run_nightly_b2_backup)


async def task_neon_mirror_sync(ctx: dict[str, Any]) -> dict[str, object]:
    """Sync core operational tables to Neon Singapore warm DR."""
    return await asyncio.to_thread(sync_core_tables_to_neon)


async def task_obsidian_sync(ctx: dict[str, Any]) -> dict[str, Any]:
    """Reconcile full Obsidian `/vault` into `ObsidianNoteIndex` + `KnowledgeEmbedding`."""
    return await _run_db_job(
        ctx,
        lambda db, r: scan_and_sync_vault(db, r, get_settings().obsidian_vault_path),
    )


async def task_memory_compactor(ctx: dict[str, Any]) -> dict[str, Any]:
    """Run Layer 2 nightly `(category, isPublic)` cluster compaction."""
    return await _run_db_job(ctx, lambda db, _r: run_memory_compactor(db))


async def task_training_compiler(ctx: dict[str, Any]) -> dict[str, Any]:
    """Run Layer 3 + Obsidian Master Dossier + SFT/DPO compilation."""
    return await _run_db_job(ctx, run_training_compiler)


async def task_google_tasks_sync(
    ctx: dict[str, Any], *, full_resync: bool = False
) -> dict[str, Any]:
    """Run periodic or manual bidirectional Google Tasks <-> JarvisTask sync."""
    return await _run_db_job(
        ctx, lambda db, r: sync_google_tasks_two_way(db, r, full_resync=full_resync)
    )


async def task_push_google_task(ctx: dict[str, Any], task_id: str) -> dict[str, Any]:
    """Push a single `JarvisTask` mutation to Google Tasks in ~1-2 seconds."""
    return await _run_db_job(ctx, lambda db, r: push_task_to_google(db, r, task_id))


async def task_delete_google_task(
    ctx: dict[str, Any],
    google_task_id: str,
    task_list_id: str = DEFAULT_GOOGLE_TASKLIST_ID,
) -> dict[str, Any]:
    """Delete a Google Task remotely and preserve a Redis deletion tombstone."""
    return await _run_db_job(
        ctx,
        lambda db, r: delete_google_task_remote(db, r, google_task_id, task_list_id=task_list_id),
    )


async def task_run_local_browser_session(ctx: dict[str, Any], session_id: str) -> dict[str, Any]:
    """Execute a queued local Indian-IP Playwright browser session with CDP screencast."""
    return await _run_db_job(ctx, lambda db, r: execute_local_browser_session(db, r, session_id))


class WorkerSettings:
    """ARQ WorkerSettings invoked via `arq app.jobs.worker.WorkerSettings`."""

    on_startup = on_worker_startup
    on_shutdown = on_worker_shutdown
    functions: ClassVar[list[Any]] = [
        task_storage_guard,
        task_nightly_b2_backup,
        task_neon_mirror_sync,
        task_obsidian_sync,
        task_memory_compactor,
        task_training_compiler,
        task_google_tasks_sync,
        task_push_google_task,
        task_delete_google_task,
        task_run_local_browser_session,
    ]
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    max_jobs = 4
    job_timeout = 1800
