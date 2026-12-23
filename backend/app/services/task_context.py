"""Read current task data while keeping displayed ordinals stable within a chat."""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import owned
from app.db.models.jarvis import JarvisSettings
from app.db.models.life_os import JarvisTask, TaskSubtask, WorkspaceProject
from app.services.datetime_parser import (
    DEFAULT_TIMEZONE,
    format_local_datetime,
    local_day_bounds_utc,
    parse_natural_datetime,
    resolve_settings_timezone,
    resolve_timezone,
)
from app.services.session_context import extract_ordinal_index

_ZONE = ZoneInfo(DEFAULT_TIMEZONE)
_LIST = re.compile(
    r"(?:(?:please )?(?:show|list|get|check|what are|what is|what's) )?"
    r"(?:(?:my|all|mere|aaj|today's|today|tomorrow|open|pending|completed|overdue|high priority) )*"
    r"(?:tasks?(?: (?:for )?(?:today|tomorrow|kya hain))?|overdue)$"
)
_ORDINAL = re.compile(r"\b(first|second|third|fourth|fifth|[0-9]{1,3})(?:st|nd|rd|th)?\b")
_WORDS = ["first", "second", "third", "fourth", "fifth"]

_FOLLOWUP_DETAIL_RE = re.compile(
    r"^(?:"
    r"(?:first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?)\s+(?:wale|wala)\s+ki\s+details?\s+batao"
    r"|which\s+project\s+is\s+(?:it|that|this)\s+in"
    r"|(?:tell me|explain|describe|show|more)\s+(?:more\s+)?(?:details\s+)?(?:about|for|of)?\s*(?:it|that|that one|this one|(?:the\s+)?(?:first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?)\s*(?:one|task)?)"
    r"|(?:details|explain)\s+(?:for|of|about)?\s*(?:task\s*)?(?:first|second|third|fourth|fifth|\d+)"
    r")$",
    re.IGNORECASE,
)


def task_query(prompt: str, now: datetime, *, tz_name: str = DEFAULT_TIMEZONE, limit: int = 5):
    """Build SQLAlchemy query for open/completed/overdue/today/tomorrow tasks."""
    zone = resolve_timezone(tz_name)
    task = JarvisTask
    stmt = (
        select(task, WorkspaceProject.title, func.count().over())
        .outerjoin(
            WorkspaceProject,
            and_(task.workspaceProjectId == WorkspaceProject.id, *owned(WorkspaceProject)),
        )
        .where(*owned(task))
    )
    if "completed" in prompt or "done" in prompt:
        stmt = stmt.where(task.status.in_(("completed", "done")))
    else:
        stmt = stmt.where(task.status.not_in(("completed", "done", "cancelled", "canceled")))
    if "high priority" in prompt or "urgent" in prompt:
        stmt = stmt.where(task.priority == "high")
    midnight = now.astimezone(zone).replace(hour=0, minute=0, second=0, microsecond=0)
    if "overdue" in prompt:
        stmt = stmt.where(task.dueDate < midnight.astimezone(UTC))
    elif re.search(r"\b(today|aaj|tomorrow|kal)\b", prompt):
        is_tomorrow = bool(re.search(r"\b(tomorrow|kal)\b", prompt))
        start = midnight + timedelta(days=int(is_tomorrow))
        stmt = stmt.where(
            task.dueDate >= start.astimezone(UTC),
            task.dueDate < (start + timedelta(days=1)).astimezone(UTC),
        )
    return stmt.order_by(task.dueDate.asc().nullslast(), task.createdAt.desc(), task.id).limit(
        limit
    )


def active_context(previous: Any, now: datetime) -> dict:
    """Read still-valid `taskContext` from previous assistant message metadata."""
    context = (previous.metadataJson or {}).get("taskContext") if previous else None
    return (
        context if isinstance(context, dict) and context.get("expires", 0) > now.timestamp() else {}
    )


async def _resolve_tz_for_db(db: AsyncSession, tz_name: str | None) -> str:
    if tz_name:
        return resolve_timezone(tz_name).key
    try:
        settings_row = (
            await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
        ).scalar_one_or_none()
        return resolve_settings_timezone(settings_row)
    except Exception:
        return DEFAULT_TIMEZONE


async def task_move(
    db: AsyncSession,
    previous: Any,
    *,
    prompt: str = "",
    tz_name: str | None = None,
) -> dict:
    """Prepare a task update/reschedule proposal from contextual task reference."""
    now = datetime.now(UTC)
    resolved_tz = await _resolve_tz_for_db(db, tz_name)
    zone = resolve_timezone(resolved_tz)

    ctx = active_context(previous, now)
    ids = list(ctx.get("ids") or [])
    key = ctx.get("focus")

    # Allow direct ordinal inside reschedule command, e.g. "reschedule the second one to tomorrow morning"
    if prompt and ids:
        ord_idx = extract_ordinal_index(prompt, len(ids))
        if ord_idx is not None:
            if ord_idx < 0 or ord_idx >= len(ids):
                return {
                    "clarification": {"question": f"Choose a task number between 1 and {len(ids)}."}
                }
            key = ids[ord_idx]

    if not key and len(ids) == 1:
        key = ids[0]

    if not key or key not in ids:
        return {
            "clarification": {
                "question": "Which task should I update? Mention the number (e.g. 'the second one') or ask for its details first."
            }
        }

    task = (
        await db.execute(select(JarvisTask).where(*owned(JarvisTask), JarvisTask.id == key))
    ).scalar_one_or_none()
    if not task or task.status in ("done", "completed", "cancelled", "canceled"):
        return {
            "clarification": {
                "question": "That task is no longer open. Please list your tasks again."
            }
        }

    parsed_dt = parse_natural_datetime(prompt, now_utc=now, tz_name=resolved_tz) if prompt else None
    if parsed_dt is not None:
        due = parsed_dt.dt_utc.astimezone(zone)
    else:
        tomorrow = now.astimezone(zone).date() + timedelta(days=1)
        prev_time = task.dueDate.astimezone(zone).time() if task.dueDate else datetime.min.time()
        due = datetime.combine(tomorrow, prev_time, tzinfo=zone)

    return {
        "tool": "propose_crud",
        "output_key": "life_os_proposal",
        "args": {
            "entity": "task",
            "operation": "update",
            "targetId": key,
            "data": {"dueDate": due.astimezone(UTC).isoformat()},
            "summary": f"Move {task.title[:120]} to {format_local_datetime(due, resolved_tz)}",
        },
    }


async def read_tasks(
    db: AsyncSession,
    prompt: str,
    previous: Any,
    *,
    detail: bool,
    listing: bool,
    tz_name: str | None = None,
) -> tuple[str, dict] | None:
    """List or inspect tasks with stable per-turn ordinal context and accurate breakdowns."""
    low = prompt.lower().strip(" ?!.")
    now = datetime.now(UTC)
    resolved_tz = await _resolve_tz_for_db(db, tz_name)
    context = active_context(previous, now)
    follow = _FOLLOWUP_DETAIL_RE.fullmatch(low)

    if detail or follow:
        if not context:
            return "Please list your tasks first so I can identify the right one.", {}
        ids = list(context.get("ids") or [])
        ord_idx = extract_ordinal_index(low, len(ids))
        match = _ORDINAL.search(low)
        if ord_idx is not None:
            if ord_idx < 0 or ord_idx >= len(ids):
                return "Choose a number from the displayed tasks.", context
            context = {**context, "focus": ids[ord_idx]}
        elif match:
            word = match[1]
            position = (
                int(word) if word.isdigit() else (_WORDS.index(word) + 1 if word in _WORDS else 0)
            )
            if not 1 <= position <= len(ids):
                return "Choose a number from the displayed tasks.", context
            context = {**context, "focus": ids[position - 1]}

        selected = [context["focus"]] if context.get("focus") else ids
        if len(selected) > 1 and re.search(r"\bit\b", low):
            return "Which task number do you mean?", context

        stmt = (
            select(JarvisTask, WorkspaceProject.title)
            .outerjoin(
                WorkspaceProject,
                and_(
                    JarvisTask.workspaceProjectId == WorkspaceProject.id, *owned(WorkspaceProject)
                ),
            )
            .where(*owned(JarvisTask), JarvisTask.id.in_(selected))
        )
        records = {task.id: (task, project) for task, project in (await db.execute(stmt)).all()}
        subtasks = (
            (
                await db.execute(
                    select(TaskSubtask)
                    .where(TaskSubtask.taskId.in_(list(records)))
                    .order_by(TaskSubtask.sortOrder, TaskSubtask.id)
                )
            )
            .scalars()
            .all()
        )
        lines = ["Task details"]
        for key in selected:
            prefix = f"{ids.index(key) + 1}. " if key in ids else "• "
            if key not in records:
                lines.append(prefix + "This task is no longer available.")
                continue
            task, project = records[key]
            lines.append(
                prefix
                + describe(task, tz_name=resolved_tz)
                + f" · {task.status} · {project or 'No project'}\n{task.description or 'No description saved'}"
            )
            for sub in subtasks:
                if sub.taskId == key:
                    lines.append(f"  - {sub.title} ({'done' if sub.isCompleted else 'open'})")
        return "\n".join(lines), context

    offset = 0
    if low in ("show more", "more tasks", "next tasks", "next page") and context:
        low = context.get("filter", "tasks")
        offset = context.get("offset", 0) + 5
        listing = True
    if not listing and not _LIST.fullmatch(low):
        return None

    rows = (await db.execute(task_query(low, now, tz_name=resolved_tz).offset(offset))).all()
    if not rows:
        return (
            ("No more tasks in this list.", context)
            if offset
            else ("No tasks match that request.", {})
        )

    total_count = int(rows[0][2])
    title = "Your completed tasks" if ("completed" in low or "done" in low) else "Your open tasks"

    # Compute accurate overdue / scheduled-today breakdown for open lists when DB query allows
    breakdown_note = ""
    if "completed" not in low and "done" not in low and offset == 0:
        try:
            _, day_start_utc, day_end_utc = local_day_bounds_utc(now, tz_name=resolved_tz)
            open_due_rows = (
                await db.execute(
                    select(JarvisTask.dueDate).where(
                        *owned(JarvisTask),
                        JarvisTask.status.not_in(("completed", "done", "cancelled", "canceled")),
                        JarvisTask.dueDate.is_not(None),
                    )
                )
            ).all()
            overdue_cnt = 0
            today_cnt = 0
            for (due_dt,) in open_due_rows:
                if due_dt is None:
                    continue
                aware_due = due_dt if due_dt.tzinfo is not None else due_dt.replace(tzinfo=UTC)
                if aware_due < day_start_utc or (day_start_utc <= aware_due < now):
                    overdue_cnt += 1
                elif now <= aware_due < day_end_utc:
                    today_cnt += 1
            if overdue_cnt or today_cnt:
                parts: list[str] = []
                if overdue_cnt:
                    parts.append(f"{overdue_cnt} overdue")
                if today_cnt:
                    parts.append(f"{today_cnt} due today")
                breakdown_note = f" — {', '.join(parts)}"
        except Exception:
            breakdown_note = ""

    lines = [f"{title} ({total_count} total{breakdown_note}, showing {len(rows)})"]
    lines.extend(f"{i}. {describe(row[0], tz_name=resolved_tz)}" for i, row in enumerate(rows, 1))
    if offset + len(rows) < total_count:
        lines.append("Say 'show more' for the next tasks, or 'tell me about the second one'.")
    else:
        lines.append("Say 'tell me about the second one' to inspect details or reschedule.")

    return "\n".join(lines), {
        "filter": low,
        "offset": offset,
        "ids": [row[0].id for row in rows],
        "items": [{"id": row[0].id, "title": row[0].title} for row in rows],
        "focus": rows[0][0].id if len(rows) == 1 else context.get("focus"),
        "expires": now.timestamp() + 1800,
    }


def describe(task: JarvisTask, *, tz_name: str = DEFAULT_TIMEZONE) -> str:
    """Format single task summary with priority and timezone-aware due date."""
    zone = resolve_timezone(tz_name)
    due = task.dueDate.astimezone(zone).date().isoformat() if task.dueDate else "no deadline"
    return f"{task.title} — {task.priority} · {due}"
