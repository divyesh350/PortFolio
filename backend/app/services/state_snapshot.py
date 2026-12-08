"""
File: state_snapshot.py
Description: Canonical JARVIS StateSnapshot, StateSummary, and pure loan/goal selectors.

Responsibilities:
    - Provide pure `compute_loan_state()` and `compute_derived_goal_progress()` matching v10.
    - Build & cache `StateSnapshot` in local Redis (`jarvis:state:v1` + `jarvis:state:version:1`).
    - Aggregate live Life OS tasks, habits, goals, finance ledger, and schedules for UI + LLM parity.
    - Render compact `render_authoritative_state_block()` (~100-150 tokens) for LangGraph prompts.

Dependencies:
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_jarvis_settings, redis_set_str, resolve_assistant_name
from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    LifeGoal,
    RecurringCommitment,
    ScheduleWindow,
)

IST = timezone(timedelta(hours=5, minutes=30))
STATE_CACHE_KEY = "jarvis:state:v1"
STATE_VERSION_KEY = "jarvis:state:version:1"
STATE_TTL_SECONDS = 300


def get_ist_now() -> datetime:
    """Return current timezone-aware datetime in Asia/Kolkata."""
    return datetime.now(IST)


def get_ist_today_date() -> date:
    """Return today's calendar date in Asia/Kolkata."""
    return get_ist_now().date()


def format_inr(rupees: float) -> str:
    """Format an integer/float rupee amount with Indian comma grouping."""
    amount = round(float(rupees))
    sign = "-" if amount < 0 else ""
    digits = str(abs(amount))
    if len(digits) <= 3:
        return f"{sign}₹{digits}"
    last3 = digits[-3:]
    rest = digits[:-3]
    groups: list[str] = []
    while len(rest) > 2:
        groups.append(rest[-2:])
        rest = rest[:-2]
    if rest:
        groups.append(rest)
    return f"{sign}₹{','.join(reversed(groups))},{last3}"


@dataclass(frozen=True, slots=True)
class LoanStateResult:
    """Canonical loan repayment progress."""

    configured: bool
    initialPrincipalRupees: int | None
    paidRupees: int
    remainingRupees: int | None
    monthlyTargetRupees: int | None
    paidPct: int
    remainingPct: int


def compute_loan_state(
    *,
    initial_principal_rupees: float | None = None,
    stored_remaining_rupees: float | None = None,
    total_paid_rupees: float | None = None,
    monthly_target_rupees: float | None = None,
) -> LoanStateResult:
    """Pure canonical loan progress calculator matching `state-selectors.ts`."""
    principal = (
        round(initial_principal_rupees)
        if initial_principal_rupees is not None and initial_principal_rupees >= 0
        else None
    )
    monthly_target = (
        round(monthly_target_rupees)
        if monthly_target_rupees is not None and monthly_target_rupees > 0
        else None
    )
    ledger_paid = max(0, round(total_paid_rupees)) if total_paid_rupees is not None else None

    if principal is None:
        return LoanStateResult(
            configured=False,
            initialPrincipalRupees=None,
            paidRupees=ledger_paid or 0,
            remainingRupees=None,
            monthlyTargetRupees=monthly_target,
            paidPct=0,
            remainingPct=0,
        )

    if principal == 0:
        return LoanStateResult(
            configured=True,
            initialPrincipalRupees=0,
            paidRupees=ledger_paid or 0,
            remainingRupees=0,
            monthlyTargetRupees=monthly_target,
            paidPct=100,
            remainingPct=0,
        )

    if ledger_paid is not None:
        inferred_paid = ledger_paid
    elif stored_remaining_rupees is not None and 0 < stored_remaining_rupees < principal:
        inferred_paid = round(principal - stored_remaining_rupees)
    else:
        inferred_paid = 0

    remaining = max(0, principal - inferred_paid)
    paid_pct = min(100, max(0, round((inferred_paid / principal) * 100)))
    return LoanStateResult(
        configured=True,
        initialPrincipalRupees=principal,
        paidRupees=inferred_paid,
        remainingRupees=remaining,
        monthlyTargetRupees=monthly_target,
        paidPct=paid_pct,
        remainingPct=100 - paid_pct,
    )


def compute_derived_goal_progress(
    *,
    kind: str | None,
    target: float | None,
    current: float | None,
    loan_total_paid_rupees: float | None = None,
    monthly_income_rupees: float | None = None,
) -> dict[str, Any]:
    """Compute canonical goal progress percentage."""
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


async def invalidate_state_snapshot(redis_client: Redis | None) -> None:
    """Evict cached `jarvis:state:v1` and bump monotonic version."""
    if redis_client is None:
        return
    try:
        await redis_client.delete(STATE_CACHE_KEY, "jarvis:hot:profile:v1")
        await redis_client.incr(STATE_VERSION_KEY)
    except (RedisError, OSError):
        pass


async def get_state_summary(db: AsyncSession) -> dict[str, Any]:
    """Build canonical live operational summary directly from Postgres."""
    today_ist = get_ist_today_date()
    month_start_ist = datetime(today_ist.year, today_ist.month, 1, tzinfo=IST)

    tasks = (
        (await db.execute(select(JarvisTask).order_by(JarvisTask.createdAt.asc()))).scalars().all()
    )
    habits = (
        (
            await db.execute(
                select(HabitDefinition)
                .where(HabitDefinition.isActive.is_(True))
                .order_by(HabitDefinition.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    habit_logs_today = (
        (await db.execute(select(HabitLog).where(HabitLog.logDate == today_ist))).scalars().all()
    )
    goals = (await db.execute(select(LifeGoal))).scalars().all()
    finance_entries = (
        (await db.execute(select(FinanceEntry).where(FinanceEntry.voidedAt.is_(None))))
        .scalars()
        .all()
    )
    budgets = (
        (await db.execute(select(FinanceBudget).where(FinanceBudget.isActive.is_(True))))
        .scalars()
        .all()
    )
    commitments = (
        (
            await db.execute(
                select(RecurringCommitment).where(RecurringCommitment.isActive.is_(True))
            )
        )
        .scalars()
        .all()
    )
    schedules = (
        (await db.execute(select(ScheduleWindow).where(ScheduleWindow.isActive.is_(True))))
        .scalars()
        .all()
    )
    pending_proposals = (
        (await db.execute(select(JarvisProposal).where(JarvisProposal.status == "pending")))
        .scalars()
        .all()
    )
    settings = await get_jarvis_settings(db)

    logged_by_habit = {h.habitName.lower(): h.completed for h in habit_logs_today}
    habits_today = [
        {
            "id": h.id,
            "name": h.name,
            "cadence": h.cadence,
            "completedToday": bool(logged_by_habit.get(h.name.lower(), False)),
        }
        for h in habits
    ]

    open_tasks = []
    completed_tasks_count = 0
    for t in tasks:
        norm_status = "todo" if t.status == "pending" else t.status
        if norm_status == "completed":
            completed_tasks_count += 1
            continue
        open_tasks.append(
            {
                "id": t.id,
                "title": t.title,
                "status": norm_status,
                "priority": t.priority,
                "projectTag": t.projectTag,
                "dueDate": t.dueDate.isoformat() if t.dueDate else None,
            }
        )

    total_loan_paid_paise = sum(
        (e.amountPaise or round(e.amount * 100))
        for e in finance_entries
        if e.type == "loan_payment"
    )
    monthly_expense_paise = sum(
        (e.amountPaise or round(e.amount * 100))
        for e in finance_entries
        if e.type == "expense" and e.date.astimezone(IST) >= month_start_ist
    )
    monthly_income_paise = sum(
        (e.amountPaise or round(e.amount * 100))
        for e in finance_entries
        if e.type == "income" and e.date.astimezone(IST) >= month_start_ist
    )

    loan_principal_goal = next((g for g in goals if g.kind == "loan_principal"), None)
    loan_remaining_goal = next((g for g in goals if g.kind == "loan_remaining"), None)
    loan_target_goal = next((g for g in goals if g.kind == "monthly_emi_target"), None)

    loan_state = compute_loan_state(
        initial_principal_rupees=loan_principal_goal.target if loan_principal_goal else None,
        stored_remaining_rupees=loan_remaining_goal.current if loan_remaining_goal else None,
        total_paid_rupees=total_loan_paid_paise / 100.0,
        monthly_target_rupees=loan_target_goal.target if loan_target_goal else None,
    )

    goal_items = []
    for g in goals:
        progress = compute_derived_goal_progress(
            kind=g.kind,
            target=g.target,
            current=g.current,
            loan_total_paid_rupees=loan_state.paidRupees,
            monthly_income_rupees=monthly_income_paise / 100.0,
        )
        goal_items.append(
            {
                "id": g.id,
                "title": g.title,
                "kind": g.kind,
                "status": g.status,
                "horizon": g.horizon,
                "unit": g.unit,
                **progress,
            }
        )

    return {
        "istDate": today_ist.isoformat(),
        "assistantName": resolve_assistant_name(settings),
        "preferredAddress": settings.preferredAddress if settings else None,
        "tasks": {
            "openCount": len(open_tasks),
            "completedCount": completed_tasks_count,
            "open": open_tasks[:25],
        },
        "habits": {
            "total": len(habits_today),
            "completedToday": sum(1 for h in habits_today if h["completedToday"]),
            "items": habits_today,
        },
        "goals": goal_items,
        "finance": {
            "loan": asdict(loan_state),
            "monthlySpendRupees": round(monthly_expense_paise / 100.0),
            "monthlyIncomeRupees": round(monthly_income_paise / 100.0),
            "activeBudgetsCount": len(budgets),
            "activeCommitmentsCount": len(commitments),
        },
        "schedules": [
            {
                "id": s.id,
                "name": s.name,
                "kind": s.kind,
                "startTime": s.startTime,
                "isPaused": s.isPaused,
            }
            for s in schedules
        ],
        "pendingProposalsCount": len(pending_proposals),
    }


async def get_authoritative_state_snapshot(
    db: AsyncSession,
    redis_client: Redis | None = None,
    *,
    force_refresh: bool = False,
) -> dict[str, Any]:
    """Return cached canonical `StateSnapshot` (`jarvis:state:v1`), refreshing on miss."""
    if redis_client is not None and not force_refresh:
        try:
            raw = await redis_client.get(STATE_CACHE_KEY)
            if raw:
                return dict(json.loads(raw))
        except (RedisError, OSError, json.JSONDecodeError):
            pass

    summary = await get_state_summary(db)
    version = 1
    if redis_client is not None:
        try:
            ver_val = await redis_client.get(STATE_VERSION_KEY)
            if ver_val:
                version = int(ver_val)
            else:
                await redis_client.set(STATE_VERSION_KEY, "1")
        except (RedisError, OSError, ValueError):
            pass

    snapshot = {
        "version": version,
        "generatedAt": datetime.now(UTC).isoformat(),
        **summary,
    }
    await redis_set_str(redis_client, STATE_CACHE_KEY, json.dumps(snapshot), ex=STATE_TTL_SECONDS)
    return snapshot


def render_authoritative_state_block(snapshot: dict[str, Any]) -> str:
    """Compress `StateSnapshot` into ~100-150 tokens for LangGraph specialist prompts."""
    tasks_info = snapshot.get("tasks", {})
    habits_info = snapshot.get("habits", {})
    fin_info = snapshot.get("finance", {})
    loan = fin_info.get("loan", {})
    open_titles = [t["title"] for t in (tasks_info.get("open") or [])[:6]]
    unlogged_habits = [
        h["name"] for h in (habits_info.get("items") or []) if not h.get("completedToday")
    ]
    loan_str = (
        f"{format_inr(loan.get('remainingRupees') or 0)} left ({loan.get('paidPct', 0)}% paid)"
        if loan.get("configured")
        else "unconfigured"
    )
    return (
        f"[STATE SNAPSHOT v{snapshot.get('version', 1)} | IST {snapshot.get('istDate')}]\n"
        f"Open Tasks ({tasks_info.get('openCount', 0)}): {', '.join(open_titles) or 'none'}\n"
        f"Habits Today: {habits_info.get('completedToday', 0)}/{habits_info.get('total', 0)} "
        f"(pending: {', '.join(unlogged_habits) or 'none'})\n"
        f"Finance: Monthly spend {format_inr(fin_info.get('monthlySpendRupees', 0))}, "
        f"Income {format_inr(fin_info.get('monthlyIncomeRupees', 0))}, Loan: {loan_str}\n"
        f"Pending Proposals: {snapshot.get('pendingProposalsCount', 0)}"
    )
