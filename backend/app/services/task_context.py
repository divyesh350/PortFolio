"""Read current task data while keeping displayed ordinals stable within a chat."""

import re
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.life_os import JarvisTask, TaskSubtask, WorkspaceProject

_ZONE = ZoneInfo("Asia/Kolkata")
_LIST = re.compile(
    r"(?:(?:please )?(?:show|list|get|check|what are|what is|what's) )?"
    r"(?:(?:my|all|mere|aaj|today's|today|tomorrow|open|pending|completed|overdue|high priority) )*"
    r"(?:tasks?(?: (?:for )?(?:today|tomorrow|kya hain))?|overdue)$"
)
_ORDINAL = re.compile(r"\b(first|second|third|fourth|fifth|[0-9]{1,3})(?:st|nd|rd|th)?\b")
_WORDS = ["first", "second", "third", "fourth", "fifth"]


def task_query(prompt: str, now: datetime):
    task = JarvisTask
    stmt = select(task, WorkspaceProject.title, func.count().over()).outerjoin(
        WorkspaceProject, task.workspaceProjectId == WorkspaceProject.id
    )
    if "completed" in prompt:
        stmt = stmt.where(task.status.in_(("completed", "done")))
    else:
        stmt = stmt.where(task.status.not_in(("completed", "done", "cancelled", "canceled")))
    if "high priority" in prompt:
        stmt = stmt.where(task.priority == "high")
    midnight = now.astimezone(_ZONE).replace(hour=0, minute=0, second=0, microsecond=0)
    if "overdue" in prompt:
        stmt = stmt.where(task.dueDate < midnight.astimezone(UTC))
    elif re.search(r"\b(today|aaj|tomorrow)\b", prompt):
        start = midnight + timedelta(days=int("tomorrow" in prompt))
        stmt = stmt.where(
            task.dueDate >= start.astimezone(UTC),
            task.dueDate < (start + timedelta(days=1)).astimezone(UTC),
        )
    return stmt.order_by(task.dueDate.asc().nullslast(), task.createdAt.desc(), task.id).limit(5)


def active_context(previous: Any, now: datetime) -> dict:
    context = (previous.metadataJson or {}).get("taskContext") if previous else None
    return context if context and context.get("expires", 0) > now.timestamp() else {}


async def task_move(db: AsyncSession, previous: Any) -> dict:
    now = datetime.now(UTC)
    ctx = active_context(previous, now)
    key = ctx.get("focus")
    if not key or key not in ctx.get("ids", []):
        return {
            "clarification": {"question": "Which task should I move? Ask for its details first."}
        }
    task = await db.get(JarvisTask, key)
    if not task or task.status in ("done", "completed", "cancelled", "canceled"):
        return {
            "clarification": {
                "question": "That task is no longer open. Please list your tasks again."
            }
        }
    tomorrow = now.astimezone(_ZONE).date() + timedelta(days=1)
    time = task.dueDate.astimezone(_ZONE).time() if task.dueDate else datetime.min.time()
    due = datetime.combine(tomorrow, time, tzinfo=_ZONE)
    return {
        "tool": "propose_crud",
        "output_key": "life_os_proposal",
        "args": {
            "entity": "task",
            "operation": "update",
            "targetId": key,
            "data": {"dueDate": due.isoformat()},
            "summary": f"Move {task.title[:120]} to {due:%d %b %Y, %H:%M} IST",
        },
    }


async def read_tasks(
    db: AsyncSession, prompt: str, previous: Any, *, detail: bool, listing: bool
) -> tuple[str, dict] | None:
    low = prompt.lower().strip(" ?!.")
    now = datetime.now(UTC)
    context = active_context(previous, now)
    follow = re.fullmatch(
        r"(?:(?:first|second|third|fourth|fifth) wale ki details batao|which project is it in|tell me more about (?:it|the (?:first|second|third|fourth|fifth) one))",
        low,
    )
    if detail or follow:
        if not context:
            return "Please list your tasks first so I can identify the right one.", {}
        ids = context["ids"]
        match = _ORDINAL.search(low)
        if match:
            word = match[1]
            position = int(word) if word.isdigit() else _WORDS.index(word) + 1
            if not 1 <= position <= len(ids):
                return "Choose a number from the displayed tasks.", context
            context = {**context, "focus": ids[position - 1]}
        selected = [context["focus"]] if context.get("focus") else ids
        if len(selected) > 1 and re.search(r"\bit\b", low):
            return "Which task number do you mean?", context
        stmt = (
            select(JarvisTask, WorkspaceProject.title)
            .outerjoin(WorkspaceProject, JarvisTask.workspaceProjectId == WorkspaceProject.id)
            .where(JarvisTask.id.in_(selected))
        )
        records = {task.id: (task, project) for task, project in (await db.execute(stmt)).all()}
        subtasks = (
            (
                await db.execute(
                    select(TaskSubtask)
                    .where(TaskSubtask.taskId.in_(selected))
                    .order_by(TaskSubtask.sortOrder, TaskSubtask.id)
                )
            )
            .scalars()
            .all()
        )
        lines = ["Task details"]
        for key in selected:
            prefix = f"{ids.index(key) + 1}. "
            if key not in records:
                lines.append(prefix + "This task is no longer available.")
                continue
            task, project = records[key]
            lines.append(
                prefix
                + describe(task)
                + f" · {task.status} · {project or 'No project'}\n{task.description or 'No description saved'}"
            )
            for sub in subtasks:
                if sub.taskId == key:
                    lines.append(f"  - {sub.title} ({'done' if sub.isCompleted else 'open'})")
        return "\n".join(lines), context
    offset = 0
    if low in ("show more", "more tasks", "next tasks") and context:
        low = context.get("filter", "tasks")
        offset = context.get("offset", 0) + 5
        listing = True
    if not listing and not _LIST.fullmatch(low):
        return None
    rows = (await db.execute(task_query(low, now).offset(offset))).all()
    if not rows:
        return (
            ("No more tasks in this list.", context)
            if offset
            else ("No tasks match that request.", {})
        )
    title = "Your completed tasks" if "completed" in low else "Your open tasks"
    lines = [f"{title} ({rows[0][2]} total, showing {len(rows)})"]
    lines.extend(f"{i}. {describe(row[0])}" for i, row in enumerate(rows, 1))
    if offset + len(rows) < rows[0][2]:
        lines.append("Say 'show more' for the next tasks.")
    return "\n".join(lines), {
        "filter": low,
        "offset": offset,
        "ids": [row[0].id for row in rows],
        "expires": now.timestamp() + 1800,
    }


def describe(task: JarvisTask) -> str:
    due = task.dueDate.astimezone(_ZONE).date().isoformat() if task.dueDate else "no deadline"
    return f"{task.title} — {task.priority} · {due}"
