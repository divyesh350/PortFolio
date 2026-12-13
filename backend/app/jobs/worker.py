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
import contextlib
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, ClassVar

from arq.connections import RedisSettings
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.local_runner import execute_local_browser_session
from app.browser.provider_router import WORKER_HEARTBEAT_KEY
from app.browser.session_manager import (
    append_step_log,
    browser_latest_frame_key,
    browser_lock_key,
)
from app.core.config import get_settings
from app.core.storage_guard import check_and_enforce_storage_budget
from app.core.utils import enqueue_arq_job, redis_delete, redis_set_str, set_current_tenant_id
from app.db.models.jarvis import BrowserSession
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
from app.services.telegram_mt import (
    claim_pairing_code,
    handle_owner_telegram_command,
    resolve_tenant_for_chat,
    unlink_telegram,
)


async def cleanup_orphaned_local_sessions(
    db: AsyncSession,
    redis_client: Redis | None,
) -> int:
    """Mark in-flight local Docker sessions orphaned by a worker restart as failed."""
    rows = (
        (
            await db.execute(
                select(BrowserSession).where(
                    BrowserSession.providerUsed == "local_indian_ip",
                    BrowserSession.status.in_(
                        ["queued", "running", "paused", "takeover", "review"]
                    ),
                )
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return 0
    now = datetime.now(UTC)
    for row in rows:
        row.status = "failed"
        row.errorKind = "worker_restarted"
        row.stage = "orphan_cleanup"
        row.endedAt = now
        append_step_log(row, "Cleaned up orphaned session after worker restart")
        await redis_delete(
            redis_client,
            browser_lock_key(row.id),
            browser_latest_frame_key(row.id),
        )
    await db.commit()
    return len(rows)


async def _heartbeat_loop(redis_client: Redis) -> None:
    """Publish worker liveness heartbeat every 10s (30s TTL) until cancelled."""
    while True:
        payload = json.dumps({"ts": datetime.now(UTC).isoformat(), "status": "alive"})
        await redis_set_str(redis_client, WORKER_HEARTBEAT_KEY, payload, ex=30)
        await asyncio.sleep(10)


async def on_worker_startup(ctx: dict[str, Any]) -> None:
    """Open persistent Redis client, reap orphaned browser sessions, and start heartbeat."""
    redis_client = Redis.from_url(get_settings().redis_url, decode_responses=True)
    ctx["redis"] = redis_client
    with contextlib.suppress(RedisError, SQLAlchemyError, OSError):
        maker = get_db_manager().get_active_session_maker()
        async with maker() as session:
            await cleanup_orphaned_local_sessions(session, redis_client)
    await redis_set_str(
        redis_client,
        WORKER_HEARTBEAT_KEY,
        json.dumps({"ts": datetime.now(UTC).isoformat(), "status": "alive"}),
        ex=30,
    )
    ctx["heartbeat_task"] = asyncio.create_task(_heartbeat_loop(redis_client))


async def on_worker_shutdown(ctx: dict[str, Any]) -> None:
    """Stop heartbeat task, clear heartbeat key, and close shared ARQ Redis client."""
    hb_task = ctx.pop("heartbeat_task", None)
    if hb_task is not None:
        hb_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await hb_task
    redis_client = ctx.pop("redis", None)
    if redis_client is not None:
        await redis_delete(redis_client, WORKER_HEARTBEAT_KEY)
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


async def _run_per_tenant(
    ctx: dict[str, Any],
    fn: Callable[[AsyncSession, Redis, str], Awaitable[dict[str, Any]]],
) -> dict[str, Any]:
    """Iterate across active tenants when SAAS_MODE=true, setting RLS context per tenant."""
    from sqlalchemy import select, text

    from app.core.utils import set_current_tenant_id
    from app.db.models.tenant import Tenant

    async with _worker_deps(ctx) as (db, r):
        tenant_ids = ["default"]
        if get_settings().saas_mode:
            rows = (
                (
                    await db.execute(
                        select(Tenant.id).where(Tenant.billingStatus.in_(["trialing", "active"]))
                    )
                )
                .scalars()
                .all()
            )
            if rows:
                tenant_ids = list(rows)

        results: dict[str, Any] = {}
        for tid in tenant_ids:
            set_current_tenant_id(tid)
            await db.execute(
                text("SELECT set_config('app.current_tenant_id', :tid, true)"),
                {"tid": tid},
            )
            results[tid] = await fn(db, r, tid)
        return {"ok": True, "tenantsProcessed": len(tenant_ids), "results": results}


async def task_obsidian_sync(ctx: dict[str, Any]) -> dict[str, Any]:
    """Reconcile full Obsidian `/vault` into `ObsidianNoteIndex` + `KnowledgeEmbedding`."""
    from app.obsidian.vault_service import resolve_tenant_vault_root

    return await _run_per_tenant(
        ctx,
        lambda db, r, tid: scan_and_sync_vault(
            db,
            r,
            resolve_tenant_vault_root(get_settings().obsidian_vault_path, tid),
            tenant_id=tid,
        ),
    )


async def task_memory_compactor(ctx: dict[str, Any]) -> dict[str, Any]:
    """Run Layer 2 nightly `(category, isPublic)` cluster compaction."""
    return await _run_per_tenant(ctx, lambda db, _r, _tid: run_memory_compactor(db))


async def task_training_compiler(ctx: dict[str, Any]) -> dict[str, Any]:
    """Run Layer 3 + Obsidian Master Dossier + SFT/DPO compilation."""
    return await _run_per_tenant(ctx, lambda db, r, _tid: run_training_compiler(db, r))


async def task_google_tasks_sync(
    ctx: dict[str, Any], *, full_resync: bool = False
) -> dict[str, Any]:
    """Run periodic or manual bidirectional Google Tasks <-> JarvisTask sync."""
    return await _run_per_tenant(
        ctx, lambda db, r, _tid: sync_google_tasks_two_way(db, r, full_resync=full_resync)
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


async def task_telegram_skill_run(
    ctx: dict[str, Any],
    tenant_id: str,
    slug: str,
    effort: str,
    chat_id: str,
) -> dict[str, Any]:
    """Run a tenant skill from Telegram and return a sanitized summary line."""

    async def _run(db: AsyncSession, r: Redis | None) -> dict[str, Any]:
        from app.skills.runner import stream_skill_run

        set_current_tenant_id(tenant_id)
        events: list[str] = []

        async def emit(event: str, data: object) -> None:
            if event == "done" and isinstance(data, dict):
                events.append(json.dumps(data))

        await stream_skill_run(
            db,
            slug=slug,
            model_override=None,
            effort_level=effort,
            trigger_source="telegram",
            input_params=None,
            emit=emit,
            redis_client=r,
        )
        from app.services.telegram_skills import artifact_deep_link

        artifact_id = None
        if events:
            try:
                artifact_id = json.loads(events[-1]).get("artifactId")
            except json.JSONDecodeError:
                artifact_id = None
        link = (
            artifact_deep_link(tenant_id=tenant_id, artifact_id=artifact_id) if artifact_id else ""
        )
        reply = f"Skill /{slug} finished."
        if link:
            reply += f"\n{link}"
        return {"reply": reply, "chatId": chat_id}

    return await _run_db_job(ctx, lambda db, r: _run(db, r))


async def tg_update_job(
    ctx: dict[str, Any],
    chat_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Process a queued official-bot Telegram update under per-chat lock and tenant RLS."""
    redis_client: Redis | None = ctx.get("redis")
    msg = payload.get("message") or {}
    text = str(msg.get("text") or "").strip()
    from_user = msg.get("from") or {}
    tg_user_id = str(from_user.get("id") or "")
    username = str(from_user.get("username") or "")
    display_name = str(from_user.get("first_name") or "")

    async def _run(db: AsyncSession, r: Redis | None) -> dict[str, Any]:
        if text.startswith(
            ("/hq", "/users", "/errors", "/browsers", "/killbrowser", "/portfolio", "/user")
        ):
            reply = await handle_owner_telegram_command(
                db,
                r,
                chat_id=chat_id,
                text=text,
            )
            await db.commit()
            return {"handled": "owner_cmd", "reply": reply}

        if text.startswith("/unlink"):
            ok = await unlink_telegram(db, r, chat_id=chat_id)
            await db.commit()
            return {"handled": "unlink", "ok": ok}

        if text.startswith("/start ") or (len(text) == 10 and text.isalnum()):
            code = text.split(" ", 1)[1] if text.startswith("/start ") else text
            ok, message, _ = await claim_pairing_code(
                db,
                r,
                raw_code=code,
                chat_id=chat_id,
                telegram_user_id=tg_user_id,
                username=username,
                display_name=display_name,
            )
            await db.commit()
            return {"handled": "pair_claim", "ok": ok, "reply": message}

        if text.startswith("/hq skill"):
            reply = await handle_owner_telegram_command(
                db, r, chat_id=chat_id, text=text.replace("/hq", "", 1).strip()
            )
            await db.commit()
            return {"handled": "owner_skill_cmd", "reply": reply}

        link = await resolve_tenant_for_chat(db, r, chat_id)
        if link is None:
            return {"handled": "unlinked"}

        from app.services.telegram_skills import format_skill_list

        if text.strip() == "/skills":
            reply = await format_skill_list(db, link.tenantId)
            return {"handled": "skills_list", "reply": reply, "tenantId": link.tenantId}

        if text.startswith("/skill"):
            parts = text.strip().split()
            slug = parts[1] if len(parts) > 1 else ""
            effort = parts[2] if len(parts) > 2 else "medium"
            if not slug:
                return {"handled": "skill_usage", "reply": "Usage: /skill <slug> [low|med|high]"}
            await enqueue_arq_job(
                "task_telegram_skill_run",
                link.tenantId,
                slug,
                effort,
                chat_id,
            )
            return {
                "handled": "skill_queued",
                "tenantId": link.tenantId,
                "slug": slug,
                "reply": f"Running /{slug} ({effort})…",
            }

        return {"handled": "tenant_turn", "tenantId": link.tenantId}

    return await _run_db_job(ctx, lambda db, r: _run(db, redis_client or r))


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
        tg_update_job,
        task_telegram_skill_run,
    ]
    redis_settings = RedisSettings.from_dsn(get_settings().redis_url)
    max_jobs = 4
    job_timeout = 1800
