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
import hashlib
import json
from datetime import UTC, datetime, timedelta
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
from app.services.datetime_parser import (
    DEFAULT_TIMEZONE,
    format_local_datetime,
    local_day_bounds_utc,
    parse_natural_datetime,
    resolve_settings_timezone,
    resolve_timezone,
)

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


async def _find_target_before(
    db: AsyncSession, entity: str, target_id: str | None, match_title: str | None
) -> tuple[Any | None, dict[str, Any] | None]:
    row = None
    if entity == "project":
        if target_id:
            row = (
                await db.execute(select(WorkspaceProject).where(WorkspaceProject.id == target_id))
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(WorkspaceProject).where(WorkspaceProject.title.ilike(f"%{match_title}%"))
                )
            ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "title": row.title,
                "status": row.status,
                "priority": row.priority,
            }
    elif entity == "task":
        if target_id:
            row = (
                await db.execute(
                    select(JarvisTask).where(*owned(JarvisTask), JarvisTask.id == target_id)
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(JarvisTask).where(
                        *owned(JarvisTask), JarvisTask.title.ilike(f"%{match_title}%")
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "title": row.title,
                "status": row.status,
                "priority": row.priority,
            }
    elif entity == "habit":
        if target_id:
            row = (
                await db.execute(select(HabitDefinition).where(HabitDefinition.id == target_id))
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(HabitDefinition).where(HabitDefinition.name.ilike(f"%{match_title}%"))
                )
            ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "name": row.name,
                "cadence": row.cadence,
                "isActive": row.isActive,
            }
    elif entity == "goal":
        if target_id:
            row = (
                await db.execute(select(LifeGoal).where(LifeGoal.id == target_id))
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(select(LifeGoal).where(LifeGoal.title.ilike(f"%{match_title}%")))
            ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "title": row.title,
                "current": row.current,
                "target": row.target,
                "status": row.status,
            }
    elif entity == "finance_entry" and target_id:
        row = (
            await db.execute(select(FinanceEntry).where(FinanceEntry.id == target_id))
        ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "description": row.description,
                "amountRupees": row.amountPaise / 100.0,
                "category": row.category,
                "type": row.type,
            }
    elif entity == "finance_budget":
        if target_id:
            row = (
                await db.execute(select(FinanceBudget).where(FinanceBudget.id == target_id))
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(FinanceBudget).where(FinanceBudget.category.ilike(match_title))
                )
            ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "category": row.category,
                "monthlyLimitRupees": row.monthlyLimitPaise / 100.0,
            }
    elif entity == "recurring_commitment":
        if target_id:
            row = (
                await db.execute(
                    select(RecurringCommitment).where(RecurringCommitment.id == target_id)
                )
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(RecurringCommitment).where(
                        RecurringCommitment.title.ilike(f"%{match_title}%")
                    )
                )
            ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "title": row.title,
                "amountRupees": row.amountPaise / 100.0,
                "dayOfMonth": row.dayOfMonth,
            }
    elif entity == "reminder":
        if target_id:
            row = (
                await db.execute(select(Reminder).where(Reminder.id == target_id))
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(select(Reminder).where(Reminder.title.ilike(f"%{match_title}%")))
            ).scalar_one_or_none()
        if row:
            return row, {"id": row.id, "title": row.title, "isCompleted": row.isCompleted}
    elif entity == "schedule":
        if target_id:
            row = (
                await db.execute(select(ScheduleWindow).where(ScheduleWindow.id == target_id))
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(ScheduleWindow).where(ScheduleWindow.name.ilike(f"%{match_title}%"))
                )
            ).scalar_one_or_none()
        if row:
            return row, {
                "id": row.id,
                "name": row.name,
                "startTime": row.startTime,
                "isActive": row.isActive,
            }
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
) -> dict[str, Any]:
    """Create a pending `JarvisProposal` for ANY Life OS or Finance CRUD mutation (never auto-approved)."""
    norm_entity = entity.strip().lower()
    norm_op = operation.strip().lower()
    if norm_entity not in LIFE_OS_CRUD_ENTITIES:
        return {"ok": False, "error": f"Unsupported entity '{norm_entity}'"}
    if norm_op not in LIFE_OS_CRUD_OPS:
        return {"ok": False, "error": f"Unsupported operation '{norm_op}'"}
    row, before = await _find_target_before(db, norm_entity, target_id, match_title)
    resolved_target_id = row.id if row is not None else target_id

    if not summary:
        title_hint = (
            data.get("title")
            or data.get("name")
            or data.get("description")
            or data.get("category")
            or data.get("habitName")
            or match_title
            or resolved_target_id
            or norm_entity
        )
        summary = f"{norm_op.upper()} {norm_entity}: {title_hint}"

    payload_data: dict[str, Any] = {
        "entity": norm_entity,
        "operation": norm_op,
        "targetId": resolved_target_id,
        "before": before,
        "after": data,
        "batchGroupId": batch_group_id or uuid4().hex[:12],
    }
    payload_hash = hashlib.sha256(
        json.dumps(payload_data, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()[:24]

    kind = (
        "finance_crud"
        if norm_entity.startswith("finance_") or norm_entity == "recurring_commitment"
        else "life_os_crud"
    )
    scope = resolve_account_scope()
    prop = JarvisProposal(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        source=source,
        kind=kind,
        summary=summary[:240],
        payload=payload_data,
        payloadHash=payload_hash,
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=24),
    )
    from app.services.action_ledger import stamp_proposal_operation_key

    stamp_proposal_operation_key(prop)
    db.add(prop)
    await db.commit()
    await db.refresh(prop)
    return {
        "proposalId": prop.id,
        "kind": prop.kind,
        "summary": prop.summary,
        "entity": norm_entity,
        "operation": norm_op,
        "before": before,
        "after": data,
        "batchGroupId": payload_data["batchGroupId"],
        "status": "pending",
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
        settings_row = (
            await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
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
            if key in data and data[key] is not None:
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
        ):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        if data.get("estimatedMinutes") is not None:
            row.estimatedMinutes = int(data["estimatedMinutes"])
        if "dueDate" in data:
            row.dueDate = _parse_dt(data.get("dueDate"), tz_name=tz_name)
        return {"entity": "task", "operation": "update", "id": row.id}

    if entity == "subtask":
        if op == "create" and data.get("taskId"):
            sub = TaskSubtask(
                taskId=str(data["taskId"]),
                title=str(data.get("title") or "Subtask")[:200],
                isCompleted=bool(data.get("isCompleted", False)),
            )
            db.add(sub)
            await db.flush()
            return {"entity": "subtask", "operation": "create", "id": sub.id}
        sub = (
            await db.execute(select(TaskSubtask).where(TaskSubtask.id == target_id))
        ).scalar_one_or_none()
        if sub is None:
            return {"ok": False, "error": "Subtask not found"}
        if op == "delete":
            await db.delete(sub)
            return {"entity": "subtask", "operation": "delete", "id": target_id}
        if "title" in data:
            sub.title = str(data["title"])
        if "isCompleted" in data:
            sub.isCompleted = bool(data["isCompleted"])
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
                targetPerWeek=int(data.get("targetPerWeek") or 7),
                isActive=bool(data.get("isActive", True)),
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
        for key in ("name", "description", "cadence", "isActive", "areaId", "goalId"):
            if key in data and data[key] is not None:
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
        today_date = datetime.now(UTC).astimezone(resolve_timezone(tz_name)).date()
        existing = (
            await db.execute(
                select(HabitLog).where(
                    HabitLog.habitName == habit_name,
                    HabitLog.logDate == today_date,
                    *owned(HabitLog, scope),
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            hdef = (
                await db.execute(
                    select(HabitDefinition).where(
                        HabitDefinition.name == habit_name,
                        *owned(HabitDefinition, scope),
                    )
                )
            ).scalar_one_or_none()
            if hdef is None:
                db.add(
                    stamp_scope(
                        HabitDefinition(name=habit_name),
                        scope,
                    )
                )
            db.add(
                stamp_scope(
                    HabitLog(
                        habitName=habit_name,
                        logDate=today_date,
                        completed=bool(data.get("completed", True)),
                        notes=data.get("notes"),
                    ),
                    scope,
                )
            )
        else:
            existing.completed = bool(data.get("completed", True))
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
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        if data.get("target") is not None:
            row.target = float(data["target"])
        if data.get("current") is not None:
            row.current = float(data["current"])
        if "targetDate" in data:
            row.targetDate = _parse_dt(data.get("targetDate"), tz_name=tz_name)
        return {"entity": "goal", "operation": "update", "id": row.id}

    if entity == "area":
        if op == "create":
            title = str(data.get("name") or proposal.summary)[:100]
            slug = str(data.get("slug") or title.lower().replace(" ", "-"))[:80]
            row = stamp_scope(
                LifeArea(slug=slug, name=title, description=data.get("description")),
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
        for key in ("name", "description", "isArchived"):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        return {"entity": "area", "operation": "update", "id": row.id}

    if entity == "finance_entry":
        if op == "create":
            rupees = float(data.get("amount") or data.get("amountRupees") or 0.0)
            paise = int(data.get("amountPaise") or max(1, round(rupees * 100)))
            row = stamp_scope(
                FinanceEntry(
                    amount=rupees or (paise / 100.0),
                    amountPaise=paise,
                    type=str(data.get("type") or "expense"),
                    category=str(data.get("category") or "general"),
                    description=str(data.get("description") or proposal.summary),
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
            row.voidedAt = datetime.now(UTC)
            row.voidReason = str(data.get("reason") or "Voided via AI approval")
            return {"entity": "finance_entry", "operation": "void", "id": target_id}
        for key in ("category", "description", "type"):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        if data.get("amount") is not None or data.get("amountRupees") is not None:
            rupees = float(data.get("amount") or data.get("amountRupees") or 0.0)
            row.amount = rupees
            row.amountPaise = round(rupees * 100)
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
        rupees = float(data.get("monthlyLimitRupees") or data.get("amount") or 0.0)
        paise = int(data.get("monthlyLimitPaise") or max(1, round(rupees * 100)))
        existing = (
            await db.execute(
                select(FinanceBudget).where(
                    FinanceBudget.category == cat,
                    *owned(FinanceBudget, scope),
                )
            )
        ).scalar_one_or_none()
        if existing:
            existing.monthlyLimitPaise = paise
            existing.isActive = True
            return {"entity": "finance_budget", "operation": "update", "id": existing.id}
        row = FinanceBudget(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            category=cat,
            monthlyLimitPaise=paise,
            isActive=True,
        )
        db.add(row)
        await db.flush()
        return {"entity": "finance_budget", "operation": "create", "id": row.id}

    if entity == "recurring_commitment":
        if op == "create":
            rupees = float(data.get("amountRupees") or data.get("amount") or 0.0)
            paise = int(data.get("amountPaise") or max(1, round(rupees * 100)))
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
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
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
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        if data.get("dueAt") is not None:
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
            "voiceBriefing",
            "rationale",
        ):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        if isinstance(data.get("weekdays"), list):
            row.weekdays = [str(w) for w in data["weekdays"]]
        return {"entity": "schedule", "operation": "update", "id": row.id}

    return {"ok": False, "error": f"Unsupported entity '{entity}'"}
