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
from zoneinfo import ZoneInfo

from redis.asyncio import Redis
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import redis_delete, redis_get_str, redis_set_str, tenant_redis_key
from app.db.models.jarvis import JarvisProposal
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

LIFE_OS_SNAPSHOT_CACHE_KEY = "jarvis:cache:life_os:snapshot"
LIFE_OS_SNAPSHOT_TTL_SEC = 60


def _life_os_cache_key() -> str:
    return tenant_redis_key(None, LIFE_OS_SNAPSHOT_CACHE_KEY)


async def invalidate_life_os_snapshot_cache(redis_client: Redis | None) -> None:
    """Invalidate the cached Life OS snapshot after a proposal decision or CRUD mutation."""
    await redis_delete(redis_client, _life_os_cache_key())


def _parse_dt(raw: Any) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    with contextlib.suppress(ValueError):
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    return None


async def read_life_os_snapshot(
    db: AsyncSession,
    redis_client: Redis | None = None,
) -> dict[str, Any]:
    """Return compact structured state across Projects, Tasks, Habits, Goals, Finance & Reminders."""
    cache_key = _life_os_cache_key()
    if redis_client is not None:
        cached = await redis_get_str(redis_client, cache_key)
        if cached:
            with contextlib.suppress(json.JSONDecodeError, TypeError):
                parsed = json.loads(cached)
                if isinstance(parsed, dict):
                    return parsed

    projects = (
        (
            await db.execute(
                select(WorkspaceProject).order_by(desc(WorkspaceProject.updatedAt)).limit(20)
            )
        )
        .scalars()
        .all()
    )
    tasks = (
        (await db.execute(select(JarvisTask).order_by(desc(JarvisTask.createdAt)).limit(30)))
        .scalars()
        .all()
    )
    habits = (
        (
            await db.execute(
                select(HabitDefinition).order_by(HabitDefinition.sortOrder.asc()).limit(20)
            )
        )
        .scalars()
        .all()
    )
    goals = (
        (await db.execute(select(LifeGoal).order_by(desc(LifeGoal.updatedAt)).limit(20)))
        .scalars()
        .all()
    )
    budgets = (await db.execute(select(FinanceBudget).limit(20))).scalars().all()
    entries = (
        (
            await db.execute(
                select(FinanceEntry)
                .where(FinanceEntry.voidedAt.is_(None))
                .order_by(desc(FinanceEntry.date))
                .limit(15)
            )
        )
        .scalars()
        .all()
    )
    commitments = (await db.execute(select(RecurringCommitment).limit(20))).scalars().all()
    reminders = (
        (
            await db.execute(
                select(Reminder)
                .where(Reminder.isCompleted.is_(False))
                .order_by(Reminder.dueAt.asc())
                .limit(15)
            )
        )
        .scalars()
        .all()
    )
    areas = (await db.execute(select(LifeArea).limit(15))).scalars().all()

    snap = {
        "areas": [{"id": a.id, "slug": a.slug, "name": a.name} for a in areas],
        "projects": [
            {
                "id": p.id,
                "title": p.title,
                "status": p.status,
                "priority": p.priority,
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
                "description": (t.description or "")[:400],
                "dueDate": t.dueDate.astimezone(ZoneInfo("Asia/Kolkata")).strftime(
                    "%d %b %Y, %I:%M %p IST"
                )
                if t.dueDate
                else None,
            }
            for t in tasks
        ],
        "habits": [
            {"id": h.id, "name": h.name, "cadence": h.cadence, "isActive": h.isActive}
            for h in habits
        ],
        "goals": [
            {
                "id": g.id,
                "title": g.title,
                "kind": g.kind,
                "current": g.current,
                "target": g.target,
                "unit": g.unit,
                "status": g.status,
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
            {"id": r.id, "title": r.title, "dueAt": r.dueAt.isoformat(), "category": r.category}
            for r in reminders
        ],
    }
    if redis_client is not None:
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
                await db.execute(select(JarvisTask).where(JarvisTask.id == target_id))
            ).scalar_one_or_none()
        elif match_title:
            row = (
                await db.execute(
                    select(JarvisTask).where(JarvisTask.title.ilike(f"%{match_title}%"))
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
    prop = JarvisProposal(
        source=source,
        kind=kind,
        summary=summary[:240],
        payload=payload_data,
        payloadHash=payload_hash,
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=24),
    )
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
    p = proposal.payload or {}
    entity = str(p.get("entity") or "").lower()
    op = str(p.get("operation") or "create").lower()
    target_id = p.get("targetId")
    data = dict(p.get("after") or {})

    if entity == "project":
        if op == "create":
            row = WorkspaceProject(
                title=str(data.get("title") or proposal.summary)[:160],
                summary=data.get("summary"),
                status=str(data.get("status") or "active"),
                priority=str(data.get("priority") or "medium"),
                targetDate=_parse_dt(data.get("targetDate")),
                obsidianPath=data.get("obsidianPath"),
                areaId=data.get("areaId"),
                goalId=data.get("goalId"),
            )
            db.add(row)
            await db.flush()
            return {"entity": "project", "operation": "create", "id": row.id}
        row = (
            await db.execute(select(WorkspaceProject).where(WorkspaceProject.id == target_id))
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
            row.targetDate = _parse_dt(data.get("targetDate"))
        return {"entity": "project", "operation": "update", "id": row.id}

    if entity == "task":
        if op == "create":
            row = JarvisTask(
                title=str(data.get("title") or proposal.summary)[:200],
                description=data.get("description"),
                status=str(data.get("status") or "pending"),
                priority=str(data.get("priority") or "medium"),
                projectTag=str(data.get("projectTag") or "personal"),
                dueDate=_parse_dt(data.get("dueDate")),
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
            await db.execute(select(JarvisTask).where(JarvisTask.id == target_id))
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
        if "dueDate" in data:
            row.dueDate = _parse_dt(data.get("dueDate"))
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
            await db.execute(select(HabitDefinition).where(HabitDefinition.id == target_id))
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Habit not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "habit", "operation": "delete", "id": target_id}
        for key in ("name", "description", "cadence", "isActive"):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        return {"entity": "habit", "operation": "update", "id": row.id}

    if entity == "habit_log":
        habit_name = str(data.get("habitName") or data.get("name") or "").strip()
        if not habit_name:
            return {"ok": False, "error": "Missing habitName"}
        today_date = datetime.now(UTC).date()
        existing = (
            await db.execute(
                select(HabitLog).where(
                    HabitLog.habitName == habit_name,
                    HabitLog.logDate == today_date,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            hdef = (
                await db.execute(select(HabitDefinition).where(HabitDefinition.name == habit_name))
            ).scalar_one_or_none()
            if hdef is None:
                db.add(HabitDefinition(name=habit_name))
            db.add(
                HabitLog(
                    habitName=habit_name,
                    logDate=today_date,
                    completed=bool(data.get("completed", True)),
                    notes=data.get("notes"),
                )
            )
        else:
            existing.completed = bool(data.get("completed", True))
        return {"entity": "habit_log", "operation": "upsert", "habitName": habit_name}

    if entity == "goal":
        if op == "create":
            row = LifeGoal(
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
            )
            db.add(row)
            await db.flush()
            return {"entity": "goal", "operation": "create", "id": row.id}
        row = (
            await db.execute(select(LifeGoal).where(LifeGoal.id == target_id))
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Goal not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "goal", "operation": "delete", "id": target_id}
        for key in ("title", "kind", "unit", "note", "horizon", "status"):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        if data.get("target") is not None:
            row.target = float(data["target"])
        if data.get("current") is not None:
            row.current = float(data["current"])
        return {"entity": "goal", "operation": "update", "id": row.id}

    if entity == "area":
        if op == "create":
            title = str(data.get("name") or proposal.summary)[:100]
            slug = str(data.get("slug") or title.lower().replace(" ", "-"))[:80]
            row = LifeArea(slug=slug, name=title, description=data.get("description"))
            db.add(row)
            await db.flush()
            return {"entity": "area", "operation": "create", "id": row.id}
        row = (
            await db.execute(select(LifeArea).where(LifeArea.id == target_id))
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
            row = FinanceEntry(
                amount=rupees or (paise / 100.0),
                amountPaise=paise,
                type=str(data.get("type") or "expense"),
                category=str(data.get("category") or "general"),
                description=str(data.get("description") or proposal.summary),
            )
            db.add(row)
            await db.flush()
            return {"entity": "finance_entry", "operation": "create", "id": row.id}
        row = (
            await db.execute(select(FinanceEntry).where(FinanceEntry.id == target_id))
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
                await db.execute(select(FinanceBudget).where(FinanceBudget.id == target_id))
            ).scalar_one_or_none()
            if row:
                await db.delete(row)
            return {"entity": "finance_budget", "operation": "delete", "id": target_id}
        rupees = float(data.get("monthlyLimitRupees") or data.get("amount") or 0.0)
        paise = int(data.get("monthlyLimitPaise") or max(1, round(rupees * 100)))
        existing = (
            await db.execute(select(FinanceBudget).where(FinanceBudget.category == cat))
        ).scalar_one_or_none()
        if existing:
            existing.monthlyLimitPaise = paise
            existing.isActive = True
            return {"entity": "finance_budget", "operation": "update", "id": existing.id}
        row = FinanceBudget(category=cat, monthlyLimitPaise=paise, isActive=True)
        db.add(row)
        await db.flush()
        return {"entity": "finance_budget", "operation": "create", "id": row.id}

    if entity == "recurring_commitment":
        if op == "create":
            rupees = float(data.get("amountRupees") or data.get("amount") or 0.0)
            paise = int(data.get("amountPaise") or max(1, round(rupees * 100)))
            row = RecurringCommitment(
                title=str(data.get("title") or proposal.summary),
                category=str(data.get("category") or "bills"),
                amountPaise=paise,
                dayOfMonth=int(data.get("dayOfMonth") or 1),
                note=data.get("note"),
            )
            db.add(row)
            await db.flush()
            return {"entity": "recurring_commitment", "operation": "create", "id": row.id}
        row = (
            await db.execute(select(RecurringCommitment).where(RecurringCommitment.id == target_id))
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
            due = _parse_dt(data.get("dueAt")) or (datetime.now(UTC) + timedelta(hours=2))
            row = Reminder(
                title=str(data.get("title") or proposal.summary)[:160],
                message=data.get("message"),
                dueAt=due,
                recurrence=str(data.get("recurrence") or "once"),
                source="ai",
                category=str(data.get("category") or "personal"),
            )
            db.add(row)
            await db.flush()
            return {"entity": "reminder", "operation": "create", "id": row.id}
        row = (
            await db.execute(select(Reminder).where(Reminder.id == target_id))
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Reminder not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "reminder", "operation": "delete", "id": target_id}
        for key in ("title", "message", "isCompleted", "isPaused", "recurrence"):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        return {"entity": "reminder", "operation": "update", "id": row.id}

    if entity == "schedule":
        if op == "create":
            row = ScheduleWindow(
                name=str(data.get("name") or proposal.summary)[:120],
                kind=str(data.get("kind") or "focus"),
                weekdays=list(data.get("weekdays") or ["mon", "tue", "wed", "thu", "fri"]),
                startTime=str(data.get("startTime") or "09:00"),
                endTime=data.get("endTime"),
                isActive=True,
                skillSlug=data.get("skillSlug"),
            )
            db.add(row)
            await db.flush()
            return {"entity": "schedule", "operation": "create", "id": row.id}
        row = (
            await db.execute(select(ScheduleWindow).where(ScheduleWindow.id == target_id))
        ).scalar_one_or_none()
        if row is None:
            return {"ok": False, "error": "Schedule not found"}
        if op == "delete":
            await db.delete(row)
            return {"entity": "schedule", "operation": "delete", "id": target_id}
        for key in ("name", "kind", "startTime", "endTime", "isActive", "isPaused", "skillSlug"):
            if key in data and data[key] is not None:
                setattr(row, key, data[key])
        return {"entity": "schedule", "operation": "update", "id": row.id}

    return {"ok": False, "error": f"Unsupported entity '{entity}'"}
