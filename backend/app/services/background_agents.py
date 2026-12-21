"""Bounded, read-only background specialists for the single-owner JARVIS workspace."""

import asyncio
import json
import re
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope, enqueue_arq_job
from app.db.models.jarvis import JarvisMessage
from app.db.models.skills_artifacts import JarvisArtifact
from app.db.session import get_db_manager
from app.services.telemetry_bus import _publish_live_frame

ACTIVE = ("Queued", "Running")
TAG = "background-agent"


TaskSpec = tuple[str, str]
ACTION = re.compile(
    r"\b(send|submit|delete|email|apply|purchase|buy|transfer|publish|post|book|pay|deploy|execute|run commands?)\b",
    re.I,
)
STATUS = re.compile(
    r"(?:what(?:'s| is) (?:the |my )?(?:background )?task status|"
    r"(?:show|check|read)(?: me)? (?:my |the )?(?:background tasks|task results|latest result)|"
    r"are (?:my |the )?background tasks done|background task status)[?.!]*",
    re.I,
)


def route_task(prompt: str) -> TaskSpec | None:
    text = re.sub(
        r"^(?:hey jarvis[, ]+|please |can you |could you )+", "", prompt.strip(), flags=re.I
    )
    explicit = bool(
        re.search(
            r"^(?:/background |in the background[, :] |background:)|\s+in the background[.!]?$",
            text,
            re.I,
        )
    )
    text = re.sub(
        r"^(?:/background\s+|in the background[, :]\s*|background:\s*)|\s+in the background[.!]?$",
        "",
        text,
        flags=re.I,
    ).strip()
    if not text or ACTION.search(text):
        return None
    if re.fullmatch(r"(?:run job scout|find jobs for me|find matching jobs)[.!]?", text, re.I):
        return "Job Scout", "Search saved job preferences"
    match = re.match(
        r"^(?:/research|research in the background|do research on|research|"
        r"background research on|search the web for|look up)\s+(.+)$",
        text,
        re.I | re.S,
    )
    if match:
        return "Research", match[1].strip()
    if explicit:
        return "Assistant", text
    return None


_WHILE_INLINE_RE = re.compile(
    r"^(?P<bg>.+?)\s+in\s+the\s+background\s*,?\s+(?:while|meanwhile|and\s+meanwhile)\s+(?P<lead>.+)$",
    re.I | re.S,
)
_TWO_TOPICS_RE = re.compile(
    r"^(?:please\s+|can\s+you\s+|could\s+you\s+)?research\s+(?:two|2)\s+topics(?:\s*[:\-]\s*|\s+)(?P<a>.+?)\s+(?:and|,)\s+(?P<b>.+?)$",
    re.I | re.S,
)


def split_background_and_lead(prompt: str) -> tuple[list[TaskSpec], str | None]:
    """Extract bounded background tasks plus optional inline conversational lead request.

    Handles prompts like 'Research X and Y in the background while I practise English'.
    """
    clean = prompt.strip()
    leading = re.fullmatch(
        r"while\s+([^,\n]+),\s*((?:research|look up)\s+.+?)\s+in the background[.!?]?",
        clean,
        re.I,
    )
    if leading:
        clean = f"{leading[2]} in the background while {leading[1]}"
    while_m = _WHILE_INLINE_RE.match(clean)
    if while_m:
        bg_part = while_m.group("bg").strip(" .,;:")
        lead_part = while_m.group("lead").strip()
        if ACTION.search(bg_part):
            return [], None
        two_m = _TWO_TOPICS_RE.match(bg_part)
        if two_m:
            return [
                ("Research", two_m.group("a").strip()),
                ("Research", two_m.group("b").strip()),
            ], lead_part
        # Also split "Research A and B in the background while ..."
        bg_and = re.match(r"^(?:research|look\s+up)\s+(.+?)\s+and\s+(.+)$", bg_part, re.I)
        if bg_and:
            return [
                ("Research", bg_and.group(1).strip()),
                ("Research", bg_and.group(2).strip()),
            ], lead_part
        tasks = route_tasks(f"{bg_part} in the background")
        if tasks:
            return tasks, lead_part
    return route_tasks(clean), None


def route_tasks(prompt: str) -> list[TaskSpec]:
    """Only split explicit independent requests. Never silently drop a clause."""
    if re.search(r"\band then\b", prompt, re.I):
        return []
    parts = re.split(
        r"\s*(?:;|\n|\band (?:also )?(?=research |run job scout|find jobs for me|/background |look up ))\s*",
        prompt.strip(),
        flags=re.I,
    )
    if len(parts) == 1:
        task = route_task(prompt)
        return [task] if task else []
    if len(parts) > 4 or not all(parts):
        return []
    tasks = [route_task(part) for part in parts]
    if all(tasks):
        return [task for task in tasks if task]
    return []


def result_preview(item: JarvisArtifact) -> str:
    """Keep spoken summaries short and never read raw provider JSON aloud."""
    content = item.contentText or ""
    if item.kind == "markdown":
        return " ".join(content.split())[:300]
    try:
        rows = json.loads(content)
    except ValueError:
        return ""
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        return ""
    if item.sourceType == "chat_research":
        data = rows[0].get("data")
        if not isinstance(data, dict):
            return ""
        answer = data.get("answer")
        if isinstance(answer, str) and answer.strip():
            return " ".join(answer.split())[:300]
        results = data.get("results")
        if not isinstance(results, list):
            return ""
        return ". ".join(
            str(r["title"]) for r in results[:3] if isinstance(r, dict) and r.get("title")
        )[:300]
    return ". ".join(
        f"{r['role']} at {r['company']}"
        for r in rows[:3]
        if isinstance(r, dict) and r.get("role") and r.get("company")
    )[:300]


async def task_update(
    db: AsyncSession,
    session: str | None,
    *,
    scope: AccountScope | None = None,
) -> str:
    active_scope = scope or AccountScope()
    rows = list(
        await db.scalars(
            select(JarvisArtifact)
            .where(
                JarvisArtifact.tenantId == active_scope.tenant_id,
                JarvisArtifact.ownerId == active_scope.owner_id,
                JarvisArtifact.tagsJson.contains([TAG]),
                JarvisArtifact.isArchived.is_(False),
                JarvisArtifact.sourceRefId == session,
            )
            .order_by(JarvisArtifact.createdAt.desc())
            .limit(4)
        )
    )
    if not rows:
        return "There are no background tasks in this conversation."
    lines = []
    for item in rows:
        line = f"{item.title}: {task_state(item)}."
        if item.summary == "Ready" and item.contentText:
            line += " " + (result_preview(item) or "Open Tasks for the full result.")
        lines.append(line)
    return " ".join(lines)


def task_state(row: JarvisArtifact) -> str:
    if row.summary in ACTIVE and row.updatedAt < datetime.now(UTC) - timedelta(minutes=16):
        return "Interrupted"
    return row.summary or "Unknown"


async def dispatch_tasks(
    db: AsyncSession,
    tasks: list[TaskSpec],
    session: str | None,
    *,
    scope: AccountScope | None = None,
) -> str:
    """Persist a scoped batch before publishing; each worker uses its own DB session."""
    active_scope = scope or AccountScope()
    items = [
        JarvisArtifact(
            ownerId=active_scope.owner_id,
            tenantId=active_scope.tenant_id,
            title=f"{kind} · {query[:100]}",
            kind="json",
            sourceType="agent_task",
            sourceRefId=session,
            tagsJson=[TAG, kind],
            summary="Queued",
            contentText=json.dumps({"query": query, "attempts": 0}),
        )
        for kind, query in tasks
    ]
    db.add_all(items)
    await db.flush()
    ids = [item.id for item in items]
    await db.commit()
    outcomes = await asyncio.gather(*(enqueue_arq_job("run_specialist", key) for key in ids))
    failed = []
    for item, ok, (kind, _) in zip(items, outcomes, tasks, strict=True):
        if not ok:
            item.summary = "Queue unavailable"
            failed.append(kind)
    if failed:
        await db.commit()
    queued = [kind for (kind, _), ok in zip(tasks, outcomes, strict=True) if ok]
    reply = ", ".join(queued) + " queued. You can keep talking." if queued else ""
    if failed:
        reply += " Queue unavailable for " + ", ".join(failed) + "."
    return reply.strip()


async def run_specialist(ctx: dict[str, Any], task_id: str) -> None:
    from app.services.job_workflow import discover_and_rank_jobs
    from app.services.research_router import unified_research

    maker = get_db_manager().get_active_session_maker()
    async with maker() as db:
        item = await db.get(JarvisArtifact, task_id, with_for_update=True)
        if not item or item.sourceType != "agent_task" or item.summary != "Queued":
            return
        if item.isArchived or item.createdAt < datetime.now(UTC) - timedelta(minutes=15):
            item.summary = "Expired"
            await db.commit()
            return
        kind = item.tagsJson[1]
        query = json.loads(item.contentText or "{}")["query"]
        item.summary = "Running"
        await db.commit()

    state = "Failed"
    result = ""
    try:
        async with asyncio.timeout(240), maker() as db:
            if kind == "Research":
                data = await unified_research(db, query)
                if not data.get("error") and data.get("data"):
                    result = json.dumps([data], ensure_ascii=False, default=str, indent=2)
            elif kind == "Assistant":
                from app.services.llm_router import call_llm

                response = await call_llm(
                    db,
                    ctx.get("redis"),
                    system_prompt=(
                        "Complete this standalone writing, reasoning or planning request in Markdown. "
                        "You have no tools or external access. Never claim to have performed external actions."
                    ),
                    user_prompt=query,
                    max_tokens=2400,
                )
                result = str(response.get("text") or "").strip()
            elif kind == "Job Scout":
                data = await discover_and_rank_jobs(db, limit=5)
                if data.get("ok"):
                    result = json.dumps(data["jobs"], ensure_ascii=False, default=str, indent=2)
                elif data.get("needsInput"):
                    state = "Needs profile"
            if result:
                state = "Ready"
    except TimeoutError:
        state = "Timed out"
    except Exception:
        # Never publish provider exceptions or private request details.
        state = "Failed"

    async with maker() as db:
        item = await db.get(JarvisArtifact, task_id, with_for_update=True)
        if not item or item.summary != "Running" or item.isArchived:
            return
        already_notified = "notified" in (item.tagsJson or [])
        item.summary = state
        if not already_notified:
            item.tagsJson = [*(item.tagsJson or []), "notified"]
        if result:
            item.contentText = result
            item.sizeBytes = len(result.encode())
            if kind == "Assistant":
                item.kind = "markdown"
            if kind == "Research":
                item.sourceType = "chat_research"
        if item.sourceRefId and not already_notified:
            db.add(
                JarvisMessage(
                    sessionId=item.sourceRefId,
                    role="assistant",
                    content=f"{item.title} — {state}. See Tasks for details.",
                    metadataJson={"researchArtifactId": task_id, "backgroundTaskId": task_id}
                    if result
                    else {"backgroundTaskId": task_id},
                )
            )
        owner_id = getattr(item, "ownerId", "default") or "default"
        tenant_id = getattr(item, "tenantId", "default") or "default"
        session_ref = item.sourceRefId
        title_out = item.title
        await db.commit()
    if not already_notified and ctx.get("redis") is not None:
        await _publish_live_frame(
            ctx.get("redis"),
            {
                "kind": "background_update",
                "taskId": task_id,
                "sessionId": session_ref,
                "title": title_out,
                "state": state,
                "tenantId": tenant_id,
                "ownerId": owner_id,
            },
            cache_in_recent=False,
        )


async def recover_abandoned_tasks(db: AsyncSession) -> int:
    """Mark stuck Queued/Running background tasks older than 16 minutes as Interrupted."""
    cutoff = datetime.now(UTC) - timedelta(minutes=16)
    rows = list(
        await db.scalars(
            select(JarvisArtifact).where(
                JarvisArtifact.tagsJson.contains([TAG]),
                JarvisArtifact.summary.in_(ACTIVE),
                JarvisArtifact.updatedAt < cutoff,
            )
        )
    )
    for row in rows:
        row.summary = "Interrupted"
    if rows:
        await db.commit()
    return len(rows)


async def recent_tasks(
    db: AsyncSession,
    *,
    scope: AccountScope | None = None,
    session_id: str | None = None,
) -> list[dict[str, Any]]:
    stmt = select(JarvisArtifact).where(
        JarvisArtifact.tagsJson.contains([TAG]),
        JarvisArtifact.isArchived.is_(False),
    )
    if scope is not None:
        stmt = stmt.where(
            JarvisArtifact.tenantId == scope.tenant_id,
            JarvisArtifact.ownerId == scope.owner_id,
        )
    if session_id:
        stmt = stmt.where(JarvisArtifact.sourceRefId == session_id)
    rows = await db.scalars(stmt.order_by(JarvisArtifact.createdAt.desc()).limit(25))
    return [
        {
            "id": row.id,
            "title": row.title,
            "state": task_state(row),
            "sessionId": row.sourceRefId,
            "hasResult": bool(row.contentText and row.summary == "Ready"),
            "created": row.createdAt.isoformat(),
        }
        for row in rows
    ]
