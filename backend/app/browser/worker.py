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
from sqlalchemy import desc, select
from sqlalchemy.orm.attributes import flag_modified

from app.browser.providers import execute_browser_session
from app.core.config import get_settings
from app.core.utils import account_context, close_http_clients
from app.db.models.jarvis import BrowserSession, JarvisMessage, JarvisProposal
from app.db.session import apply_rls_scope, get_db_manager
from app.rag.session_memory import distill_turn_memory
from app.services.background_agents import run_specialist
from app.services.skill_architect import maybe_suggest_skill_from_turn
from app.services.swarm.runner import run_swarm
from app.services.telemetry_bus import _publish_live_frame

logger = logging.getLogger(__name__)


async def startup(ctx: dict[str, Any]) -> None:
    from app.core.config import load_repo_dotenv
    from app.services.approvals.task_review_graph import start_graph_runtime

    load_repo_dotenv()
    settings = get_settings()
    ctx["redis"] = Redis.from_url(settings.redis_url, decode_responses=True)
    await start_graph_runtime(settings.normalized_sync_database_url())


async def shutdown(ctx: dict[str, Any]) -> None:
    from app.services.approvals.task_review_graph import stop_graph_runtime

    await stop_graph_runtime()
    await close_http_clients()
    redis_client = ctx.get("redis")
    if redis_client is not None:
        await redis_client.aclose()


async def execute_browser_session_job(ctx: dict[str, Any], session_id: str) -> dict[str, Any]:
    """Execute a queued `BrowserSession` inside the worker container."""
    maker = get_db_manager().get_active_session_maker()
    redis_client = ctx.get("redis")
    async with maker() as db:
        row = await db.get(BrowserSession, session_id)
        if not row or not row.tenantId or not row.ownerId or row.quarantineReason:
            return {"ok": False, "error": "Browser session unavailable."}
        await apply_rls_scope(db, tenant_id=row.tenantId, owner_id=row.ownerId)
        with account_context(row.tenantId, row.ownerId):
            return await execute_browser_session(db, redis_client, session_id)


async def suggest_skill_from_turn_job(
    ctx: dict[str, Any],
    prompt: str,
    agents_used: list[str],
    tool_outputs: dict[str, Any],
    run_id: str | None = None,
    session_id: str | None = None,
    tenant_id: str | None = None,
    owner_id: str | None = None,
) -> dict[str, Any] | None:
    """Evaluate a completed turn off-path for reusable skill creation with strict scoping."""
    if not tenant_id or not owner_id:
        return None
    from app.db.models.jarvis import JarvisChatSession

    maker = get_db_manager().get_active_session_maker()
    redis_client = ctx.get("redis")
    with account_context(tenant_id, owner_id):
        async with maker() as db:
            await apply_rls_scope(db, tenant_id=tenant_id, owner_id=owner_id)
            suggestion = await maybe_suggest_skill_from_turn(
                db,
                redis_client,
                prompt=prompt,
                agents_used=agents_used,
                tool_outputs=tool_outputs,
            )
            if suggestion:
                stmt = (
                    select(JarvisMessage)
                    .join(JarvisChatSession, JarvisMessage.sessionId == JarvisChatSession.id)
                    .where(
                        JarvisMessage.role == "assistant",
                        JarvisChatSession.tenantId == tenant_id,
                        JarvisChatSession.ownerId == owner_id,
                        JarvisChatSession.isTemporary.is_(False),
                    )
                )
                if session_id:
                    stmt = stmt.where(JarvisMessage.sessionId == session_id)
                recent = (
                    (await db.execute(stmt.order_by(desc(JarvisMessage.createdAt)).limit(6)))
                    .scalars()
                    .all()
                )
                target = next(
                    (msg for msg in recent if (msg.metadataJson or {}).get("runId") == run_id),
                    recent[0] if recent else None,
                )
                if target is not None:
                    meta = dict(target.metadataJson or {})
                    if not meta.get("skillSuggestion"):
                        target.metadataJson = {**meta, "skillSuggestion": suggestion}
                        flag_modified(target, "metadataJson")
                        await db.commit()
    if suggestion and redis_client is not None:
        await _publish_live_frame(
            redis_client,
            {
                "kind": "skill_suggestion",
                "tenantId": tenant_id,
                "ownerId": owner_id,
                "runId": run_id,
                "sessionId": session_id,
                "skillSuggestion": suggestion,
            },
            cache_in_recent=False,
        )
    return suggestion


async def distill_turn_memory_job(
    ctx: dict[str, Any],
    session_id: str | None,
    user_prompt: str,
    assistant_reply: str,
    tool_outputs: dict[str, Any],
    tenant_id: str = "default",
    owner_id: str = "default",
    message_id: str | None = None,
    source_seq: int | None = None,
    is_temporary: bool = False,
    memory_enabled: bool = True,
) -> dict[str, Any]:
    """Persist scoped session context and structured facts with tombstone & ordering guards."""
    from app.core.utils import AccountScope
    from app.db.models.jarvis import JarvisChatSession

    del ctx
    maker = get_db_manager().get_active_session_maker()
    async with maker() as db:
        await apply_rls_scope(db, tenant_id=tenant_id, owner_id=owner_id)
        # Re-check authoritative session flags so temporary/disabled toggles made while queued hold.
        effective_temp = is_temporary
        effective_mem = memory_enabled
        if session_id:
            sess = await db.get(JarvisChatSession, session_id)
            if (
                sess is None
                or getattr(sess, "tenantId", "default") != tenant_id
                or getattr(sess, "ownerId", "default") != owner_id
            ):
                return {"status": "skipped", "reason": "session_missing_or_out_of_scope"}
            effective_temp = effective_temp or bool(getattr(sess, "isTemporary", False))
            effective_mem = effective_mem and bool(getattr(sess, "memoryEnabled", True))
        return await distill_turn_memory(
            db,
            session_id=session_id,
            user_prompt=user_prompt,
            assistant_reply=assistant_reply,
            tool_outputs=tool_outputs,
            scope=AccountScope(tenant_id=tenant_id, owner_id=owner_id),
            message_id=message_id,
            source_seq=source_seq,
            is_temporary=effective_temp,
            memory_enabled=effective_mem,
        )


async def qa_form_job(ctx: dict[str, Any]) -> bool:
    """No session, credentials, owner state or external navigation."""
    from playwright.async_api import async_playwright

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            page = await browser.new_page(offline=True)
            page.set_default_timeout(5000)
            await page.set_content(
                """<form onsubmit="event.preventDefault();document.querySelector('output').textContent=this.elements.candidate.value"><input name="candidate"><button>Apply</button></form><output></output>"""
            )
            await page.get_by_role("textbox").fill("Demo Candidate")
            await page.get_by_role("button").click()
            return await page.locator("output").inner_text() == "Demo Candidate"
        finally:
            await browser.close()


async def resume_task_review_job(
    ctx: dict[str, Any],
    proposal_id: str,
    decision_id: str,
    action: str = "approve",
    revision: int = 1,
    tenant_id: str = "default",
    owner_id: str = "default",
) -> dict[str, Any] | None:
    """Resume a paused LangGraph task-review thread using authoritative DB evidence."""
    from app.services.approvals.task_review_graph import resume_thread_after_decision

    del ctx
    maker = get_db_manager().get_active_session_maker()
    async with maker() as db:
        with account_context(tenant_id, owner_id):
            await apply_rls_scope(db, tenant_id=tenant_id, owner_id=owner_id)
            proposal = await db.get(JarvisProposal, proposal_id)
            if proposal is None or proposal.tenantId != tenant_id or proposal.ownerId != owner_id:
                return {"status": "missing"}
            resumed = await resume_thread_after_decision(
                db,
                proposal=proposal,
                decision_id=decision_id,
                action=action,
                revision=revision,
            )
            await db.commit()
            return resumed


def _redis_settings() -> RedisSettings:
    return RedisSettings.from_dsn(get_settings().redis_url)


async def run_specialist_graph_job(
    ctx: dict[str, Any],
    task_id: str,
    tenant_id: str,
    owner_id: str,
) -> dict[str, Any]:
    """Claim and execute a durable v2 specialist task with heartbeat lease and cancel checks."""
    from app.core.utils import AccountScope
    from app.services.agent_runtime.jobs import execute

    with account_context(tenant_id, owner_id):
        status = await execute(
            get_db_manager().get_active_session_maker(),
            ctx.get("redis"),
            AccountScope(tenant_id=tenant_id, owner_id=owner_id),
            task_id,
        )
        return {"status": status, "taskId": task_id}


async def compact_conversation_job(
    ctx: dict[str, Any],
    session_id: str,
    tenant_id: str,
    owner_id: str,
    input_budget_tokens: int,
) -> dict[str, Any]:
    """Run versioned, source-linked `ConversationSummary` compaction asynchronously."""
    from app.core.utils import AccountScope
    from app.services.agent_runtime.compactor import (
        KEEP_RECENT_TURNS,
        build_summary_from_messages,
        save_conversation_summary,
        should_compact,
    )
    from app.services.llm_router import call_llm

    scope = AccountScope(tenant_id=tenant_id, owner_id=owner_id)
    with account_context(tenant_id, owner_id):
        maker = get_db_manager().get_active_session_maker()
        async with maker() as db:
            await apply_rls_scope(db, tenant_id=tenant_id, owner_id=owner_id)
            rows = (
                (
                    await db.execute(
                        select(JarvisMessage)
                        .where(
                            JarvisMessage.tenantId == tenant_id,
                            JarvisMessage.ownerId == owner_id,
                            JarvisMessage.sessionId == session_id,
                        )
                        .order_by(JarvisMessage.createdAt.asc())
                    )
                )
                .scalars()
                .all()
            )
            payload = [{"id": r.id, "role": r.role, "content": r.content} for r in rows]
            if not should_compact(payload, input_budget_tokens=input_budget_tokens):
                return {"status": "skipped", "sessionId": session_id}
            older = payload[:-KEEP_RECENT_TURNS]
            if not older:
                return {"status": "skipped", "sessionId": session_id}

            async def _gen(**kwargs: Any) -> dict[str, Any]:
                return await call_llm(db, ctx.get("redis"), **kwargs)

            draft = await build_summary_from_messages(messages=older, start_seq=1, generate=_gen)
            saved = await save_conversation_summary(
                db, scope=scope, session_id=session_id, draft=draft, temporary=False
            )
            await db.commit()
            return {
                "status": "compacted" if saved else "skipped",
                "sessionId": session_id,
                "version": saved.version if saved else 0,
            }


class WorkerSettings:
    functions: ClassVar[list[Any]] = [
        qa_form_job,
        run_specialist,
        run_specialist_graph_job,
        run_swarm,
        compact_conversation_job,
        execute_browser_session_job,
        suggest_skill_from_turn_job,
        distill_turn_memory_job,
        resume_task_review_job,
    ]
    on_startup = startup
    on_shutdown = shutdown
    redis_settings = _redis_settings()
    max_jobs = max(3, get_settings().jarvis_agent_max_background_concurrency + 1)
    job_timeout = 660
