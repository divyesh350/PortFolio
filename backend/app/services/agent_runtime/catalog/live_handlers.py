"""
File: live_handlers.py
Description: Single live handler binder connecting canonical `BUILTIN_CAPABILITY_SPECS`
             and active MCP snapshots onto one `ToolRegistry` (Phase 8A).

Responsibilities:
    - Bind Research, Business, Life OS, Career, Browser, Developer, Workspace, Comms,
      Knowledge, Skills, Artifacts, Media, Task Recall (`AF-15`), and Source Retrieval
      (`AF-12`) handlers onto `BUILTIN_CAPABILITY_SPECS`.
    - Reuse existing domain services (`research_tools`, `life_os_crud`, `task_recall`,
      `task_service`, `compactor`, `workspace_actions`, `obsidian_tools`).
    - Register active non-revoked `McpToolSnapshot` definitions when dynamic MCP is on.
    - Never import Playwright into API processes or bypass proposal approval gates.

Dependencies:
    - pydantic
    - app.core.utils
    - app.services.agent_runtime.{broker,catalog,compactor,domains,task_recall,task_service}

Used by:
    - agent_runtime/{orchestrator_v2,specialist}.py
    - tests/agent_v2/test_phase8a_live_registry.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.core.utils import AccountScope
from app.services.agent_runtime.broker import BrokerContext, ToolDef, ToolHandler, ToolRegistry
from app.services.agent_runtime.catalog.registry import build_canonical_registry
from app.services.agent_runtime.compactor import fetch_source_messages
from app.services.agent_runtime.contracts import EvidenceRef, ToolErrorCode, ToolResult
from app.services.agent_runtime.domains.artifacts import guard_artifact_write
from app.services.agent_runtime.domains.browser import build_browser_inspect_request
from app.services.agent_runtime.domains.business import render_pitch_draft
from app.services.agent_runtime.domains.career import (
    draft_cover_letter_payload,
    execute_career_resume_read,
)
from app.services.agent_runtime.domains.comms import build_email_proposal_result
from app.services.agent_runtime.domains.developer import execute_github_prs_read
from app.services.agent_runtime.domains.life_os import execute_life_os_read
from app.services.agent_runtime.domains.research import (
    execute_web_search_tool,
    normalize_local_business_item,
)
from app.services.agent_runtime.evidence import compute_evidence_hash
from app.services.agent_runtime.task_recall import build_progress_snapshot, search_scoped_tasks
from app.services.agent_runtime.task_service import (
    cancel_task,
    pause_task,
    rerun_task,
    resume_task,
)


class SourceMessagesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message_ids: list[str] = Field(min_length=1, max_length=50)


def _scope_from_ctx(ctx: BrokerContext) -> AccountScope:
    return AccountScope(tenant_id=ctx.policy_ctx.tenant_id, owner_id=ctx.policy_ctx.owner_id)


def _build_handlers(
    *,
    search_fn: Any | None = None,
    scrape_fn: Any | None = None,
    places_fn: Any | None = None,
    life_os_reader_fn: Any | None = None,
    session_pointer_cb: Callable[[str], Awaitable[None]] | None = None,
) -> dict[str, ToolHandler]:
    """Assemble reusable handler callbacks bound to existing backend services."""

    async def _web_search(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await execute_web_search_tool(ctx, args, search_fn=search_fn)

    async def _web_news(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await execute_web_search_tool(ctx, args, search_fn=search_fn)

    async def _web_extract(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        url = str(getattr(args, "url", "") or "").strip()
        if not url.startswith(("https://", "http://")):
            return ToolResult(
                call_id=ctx.operation_key or "web_extract",
                tool="web_extract",
                status="blocked",
                error_code=ToolErrorCode.POLICY_DENIED,
                user_message="Only http:// and https:// URLs can be extracted.",
            )
        fn = scrape_fn
        if fn is None:
            from app.services.research_tools import scrape_website_deep

            fn = scrape_website_deep
        data = await fn(ctx.db, url)
        text = str((data or {}).get("markdown") or (data or {}).get("content") or "")
        ev = (
            [
                EvidenceRef(
                    evidence_id=compute_evidence_hash(url, text[:500]),
                    source_kind="web",
                    source_title=str((data or {}).get("title") or url)[:200],
                    source_url=url,
                    observed_at=datetime.now(UTC).isoformat(),
                    excerpt=text[:500],
                    provider=str((data or {}).get("provider") or "firecrawl"),
                )
            ]
            if text.strip()
            else []
        )
        return ToolResult(
            call_id=ctx.operation_key or "web_extract",
            tool="web_extract",
            status="ok" if text.strip() else "empty",
            data={"url": url, "content": text[:8_000]},
            evidence=ev,
            provider=str((data or {}).get("provider") or "firecrawl"),
        )

    async def _local_businesses(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        fn = places_fn
        if fn is None:
            from app.services.research_tools import find_businesses_without_website

            fn = find_businesses_without_website
        cat = str(getattr(args, "category", "") or "")
        loc = str(getattr(args, "location", "") or "")
        lim = int(getattr(args, "limit", 10) or 10)
        raw = await fn(ctx.db, category=cat, location=loc, limit=lim)
        prov = str((raw or {}).get("provider") or "google_places")
        items = [
            normalize_local_business_item(row, provider=prov)
            for row in ((raw or {}).get("results") or (raw or {}).get("businesses") or [])
            if isinstance(row, dict)
        ]
        return ToolResult(
            call_id=ctx.operation_key or "discover_local_businesses",
            tool="discover_local_businesses",
            status="ok" if items else "empty",
            data={"items": items, "provider": prov},
            provider=prov,
        )

    async def _draft_pitch(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        draft = render_pitch_draft(
            str(getattr(args, "business_name", "")),
            list(getattr(args, "verified_highlights", []) or []),
            tone=str(getattr(args, "tone", "concise_consultative")),
        )
        return ToolResult(
            call_id=ctx.operation_key or "draft_business_pitch",
            tool="draft_business_pitch",
            status="ok",
            data=draft,
            provider="builtin",
        )

    async def _life_os_tasks(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await execute_life_os_read(
            ctx, args, entity_override="tasks", reader_fn=life_os_reader_fn
        )

    async def _life_os_habits(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await execute_life_os_read(
            ctx, args, entity_override="habits", reader_fn=life_os_reader_fn
        )

    async def _life_os_goals(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await execute_life_os_read(
            ctx, args, entity_override="goals", reader_fn=life_os_reader_fn
        )

    async def _life_os_finance(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await execute_life_os_read(
            ctx, args, entity_override="finance", reader_fn=life_os_reader_fn
        )

    async def _career_resume(ctx: BrokerContext, _args: BaseModel) -> ToolResult:
        return await execute_career_resume_read(ctx)

    async def _career_draft(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        jd = str(getattr(args, "job_description", ""))
        return ToolResult(
            call_id=ctx.operation_key or "career_application_draft",
            tool="career_application_draft",
            status="ok",
            data=draft_cover_letter_payload(role_title=jd[:80], highlights=[], jd_keywords=[]),
        )

    async def _browser_inspect(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        req = build_browser_inspect_request(
            url=str(getattr(args, "url", "")),
            objective=str(getattr(args, "objective", "")),
        )
        if isinstance(req, ToolResult):
            return req
        return ToolResult(
            call_id=ctx.operation_key or "browser_inspect",
            tool="browser_inspect",
            status="ok",
            data={"queuedForWorker": True, **req},
            provider="browser_worker",
        )

    async def _code_prs(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await execute_github_prs_read(ctx, args)

    async def _email_propose(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        return await build_email_proposal_result(
            ctx,
            to=list(getattr(args, "to", []) or []),
            subject=str(getattr(args, "subject", "")),
            body=str(getattr(args, "body", "")),
            thread_id=getattr(args, "thread_id", None),
        )

    async def _artifact_create(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        blocked = guard_artifact_write(ctx)
        if blocked is not None:
            return blocked
        return ToolResult(
            call_id=ctx.operation_key or "artifact_create",
            tool="artifact_create",
            status="needs_approval",
            data=args.model_dump(mode="json"),
            user_message="Artifact creation staged for persistence.",
        )

    async def _vault_search(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        if ctx.db is None:
            return ToolResult(
                call_id=ctx.operation_key or "knowledge_vault_search",
                tool="knowledge_vault_search",
                status="empty",
                data={"items": []},
            )
        from sqlalchemy import select

        from app.core.utils import owned
        from app.db.models.obsidian import ObsidianNoteIndex

        q = str(getattr(args, "query", "") or "").strip()
        lim = int(getattr(args, "limit", 8) or 8)
        rows = (
            (
                await ctx.db.execute(
                    select(ObsidianNoteIndex)
                    .where(*owned(ObsidianNoteIndex, _scope_from_ctx(ctx)))
                    .where(ObsidianNoteIndex.title.ilike(f"%{q}%"))
                    .limit(lim)
                )
            )
            .scalars()
            .all()
        )
        items = [{"id": r.id, "title": r.title, "path": r.relPath} for r in rows]
        return ToolResult(
            call_id=ctx.operation_key or "knowledge_vault_search",
            tool="knowledge_vault_search",
            status="ok" if items else "empty",
            data={"items": items},
            provider="obsidian_index",
        )

    # Cross-chat durable task recall tools (AF-15).
    async def _search_tasks(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        if ctx.db is None:
            return ToolResult(
                call_id=ctx.operation_key or "search_tasks",
                tool="search_tasks",
                status="empty",
                data={"outcome": "not_found", "candidates": []},
            )
        res = await search_scoped_tasks(
            ctx.db,
            scope=_scope_from_ctx(ctx),
            query=str(getattr(args, "query", "") or ""),
            status=getattr(args, "status", None),
            limit=int(getattr(args, "limit", 8) or 8),
        )
        if res.outcome == "unique" and res.task and session_pointer_cb is not None:
            await session_pointer_cb(str(res.task["id"]))
        return ToolResult(
            call_id=ctx.operation_key or "search_tasks",
            tool="search_tasks",
            status="ok" if res.outcome != "not_found" else "empty",
            data={
                "outcome": res.outcome,
                "task": res.task,
                "candidates": res.candidates,
            },
            provider="task_db",
        )

    async def _get_task_status(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        if ctx.db is None:
            return ToolResult(
                call_id=ctx.operation_key or "get_task_status",
                tool="get_task_status",
                status="error",
                error_code=ToolErrorCode.NOT_FOUND,
                user_message="Task database unavailable.",
            )
        from sqlalchemy import select

        from app.db.models.workflow import DurableTaskRun

        scope = _scope_from_ctx(ctx)
        tid = str(getattr(args, "task_id", ""))
        row = (
            await ctx.db.execute(
                select(DurableTaskRun).where(
                    DurableTaskRun.id == tid,
                    DurableTaskRun.tenantId == scope.tenant_id,
                    DurableTaskRun.ownerId == scope.owner_id,
                )
            )
        ).scalar_one_or_none()
        if row is None:
            return ToolResult(
                call_id=ctx.operation_key or "get_task_status",
                tool="get_task_status",
                status="error",
                error_code=ToolErrorCode.NOT_FOUND,
                user_message="Task not found in your account scope.",
            )
        if session_pointer_cb is not None:
            await session_pointer_cb(row.id)
        return ToolResult(
            call_id=ctx.operation_key or "get_task_status",
            tool="get_task_status",
            status="ok",
            data=build_progress_snapshot(row),
            provider="task_db",
        )

    async def _resume_task(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        task, outcome = await resume_task(
            ctx.db,
            ctx.redis,
            scope=_scope_from_ctx(ctx),
            task_id=str(getattr(args, "task_id", "")),
            expected_checkpoint_version=getattr(args, "expected_checkpoint_version", None),
        )
        if outcome == "not_found" or task is None:
            return ToolResult(
                call_id=ctx.operation_key or "resume_task",
                tool="resume_task",
                status="error",
                error_code=ToolErrorCode.NOT_FOUND,
                user_message="Task not found.",
            )
        if outcome in {"conflict", "incompatible_graph", "reconcile_required", "not_resumable"}:
            return ToolResult(
                call_id=ctx.operation_key or "resume_task",
                tool="resume_task",
                status="blocked",
                error_code=ToolErrorCode.POLICY_DENIED,
                user_message=f"Task cannot be resumed: {outcome}.",
            )
        return ToolResult(
            call_id=ctx.operation_key or "resume_task",
            tool="resume_task",
            status="ok",
            data={"resumeOutcome": outcome, **build_progress_snapshot(task)},
            provider="task_db",
        )

    async def _pause_task(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        row = await pause_task(
            ctx.db, ctx.redis, scope=_scope_from_ctx(ctx), task_id=str(getattr(args, "task_id", ""))
        )
        if row is None:
            return ToolResult(
                call_id=ctx.operation_key or "pause_task",
                tool="pause_task",
                status="error",
                error_code=ToolErrorCode.NOT_FOUND,
                user_message="Task not found.",
            )
        return ToolResult(
            call_id=ctx.operation_key or "pause_task",
            tool="pause_task",
            status="ok",
            data=build_progress_snapshot(row),
            provider="task_db",
        )

    async def _cancel_task(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        row = await cancel_task(
            ctx.db, ctx.redis, scope=_scope_from_ctx(ctx), task_id=str(getattr(args, "task_id", ""))
        )
        if row is None:
            return ToolResult(
                call_id=ctx.operation_key or "cancel_task",
                tool="cancel_task",
                status="error",
                error_code=ToolErrorCode.NOT_FOUND,
                user_message="Task not found.",
            )
        return ToolResult(
            call_id=ctx.operation_key or "cancel_task",
            tool="cancel_task",
            status="ok",
            data=build_progress_snapshot(row),
            provider="task_db",
        )

    async def _rerun_task(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        fresh = await rerun_task(
            ctx.db,
            scope=_scope_from_ctx(ctx),
            task_id=str(getattr(args, "task_id", "")),
            redis_client=ctx.redis,
        )
        if fresh is None:
            return ToolResult(
                call_id=ctx.operation_key or "rerun_task",
                tool="rerun_task",
                status="error",
                error_code=ToolErrorCode.NOT_FOUND,
                user_message="Task not found.",
            )
        return ToolResult(
            call_id=ctx.operation_key or "rerun_task",
            tool="rerun_task",
            status="ok",
            data=build_progress_snapshot(fresh),
            provider="task_db",
        )

    return {
        "web_search": _web_search,
        "web_news": _web_news,
        "web_extract": _web_extract,
        "discover_local_businesses": _local_businesses,
        "draft_business_pitch": _draft_pitch,
        "life_os_tasks_read": _life_os_tasks,
        "life_os_habits_read": _life_os_habits,
        "life_os_goals_read": _life_os_goals,
        "life_os_finance_read": _life_os_finance,
        "career_resume_read": _career_resume,
        "career_application_draft": _career_draft,
        "browser_inspect": _browser_inspect,
        "code_prs_read": _code_prs,
        "comms_email_propose_send": _email_propose,
        "artifact_create": _artifact_create,
        "knowledge_vault_search": _vault_search,
        "search_tasks": _search_tasks,
        "get_task_status": _get_task_status,
        "get_task_artifacts": _get_task_status,
        "resume_task": _resume_task,
        "pause_task": _pause_task,
        "cancel_task": _cancel_task,
        "rerun_task": _rerun_task,
    }


def build_live_registry(
    *,
    search_fn: Any | None = None,
    scrape_fn: Any | None = None,
    places_fn: Any | None = None,
    life_os_reader_fn: Any | None = None,
    session_pointer_cb: Callable[[str], Awaitable[None]] | None = None,
) -> ToolRegistry:
    """Return the canonical `ToolRegistry` wired to live backend services & recall tools."""
    handlers = _build_handlers(
        search_fn=search_fn,
        scrape_fn=scrape_fn,
        places_fn=places_fn,
        life_os_reader_fn=life_os_reader_fn,
        session_pointer_cb=session_pointer_cb,
    )
    registry = build_canonical_registry(handlers=handlers)

    async def _get_source_messages(ctx: BrokerContext, args: BaseModel) -> ToolResult:
        if ctx.db is None:
            return ToolResult(
                call_id=ctx.operation_key or "get_source_messages",
                tool="get_source_messages",
                status="empty",
                data={"messages": []},
            )
        rows = await fetch_source_messages(
            ctx.db,
            scope=_scope_from_ctx(ctx),
            session_id=ctx.conversation_id,
            message_ids=list(getattr(args, "message_ids", []) or []),
        )
        return ToolResult(
            call_id=ctx.operation_key or "get_source_messages",
            tool="get_source_messages",
            status="ok" if rows else "empty",
            data={"messages": rows},
            provider="message_db",
        )

    registry.register(
        ToolDef(
            name="get_source_messages",
            description="Retrieve exact original messages by ID referenced in a conversation summary.",
            args_model=SourceMessagesArgs,
            risk="read",
            capability="memory.source.read",
            handler=_get_source_messages,
            tags=("summary", "source", "quote", "message", "earlier", "original"),
        ),
        replace=True,
    )
    return registry


async def build_live_registry_with_mcp(
    db: Any,
    *,
    scope: AccountScope,
    search_fn: Any | None = None,
    scrape_fn: Any | None = None,
    places_fn: Any | None = None,
    life_os_reader_fn: Any | None = None,
    session_pointer_cb: Callable[[str], Awaitable[None]] | None = None,
    mcp_call_fn: Any | None = None,
) -> ToolRegistry:
    """Build canonical live registry AND auto-load authorized active MCP snapshots."""
    from app.services.agent_runtime.catalog.mcp_loader import bind_active_mcp_tools
    from app.services.feature_flags import dynamic_mcp_enabled

    registry = build_live_registry(
        search_fn=search_fn,
        scrape_fn=scrape_fn,
        places_fn=places_fn,
        life_os_reader_fn=life_os_reader_fn,
        session_pointer_cb=session_pointer_cb,
    )
    if db is not None and dynamic_mcp_enabled():
        await bind_active_mcp_tools(db, scope=scope, registry=registry, call_fn=mcp_call_fn)
    return registry
