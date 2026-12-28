"""Bounded, read-only background specialists for the single-owner JARVIS workspace."""

import asyncio
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope, account_context, enqueue_arq_job
from app.db.models.base import new_id
from app.db.models.jarvis import JarvisMessage
from app.db.models.skills_artifacts import JarvisArtifact
from app.db.session import get_db_manager
from app.services.neural.intent import (
    extract_job_constraints,
    extract_prohibitions,
    is_job_search_request,
)
from app.services.neural.verification import (
    deduplicate_and_partition_jobs,
    format_verification_badge,
)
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
    r"what happened to (?:that|my|the) research|(?:my )?research status|are (?:my |the )?background tasks done|background task status)[?.!]*",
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
    if (
        is_job_search_request(text)
        and re.match(r"^(?:find|search|look for|show|list|discover|scout|get)\b", text, re.I)
        and not re.search(
            r"\b(?:tracked|saved|applied|job (?:applications?|tracker|history|drafts?))\b",
            text,
            re.I,
        )
        and not ACTION.search(_strip_prohibition_clauses(text))
    ):
        return "Job Scout", text
    if not text or ACTION.search(text):
        return None
    if re.fullmatch(r"(?:run job scout|find jobs for me|find matching jobs)[.!]?", text, re.I):
        return "Job Scout", "Search saved job preferences"
    match = re.match(
        r"^(?:/research|research in the background\s*[:,-]?|do research on|research|"
        r"background research on|search the web for|look up)\s+(.+)$",
        text,
        re.I | re.S,
    )
    if match:
        return "Research", match[1].strip()
    if explicit:
        return "Assistant", text
    return None


_PREFIXED_BG_WHILE_RE = re.compile(
    r"^(?P<bg>(?:research\s+in\s+the\s+background|in\s+the\s+background|background)\s*[:,-]\s*.+?)"
    r"(?:[.!?;]\s+|\s+,\s*)(?:meanwhile|while|and\s+meanwhile)\s*[,:]?\s+(?P<lead>.+)$",
    re.I | re.S,
)
_WHILE_INLINE_RE = re.compile(
    r"^(?P<bg>.+?)\s+in\s+the\s+background\s*,?\s+(?:while|meanwhile|and\s+meanwhile)\s+(?P<lead>.+)$",
    re.I | re.S,
)
_TWO_TOPICS_RE = re.compile(
    r"^(?:please\s+|can\s+you\s+|could\s+you\s+)?research\s+(?:two|2)\s+topics(?:\s*[:\-]\s*|\s+)(?P<a>.+?)\s+(?:and|,)\s+(?P<b>.+?)$",
    re.I | re.S,
)
_WHILE_LEAD_COMPOUND_RE = re.compile(
    r"^(?:(?P<preamble>[^.!?]{0,80}?)[.!]\s+)?while\s+(?P<lead>[^,\n]{3,80}?),\s*(?P<bg>.+)$",
    re.I | re.S,
)


def _strip_prohibition_clauses(text: str) -> str:
    """Strip explicit prohibition sentences like 'Don't apply anywhere.' before ACTION check."""
    return re.sub(
        r"(?:[.!,;\s]+)?\b(?:don'?t|do\s+not|never)\s+(?:auto[- ]?)?apply(?:\s+anywhere|\s+to\s+any)?\b[^.!?]*[.!?]?",
        " ",
        text,
        flags=re.I,
    ).strip()


def split_background_and_lead(prompt: str) -> tuple[list[TaskSpec], str | None]:
    """Extract bounded background tasks plus optional inline conversational lead request.

    Handles:
      - 'Research X and Y in the background while I practise English'
      - 'While I practise English, research X in the background'
      - 'I have 45 minutes tonight. While we practise English, find up to five FastAPI jobs
         in Bengaluru above ₹50,000 a month and compare them with my résumé. Don't apply anywhere.'
    """
    clean = prompt.strip()
    leading = re.fullmatch(
        r"while\s+([^,\n]+),\s*((?:research|look up)\s+.+?)\s+in the background[.!?]?",
        clean,
        re.I,
    )
    if leading:
        clean = f"{leading[2]} in the background while {leading[1]}"
    prefixed_m = _PREFIXED_BG_WHILE_RE.match(clean)
    if prefixed_m:
        bg_part = prefixed_m.group("bg").strip(" .,;:")
        lead_part = prefixed_m.group("lead").strip()
        if not ACTION.search(_strip_prohibition_clauses(bg_part)):
            tasks = route_tasks(bg_part)
            if tasks:
                return tasks, lead_part

    while_m = _WHILE_INLINE_RE.match(clean)
    if while_m:
        bg_part = while_m.group("bg").strip(" .,;:")
        lead_part = while_m.group("lead").strip()
        if ACTION.search(_strip_prohibition_clauses(bg_part)):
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

    # Compound "While <lead>, find ... jobs ..." (with optional preamble and "Don't apply" prohibition).
    comp_m = _WHILE_LEAD_COMPOUND_RE.match(clean)
    if comp_m:
        preamble = (comp_m.group("preamble") or "").strip()
        lead_raw = comp_m.group("lead").strip(" ,.;:")
        bg_raw = comp_m.group("bg").strip()
        bg_sanitized = _strip_prohibition_clauses(bg_raw)
        if not ACTION.search(bg_sanitized):
            if re.search(
                r"\b(?:find|search|scout|discover|list)\b.*\b(?:jobs?|roles?|openings?)\b",
                bg_sanitized,
                re.I,
            ):
                lead_text = f"{preamble}. Let's {lead_raw}." if preamble else lead_raw
                return [("Job Scout", bg_raw)], lead_text
            res_m = re.match(
                r"^(?:research|look\s+up|search\s+(?:the\s+web\s+)?for)\s+(.+)$", bg_sanitized, re.I
            )
            if res_m:
                lead_text = f"{preamble}. Let's {lead_raw}." if preamble else lead_raw
                return [("Research", res_m.group(1).strip())], lead_text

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


@dataclass(frozen=True)
class DispatchResult:
    notice: str
    accepted: tuple[tuple[str, str], ...]

    def task_id(self, kind: str) -> str | None:
        return next((key for name, key in self.accepted if name == kind), None)


async def dispatch_tasks(
    db: AsyncSession, tasks: list[TaskSpec], session: str | None, **kwargs: Any
) -> str:
    """Text-only compatibility for callers that only need the notice."""
    return (await dispatch_batch(db, tasks, session, **kwargs)).notice


async def dispatch_batch(
    db: AsyncSession,
    tasks: list[TaskSpec],
    session: str | None,
    *,
    scope: AccountScope | None = None,
    constraints_by_kind: dict[str, dict[str, Any]] | None = None,
    originating_turn_id: str | None = None,
    plan_revision: int = 1,
    dependencies: list[str] | None = None,
) -> DispatchResult:
    """Persist a scoped batch with revision/constraint metadata before publishing."""
    active_scope = scope or AccountScope()
    if len(tasks) > 4:
        raise ValueError("At most four independent tasks per batch")
    parent_id = new_id() if len(tasks) > 1 else None
    items = []
    for kind, query in tasks:
        task_constraints = (
            dict(constraints_by_kind[kind])
            if constraints_by_kind and kind in constraints_by_kind
            else (extract_job_constraints(query) if kind == "Job Scout" else {})
        )
        prohibitions = extract_prohibitions(query)
        if kind == "Job Scout" and "no_apply" not in prohibitions:
            prohibitions.append("no_apply")
        payload = {
            "query": query,
            "attempts": 0,
            "planRevision": plan_revision,
            "constraints": task_constraints,
            "prohibitions": prohibitions,
            "originatingTurnId": originating_turn_id,
            "dependencies": list(dependencies or []),
        }
        items.append(
            JarvisArtifact(
                ownerId=active_scope.owner_id,
                tenantId=active_scope.tenant_id,
                title=f"{kind} · {query[:100]}",
                kind="json",
                sourceType="agent_task",
                sourceRefId=session,
                tagsJson=[
                    TAG,
                    kind,
                    f"rev:{plan_revision}",
                    *([f"parent:{parent_id}"] if parent_id else []),
                ],
                summary="Queued",
                contentText=json.dumps(payload, ensure_ascii=False),
            )
        )
    db.add_all(items)
    await db.flush()
    ids = [item.id for item in items]
    if parent_id:
        db.add(
            JarvisArtifact(
                id=parent_id,
                tenantId=active_scope.tenant_id,
                ownerId=active_scope.owner_id,
                title="Parallel tasks",
                kind="markdown",
                sourceType="agent_group",
                sourceRefId=session,
                tagsJson=["agent-group", *[f"child:{key}" for key in ids]],
                summary="Running",
                contentText="",
            )
        )
    await db.commit()
    outcomes = await asyncio.gather(*(enqueue_arq_job("run_specialist", key) for key in ids))
    failed = []
    for item, ok, (kind, _) in zip(items, outcomes, tasks, strict=True):
        if not ok:
            item.summary = "Queue unavailable"
            failed.append(kind)
    if failed:
        await db.commit()
    if parent_id and failed:
        await reconcile_group(db, parent_id, active_scope)
    queued = [kind for (kind, _), ok in zip(tasks, outcomes, strict=True) if ok]
    reply = ", ".join(queued) + " queued. You can keep talking." if queued else ""
    if failed:
        reply += " Queue unavailable for " + ", ".join(failed) + "."
    return DispatchResult(
        reply.strip(),
        tuple((kind, key) for (kind, _), key, ok in zip(tasks, ids, outcomes, strict=True) if ok),
    )


async def revise_background_job_search(
    db: AsyncSession,
    session: str | None,
    *,
    constraints: dict[str, Any],
    scope: AccountScope | None = None,
    originating_turn_id: str | None = None,
) -> dict[str, Any]:
    """Supersede older active Job Scout tasks in `session` and launch the next revision."""
    active_scope = scope or AccountScope()
    next_rev = 1
    superseded_ids: list[str] = []
    previous_ids: list[str] = []
    if session:
        existing = list(
            await db.scalars(
                select(JarvisArtifact).where(
                    JarvisArtifact.tenantId == active_scope.tenant_id,
                    JarvisArtifact.ownerId == active_scope.owner_id,
                    JarvisArtifact.sourceRefId == session,
                    JarvisArtifact.tagsJson.contains([TAG, "Job Scout"]),
                    JarvisArtifact.isArchived.is_(False),
                )
            )
        )
        for row in existing:
            meta: dict[str, Any] = {}
            try:
                parsed = json.loads(row.contentText or "{}")
                if isinstance(parsed, dict):
                    meta = parsed
            except ValueError:
                meta = {}
            revision = next(
                (
                    int(t[4:])
                    for t in (row.tagsJson or [])
                    if t.startswith("rev:") and t[4:].isdigit()
                ),
                1,
            )
            next_rev = max(next_rev, int(meta.get("planRevision") or revision) + 1)
            if row.summary in (*ACTIVE, "Ready", "Partial"):
                previous_ids.append(row.id)

    parts = ["Find"]
    if constraints.get("limit"):
        parts.append(f"up to {constraints['limit']}")
    if constraints.get("remoteOnly") or constraints.get("workMode") == "remote":
        parts.append("remote")
    if constraints.get("stack"):
        parts.append(str(constraints["stack"]))
    parts.append("jobs")
    if constraints.get("location") and str(constraints["location"]).lower() != "remote":
        parts.append(f"in {constraints['location']}")
    if constraints.get("minSalaryInr"):
        period = "a year" if constraints.get("salaryPeriod") == "annual" else "a month"
        parts.append(f"above ₹{int(constraints['minSalaryInr']):,} {period}")
    parts.append("Don't apply anywhere.")
    query = " ".join(parts)
    batch = await dispatch_batch(
        db,
        [("Job Scout", query)],
        session,
        scope=active_scope,
        constraints_by_kind={"Job Scout": constraints},
        originating_turn_id=originating_turn_id,
        plan_revision=next_rev,
    )
    task_id = batch.task_id("Job Scout")
    # The previous search remains usable if the broker rejected the replacement.
    if task_id:
        for old_id in sorted(previous_ids):
            row = await db.get(JarvisArtifact, old_id, with_for_update=True, populate_existing=True)
            if row and row.summary in (*ACTIVE, "Ready", "Partial"):
                row.summary = "Superseded"
                superseded_ids.append(row.id)
        if superseded_ids:
            await db.commit()
    return {
        "taskId": task_id,
        "revision": next_rev,
        "supersededIds": superseded_ids,
        "query": query,
        "notice": batch.notice,
    }


async def cancel_background_task(
    db: AsyncSession,
    task_id: str,
    *,
    scope: AccountScope | None = None,
) -> dict[str, Any]:
    """Cancel `task_id` and any dependent queued/running tasks in the same scope."""
    active_scope = scope or AccountScope()
    target = await db.get(JarvisArtifact, task_id, with_for_update=True)
    if (
        not target
        or target.tenantId != active_scope.tenant_id
        or target.ownerId != active_scope.owner_id
        or target.isArchived
        or TAG not in (target.tagsJson or [])
    ):
        return {"ok": False, "reason": "not_found", "cancelledIds": []}

    cancelled: list[str] = []
    if target.summary in ACTIVE:
        target.summary = "Cancelled"
        cancelled.append(target.id)

    # Cascade cancellation only to tasks declaring dependency on `task_id`.
    if cancelled and target.sourceRefId:
        siblings = list(
            await db.scalars(
                select(JarvisArtifact).where(
                    JarvisArtifact.tenantId == active_scope.tenant_id,
                    JarvisArtifact.ownerId == active_scope.owner_id,
                    JarvisArtifact.sourceRefId == target.sourceRefId,
                    JarvisArtifact.tagsJson.contains([TAG]),
                    JarvisArtifact.summary.in_(ACTIVE),
                    JarvisArtifact.id != target.id,
                )
            )
        )
        for sib in siblings:
            try:
                meta = json.loads(sib.contentText or "{}")
            except ValueError:
                continue
            deps = meta.get("dependencies") if isinstance(meta, dict) else []
            if isinstance(deps, list) and task_id in deps:
                sib.summary = "Cancelled"
                cancelled.append(sib.id)

    if cancelled:
        group_id = parent_of(target)
        await db.commit()
        if group_id:
            await reconcile_group(db, group_id, active_scope)
    return {"ok": True, "cancelledIds": cancelled}


async def retry_background_task(
    db: AsyncSession,
    task_id: str,
    *,
    scope: AccountScope | None = None,
) -> dict[str, Any]:
    """Retry a failed/interrupted/queue-unavailable task without duplicating running ones."""
    active_scope = scope or AccountScope()
    target = await db.get(JarvisArtifact, task_id, with_for_update=True)
    if (
        not target
        or target.tenantId != active_scope.tenant_id
        or target.ownerId != active_scope.owner_id
        or target.isArchived
        or TAG not in (target.tagsJson or [])
    ):
        return {"ok": False, "state": "not_found"}
    if target.summary in ACTIVE and task_state(target) != "Interrupted":
        return {"ok": True, "state": target.summary, "alreadyActive": True}
    if target.summary in ACTIVE:
        target.summary = "Interrupted"
    if target.summary not in ("Failed", "Timed out", "Interrupted", "Queue unavailable", "Expired"):
        return {"ok": False, "state": target.summary or "invalid_state"}

    try:
        meta = json.loads(target.contentText or "{}")
        if not isinstance(meta, dict):
            meta = {"query": target.title}
    except ValueError:
        meta = {"query": target.title}
    meta["attempts"] = int(meta.get("attempts") or 0) + 1
    target.contentText = json.dumps(meta, ensure_ascii=False)
    target.tagsJson = [t for t in target.tagsJson if t != "notified"]
    target.summary = "Queued"
    await db.commit()

    if parent_of(target):
        await reconcile_group(db, parent_of(target), active_scope)
    ok = await enqueue_arq_job("run_specialist", target.id)
    if not ok:
        target.summary = "Queue unavailable"
        await db.commit()
        if parent_of(target):
            await reconcile_group(db, parent_of(target), active_scope)
        return {"ok": False, "state": "Queue unavailable"}
    return {"ok": True, "state": "Queued", "attempts": meta["attempts"]}


def parent_of(row: JarvisArtifact) -> str | None:
    return next(
        (t[7:] for t in row.tagsJson or [] if isinstance(t, str) and t.startswith("parent:")), None
    )


def group_state(states: list[str]) -> str:
    if any(state in ACTIVE for state in states):
        return "Running"
    if states and all(state == "Ready" for state in states):
        return "Ready"
    if states and all(state == "Cancelled" for state in states):
        return "Cancelled"
    if "Needs profile" in states:
        return "Needs profile"
    return "Failed"


async def reconcile_group(db: AsyncSession, group_id: str, scope: AccountScope) -> None:
    parent = await db.get(JarvisArtifact, group_id, with_for_update=True, populate_existing=True)
    if (
        not parent
        or parent.sourceType != "agent_group"
        or parent.isArchived
        or (parent.tenantId, parent.ownerId) != (scope.tenant_id, scope.owner_id)
    ):
        return
    ids = [tag[6:] for tag in parent.tagsJson if tag.startswith("child:")]
    children = list(
        await db.scalars(
            select(JarvisArtifact)
            .where(
                JarvisArtifact.tenantId == scope.tenant_id,
                JarvisArtifact.ownerId == scope.owner_id,
                JarvisArtifact.id.in_(ids),
                JarvisArtifact.isArchived.is_(False),
                JarvisArtifact.tagsJson.contains([f"parent:{group_id}"]),
            )
            .order_by(JarvisArtifact.id)
            .execution_options(populate_existing=True)
        )
    )
    children = [child for child in children if child.id in ids and parent_of(child) == group_id]
    states = [child.summary for child in children] + ["Missing"] * (len(ids) - len(children))
    parent.summary = group_state(states)
    lines = []
    for child in children:
        preview = result_preview(child) if child.summary == "Ready" else ""
        lines.append(f"{child.tagsJson[1]} · {child.summary} {preview or ''}".strip())
    parent.contentText = "\n\n".join(lines)
    parent.sizeBytes = len(parent.contentText.encode())
    await db.commit()


async def heartbeat(maker, task_id: str, attempt: int):
    while True:
        await asyncio.sleep(20)
        async with maker() as db:
            item = await db.get(JarvisArtifact, task_id, with_for_update=True)
            if (
                not item
                or item.summary != "Running"
                or item.isArchived
                or json.loads(item.contentText or "{}").get("attempts", 0) != attempt
            ):
                return
            item.updatedAt = datetime.now(UTC)
            await db.commit()


async def run_specialist(ctx: dict[str, Any], task_id: str) -> None:
    from app.services.job_workflow import discover_and_rank_jobs
    from app.services.research_router import unified_research

    maker = get_db_manager().get_active_session_maker()
    async with maker() as db:
        item = await db.get(JarvisArtifact, task_id, with_for_update=True)
        if not item or item.sourceType != "agent_task" or item.summary != "Queued":
            return
        if item.isArchived or item.updatedAt < datetime.now(UTC) - timedelta(minutes=15):
            item.summary = "Expired"
            await db.commit()
            return
        tenant, owner = item.tenantId, item.ownerId
        kind = item.tagsJson[1]
        raw_meta = json.loads(item.contentText or "{}")
        attempt = raw_meta.get("attempts", 0)
        query = raw_meta["query"]
        task_constraints = raw_meta.get("constraints") if isinstance(raw_meta, dict) else {}
        if not isinstance(task_constraints, dict):
            task_constraints = {}
        item.summary = "Running"
        await db.commit()

    await _publish_live_frame(
        ctx.get("redis"),
        {
            "kind": "background_update",
            "taskId": task_id,
            "state": "Running",
            "tenantId": tenant,
            "ownerId": owner,
            "sessionId": item.sourceRefId,
        },
        cache_in_recent=False,
    )
    pulse = asyncio.create_task(heartbeat(maker, task_id, attempt))
    state = "Failed"
    result = ""
    summary_badge = ""
    try:
        with account_context(tenant, owner):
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
                    req_limit = max(1, min(int(task_constraints.get("limit") or 5), 10))
                    remote = bool(
                        task_constraints.get("remoteOnly")
                        or task_constraints.get("workMode") == "remote"
                    )
                    stack = str(task_constraints.get("stack") or "")
                    city = "" if remote else str(task_constraints.get("location") or "")
                    annual = task_constraints.get("salaryPeriod") == "annual"
                    minimum = task_constraints.get("minSalaryInr")
                    # Rank the bounded ATS candidate pool before applying the user's display cap.
                    data = await discover_and_rank_jobs(
                        db,
                        role_query=stack or None,
                        location_query="remote" if remote else city or None,
                        limit=15,
                        compare_resume=bool(task_constraints.get("compareResume")),
                    )
                    if data.get("ok"):
                        partitioned = deduplicate_and_partition_jobs(
                            list(data.get("jobs") or []),
                            stack=stack,
                            city=city,
                            limit=req_limit,
                            min_monthly_salary_inr=None if annual else minimum,
                            min_annual_salary_inr=minimum if annual else None,
                            strict_salary=bool(task_constraints.get("strictSalary")),
                            remote_only=remote,
                        )
                        summary_badge = partitioned["summaryLine"]
                        public_fields = {
                            "id",
                            "company",
                            "role",
                            "source",
                            "url",
                            "canonicalUrl",
                            "jobUrl",
                            "location",
                            "workMode",
                            "salaryRange",
                            "salaryStatus",
                            "monthlySalaryInr",
                            "annualSalaryInr",
                            "displayPosition",
                            "matchReasons",
                            "matchScore",
                            "descriptionSnippet",
                            "retrievedAt",
                            "lastCheckedAt",
                            "postingDate",
                            "possiblyStale",
                            "meetsConstraints",
                            "resumeVersion",
                        }
                        # Keep application answers, notes and history out of the model's comparison context.
                        result = json.dumps(
                            [
                                {k: v for k, v in row.items() if k in public_fields}
                                for row in partitioned["displayOrder"]
                            ],
                            ensure_ascii=False,
                            default=str,
                            indent=2,
                        )
                    elif data.get("needsInput") and not data.get("providerUnavailable"):
                        state = "Needs profile"
                if result:
                    state = "Ready"
    except TimeoutError:
        state = "Timed out"
    except Exception:
        # Never publish provider exceptions or private request details.
        state = "Failed"
    finally:
        pulse.cancel()
        await asyncio.gather(pulse, return_exceptions=True)

    async with maker() as db:
        item = await db.get(JarvisArtifact, task_id, with_for_update=True)
        # Revision & cancellation guard: never publish results for Cancelled/Superseded/Archived work.
        if not item or item.summary != "Running" or item.isArchived:
            return
        if json.loads(item.contentText or "{}").get("attempts", 0) != attempt:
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
            badge_suffix = f" ({summary_badge})" if summary_badge else ""
            db.add(
                JarvisMessage(
                    sessionId=item.sourceRefId,
                    role="assistant",
                    content=f"{item.title} — {state}{badge_suffix}. See Tasks for details.",
                    metadataJson={"researchArtifactId": task_id, "backgroundTaskId": task_id}
                    if result
                    else {"backgroundTaskId": task_id},
                )
            )
        owner_id = getattr(item, "ownerId", "default") or "default"
        tenant_id = getattr(item, "tenantId", "default") or "default"
        session_ref = item.sourceRefId
        title_out = item.title
        parent_id = parent_of(item)
        await db.commit()
        if parent_id:
            await reconcile_group(db, parent_id, AccountScope(tenant, owner))
    if not already_notified and ctx.get("redis") is not None:
        await _publish_live_frame(
            ctx.get("redis"),
            {
                "kind": "background_update",
                "taskId": task_id,
                "sessionId": session_ref,
                "title": title_out,
                "state": state,
                "summaryLine": summary_badge or None,
                "tenantId": tenant_id,
                "ownerId": owner_id,
            },
            cache_in_recent=False,
        )


async def recover_abandoned_tasks(db: AsyncSession) -> int:
    """Fail lost workers while leaving queued tasks their full queue timeout."""
    from sqlalchemy import and_, or_

    now = datetime.now(UTC)
    rows = list(
        await db.scalars(
            select(JarvisArtifact)
            .where(
                JarvisArtifact.tagsJson.contains([TAG]),
                or_(
                    and_(
                        JarvisArtifact.summary == "Running",
                        JarvisArtifact.updatedAt < now - timedelta(seconds=90),
                    ),
                    and_(
                        JarvisArtifact.summary == "Queued",
                        JarvisArtifact.updatedAt < now - timedelta(minutes=16),
                    ),
                ),
            )
            .with_for_update(skip_locked=True)
        )
    )
    for row in rows:
        row.summary = "Failed" if row.summary == "Running" else "Interrupted"
    if rows:
        await db.commit()
    groups = list(
        await db.scalars(
            select(JarvisArtifact).where(
                JarvisArtifact.sourceType == "agent_group",
                JarvisArtifact.summary == "Running",
                JarvisArtifact.isArchived.is_(False),
            )
        )
    )
    for group in groups:
        await reconcile_group(db, group.id, AccountScope(group.tenantId, group.ownerId))
    return len(rows)


async def sweep_tasks():
    async with get_db_manager().get_active_session_maker()() as db:
        await recover_abandoned_tasks(db)


def task_summary(row: JarvisArtifact) -> str | None:
    if row.summary != "Ready" or "Job Scout" not in (row.tagsJson or []):
        return None
    try:
        jobs = json.loads(row.contentText or "[]")
    except ValueError:
        return None
    if not isinstance(jobs, list) or any(not isinstance(job, dict) for job in jobs):
        return None
    count = sum(job.get("salaryStatus") == "disclosed" for job in jobs)
    return format_verification_badge(verified_count=count, undisclosed_count=len(jobs) - count)


async def recent_tasks(
    db: AsyncSession,
    *,
    scope: AccountScope | None = None,
    session_id: str | None = None,
) -> list[dict[str, Any]]:
    scope = scope or AccountScope()
    stmt = select(JarvisArtifact).where(
        JarvisArtifact.tagsJson.contains([TAG]),
        JarvisArtifact.isArchived.is_(False),
    )
    stmt = stmt.where(
        JarvisArtifact.tenantId == scope.tenant_id, JarvisArtifact.ownerId == scope.owner_id
    )
    if session_id:
        stmt = stmt.where(JarvisArtifact.sourceRefId == session_id)
    rows = await db.scalars(stmt.order_by(JarvisArtifact.createdAt.desc()).limit(25))
    rows = list(rows)
    parent_ids = {parent_of(row) for row in rows if parent_of(row)}
    groups = {}
    if parent_ids:
        groups = {
            g.id: g
            for g in await db.scalars(
                select(JarvisArtifact).where(
                    JarvisArtifact.id.in_(parent_ids),
                    JarvisArtifact.tenantId == scope.tenant_id,
                    JarvisArtifact.ownerId == scope.owner_id,
                    JarvisArtifact.sourceType == "agent_group",
                    JarvisArtifact.isArchived.is_(False),
                )
            )
        }
    return [
        {
            "parentId": parent_of(row) if parent_of(row) in groups else None,
            "parentState": groups[parent_of(row)].summary if parent_of(row) in groups else None,
            "updated": row.updatedAt.isoformat(),
            "id": row.id,
            "title": row.title,
            "state": task_state(row),
            "summaryLine": task_summary(row),
            "sessionId": row.sourceRefId,
            "hasResult": bool(row.contentText and row.summary == "Ready"),
            "created": row.createdAt.isoformat(),
        }
        for row in rows
    ]
