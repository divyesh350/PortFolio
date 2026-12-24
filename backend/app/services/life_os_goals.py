"""
File: life_os_goals.py
Description: Hydrated Life OS Goals Tree service matching the frontend Goals Command UI.

Responsibilities:
    - Fetch LifeGoals, active LifeAreas, WorkspaceProjects, JarvisTasks (+ subtasks),
      HabitDefinitions (+ 30d HabitLogs), and FinanceEntries (loan_payment).
    - Compute nested `HydratedGoalNode` rollups (`progressPct`, `driftDays`, `projects`,
      `directTasks`, `habits`, `childGoals`) matching `life-os-service.ts`.
    - Return `{ goals, flatGoals, areas }` with `horizon` and `areaId` filtering.

Dependencies:
    - sqlalchemy.ext.asyncio
    - app.db.models.life_os

Used by:
    - app.api.life_os

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.utils import owned
from app.db.models.life_os import (
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    LifeArea,
    LifeGoal,
    TaskSubtask,
    WorkspaceProject,
)


def compute_derived_goal_progress(
    *,
    kind: str | None,
    target: float | None,
    current: float | None,
    loan_total_paid_rupees: float | None = None,
    monthly_income_rupees: float | None = None,
) -> dict[str, Any]:
    """Compute canonical numeric goal progress percentage."""
    norm_kind = (kind or "").lower()
    is_debt = "loan" in norm_kind or "debt" in norm_kind
    effective_current = current
    if is_debt and loan_total_paid_rupees is not None:
        effective_current = loan_total_paid_rupees
    elif "income" in norm_kind and monthly_income_rupees is not None and effective_current is None:
        effective_current = monthly_income_rupees

    pct = 0
    if target and target > 0 and effective_current is not None:
        pct = min(100, max(0, round((effective_current / target) * 100)))
    return {
        "effectiveCurrent": effective_current,
        "target": target,
        "progressPct": pct,
        "isDebtGoal": is_debt,
    }


def _norm_task_status(status_val: str | None) -> str:
    if status_val == "pending" or not status_val:
        return "todo"
    return status_val


def _task_completion_pct(task: JarvisTask, subtasks: list[TaskSubtask]) -> float:
    if _norm_task_status(task.status) == "completed":
        return 100.0
    if subtasks:
        done = sum(1 for s in subtasks if s.isCompleted)
        return (done / len(subtasks)) * 100.0
    return 0.0


def _compute_project_progress_pct(
    tasks_with_subs: list[tuple[JarvisTask, list[TaskSubtask]]],
) -> int:
    if not tasks_with_subs:
        return 0
    total = sum(_task_completion_pct(t, subs) for t, subs in tasks_with_subs)
    return min(100, max(0, round(total / len(tasks_with_subs))))


def _to_area_summary(area: LifeArea | None) -> dict[str, Any] | None:
    if area is None:
        return None
    return {
        "id": area.id,
        "slug": area.slug,
        "name": area.name,
        "icon": area.icon,
        "colorToken": area.colorToken,
    }


def _to_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _days_since_last_activity(timestamps: list[datetime], now: datetime) -> int | None:
    if not timestamps:
        return None
    latest = max(_to_utc(ts) for ts in timestamps)
    delta = _to_utc(now) - latest
    return max(0, delta.days)


async def list_goals_tree(
    db: AsyncSession,
    *,
    horizon: str | None = None,
    area_id: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Return nested `goals`, `flatGoals`, and `areas` matching `listGoalsTree` in TS."""
    ref_now = _to_utc(now or datetime.now(UTC))
    thirty_days_ago = (ref_now - timedelta(days=30)).date()

    raw_goals = (
        (
            await db.execute(
                select(LifeGoal).where(*owned(LifeGoal)).order_by(LifeGoal.createdAt.asc())
            )
        )
        .scalars()
        .all()
    )
    areas = (
        (
            await db.execute(
                select(LifeArea)
                .where(LifeArea.isArchived.is_(False), *owned(LifeArea))
                .order_by(LifeArea.sortOrder.asc(), LifeArea.name.asc())
            )
        )
        .scalars()
        .all()
    )
    projects = (
        (
            await db.execute(
                select(WorkspaceProject)
                .where(*owned(WorkspaceProject))
                .order_by(WorkspaceProject.createdAt.desc())
            )
        )
        .scalars()
        .all()
    )
    tasks = (
        (
            await db.execute(
                select(JarvisTask)
                .where(*owned(JarvisTask))
                .options(selectinload(JarvisTask.subtasks))
                .order_by(JarvisTask.createdAt.desc())
            )
        )
        .scalars()
        .all()
    )
    habits = (
        (
            await db.execute(
                select(HabitDefinition).where(
                    HabitDefinition.isActive.is_(True),
                    *owned(HabitDefinition),
                )
            )
        )
        .scalars()
        .all()
    )
    recent_habit_logs = (
        (
            await db.execute(
                select(HabitLog).where(
                    HabitLog.completed.is_(True),
                    HabitLog.logDate >= thirty_days_ago,
                    *owned(HabitLog),
                )
            )
        )
        .scalars()
        .all()
    )
    loan_entries = (
        (
            await db.execute(
                select(FinanceEntry).where(
                    FinanceEntry.type == "loan_payment",
                    FinanceEntry.voidedAt.is_(None),
                    *owned(FinanceEntry),
                )
            )
        )
        .scalars()
        .all()
    )

    area_by_id = {a.id: a for a in areas}
    goal_by_id = {g.id: g for g in raw_goals}
    project_by_id = {p.id: p for p in projects}

    tasks_by_project_id: dict[str, list[JarvisTask]] = {}
    for t in tasks:
        if t.workspaceProjectId:
            tasks_by_project_id.setdefault(t.workspaceProjectId, []).append(t)

    projects_by_goal_id: dict[str, list[WorkspaceProject]] = {}
    for p in projects:
        if p.goalId:
            projects_by_goal_id.setdefault(p.goalId, []).append(p)

    project_progress_by_id: dict[str, dict[str, Any]] = {}
    for p in projects:
        proj_tasks = tasks_by_project_id.get(p.id, [])
        tasks_with_subs = [
            (t, sorted(t.subtasks or [], key=lambda s: (s.sortOrder, s.createdAt)))
            for t in proj_tasks
        ]
        completed_count = sum(1 for t in proj_tasks if _norm_task_status(t.status) == "completed")
        project_progress_by_id[p.id] = {
            "id": p.id,
            "title": p.title,
            "status": p.status,
            "priority": p.priority,
            "targetDate": p.targetDate.isoformat() if p.targetDate else None,
            "areaId": p.areaId,
            "progressPct": _compute_project_progress_pct(tasks_with_subs),
            "taskCount": len(proj_tasks),
            "completedTaskCount": completed_count,
        }

    direct_tasks_by_goal_id: dict[str, list[JarvisTask]] = {}
    for t in tasks:
        if not t.goalId:
            continue
        linked_proj = project_by_id.get(t.workspaceProjectId) if t.workspaceProjectId else None
        if linked_proj is not None and linked_proj.goalId == t.goalId:
            continue
        direct_tasks_by_goal_id.setdefault(t.goalId, []).append(t)

    habits_by_goal_id: dict[str, list[HabitDefinition]] = {}
    for h in habits:
        if h.isActive and h.goalId:
            habits_by_goal_id.setdefault(h.goalId, []).append(h)

    habit_log_timestamps_by_name: dict[str, list[datetime]] = {}
    habit_logs_30d_count_by_name: dict[str, int] = {}
    for log in recent_habit_logs:
        if not log.completed:
            continue
        habit_logs_30d_count_by_name[log.habitName] = (
            habit_logs_30d_count_by_name.get(log.habitName, 0) + 1
        )
        ts = log.date or datetime.combine(log.logDate, datetime.min.time(), tzinfo=UTC)
        habit_log_timestamps_by_name.setdefault(log.habitName, []).append(ts)

    loan_paid_rupees = sum((e.amountPaise or round(e.amount * 100)) for e in loan_entries) / 100.0
    loan_dates = [e.date for e in loan_entries if e.date is not None]

    children_by_parent_id: dict[str | None, list[LifeGoal]] = {}
    for g in raw_goals:
        parent_key = g.parentGoalId if g.parentGoalId and g.parentGoalId in goal_by_id else None
        children_by_parent_id.setdefault(parent_key, []).append(g)

    def _compute_progress(goal: LifeGoal, visited: set[str]) -> tuple[int, float | None]:
        next_visited = {*visited, goal.id}
        linked_projects = projects_by_goal_id.get(goal.id, [])
        direct_tasks = direct_tasks_by_goal_id.get(goal.id, [])
        linked_habits = habits_by_goal_id.get(goal.id, [])
        children = [c for c in children_by_parent_id.get(goal.id, []) if c.id not in next_visited]

        is_canonical_loan = goal.kind == "loan_principal"
        derived = compute_derived_goal_progress(
            kind=goal.kind,
            target=goal.target,
            current=goal.current,
            loan_total_paid_rupees=loan_paid_rupees if is_canonical_loan else None,
        )
        effective_current = derived["effectiveCurrent"] if is_canonical_loan else goal.current

        if goal.goalType in ("numeric", "financial") or is_canonical_loan:
            return int(derived["progressPct"]), effective_current

        if children:
            child_pcts = [_compute_progress(c, next_visited)[0] for c in children]
            return min(100, max(0, round(sum(child_pcts) / len(child_pcts)))), effective_current

        if linked_projects or direct_tasks:
            parts: list[float] = [
                float(project_progress_by_id[p.id]["progressPct"]) for p in linked_projects
            ]
            for t in direct_tasks:
                subs = list(t.subtasks or [])
                parts.append(_task_completion_pct(t, subs))
            return (
                min(100, max(0, round(sum(parts) / len(parts)))) if parts else 0,
                effective_current,
            )

        if linked_habits:
            rates: list[float] = []
            for h in linked_habits:
                weekly_target = max(1, h.targetPerWeek or h.targetDays or 7)
                expected_30d = max(1.0, (weekly_target / 7.0) * 30.0)
                completed_30d = habit_logs_30d_count_by_name.get(h.name, 0)
                rates.append(min(100.0, (completed_30d / expected_30d) * 100.0))
            return min(100, max(0, round(sum(rates) / len(rates)))), effective_current

        return 0, effective_current

    def _collect_activity_timestamps(goal: LifeGoal, visited: set[str]) -> list[datetime]:
        next_visited = {*visited, goal.id}
        timestamps: list[datetime] = []
        for t in direct_tasks_by_goal_id.get(goal.id, []):
            if _norm_task_status(t.status) == "completed":
                timestamps.append(t.updatedAt)
        for p in projects_by_goal_id.get(goal.id, []):
            for t in tasks_by_project_id.get(p.id, []):
                if _norm_task_status(t.status) == "completed":
                    timestamps.append(t.updatedAt)
        for h in habits_by_goal_id.get(goal.id, []):
            timestamps.extend(habit_log_timestamps_by_name.get(h.name, []))
        if goal.kind in ("loan_principal", "monthly_loan_target"):
            timestamps.extend(loan_dates)
        for c in children_by_parent_id.get(goal.id, []):
            if c.id not in next_visited:
                timestamps.extend(_collect_activity_timestamps(c, next_visited))
        return timestamps

    def _build_node(goal: LifeGoal, visited: set[str]) -> dict[str, Any]:
        next_visited = {*visited, goal.id}
        progress_pct, effective_current = _compute_progress(goal, set())
        drift_days = _days_since_last_activity(_collect_activity_timestamps(goal, set()), ref_now)
        parent_row = goal_by_id.get(goal.parentGoalId) if goal.parentGoalId else None

        linked_projects = [
            project_progress_by_id[p.id] for p in projects_by_goal_id.get(goal.id, [])
        ]
        direct_tasks = []
        for t in direct_tasks_by_goal_id.get(goal.id, []):
            subs = list(t.subtasks or [])
            direct_tasks.append(
                {
                    "id": t.id,
                    "title": t.title,
                    "status": _norm_task_status(t.status),
                    "priority": t.priority,
                    "dueDate": t.dueDate.isoformat() if t.dueDate else None,
                    "estimatedMinutes": t.estimatedMinutes,
                    "subtaskCount": len(subs),
                    "completedSubtaskCount": sum(1 for s in subs if s.isCompleted),
                }
            )
        linked_habits = [
            {
                "id": h.id,
                "name": h.name,
                "cadence": h.cadence,
                "targetPerWeek": h.targetPerWeek or h.targetDays,
            }
            for h in habits_by_goal_id.get(goal.id, [])
        ]
        child_nodes = [
            _build_node(c, next_visited)
            for c in children_by_parent_id.get(goal.id, [])
            if c.id not in next_visited
        ]

        return {
            "id": goal.id,
            "title": goal.title,
            "kind": goal.kind,
            "horizon": goal.horizon,
            "goalType": goal.goalType,
            "status": goal.status,
            "target": goal.target,
            "current": effective_current,
            "unit": goal.unit,
            "note": goal.note,
            "targetDate": goal.targetDate.isoformat() if goal.targetDate else None,
            "areaId": goal.areaId,
            "area": _to_area_summary(area_by_id.get(goal.areaId)) if goal.areaId else None,
            "parentGoalId": goal.parentGoalId,
            "parentGoalTitle": parent_row.title if parent_row else None,
            "progressPct": progress_pct,
            "driftDays": drift_days,
            "projects": linked_projects,
            "directTasks": direct_tasks,
            "habits": linked_habits,
            "childGoals": child_nodes,
            "createdAt": goal.createdAt.isoformat(),
            "updatedAt": goal.updatedAt.isoformat(),
        }

    node_by_id = {g.id: _build_node(g, set()) for g in raw_goals}

    flat_goals = [
        {
            "id": node["id"],
            "title": node["title"],
            "kind": node["kind"],
            "horizon": node["horizon"],
            "goalType": node["goalType"],
            "status": node["status"],
            "target": node["target"],
            "current": node["current"],
            "unit": node["unit"],
            "targetDate": node["targetDate"],
            "areaId": node["areaId"],
            "area": node["area"],
            "parentGoalId": node["parentGoalId"],
            "parentGoalTitle": node["parentGoalTitle"],
            "progressPct": node["progressPct"],
            "driftDays": node["driftDays"],
        }
        for g in raw_goals
        for node in [node_by_id[g.id]]
    ]

    clean_horizon = (horizon or "").strip().lower() or "all"
    clean_area_id = (area_id or "").strip() or None

    def _matches_filter(node: dict[str, Any]) -> bool:
        if clean_area_id and node["areaId"] != clean_area_id:
            return False
        return not (clean_horizon != "all" and node["horizon"] != clean_horizon)

    goals_out: list[dict[str, Any]]
    if clean_horizon == "all" and not clean_area_id:
        goals_out = [node_by_id[root.id] for root in children_by_parent_id.get(None, [])]
    elif clean_horizon == "long" and not clean_area_id:
        goals_out = [node_by_id[g.id] for g in raw_goals if g.horizon == "long"]
    else:
        matching_rows = [g for g in raw_goals if _matches_filter(node_by_id[g.id])]
        matching_ids = {g.id for g in matching_rows}

        def _filter_subtree(node: dict[str, Any]) -> dict[str, Any]:
            if clean_horizon == "long":
                filtered_children = [
                    c
                    for c in node["childGoals"]
                    if not clean_area_id or c["areaId"] == clean_area_id
                ]
            else:
                filtered_children = [
                    _filter_subtree(c) for c in node["childGoals"] if c["id"] in matching_ids
                ]
            return {**node, "childGoals": filtered_children}

        goals_out = [
            _filter_subtree(node_by_id[g.id])
            for g in matching_rows
            if not g.parentGoalId or g.parentGoalId not in matching_ids
        ]

    areas_out = [
        {
            "id": a.id,
            "slug": a.slug,
            "name": a.name,
            "icon": a.icon,
            "colorToken": a.colorToken,
            "description": a.description,
            "sortOrder": a.sortOrder,
            "isArchived": a.isArchived,
            "createdAt": a.createdAt.isoformat(),
            "updatedAt": a.updatedAt.isoformat(),
        }
        for a in areas
    ]

    return {
        "goals": goals_out,
        "flatGoals": flat_goals,
        "areas": areas_out,
    }
