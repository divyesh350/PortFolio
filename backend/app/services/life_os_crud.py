"""
File: life_os_crud.py
Description: Approval-gated CRUD tools & proposal execution for all Life OS and Finance
             entities (Projects, Tasks, Subtasks, Habits, Goals, Areas, Finance Budgets,
             Finance Entries, Recurring Commitments, Reminders, Schedules).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import contextlib
import json
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import uuid4

from redis.asyncio import Redis
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import (
    AccountScope,
    owned,
    redis_delete,
    redis_get_str,
    redis_set_str,
    resolve_account_scope,
    scope_redis_key,
    stamp_scope,
)
from app.db.models.jarvis import JarvisProposal, JarvisSettings
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    Reminder,
    ScheduleWindow,
    TaskSubtask,
    WorkspaceProject,
)
from app.services.approval_drafts import (
    compute_payload_hash,
    prepare_queued_payload,
    refresh_proposal_state,
    resolve_draft_datetimes,
)
from app.services.datetime_parser import (
    DEFAULT_TIMEZONE,
    format_local_datetime,
    local_day_bounds_utc,
    parse_natural_datetime,
    resolve_settings_timezone,
    resolve_timezone,
)
from app.services.finance_amounts import apply_parsed_amount, parse_finance_amount

LIFE_OS_SNAPSHOT_CACHE_KEY = "jarvis:cache:life_os:snapshot"
LIFE_OS_SNAPSHOT_TTL_SEC = 60
LIFE_OS_CRUD_ENTITIES = frozenset(
    {
        "project",
        "task",
        "subtask",
        "habit",
        "habit_log",
        "goal",
        "area",
        "finance_entry",
        "finance_budget",
        "recurring_commitment",
        "reminder",
        "schedule",
    }
)
LIFE_OS_CRUD_OPS = frozenset({"create", "update", "delete"})


def _life_os_cache_key() -> str:
    return scope_redis_key(None, LIFE_OS_SNAPSHOT_CACHE_KEY)


async def invalidate_life_os_snapshot_cache(redis_client: Redis | None) -> None:
    """Invalidate the cached Life OS snapshot after a proposal decision or CRUD mutation."""
    await redis_delete(redis_client, _life_os_cache_key())


def _parse_dt(raw: Any, *, tz_name: str = DEFAULT_TIMEZONE) -> datetime | None:
    if not raw:
        return None
    if isinstance(raw, datetime):
        return raw if raw.tzinfo is not None else raw.replace(tzinfo=UTC)
    if not isinstance(raw, str):
        return None
    with contextlib.suppress(ValueError):
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return (
            parsed
            if parsed.tzinfo is not None
            else parsed.replace(tzinfo=resolve_timezone(tz_name))
        )
    natural = parse_natural_datetime(raw, tz_name=tz_name)
    return natural.dt_utc if natural is not None else None


async def read_life_os_entity(
    db: AsyncSession,
    *,
    entity: str,
    search: str | None = None,
    status: str | None = None,
    due: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> dict[str, Any]:
    """Query strictly ONE Life OS entity family without cross-domain reads or counts (AF-18)."""
    want = (entity or "tasks").strip().lower()
    if want == "all":
        snap = await read_life_os_snapshot(
            db, entity="all", search=search, status=status, due=due, limit=limit, offset=offset
        )
        return {"entity": "all", "items": snap.get("tasks", []), "snapshot": snap}

    settings_row = None
    with contextlib.suppress(Exception):
        if hasattr(db, "begin_nested"):
            async with db.begin_nested():
                settings_row = (
                    await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
                ).scalar_one_or_none()
        else:
            settings_row = (
                await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
            ).scalar_one_or_none()
    tz_name = resolve_settings_timezone(settings_row)
    now_utc = datetime.now(UTC)
    _, day_start_utc, day_end_utc = local_day_bounds_utc(now_utc, tz_name=tz_name)
    page_limit = max(1, min(100, int(limit)))
    page_offset = max(0, int(offset))
    search_clean = (search or "").strip().lower()
    status_clean = (status or "").strip().lower()
    due_clean = (due or "").strip().lower()

    if want in {"tasks", "task"}:
        stmt = (
            select(JarvisTask)
            .where(*owned(JarvisTask))
            .order_by(JarvisTask.dueDate.asc().nullslast(), desc(JarvisTask.createdAt))
        )
        if search_clean:
            stmt = stmt.where(JarvisTask.title.ilike(f"%{search_clean}%"))
        if status_clean == "open":
            stmt = stmt.where(JarvisTask.status.not_in(("completed", "done", "cancelled")))
        elif status_clean:
            stmt = stmt.where(JarvisTask.status == status_clean)
        if due_clean == "overdue":
            stmt = stmt.where(
                JarvisTask.dueDate.is_not(None),
                JarvisTask.dueDate < now_utc,
                JarvisTask.status.not_in(("completed", "done", "cancelled")),
            )
        elif due_clean == "today":
            stmt = stmt.where(
                JarvisTask.dueDate.is_not(None),
                JarvisTask.dueDate >= day_start_utc,
                JarvisTask.dueDate < day_end_utc,
            )
        elif due_clean == "tomorrow":
            stmt = stmt.where(
                JarvisTask.dueDate.is_not(None),
                JarvisTask.dueDate >= day_end_utc,
                JarvisTask.dueDate < day_end_utc + timedelta(days=1),
            )
        elif due_clean == "upcoming":
            stmt = stmt.where(
                JarvisTask.dueDate.is_not(None),
                JarvisTask.dueDate >= now_utc,
                JarvisTask.status.not_in(("completed", "done", "cancelled")),
            )
        rows = (await db.execute(stmt.offset(page_offset).limit(page_limit))).scalars().all()
        return {
            "entity": "tasks",
            "timezone": tz_name,
            "count": len(rows),
            "items": [
                {
                    "id": r.id,
                    "title": r.title,
                    "status": r.status,
                    "priority": r.priority,
                    "dueDate": _iso(r.dueDate),
                    "projectId": r.projectId,
                }
                for r in rows
            ],
        }

    if want in {"habits", "habit"}:
        stmt = select(HabitDefinition).where(*owned(HabitDefinition))
        if search_clean:
            stmt = stmt.where(HabitDefinition.title.ilike(f"%{search_clean}%"))
        rows = (await db.execute(stmt.offset(page_offset).limit(page_limit))).scalars().all()
        return {
            "entity": "habits",
            "timezone": tz_name,
            "count": len(rows),
            "items": [
                {"id": r.id, "title": r.title, "cadence": getattr(r, "cadence", None)} for r in rows
            ],
        }

    if want in {"goals", "goal"}:
        stmt = select(LifeGoal).where(*owned(LifeGoal))
        if search_clean:
            stmt = stmt.where(LifeGoal.title.ilike(f"%{search_clean}%"))
        rows = (await db.execute(stmt.offset(page_offset).limit(page_limit))).scalars().all()
        return {
            "entity": "goals",
            "timezone": tz_name,
            "count": len(rows),
            "items": [
                {
                    "id": r.id,
                    "title": r.title,
                    "status": getattr(r, "status", None),
                    "progress": getattr(r, "progress", None),
                }
                for r in rows
            ],
        }

    if want in {"finance", "budgets"}:
        if want == "budgets":
            rows = (
                (
                    await db.execute(
                        select(FinanceBudget).where(*owned(FinanceBudget)).limit(page_limit)
                    )
                )
                .scalars()
                .all()
            )
            return {
                "entity": "budgets",
                "timezone": tz_name,
                "count": len(rows),
                "items": [
                    {
                        "id": r.id,
                        "category": getattr(r, "category", None),
                        "limit": getattr(r, "limitAmount", None),
                    }
                    for r in rows
                ],
            }
        rows = (
            (
                await db.execute(
                    select(FinanceEntry)
                    .where(*owned(FinanceEntry))
                    .where(FinanceEntry.voidedAt.is_(None))
                    .order_by(desc(FinanceEntry.date))
                    .offset(page_offset)
                    .limit(page_limit)
                )
            )
            .scalars()
            .all()
        )
        return {
            "entity": "finance",
            "timezone": tz_name,
            "count": len(rows),
            "items": [
                {
                    "id": r.id,
                    "category": getattr(r, "category", None),
                    "amount": getattr(r, "amount", None),
                    "date": _iso(getattr(r, "date", None)),
                }
                for r in rows
            ],
        }

    snap = await read_life_os_snapshot(
        db, entity=want, search=search, status=status, due=due, limit=limit, offset=offset
    )
    return {"entity": want, "timezone": tz_name, "items": snap.get(want, [])}


async def read_life_os_snapshot(
    db: AsyncSession,
    redis_client: Redis | None = None,
    *,
    entity: str | None = None,
    search: str | None = None,
    status: str | None = None,
    due: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    """Return structured state across Life OS & Finance with optional filters, pagination, and exact totals."""
    has_filters = (
        any(v is not None for v in (entity, search, status, due)) or offset > 0 or limit != 50
    )
    cache_key = _life_os_cache_key()
    if redis_client is not None and not has_filters:
        cached = await redis_get_str(redis_client, cache_key)
        if cached:
            with contextlib.suppress(json.JSONDecodeError, TypeError):
                parsed = json.loads(cached)
                if isinstance(parsed, dict) and "counts" in parsed:
                    return parsed

    settings_row = None
    with contextlib.suppress(Exception):
        if hasattr(db, "begin_nested"):
            async with db.begin_nested():
                settings_row = (
                    await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
                ).scalar_one_or_none()
        else:
            settings_row = (
                await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
            ).scalar_one_or_none()
    tz_name = resolve_settings_timezone(settings_row)
    now_utc = datetime.now(UTC)
    _, day_start_utc, day_end_utc = local_day_bounds_utc(now_utc, tz_name=tz_name)

    page_limit = max(1, min(200, int(limit)))
    page_offset = max(0, int(offset))
    search_clean = (search or "").strip().lower()
    status_clean = (status or "").strip().lower()
    due_clean = (due or "").strip().lower()
    want = (entity or "all").strip().lower()

    projects_stmt = (
        select(WorkspaceProject)
        .where(*owned(WorkspaceProject))
        .order_by(desc(WorkspaceProject.updatedAt))
    )
    if search_clean:
        projects_stmt = projects_stmt.where(WorkspaceProject.title.ilike(f"%{search_clean}%"))
    if status_clean:
        projects_stmt = projects_stmt.where(WorkspaceProject.status == status_clean)
    projects = (
        (await db.execute(projects_stmt.offset(page_offset).limit(page_limit))).scalars().all()
    )

    tasks_stmt = (
        select(JarvisTask)
        .where(*owned(JarvisTask))
        .order_by(JarvisTask.dueDate.asc().nullslast(), desc(JarvisTask.createdAt))
    )
    if search_clean:
        tasks_stmt = tasks_stmt.where(JarvisTask.title.ilike(f"%{search_clean}%"))
    if status_clean == "open":
        tasks_stmt = tasks_stmt.where(JarvisTask.status.not_in(("completed", "done", "cancelled")))
    elif status_clean:
        tasks_stmt = tasks_stmt.where(JarvisTask.status == status_clean)
    if due_clean == "overdue":
        tasks_stmt = tasks_stmt.where(
            JarvisTask.dueDate.is_not(None),
            JarvisTask.dueDate < now_utc,
            JarvisTask.status.not_in(("completed", "done", "cancelled")),
        )
    elif due_clean == "today":
        tasks_stmt = tasks_stmt.where(
            JarvisTask.dueDate.is_not(None),
            JarvisTask.dueDate >= day_start_utc,
            JarvisTask.dueDate < day_end_utc,
        )
    elif due_clean == "tomorrow":
        tasks_stmt = tasks_stmt.where(
            JarvisTask.dueDate.is_not(None),
            JarvisTask.dueDate >= day_end_utc,
            JarvisTask.dueDate < day_end_utc + timedelta(days=1),
        )
    elif due_clean == "upcoming":
        tasks_stmt = tasks_stmt.where(
            JarvisTask.dueDate.is_not(None),
            JarvisTask.dueDate >= now_utc,
            JarvisTask.status.not_in(("completed", "done", "cancelled")),
        )
    tasks = (await db.execute(tasks_stmt.offset(page_offset).limit(page_limit))).scalars().all()

    subtasks_by_task: dict[str, list[dict[str, Any]]] = {}
    task_ids = [t.id for t in tasks if getattr(t, "id", None)]
    if task_ids:
        with contextlib.suppress(Exception):
            subs = (
                (
                    await db.execute(
                        select(TaskSubtask)
                        .where(TaskSubtask.taskId.in_(task_ids))
                        .order_by(TaskSubtask.sortOrder.asc())
                    )
                )
                .scalars()
                .all()
            )
            for sub in subs:
                subtasks_by_task.setdefault(sub.taskId, []).append(
                    {"id": sub.id, "title": sub.title, "isCompleted": sub.isCompleted}
                )

    habits_stmt = (
        select(HabitDefinition)
        .where(*owned(HabitDefinition))
        .order_by(HabitDefinition.sortOrder.asc())
    )
    if search_clean:
        habits_stmt = habits_stmt.where(HabitDefinition.name.ilike(f"%{search_clean}%"))
    habits = (await db.execute(habits_stmt.offset(page_offset).limit(page_limit))).scalars().all()

    goals_stmt = select(LifeGoal).where(*owned(LifeGoal)).order_by(desc(LifeGoal.updatedAt))
    if search_clean:
        goals_stmt = goals_stmt.where(LifeGoal.title.ilike(f"%{search_clean}%"))
    if status_clean:
        goals_stmt = goals_stmt.where(LifeGoal.status == status_clean)
    goals = (await db.execute(goals_stmt.offset(page_offset).limit(page_limit))).scalars().all()

    budgets = (
        (await db.execute(select(FinanceBudget).where(*owned(FinanceBudget)).limit(50)))
        .scalars()
        .all()
    )
    entries = (
        (
            await db.execute(
                select(FinanceEntry)
                .where(*owned(FinanceEntry))
                .where(FinanceEntry.voidedAt.is_(None))
                .order_by(desc(FinanceEntry.date))
                .limit(page_limit)
            )
        )
        .scalars()
        .all()
    )
    commitments = (
        (await db.execute(select(RecurringCommitment).where(*owned(RecurringCommitment)).limit(50)))
        .scalars()
        .all()
    )

    rem_stmt = select(Reminder).where(*owned(Reminder)).order_by(Reminder.dueAt.asc())
    if status_clean != "all":
        rem_stmt = rem_stmt.where(Reminder.isCompleted.is_(False))
    if search_clean:
        rem_stmt = rem_stmt.where(Reminder.title.ilike(f"%{search_clean}%"))
    if due_clean == "overdue":
        rem_stmt = rem_stmt.where(Reminder.dueAt < now_utc)
    elif due_clean == "today":
        rem_stmt = rem_stmt.where(Reminder.dueAt >= day_start_utc, Reminder.dueAt < day_end_utc)
    reminders = (await db.execute(rem_stmt.offset(page_offset).limit(page_limit))).scalars().all()

    schedules = (
        (
            await db.execute(
                select(ScheduleWindow)
                .where(*owned(ScheduleWindow))
                .order_by(ScheduleWindow.startTime.asc())
                .limit(50)
            )
        )
        .scalars()
        .all()
    )
    areas = (await db.execute(select(LifeArea).where(*owned(LifeArea)).limit(30))).scalars().all()

    # Exact totals so LLMs never mistake a paginated slice for the complete count
    async def _count(stmt: Any) -> int:
        try:
            return int((await db.execute(stmt)).scalar() or 0)
        except Exception:
            return 0

    total_projects = await _count(
        select(func.count(WorkspaceProject.id)).where(*owned(WorkspaceProject))
    )
    total_tasks = await _count(select(func.count(JarvisTask.id)).where(*owned(JarvisTask)))
    open_tasks_count = await _count(
        select(func.count(JarvisTask.id))
        .where(*owned(JarvisTask))
        .where(JarvisTask.status.not_in(("completed", "done", "cancelled")))
    )
    overdue_tasks_count = await _count(
        select(func.count(JarvisTask.id))
        .where(*owned(JarvisTask))
        .where(
            JarvisTask.status.not_in(("completed", "done", "cancelled")),
            JarvisTask.dueDate.is_not(None),
            JarvisTask.dueDate < now_utc,
        )
    )
    today_tasks_count = await _count(
        select(func.count(JarvisTask.id))
        .where(*owned(JarvisTask))
        .where(
            JarvisTask.status.not_in(("completed", "done", "cancelled")),
            JarvisTask.dueDate.is_not(None),
            JarvisTask.dueDate >= day_start_utc,
            JarvisTask.dueDate < day_end_utc,
        )
    )
    total_habits = await _count(
        select(func.count(HabitDefinition.id)).where(*owned(HabitDefinition))
    )
    total_goals = await _count(select(func.count(LifeGoal.id)).where(*owned(LifeGoal)))
    total_reminders = await _count(
        select(func.count(Reminder.id))
        .where(*owned(Reminder))
        .where(Reminder.isCompleted.is_(False))
    )

    snap: dict[str, Any] = {
        "timezone": tz_name,
        "filters": {
            "entity": want,
            "search": search,
            "status": status,
            "due": due,
            "limit": page_limit,
            "offset": page_offset,
        },
        "counts": {
            "projectsTotal": total_projects or len(projects),
            "tasksTotal": total_tasks or len(tasks),
            "tasksOpen": open_tasks_count
            or sum(1 for t in tasks if t.status not in ("completed", "done", "cancelled")),
            "tasksOverdue": overdue_tasks_count,
            "tasksDueToday": today_tasks_count,
            "habitsTotal": total_habits or len(habits),
            "goalsTotal": total_goals or len(goals),
            "remindersOpen": total_reminders or len(reminders),
            "schedulesTotal": len(schedules),
        },
        "areas": [{"id": a.id, "slug": a.slug, "name": a.name} for a in areas],
        "projects": [
            {
                "id": p.id,
                "title": p.title,
                "summary": (p.summary or "")[:240],
                "status": p.status,
                "priority": p.priority,
                "targetDate": format_local_datetime(p.targetDate, tz_name)
                if p.targetDate
                else None,
                "obsidianPath": p.obsidianPath,
            }
            for p in projects
        ],
        "tasks": [
            {
                "id": t.id,
                "title": t.title,
                "status": t.status,
                "priority": t.priority,
                "workspaceProjectId": t.workspaceProjectId,
                "goalId": t.goalId,
                "description": (t.description or "")[:400],
                "dueDate": format_local_datetime(t.dueDate, tz_name) if t.dueDate else None,
                "dueAtIso": t.dueDate.isoformat() if t.dueDate else None,
                "subtasks": subtasks_by_task.get(t.id, []),
            }
            for t in tasks
        ],
        "habits": [
            {
                "id": h.id,
                "name": h.name,
                "cadence": h.cadence,
                "targetPerWeek": h.targetPerWeek,
                "isActive": h.isActive,
            }
            for h in habits
        ],
        "goals": [
            {
                "id": g.id,
                "title": g.title,
                "kind": g.kind,
                "horizon": g.horizon,
                "current": g.current,
                "target": g.target,
                "unit": g.unit,
                "status": g.status,
                "targetDate": format_local_datetime(g.targetDate, tz_name)
                if g.targetDate
                else None,
            }
            for g in goals
        ],
        "budgets": [
            {"id": b.id, "category": b.category, "monthlyLimitRupees": b.monthlyLimitPaise / 100.0}
            for b in budgets
        ],
        "recentFinanceEntries": [
            {
                "id": e.id,
                "type": e.type,
                "category": e.category,
                "amountRupees": e.amountPaise / 100.0,
                "description": e.description,
                "date": e.date.isoformat(),
            }
            for e in entries
        ],
        "commitments": [
            {
                "id": c.id,
                "title": c.title,
                "category": c.category,
                "amountRupees": c.amountPaise / 100.0,
                "dayOfMonth": c.dayOfMonth,
            }
            for c in commitments
        ],
        "reminders": [
            {
                "id": r.id,
                "title": r.title,
                "message": r.message,
                "dueAt": r.dueAt.isoformat() if r.dueAt else None,
                "dueDisplay": format_local_datetime(r.dueAt, tz_name) if r.dueAt else None,
                "recurrence": r.recurrence,
                "category": r.category,
                "isPaused": r.isPaused,
            }
            for r in reminders
        ],
        "schedules": [
            {
                "id": s.id,
                "name": s.name,
                "kind": s.kind,
                "weekdays": s.weekdays,
                "startTime": s.startTime,
                "endTime": s.endTime,
                "isActive": s.isActive,
                "isPaused": s.isPaused,
            }
            for s in schedules
        ],
    }

    if want and want != "all":
        entity_map = {
            "tasks": "tasks",
            "task": "tasks",
            "projects": "projects",
            "project": "projects",
            "habits": "habits",
            "habit": "habits",
            "goals": "goals",
            "goal": "goals",
            "reminders": "reminders",
            "reminder": "reminders",
            "schedules": "schedules",
            "schedule": "schedules",
            "finance": "recentFinanceEntries",
            "budgets": "budgets",
        }
        keep_key = entity_map.get(want)
        if keep_key:
            for k in (
                "projects",
                "tasks",
                "habits",
                "goals",
                "budgets",
                "recentFinanceEntries",
                "commitments",
                "reminders",
                "schedules",
            ):
                if k != keep_key:
                    snap[k] = []

    if redis_client is not None and not has_filters:
        await redis_set_str(
            redis_client,
            cache_key,
            json.dumps(snap, default=str),
            ex=LIFE_OS_SNAPSHOT_TTL_SEC,
        )
    return snap


def _iso(value: Any) -> Any:
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return value


def snapshot_row(entity: str, row: Any) -> dict[str, Any]:
    if entity == "task":
        return {
            "id": row.id,
            "title": row.title,
            "description": row.description,
            "status": row.status,
            "priority": row.priority,
            "projectTag": row.projectTag,
            "workspaceProjectId": row.workspaceProjectId,
            "goalId": getattr(row, "goalId", None),
            "dueDate": _iso(row.dueDate),
            "estimatedMinutes": row.estimatedMinutes,
            "startAt": _iso(getattr(row, "startAt", None)),
            "recurrenceRule": getattr(row, "recurrenceRule", None),
        }
    if entity == "project":
        return {
            "id": row.id,
            "title": row.title,
            "summary": row.summary,
            "status": row.status,
            "priority": row.priority,
            "targetDate": _iso(row.targetDate),
            "obsidianPath": row.obsidianPath,
            "areaId": row.areaId,
            "goalId": row.goalId,
        }
    if entity == "subtask":
        return {
            "id": row.id,
            "taskId": row.taskId,
            "title": row.title,
            "isCompleted": row.isCompleted,
            "sortOrder": row.sortOrder,
        }
    if entity == "habit":
        return {
            "id": row.id,
            "name": row.name,
            "description": row.description,
            "cadence": row.cadence,
            "scheduledDays": list(row.scheduledDays or []),
            "targetPerWeek": row.targetPerWeek,
            "areaId": row.areaId,
            "goalId": row.goalId,
            "isActive": row.isActive,
            "sortOrder": row.sortOrder,
        }
    if entity == "habit_log":
        return {
            "id": row.id,
            "habitName": row.habitName,
            "logDate": _iso(row.logDate),
            "completed": row.completed,
            "notes": row.notes,
        }
    if entity == "goal":
        return {
            "id": row.id,
            "title": row.title,
            "kind": row.kind,
            "goalType": row.goalType,
            "unit": row.unit,
            "current": row.current if row.current is not None else 0,
            "target": row.target,
            "horizon": row.horizon,
            "targetDate": _iso(row.targetDate),
            "note": row.note,
            "status": row.status,
            "areaId": row.areaId,
            "parentGoalId": row.parentGoalId,
        }
    if entity == "area":
        return {
            "id": row.id,
            "name": row.name,
            "description": row.description,
            "icon": row.icon,
            "colorToken": row.colorToken,
            "sortOrder": row.sortOrder,
            "isArchived": row.isArchived,
            "slug": row.slug,
        }
    if entity == "finance_entry":
        return {
            "id": row.id,
            "type": row.type,
            "amount": row.amount,
            "amountRupees": row.amountPaise / 100.0,
            "amountPaise": row.amountPaise,
            "category": row.category,
            "description": row.description,
            "date": _iso(row.date),
            "voidedAt": _iso(row.voidedAt),
            "reason": row.voidReason,
        }
    if entity == "finance_budget":
        return {
            "id": row.id,
            "category": row.category,
            "monthlyLimitRupees": row.monthlyLimitPaise / 100.0,
            "monthlyLimitPaise": row.monthlyLimitPaise,
            "isActive": row.isActive,
        }
    if entity == "recurring_commitment":
        return {
            "id": row.id,
            "title": row.title,
            "category": row.category,
            "amountRupees": row.amountPaise / 100.0,
            "amountPaise": row.amountPaise,
            "dayOfMonth": row.dayOfMonth,
            "note": row.note,
            "isActive": row.isActive,
        }
    if entity == "reminder":
        return {
            "id": row.id,
            "title": row.title,
            "message": row.message,
            "dueAt": _iso(row.dueAt),
            "recurrence": row.recurrence,
            "relatedTaskId": getattr(row, "relatedTaskId", None),
            "relatedHabitName": getattr(row, "relatedHabitName", None),
            "category": getattr(row, "category", None),
            "isPaused": row.isPaused,
            "isCompleted": row.isCompleted,
            "rationale": row.rationale,
        }
    if entity == "schedule":
        return {
            "id": row.id,
            "name": row.name,
            "kind": row.kind,
            "weekdays": list(row.weekdays or []),
            "startTime": row.startTime,
            "endTime": row.endTime,
            "isActive": row.isActive,
            "isPaused": row.isPaused,
            "voiceBriefing": row.voiceBriefing,
            "rationale": row.rationale,
            "skillSlug": row.skillSlug,
            "skillEffort": row.skillEffort,
        }
    return {"id": getattr(row, "id", None)}


async def compute_draft_impact(
    db: AsyncSession,
    *,
    entity: str,
    operation: str,
    target_id: str | None,
    after: dict[str, Any],
    scope: AccountScope,
) -> dict[str, Any]:
    impact: dict[str, Any] = {}
    try:
        if entity == "project" and target_id:
            tasks = (
                (
                    await db.execute(
                        select(JarvisTask).where(
                            JarvisTask.workspaceProjectId == target_id, *owned(JarvisTask, scope)
                        )
                    )
                )
                .scalars()
                .all()
            )
            impact["linkedTaskCount"] = len(tasks)
            impact["linkedTaskTitles"] = [task.title for task in tasks[:8]]
            if operation == "delete":
                impact["summary"] = (
                    f"{len(tasks)} linked tasks stay in Tasks and lose this project link."
                )
        elif entity == "area" and target_id:
            projects = (
                (
                    await db.execute(
                        select(WorkspaceProject).where(
                            WorkspaceProject.areaId == target_id, *owned(WorkspaceProject, scope)
                        )
                    )
                )
                .scalars()
                .all()
            )
            impact["linkedProjectCount"] = len(projects)
            impact["summary"] = "Delete archives this area. Linked records stay in place."
        elif entity == "goal" and target_id:
            children = (
                (
                    await db.execute(
                        select(LifeGoal).where(
                            LifeGoal.parentGoalId == target_id, *owned(LifeGoal, scope)
                        )
                    )
                )
                .scalars()
                .all()
            )
            impact["childGoalCount"] = len(children)
        elif entity == "subtask":
            parent_id = after.get("taskId") or target_id
            if parent_id:
                parent = (
                    await db.execute(
                        select(JarvisTask).where(
                            JarvisTask.id == str(parent_id), *owned(JarvisTask, scope)
                        )
                    )
                ).scalar_one_or_none()
                if parent is not None:
                    impact["parentTitle"] = parent.title
        elif entity == "finance_entry" and operation == "create":
            amount = after.get("amountPaise")
            if amount:
                matches = (
                    (
                        await db.execute(
                            select(FinanceEntry).where(
                                FinanceEntry.amountPaise == int(amount),
                                FinanceEntry.voidedAt.is_(None),
                                *owned(FinanceEntry, scope),
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                if matches:
                    impact["possibleDuplicate"] = True
                    impact["summary"] = (
                        "A ledger entry with this amount already exists. Review before approving."
                    )
        elif entity == "finance_budget" and operation == "update":
            impact["summary"] = (
                "This updates the existing category limit. It does not reactivate a paused budget unless you set Active."
            )
        elif entity == "habit_log":
            impact["summary"] = (
                "Repeating a completion keeps the log completed and does not toggle it off."
            )
        elif entity == "recurring_commitment":
            impact["summary"] = "Saving a commitment does not create a ledger transaction."
        elif entity == "reminder":
            impact["summary"] = "Preview does not send a test alert."
        elif entity == "schedule":
            impact["summary"] = "Saving a schedule does not start a run."
    except Exception:
        if operation == "delete":
            impact["unknown"] = True
            impact["summary"] = "Dependency impact is unknown."
    return impact


async def _find_target_before(
    db: AsyncSession,
    entity: str,
    target_id: str | None,
    match_title: str | None,
    *,
    scope: AccountScope | None = None,
) -> tuple[Any | None, dict[str, Any] | None]:
    resolved = scope or resolve_account_scope()
    row = None
    if entity == "project":
        if target_id:
            row = (
                await db.execute(
                    select(WorkspaceProject).where(
                        WorkspaceProject.id == target_id, *owned(WorkspaceProject, resolved)
                    )
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(WorkspaceProject).where(
                        *owned(WorkspaceProject, resolved),
                        WorkspaceProject.title.ilike(f"%{match_title}%"),
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("project", row)
    elif entity == "task":
        if target_id:
            row = (
                await db.execute(
                    select(JarvisTask).where(
                        *owned(JarvisTask, resolved), JarvisTask.id == target_id
                    )
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(JarvisTask).where(
                        *owned(JarvisTask, resolved), JarvisTask.title.ilike(f"%{match_title}%")
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("task", row)
    elif entity == "habit":
        if target_id:
            row = (
                await db.execute(
                    select(HabitDefinition).where(
                        HabitDefinition.id == target_id, *owned(HabitDefinition, resolved)
                    )
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(HabitDefinition).where(
                        *owned(HabitDefinition, resolved),
                        HabitDefinition.name.ilike(f"%{match_title}%"),
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("habit", row)
    elif entity == "goal":
        if target_id:
            row = (
                await db.execute(
                    select(LifeGoal).where(LifeGoal.id == target_id, *owned(LifeGoal, resolved))
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(LifeGoal).where(
                        *owned(LifeGoal, resolved), LifeGoal.title.ilike(f"%{match_title}%")
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("goal", row)
    elif entity == "finance_entry" and target_id:
        row = (
            await db.execute(
                select(FinanceEntry).where(
                    FinanceEntry.id == target_id, *owned(FinanceEntry, resolved)
                )
            )
        ).scalar_one_or_none()
        if row:
            return row, snapshot_row("finance_entry", row)
    elif entity == "finance_budget":
        if target_id:
            row = (
                await db.execute(
                    select(FinanceBudget).where(
                        FinanceBudget.id == target_id, *owned(FinanceBudget, resolved)
                    )
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(FinanceBudget).where(
                        *owned(FinanceBudget, resolved),
                        FinanceBudget.category.ilike(match_title),
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("finance_budget", row)
    elif entity == "recurring_commitment":
        if target_id:
            row = (
                await db.execute(
                    select(RecurringCommitment).where(
                        RecurringCommitment.id == target_id, *owned(RecurringCommitment, resolved)
                    )
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(RecurringCommitment).where(
                        RecurringCommitment.title.ilike(f"%{match_title}%"),
                        *owned(RecurringCommitment, resolved),
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("recurring_commitment", row)
    elif entity == "reminder":
        if target_id:
            row = (
                await db.execute(
                    select(Reminder).where(Reminder.id == target_id, *owned(Reminder, resolved))
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(Reminder).where(
                        *owned(Reminder, resolved), Reminder.title.ilike(f"%{match_title}%")
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("reminder", row)
    elif entity == "schedule":
        if target_id:
            row = (
                await db.execute(
                    select(ScheduleWindow).where(
                        ScheduleWindow.id == target_id, *owned(ScheduleWindow, resolved)
                    )
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(ScheduleWindow).where(
                        *owned(ScheduleWindow, resolved),
                        ScheduleWindow.name.ilike(f"%{match_title}%"),
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("schedule", row)
    elif entity == "area":
        if target_id:
            row = (
                await db.execute(
                    select(LifeArea).where(LifeArea.id == target_id, *owned(LifeArea, resolved))
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(LifeArea).where(
                        *owned(LifeArea, resolved), LifeArea.name.ilike(f"%{match_title}%")
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, snapshot_row("area", row)
    elif entity == "subtask":
        if target_id:
            row = (
                await db.execute(select(TaskSubtask).where(TaskSubtask.id == target_id))
            ).scalar_one_or_none()
            if row is not None:
                parent = (
                    await db.execute(
                        select(JarvisTask).where(
                            JarvisTask.id == row.taskId, *owned(JarvisTask, resolved)
                        )
                    )
                ).scalar_one_or_none()
                if parent is None:
                    return None, None
                return row, snapshot_row("subtask", row)
        elif match_title:
            parents = (
                (await db.execute(select(JarvisTask).where(*owned(JarvisTask, resolved))))
                .scalars()
                .all()
            )
            parent_ids = {parent.id for parent in parents}
            candidates = (
                (
                    await db.execute(
                        select(TaskSubtask).where(TaskSubtask.title.ilike(f"%{match_title}%"))
                    )
                )
                .scalars()
                .all()
            )
            for candidate in candidates:
                if candidate.taskId in parent_ids:
                    return candidate, snapshot_row("subtask", candidate)
    elif entity == "habit_log":
        habit_name = match_title
        if target_id:
            row = (
                await db.execute(
                    select(HabitLog).where(HabitLog.id == target_id, *owned(HabitLog, resolved))
                )
            ).scalar_one_or_none()
            if row:
                return row, snapshot_row("habit_log", row)
        if habit_name:
            row = (
                await db.execute(
                    select(HabitLog).where(
                        HabitLog.habitName == habit_name, *owned(HabitLog, resolved)
                    )
                )
            ).scalar_one_or_none()
            if row:
                return row, snapshot_row("habit_log", row)
    return None, None


async def queue_crud_proposal(
    db: AsyncSession,
    *,
    entity: str,
    operation: str,
    data: dict[str, Any],
    target_id: str | None = None,
    match_title: str | None = None,
    summary: str | None = None,
    batch_group_id: str | None = None,
    source: str = "neural_core",
    session_id: str | None = None,
) -> dict[str, Any]:
    """Create a pending `JarvisProposal` for ANY Life OS or Finance CRUD mutation (never auto-approved)."""
    norm_entity = entity.strip().lower()
    norm_op = operation.strip().lower()
    if norm_entity not in LIFE_OS_CRUD_ENTITIES:
        return {"ok": False, "error": f"Unsupported entity '{norm_entity}'"}
    if norm_op not in LIFE_OS_CRUD_OPS:
        return {"ok": False, "error": f"Unsupported operation '{norm_op}'"}
    scope = resolve_account_scope()
    lookup_title = match_title
    if norm_entity == "finance_budget" and not target_id and not lookup_title:
        lookup_title = str(data.get("category") or "") or None
    row, before = await _find_target_before(db, norm_entity, target_id, lookup_title, scope=scope)
    if norm_entity == "finance_budget" and norm_op == "create" and row is not None:
        norm_op = "update"
        before = {
            "id": row.id,
            "category": row.category,
            "monthlyLimitPaise": row.monthlyLimitPaise,
            "monthlyLimitRupees": row.monthlyLimitPaise / 100.0,
            "isActive": row.isActive,
        }
    resolved_target_id = row.id if row is not None else target_id
    working = dict(data)
    if norm_entity == "finance_entry" and norm_op == "delete":
        working.setdefault("reason", working.get("voidReason") or "")
    if (
        norm_entity in {"finance_entry", "finance_budget", "recurring_commitment"}
        and norm_op != "delete"
    ):
        try:
            parsed = parse_finance_amount(working, allow_missing=True)
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        if parsed is not None:
            working = apply_parsed_amount(working, parsed, budget=norm_entity == "finance_budget")
    settings_row = None
    with contextlib.suppress(Exception):
        if hasattr(db, "begin_nested"):
            async with db.begin_nested():
                settings_row = (
                    await db.execute(select(JarvisSettings).where(*owned(JarvisSettings, scope)))
                ).scalar_one_or_none()
        else:
            settings_row = (
                await db.execute(select(JarvisSettings).where(*owned(JarvisSettings, scope)))
            ).scalar_one_or_none()
    working = resolve_draft_datetimes(
        norm_entity, working, tz_name=resolve_settings_timezone(settings_row)
    )

    payload_data, draft = prepare_queued_payload(
        entity=norm_entity,
        operation=norm_op,
        data=working,
        before=before,
        target_id=resolved_target_id,
        batch_group_id=batch_group_id or uuid4().hex[:12],
    )
    draft["impact"] = await compute_draft_impact(
        db,
        entity=norm_entity,
        operation=norm_op,
        target_id=resolved_target_id,
        after=payload_data["after"],
        scope=scope,
    )
    payload_hash = compute_payload_hash(payload_data)

    kind = (
        "finance_crud"
        if norm_entity.startswith("finance_") or norm_entity == "recurring_commitment"
        else "life_os_crud"
    )
    prop = JarvisProposal(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        sessionId=session_id,
        source=source,
        kind=kind,
        summary=(summary or f"{norm_op.upper()} {norm_entity}")[:240],
        payload=payload_data,
        originalPayload=payload_data,
        draftJson=draft,
        payloadHash=payload_hash,
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=24),
        revision=1,
    )
    from app.services.action_ledger import stamp_proposal_operation_key

    evaluation = refresh_proposal_state(prop)
    if summary:
        prop.summary = summary[:240]
    stamp_proposal_operation_key(prop)
    db.add(prop)
    await db.commit()
    await db.refresh(prop)
    from app.services.approvals.task_review_graph import issue_thread_for_proposal

    thread = await issue_thread_for_proposal(db, prop)
    if thread is not None:
        await db.commit()
    return {
        "proposalId": prop.id,
        "kind": prop.kind,
        "summary": prop.summary,
        "entity": norm_entity,
        "operation": norm_op,
        "before": before,
        "after": payload_data["after"],
        "batchGroupId": payload_data["batchGroupId"],
        "status": prop.status,
        "revision": prop.revision,
        "payloadHash": prop.payloadHash,
        "canApprove": evaluation["canApprove"],
        "ok": True,
    }


async def execute_crud_proposal(db: AsyncSession, proposal: JarvisProposal) -> dict[str, Any]:
    """Execute a `life_os_crud` or `finance_crud` proposal after explicit UI approval."""
    scope = AccountScope(
        tenant_id=str(proposal.tenantId or "default"),
        owner_id=str(proposal.ownerId or "default"),
    )
    p = proposal.payload or {}
    entity = str(p.get("entity") or "").lower()
    op = str(p.get("operation") or "create").lower()
    target_id = p.get("targetId")
    data = dict(p.get("after") or {})

    settings_row = None
    with contextlib.suppress(Exception):
        if hasattr(db, "begin_nested"):
            async with db.begin_nested():
                settings_row = (
                    await db.execute(select(JarvisSettings).where(*owned(JarvisSettings, scope)))
                ).scalar_one_or_none()
        else:
            settings_row = (
                await db.execute(select(JarvisSettings).where(*owned(JarvisSettings, scope)))
            ).scalar_one_or_none()
    tz_name = resolve_settings_timezone(settings_row)

    if entity == "project":
        if op == "create":
            row = stamp_scope(
                WorkspaceProject(
                    title=str(data.get("title") or proposal.summary)[:160],
                    summary=data.get("summary"),
                    status=str(data.get("status") or "active"),
                    priority=str(data.get("priority") or "medium"),
                    targetDate=_parse_dt(data.get("targetDate"), tz_name=tz_name),
                    obsidianPath=data.get("obsidianPath"),
                    areaId=data.get("areaId"),
                    goalId=data.get("goalId"),
                ),
                scope,
            )
            db.add(row)
            await db.flush()
            return {"entity": "project", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(WorkspaceProject).where(
                    WorkspaceProject.id == target_id,
                    *owned(WorkspaceProject, scope),
                )
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Project not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "project", "operation": "delete", "id": target_id}
        for key in ("title", "summary", "status", "priority", "obsidianPath", "areaId", "goalId"):
            if key in data:
                setattr(row, key, data[key])
        if "targetDate" in data:
            row.targetDate = _parse_dt(data.get("targetDate"), tz_name=tz_name)
        return {"entity": "project", "operation": "update", "id": row.id}

    if entity == "task":
        for model, field in ((WorkspaceProject, "workspaceProjectId"), (LifeGoal, "goalId")):
            if data.get(field) is not None and not await db.scalar(
                select(model.id).where(*owned(model, scope), model.id == data[field])
            ):
                return {"ok": False, "error": "Invalid project or goal"}
        if op == "create":
            row = JarvisTask(
                tenantId=scope.tenant_id,
                ownerId=scope.owner_id,
                title=str(data.get("title") or proposal.summary)[:200],
                description=data.get("description"),
                status=str(data.get("status") or "pending"),
                priority=str(data.get("priority") or "medium"),
                projectTag=str(data.get("projectTag") or "personal"),
                dueDate=_parse_dt(data.get("dueDate"), tz_name=tz_name),
                estimatedMinutes=int(data["estimatedMinutes"])
                if data.get("estimatedMinutes")
                else None,
                workspaceProjectId=data.get("workspaceProjectId"),
                goalId=data.get("goalId"),
                startAt=_parse_dt(data.get("startAt"), tz_name=tz_name),
                recurrenceRule=data.get("recurrenceRule"),
            )
            db.add(row)
            await db.flush()
            return {"entity": "task", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(JarvisTask).where(*owned(JarvisTask, scope), JarvisTask.id == target_id)
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Task not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "task", "operation": "delete", "id": target_id}
        for key in (
            "title",
            "description",
            "status",
            "priority",
            "projectTag",
            "workspaceProjectId",
            "goalId",
            "recurrenceRule",
        ):
            if key in data:
                setattr(row, key, data[key])
        if "estimatedMinutes" in data:
            row.estimatedMinutes = (
                int(data["estimatedMinutes"]) if data.get("estimatedMinutes") is not None else None
            )
        if "dueDate" in data:
            row.dueDate = _parse_dt(data.get("dueDate"), tz_name=tz_name)
        if "startAt" in data:
            row.startAt = _parse_dt(data.get("startAt"), tz_name=tz_name)
        return {"entity": "task", "operation": "update", "id": row.id}

    if entity == "subtask":
        if op == "create" and data.get("taskId"):
            parent = (
                await db.execute(
                    select(JarvisTask).where(
                        JarvisTask.id == str(data["taskId"]), *owned(JarvisTask, scope)
                    )
                )
            ).scalar_one_or_none()
            if parent is None:
                return {"ok": False, "error": "Parent task not found"}
            sub = TaskSubtask(
                taskId=str(data["taskId"]),
                title=str(data.get("title") or "Subtask")[:200],
                isCompleted=bool(data.get("isCompleted", False)),
                sortOrder=int(data.get("sortOrder") or 0),
            )
            db.add(sub)
            await db.flush()
            return {"entity": "subtask", "operation": "create", "id": sub.id}
        sub = (
            await db.execute(select(TaskSubtask).where(TaskSubtask.id == target_id))
        ).scalar_one_or_none()
        if sub is not None:
            parent = (
                await db.execute(
                    select(JarvisTask).where(JarvisTask.id == sub.taskId, *owned(JarvisTask, scope))
                )
            ).scalar_one_or_none()
            if parent is None:
                return {"ok": False, "error": "Subtask not found"}
        if sub is None:
            return {"ok": False, "error": "Subtask not found"}
        if op == "delete":
            await db.delete(sub)
            return {"entity": "subtask", "operation": "delete", "id": target_id}
        if "title" in data:
            sub.title = str(data["title"])
        if "isCompleted" in data:
            sub.isCompleted = bool(data["isCompleted"])
        if "sortOrder" in data and data.get("sortOrder") is not None:
            sub.sortOrder = int(data["sortOrder"])
        if "taskId" in data and data.get("taskId"):
            next_parent = (
                await db.execute(
                    select(JarvisTask).where(
                        JarvisTask.id == str(data["taskId"]), *owned(JarvisTask, scope)
                    )
                )
            ).scalar_one_or_none()
            if next_parent is None:
                return {"ok": False, "error": "Parent task not found"}
            sub.taskId = next_parent.id
        return {"entity": "subtask", "operation": "update", "id": sub.id}

    if entity == "habit":
        if op == "create":
            row = HabitDefinition(
                tenantId=scope.tenant_id,
                ownerId=scope.owner_id,
                name=str(data.get("name") or data.get("title") or proposal.summary)[:140],
                description=data.get("description"),
                targetDays=int(data.get("targetDays") or 7),
                cadence=str(data.get("cadence") or "daily"),
                scheduledDays=list(data.get("scheduledDays") or []),
                targetPerWeek=int(data.get("targetPerWeek") or 7),
                areaId=data.get("areaId"),
                goalId=data.get("goalId"),
                isActive=bool(data.get("isActive", True)),
                sortOrder=int(data.get("sortOrder") or 0),
            )
            db.add(row)
            await db.flush()
            return {"entity": "habit", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(HabitDefinition).where(
                    HabitDefinition.id == target_id,
                    *owned(HabitDefinition, scope),
                )
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Habit not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "habit", "operation": "delete", "id": target_id}
        for key in (
            "name",
            "description",
            "cadence",
            "isActive",
            "areaId",
            "goalId",
            "scheduledDays",
            "sortOrder",
        ):
            if key in data:
                setattr(row, key, data[key])
        if data.get("targetDays") is not None:
            row.targetDays = int(data["targetDays"])
        if data.get("targetPerWeek") is not None:
            row.targetPerWeek = int(data["targetPerWeek"])
        return {"entity": "habit", "operation": "update", "id": row.id}

    if entity == "habit_log":
        habit_name = str(data.get("habitName") or data.get("name") or "").strip()
        if not habit_name:
            return {"ok": False, "error": "Missing habitName"}
        hdef = (
            await db.execute(
                select(HabitDefinition).where(
                    HabitDefinition.name == habit_name,
                    *owned(HabitDefinition, scope),
                )
            )
        ).scalar_one_or_none()
        if hdef is None:
            return {"ok": False, "error": "Habit not found"}
        log_date = data.get("logDate")
        today_date = (
            date.fromisoformat(str(log_date)[:10])
            if log_date
            else datetime.now(UTC).astimezone(resolve_timezone(tz_name)).date()
        )
        existing = (
            await db.execute(
                select(HabitLog).where(
                    HabitLog.habitName == habit_name,
                    HabitLog.logDate == today_date,
                    *owned(HabitLog, scope),
                )
            )
        ).scalar_one_or_none()
        desired = bool(data.get("completed", True))
        if existing is None:
            db.add(
                stamp_scope(
                    HabitLog(
                        habitName=habit_name,
                        logDate=today_date,
                        completed=desired,
                        notes=data.get("notes"),
                    ),
                    scope,
                )
            )
        elif desired and existing.completed:
            return {
                "entity": "habit_log",
                "operation": "noop",
                "habitName": habit_name,
                "completed": True,
            }
        else:
            existing.completed = desired
            if "notes" in data:
                existing.notes = data.get("notes")
        return {"entity": "habit_log", "operation": "upsert", "habitName": habit_name}

    if entity == "goal":
        if op == "create":
            row = stamp_scope(
                LifeGoal(
                    title=str(data.get("title") or proposal.summary)[:180],
                    kind=str(data.get("kind") or "career"),
                    target=float(data["target"]) if data.get("target") is not None else None,
                    current=float(data["current"]) if data.get("current") is not None else 0.0,
                    unit=data.get("unit"),
                    note=data.get("note"),
                    horizon=str(data.get("horizon") or "short"),
                    goalType=str(data.get("goalType") or "numeric"),
                    status=str(data.get("status") or "active"),
                    targetDate=_parse_dt(data.get("targetDate")),
                    areaId=data.get("areaId"),
                    parentGoalId=data.get("parentGoalId"),
                ),
                scope,
            )
            db.add(row)
            await db.flush()
            return {"entity": "goal", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(LifeGoal).where(LifeGoal.id == target_id, *owned(LifeGoal, scope))
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Goal not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "goal", "operation": "delete", "id": target_id}
        for key in (
            "title",
            "kind",
            "unit",
            "note",
            "horizon",
            "goalType",
            "status",
            "areaId",
            "parentGoalId",
        ):
            if key in data:
                setattr(row, key, data[key])
        if "target" in data:
            row.target = float(data["target"]) if data.get("target") is not None else None
        if "current" in data:
            row.current = float(data["current"]) if data.get("current") is not None else 0.0
        if data.get("parentGoalId") and str(data["parentGoalId"]) == str(row.id):
            return {"ok": False, "error": "A goal cannot be its own parent"}
        if "targetDate" in data:
            row.targetDate = _parse_dt(data.get("targetDate"), tz_name=tz_name)
        return {"entity": "goal", "operation": "update", "id": row.id}

    if entity == "area":
        if op == "create":
            title = str(data.get("name") or proposal.summary)[:100]
            slug = str(data.get("slug") or title.lower().replace(" ", "-"))[:80]
            collision = (
                await db.execute(
                    select(LifeArea).where(LifeArea.slug == slug, *owned(LifeArea, scope))
                )
            ).scalar_one_or_none()
            if collision is not None:
                return {"ok": False, "error": "An area with this slug already exists"}
            row = stamp_scope(
                LifeArea(
                    slug=slug,
                    name=title,
                    description=data.get("description"),
                    icon=str(data.get("icon") or "compass"),
                    colorToken=str(data.get("colorToken") or "neutral"),
                    sortOrder=int(data.get("sortOrder") or 0),
                    isArchived=bool(data.get("isArchived", False)),
                ),
                scope,
            )
            db.add(row)
            await db.flush()
            return {"entity": "area", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(LifeArea).where(LifeArea.id == target_id, *owned(LifeArea, scope))
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Area not found"}
        if op == "delete":
            row.isArchived = True
            return {"entity": "area", "operation": "archive", "id": target_id}
        for key in ("name", "description", "isArchived", "icon", "colorToken", "sortOrder", "slug"):
            if key in data:
                setattr(row, key, data[key])
        return {"entity": "area", "operation": "update", "id": row.id}

    if entity == "finance_entry":
        if op == "create":
            try:
                parsed = parse_finance_amount(data, allow_missing=False)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            if parsed is None:
                return {"ok": False, "error": "Enter an amount in rupees"}
            row = stamp_scope(
                FinanceEntry(
                    amount=parsed.rupees,
                    amountPaise=parsed.paise,
                    type=str(data.get("type") or "expense"),
                    category=str(data.get("category") or "general"),
                    description=str(data.get("description") or proposal.summary),
                    date=_parse_dt(data.get("date"), tz_name=tz_name) or datetime.now(UTC),
                ),
                scope,
            )
            db.add(row)
            await db.flush()
            return {"entity": "finance_entry", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(FinanceEntry).where(
                    FinanceEntry.id == target_id,
                    *owned(FinanceEntry, scope),
                )
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Finance entry not found"}
        if op == "delete":
            reason = str(data.get("reason") or data.get("voidReason") or "").strip()
            if not reason:
                return {"ok": False, "error": "Void requires a reason"}
            row.voidedAt = datetime.now(UTC)
            row.voidReason = reason
            return {"entity": "finance_entry", "operation": "void", "id": target_id}
        for key in ("category", "description", "type"):
            if key in data:
                setattr(row, key, data[key])
        if any(key in data for key in ("amount", "amountRupees", "amountPaise")):
            try:
                parsed = parse_finance_amount(data, allow_missing=False)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            if parsed is None:
                return {"ok": False, "error": "Enter an amount in rupees"}
            row.amount = parsed.rupees
            row.amountPaise = parsed.paise
        return {"entity": "finance_entry", "operation": "update", "id": row.id}

    if entity == "finance_budget":
        cat = str(data.get("category") or "general").strip().lower()
        if op == "delete" and target_id:
            row = (
                await db.execute(
                    select(FinanceBudget).where(
                        FinanceBudget.id == target_id,
                        *owned(FinanceBudget, scope),
                    )
                )
            ).scalar_one_or_none()
            if row:
                await db.delete(row)
            return {"entity": "finance_budget", "operation": "delete", "id": target_id}
        try:
            parsed = parse_finance_amount(data, allow_missing=False)
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        if parsed is None:
            return {"ok": False, "error": "Enter an amount in rupees"}
        paise = parsed.paise
        existing = None
        if target_id:
            existing = (
                await db.execute(
                    select(FinanceBudget).where(
                        FinanceBudget.id == target_id,
                        *owned(FinanceBudget, scope),
                    )
                )
            ).scalar_one_or_none()
        if existing is None:
            existing = (
                await db.execute(
                    select(FinanceBudget).where(
                        FinanceBudget.category == cat,
                        *owned(FinanceBudget, scope),
                    )
                )
            ).scalar_one_or_none()
        if existing:
            if op == "create":
                return {
                    "ok": False,
                    "error": "A budget already exists for this category. Review the update instead.",
                }
            existing.monthlyLimitPaise = paise
            if "isActive" in data and data["isActive"] is not None:
                existing.isActive = bool(data["isActive"])
            return {"entity": "finance_budget", "operation": "update", "id": existing.id}
        row = FinanceBudget(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            category=cat,
            monthlyLimitPaise=paise,
            isActive=bool(data.get("isActive", True)),
        )
        db.add(row)
        await db.flush()
        return {"entity": "finance_budget", "operation": "create", "id": row.id}

    if entity == "recurring_commitment":
        if op == "create":
            try:
                parsed = parse_finance_amount(data, allow_missing=False)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            if parsed is None:
                return {"ok": False, "error": "Enter an amount in rupees"}
            paise = parsed.paise
            row = stamp_scope(
                RecurringCommitment(
                    title=str(data.get("title") or proposal.summary),
                    category=str(data.get("category") or "bills"),
                    amountPaise=paise,
                    dayOfMonth=int(data.get("dayOfMonth") or 1),
                    note=data.get("note"),
                ),
                scope,
            )
            db.add(row)
            await db.flush()
            return {"entity": "recurring_commitment", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(RecurringCommitment).where(
                    RecurringCommitment.id == target_id,
                    *owned(RecurringCommitment, scope),
                )
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Commitment not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "recurring_commitment", "operation": "delete", "id": target_id}
        for key in ("title", "category", "note", "isActive"):
            if key in data:
                setattr(row, key, data[key])
        if any(key in data for key in ("amount", "amountRupees", "amountPaise")):
            try:
                parsed = parse_finance_amount(data, allow_missing=False)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            if parsed is not None:
                row.amountPaise = parsed.paise
        if data.get("dayOfMonth") is not None:
            row.dayOfMonth = int(data["dayOfMonth"])
        return {"entity": "recurring_commitment", "operation": "update", "id": row.id}

    if entity == "reminder":
        if op == "create":
            due = _parse_dt(data.get("dueAt"), tz_name=tz_name) or (
                datetime.now(UTC) + timedelta(hours=2)
            )
            row = stamp_scope(
                Reminder(
                    title=str(data.get("title") or proposal.summary)[:160],
                    message=data.get("message"),
                    dueAt=due,
                    recurrence=str(data.get("recurrence") or "once"),
                    source="ai",
                    category=str(data.get("category") or "personal"),
                    relatedTaskId=data.get("relatedTaskId"),
                    relatedHabitName=data.get("relatedHabitName"),
                ),
                scope,
            )
            db.add(row)
            await db.flush()
            return {"entity": "reminder", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(Reminder).where(Reminder.id == target_id, *owned(Reminder, scope))
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Reminder not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "reminder", "operation": "delete", "id": target_id}
        for key in (
            "title",
            "message",
            "isCompleted",
            "isPaused",
            "recurrence",
            "category",
            "relatedTaskId",
            "relatedHabitName",
        ):
            if key in data:
                setattr(row, key, data[key])
        if "dueAt" in data:
            parsed_due = _parse_dt(data.get("dueAt"), tz_name=tz_name)
            if parsed_due is not None:
                row.dueAt = parsed_due
        return {"entity": "reminder", "operation": "update", "id": row.id}

    if entity == "schedule":
        if op == "create":
            row = stamp_scope(
                ScheduleWindow(
                    name=str(data.get("name") or proposal.summary)[:120],
                    kind=str(data.get("kind") or "focus"),
                    weekdays=list(data.get("weekdays") or ["mon", "tue", "wed", "thu", "fri"]),
                    startTime=str(data.get("startTime") or "09:00"),
                    endTime=data.get("endTime"),
                    isActive=True,
                    voiceBriefing=bool(data.get("voiceBriefing", False)),
                    rationale=data.get("rationale"),
                    skillSlug=data.get("skillSlug"),
                    skillEffort=data.get("skillEffort"),
                    isPaused=bool(data.get("isPaused", False)),
                ),
                scope,
            )
            db.add(row)
            await db.flush()
            return {"entity": "schedule", "operation": "create", "id": row.id}
        row = (
            await db.execute(
                select(ScheduleWindow).where(
                    ScheduleWindow.id == target_id,
                    *owned(ScheduleWindow, scope),
                )
            )
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Schedule not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "schedule", "operation": "delete", "id": target_id}
        for key in (
            "name",
            "kind",
            "startTime",
            "endTime",
            "isActive",
            "isPaused",
            "skillSlug",
            "skillEffort",
            "voiceBriefing",
            "rationale",
        ):
            if key in data:
                setattr(row, key, data[key])
        if isinstance(data.get("weekdays"), list):
            row.weekdays = [str(w) for w in data["weekdays"]]
        return {"entity": "schedule", "operation": "update", "id": row.id}

    return {"ok": False, "error": f"Unsupported entity '{entity}'"}
