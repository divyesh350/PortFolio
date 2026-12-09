"""
File: approval_engine.py
Description: Universal idempotent Approval Engine (`decide_approval`) for JARVIS v12 M2.
             Centralizes `approve`, `reject`, and `modify` decisions across Web Chat,
             Live Voice Call, Live Browser Dock, Notification Center, and Telegram.

Responsibilities:
    - Enforce a 60s Redis idempotency lock (`jarvis:approval:lock:{id}`) so double-taps
      or concurrent voice+screen approvals never execute side effects twice.
    - Clean up the Redis lock inside an exception handler if domain execution fails before
      DB commit so users can retry immediately.
    - Execute domain side effects for all `JarvisProposal` kinds cleanly.
    - Broadcast `approval_decided` events on Redis `jarvis:approvals:events` for live UI sync.

Dependencies:
    - redis.asyncio
    - sqlalchemy

Used by:
    - backend/app/api/life_os.py
    - backend/app/api/jarvis.py
    - backend/app/agents/workflow.py

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

import contextlib
import json
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.session_manager import create_browser_session, send_session_command
from app.core.utils import redis_delete
from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import (
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    LifeGoal,
    Reminder,
    ScheduleWindow,
)
from app.google_workspace.auth import GoogleAuthError
from app.google_workspace.mcp_client import call_google_mcp_tool
from app.google_workspace.tasks_sync import enqueue_google_task_push
from app.services.state_snapshot import get_ist_today_date, invalidate_state_snapshot

APPROVAL_EVENTS_CHANNEL = "jarvis:approvals:events"
APPROVAL_LOCK_TTL_SECONDS = 60
ALLOWED_DECISIONS = frozenset({"approve", "reject", "modify"})


def approval_lock_key(proposal_id: str) -> str:
    return f"jarvis:approval:lock:{proposal_id}"


def serialize_proposal(prop: JarvisProposal) -> dict[str, Any]:
    """Serialize `JarvisProposal` consistently for REST, SSE, and Voice headers."""
    return {
        "id": prop.id,
        "source": prop.source,
        "kind": prop.kind,
        "summary": prop.summary,
        "payload": prop.payload,
        "status": prop.status,
        "expiresAt": prop.expiresAt.isoformat() if prop.expiresAt else None,
        "resolvedAt": prop.resolvedAt.isoformat() if prop.resolvedAt else None,
        "createdAt": prop.createdAt.isoformat() if prop.createdAt else None,
    }


async def _acquire_idempotency_lock(redis_client: Redis | None, proposal_id: str) -> bool:
    if redis_client is None:
        return True
    try:
        acquired = await redis_client.set(
            approval_lock_key(proposal_id),
            "1",
            ex=APPROVAL_LOCK_TTL_SECONDS,
            nx=True,
        )
        return bool(acquired)
    except (RedisError, OSError):
        return True


async def _execute_proposal_side_effect(
    db: AsyncSession,
    redis_client: Redis | None,
    prop: JarvisProposal,
    payload: dict[str, Any],
    *,
    channel: str,
) -> tuple[list[str], dict[str, Any] | None]:
    kind = prop.kind
    mutated: list[str] = ["proposals"]
    execution: dict[str, Any] | None = None

    if kind in ("finance_entry", "log_expense", "log_loan_payment"):
        entry_type = str(
            payload.get("entryType")
            or ("loan_payment" if kind == "log_loan_payment" else "expense")
        )
        rupees = float(
            payload.get("amountRupees")
            or payload.get("amount")
            or (float(payload.get("amountPaise") or 0) / 100.0)
        )
        paise = int(payload.get("amountPaise") or round(rupees * 100))
        entry = FinanceEntry(
            amount=rupees,
            amountPaise=paise,
            type=entry_type,
            category=str(payload.get("category") or "general"),
            description=str(payload.get("description") or prop.summary),
        )
        db.add(entry)
        mutated.append("finance")
        execution = {"ok": True, "entryType": entry_type, "amountPaise": paise}

    elif kind == "void_finance_entry":
        entry_id = str(payload.get("entryId") or payload.get("id") or "")
        if entry_id:
            row = (
                await db.execute(select(FinanceEntry).where(FinanceEntry.id == entry_id))
            ).scalar_one_or_none()
            if row is not None:
                row.voidedAt = datetime.now(UTC)
                row.voidReason = str(payload.get("reason") or "Voided via approval")
                mutated.append("finance")
                execution = {"ok": True, "voidedEntryId": entry_id}

    elif kind == "reset_loan_payments":
        loan_rows = (
            (
                await db.execute(
                    select(FinanceEntry).where(
                        FinanceEntry.type == "loan_payment", FinanceEntry.voidedAt.is_(None)
                    )
                )
            )
            .scalars()
            .all()
        )
        now = datetime.now(UTC)
        for row in loan_rows:
            row.voidedAt = now
            row.voidReason = str(payload.get("reason") or "Reset via approval")
        mutated.append("finance")
        execution = {"ok": True, "voidedCount": len(loan_rows)}

    elif kind in ("update_goal", "goal_update"):
        goal_id = str(payload.get("goalId") or payload.get("id") or "")
        title = str(payload.get("title") or "").strip()
        goal = None
        if goal_id:
            goal = (
                await db.execute(select(LifeGoal).where(LifeGoal.id == goal_id))
            ).scalar_one_or_none()
        elif title:
            goal = (
                await db.execute(select(LifeGoal).where(LifeGoal.title == title))
            ).scalar_one_or_none()
        if goal is not None:
            if payload.get("target") is not None:
                goal.target = float(payload["target"])
            if payload.get("current") is not None:
                goal.current = float(payload["current"])
            if payload.get("status"):
                goal.status = str(payload["status"])
        elif title:
            db.add(
                LifeGoal(
                    title=title,
                    kind=str(payload.get("kind") or "career"),
                    target=float(payload["target"]) if payload.get("target") is not None else None,
                    current=float(payload["current"])
                    if payload.get("current") is not None
                    else 0.0,
                    unit=str(payload.get("unit") or "") or None,
                    status="active",
                )
            )
        mutated.append("goals")
        execution = {"ok": True}

    elif kind == "goal_blueprint":
        goals = payload.get("goals") if isinstance(payload.get("goals"), list) else []
        for g in goals:
            if isinstance(g, dict) and g.get("title"):
                db.add(
                    LifeGoal(
                        title=str(g["title"]),
                        kind=str(g.get("kind") or "career"),
                        target=float(g["target"]) if g.get("target") is not None else None,
                        current=float(g.get("current") or 0.0),
                        unit=str(g.get("unit") or "") or None,
                        status="active",
                    )
                )
        mutated.append("goals")
        execution = {"ok": True, "goalsCreated": len(goals)}

    elif kind == "delete_calendar_event":
        try:
            execution = await call_google_mcp_tool(
                db,
                redis_client,
                "google_calendar",
                "delete_event",
                dict(payload),
                channel=channel,
                approved_by_proposal=True,
            )
            mutated.append("google_workspace")
        except GoogleAuthError as exc:
            execution = {"ok": False, "error": str(exc)}

    elif kind == "browser_apply_plan":
        url = str(payload.get("url") or payload.get("sourceUrl") or "").strip()
        if url:
            execution = await create_browser_session(
                db,
                redis_client,
                url=url,
                mode="job_apply",
                session_kind="job_apply",
                goal_prompt=str(payload.get("goalPrompt") or prop.summary),
            )
            mutated.append("browser")

    elif kind in ("browser_apply_submit", "browser_web_action"):
        sid = str(payload.get("sessionId") or "").strip()
        if sid:
            execution = await send_session_command(db, redis_client, sid, "approve_submit")
            mutated.append("browser")

    elif kind in ("create_task", "task_create"):
        title = str(payload.get("title") or prop.summary).strip()
        task = JarvisTask(
            title=title[:200],
            description=str(payload.get("description") or "") or None,
            status="todo",
            priority=str(payload.get("priority") or "medium"),
            projectTag=str(payload.get("projectTag") or "personal"),
            syncStatus="pending_push",
        )
        db.add(task)
        await db.flush()
        with contextlib.suppress(Exception):
            await enqueue_google_task_push(task.id)
        mutated.append("tasks")
        execution = {"ok": True, "taskId": task.id}

    elif kind == "create_reminder":
        title = str(payload.get("title") or prop.summary).strip()
        remind_raw = payload.get("remindAt")
        remind_at = datetime.now(UTC)
        if isinstance(remind_raw, str) and remind_raw.strip():
            with contextlib.suppress(ValueError):
                remind_at = datetime.fromisoformat(remind_raw.replace("Z", "+00:00"))
        db.add(
            Reminder(
                title=title[:200],
                remindAt=remind_at,
                recurrence=str(payload.get("recurrence") or "none"),
                channel=str(payload.get("channel") or "web"),
                status="pending",
            )
        )
        mutated.append("reminders")
        execution = {"ok": True}

    elif kind == "schedule_update":
        name = str(payload.get("name") or "").strip()
        if name:
            win = (
                await db.execute(select(ScheduleWindow).where(ScheduleWindow.name == name))
            ).scalar_one_or_none()
            if win is not None:
                if payload.get("startTime"):
                    win.startTime = str(payload["startTime"])
                if payload.get("endTime") is not None:
                    win.endTime = str(payload["endTime"]) if payload["endTime"] else None
                if payload.get("isActive") is not None:
                    win.isActive = bool(payload["isActive"])
            else:
                db.add(
                    ScheduleWindow(
                        name=name,
                        kind=str(payload.get("kind") or "focus"),
                        weekdays=list(
                            payload.get("weekdays") or ["Mon", "Tue", "Wed", "Thu", "Fri"]
                        ),
                        startTime=str(payload.get("startTime") or "09:00"),
                        endTime=str(payload.get("endTime") or "11:00"),
                        isActive=True,
                    )
                )
        mutated.append("schedules")
        execution = {"ok": True}

    elif kind in ("log_habit", "habit_checkin"):
        habit_name = str(payload.get("habitName") or "").strip()
        if habit_name:
            today_ist = get_ist_today_date()
            completed = bool(payload.get("completed", True))
            existing = (
                await db.execute(
                    select(HabitLog).where(
                        HabitLog.habitName == habit_name, HabitLog.logDate == today_ist
                    )
                )
            ).scalar_one_or_none()
            if existing is None:
                # Ensure HabitDefinition exists if missing
                hdef = (
                    await db.execute(
                        select(HabitDefinition).where(HabitDefinition.name == habit_name)
                    )
                ).scalar_one_or_none()
                if hdef is None:
                    db.add(HabitDefinition(name=habit_name))
                db.add(HabitLog(habitName=habit_name, logDate=today_ist, completed=completed))
            else:
                existing.completed = completed
            mutated.append("habits")
            execution = {"ok": True, "habitName": habit_name, "completed": completed}

    return list(dict.fromkeys(mutated)), execution


async def decide_approval(
    db: AsyncSession,
    redis_client: Redis | None,
    proposal_id: str,
    decision: str,
    *,
    modified_payload: dict[str, Any] | None = None,
    channel: str = "web",
) -> dict[str, Any]:
    """Atomically resolve a `JarvisProposal` once, execute side effects, and broadcast sync."""
    norm_decision = (decision or "").strip().lower()
    if norm_decision not in ALLOWED_DECISIONS:
        raise ValueError(f'Unsupported approval decision "{decision}".')

    locked = await _acquire_idempotency_lock(redis_client, proposal_id)
    if not locked:
        existing = (
            await db.execute(select(JarvisProposal).where(JarvisProposal.id == proposal_id))
        ).scalar_one_or_none()
        return {
            "ok": True,
            "success": True,
            "deduped": True,
            "alreadyResolved": True,
            "proposal": serialize_proposal(existing) if existing is not None else None,
            "mutatedDomains": [],
        }

    prop = (
        await db.execute(select(JarvisProposal).where(JarvisProposal.id == proposal_id))
    ).scalar_one_or_none()
    if prop is None:
        await redis_delete(redis_client, approval_lock_key(proposal_id))
        raise LookupError("Proposal not found.")

    if prop.status != "pending":
        await redis_delete(redis_client, approval_lock_key(proposal_id))
        return {
            "ok": True,
            "success": True,
            "deduped": True,
            "alreadyResolved": True,
            "proposal": serialize_proposal(prop),
            "mutatedDomains": [],
        }

    committed = False
    try:
        merged_payload = dict(prop.payload or {})
        if norm_decision == "modify":
            if not isinstance(modified_payload, dict):
                raise ValueError("modifiedPayload must be an object for modify decisions.")
            merged_payload.update(modified_payload)
            prop.payload = merged_payload

        mutated: list[str] = ["proposals"]
        execution: dict[str, Any] | None = None
        if norm_decision in ("approve", "modify"):
            mutated, execution = await _execute_proposal_side_effect(
                db, redis_client, prop, merged_payload, channel=channel
            )
            prop.status = "approved"
        else:
            prop.status = "rejected"

        prop.resolvedAt = datetime.now(UTC)
        await db.commit()
        committed = True
        await invalidate_state_snapshot(redis_client)
    except Exception:
        if not committed:
            await redis_delete(redis_client, approval_lock_key(proposal_id))
        raise

    event_payload = {
        "type": "approval_decided",
        "proposalId": prop.id,
        "status": prop.status,
        "decision": norm_decision,
        "kind": prop.kind,
        "summary": prop.summary,
        "resolvedAt": prop.resolvedAt.isoformat() if prop.resolvedAt else None,
        "channel": channel,
        "mutatedDomains": mutated,
    }
    if redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.publish(APPROVAL_EVENTS_CHANNEL, json.dumps(event_payload))

    return {
        "ok": True,
        "success": True,
        "deduped": False,
        "alreadyResolved": False,
        "proposal": serialize_proposal(prop),
        "mutatedDomains": mutated,
        **({"execution": execution} if execution is not None else {}),
    }
