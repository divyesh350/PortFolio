"""
File: state_snapshot.py
Description: Canonical JARVIS StateSnapshot, StateSummary, and pure loan/goal selectors.

Responsibilities:
    - Provide pure `compute_loan_state()`, `compute_derived_goal_progress()`, and `compute_consecutive_habit_streak()` matching v10.
    - Build & cache `StateSnapshot` in local Redis (`jarvis:state:v1` + `jarvis:state:version:1`).
    - Build canonical `StateSummaryPayload` via `get_ui_state_summary()` matching TypeScript `state-query-service.ts` 1:1.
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
import re
from dataclasses import asdict, dataclass
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import (
    get_current_tenant_id,
    get_jarvis_settings,
    redis_set_str,
    resolve_assistant_name,
    tenant_redis_key,
)
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import JarvisProposal, LlmUsageLog, SiteConnection
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    ScheduleWindow,
)
from app.services.secrets import get_secret_status_map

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


async def invalidate_state_snapshot(
    redis_client: Redis | None,
    *,
    tenant_id: str | None = None,
) -> None:
    """Evict cached `t:{tenantId}:jarvis:state:v1` and bump monotonic version."""
    if redis_client is None:
        return
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    try:
        keys_to_del = [
            tenant_redis_key(tid, STATE_CACHE_KEY),
            tenant_redis_key(tid, "jarvis:hot:profile:v1"),
        ]
        if tid == "default":
            keys_to_del.append(STATE_CACHE_KEY)
        await redis_client.delete(*keys_to_del)
        await redis_client.incr(tenant_redis_key(tid, STATE_VERSION_KEY))
    except (RedisError, OSError):
        pass


async def get_state_summary(
    db: AsyncSession,
    *,
    tenant_id: str | None = None,
) -> dict[str, Any]:
    """Build canonical live operational summary directly from Postgres."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    today_ist = get_ist_today_date()
    month_start_ist = datetime(today_ist.year, today_ist.month, 1, tzinfo=IST)

    tasks = (
        (
            await db.execute(
                select(JarvisTask)
                .where(JarvisTask.tenantId == tid)
                .order_by(JarvisTask.createdAt.asc())
            )
        )
        .scalars()
        .all()
    )
    habits = (
        (
            await db.execute(
                select(HabitDefinition)
                .where(HabitDefinition.tenantId == tid, HabitDefinition.isActive.is_(True))
                .order_by(HabitDefinition.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    habit_logs_today = (
        (
            await db.execute(
                select(HabitLog).where(HabitLog.tenantId == tid, HabitLog.logDate == today_ist)
            )
        )
        .scalars()
        .all()
    )
    goals = (await db.execute(select(LifeGoal).where(LifeGoal.tenantId == tid))).scalars().all()
    finance_entries = (
        (
            await db.execute(
                select(FinanceEntry).where(
                    FinanceEntry.tenantId == tid, FinanceEntry.voidedAt.is_(None)
                )
            )
        )
        .scalars()
        .all()
    )
    budgets = (
        (
            await db.execute(
                select(FinanceBudget).where(
                    FinanceBudget.tenantId == tid, FinanceBudget.isActive.is_(True)
                )
            )
        )
        .scalars()
        .all()
    )
    commitments = (
        (
            await db.execute(
                select(RecurringCommitment).where(
                    RecurringCommitment.tenantId == tid, RecurringCommitment.isActive.is_(True)
                )
            )
        )
        .scalars()
        .all()
    )
    schedules = (
        (
            await db.execute(
                select(ScheduleWindow).where(
                    ScheduleWindow.tenantId == tid, ScheduleWindow.isActive.is_(True)
                )
            )
        )
        .scalars()
        .all()
    )
    pending_proposals = (
        (
            await db.execute(
                select(JarvisProposal).where(
                    JarvisProposal.tenantId == tid, JarvisProposal.status == "pending"
                )
            )
        )
        .scalars()
        .all()
    )
    settings = await get_jarvis_settings(db, tenant_id=tid)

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
    tenant_id: str | None = None,
) -> dict[str, Any]:
    """Return cached canonical `StateSnapshot` (`t:{tenantId}:jarvis:state:v1`), refreshing on miss."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    cache_key = tenant_redis_key(tid, STATE_CACHE_KEY)
    version_key = tenant_redis_key(tid, STATE_VERSION_KEY)
    if redis_client is not None and not force_refresh:
        try:
            raw = await redis_client.get(cache_key)
            if raw:
                return dict(json.loads(raw))
        except (RedisError, OSError, json.JSONDecodeError):
            pass

    summary = await get_state_summary(db, tenant_id=tid)
    version = 1
    if redis_client is not None:
        try:
            ver_val = await redis_client.get(version_key)
            if ver_val:
                version = int(ver_val)
            else:
                await redis_client.set(version_key, "1")
        except (RedisError, OSError, ValueError):
            pass

    snapshot = {
        "version": version,
        "generatedAt": datetime.now(UTC).isoformat(),
        **summary,
    }
    await redis_set_str(redis_client, cache_key, json.dumps(snapshot), ex=STATE_TTL_SECONDS)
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


_CLOSED_TASK_STATUSES = {"completed", "done", "archived", "cancelled"}
_COMPLETED_TASK_STATUSES = {"completed", "done"}
_PRIORITY_RANK = {"urgent": 0, "high": 1, "medium": 2, "low": 3}
_INTERNAL_ID_RE = re.compile(r"\b(?:c[a-z0-9]{20,}|[0-9a-f]{8}-[0-9a-f-]{27})\b")


def _strip_internal_ids(text: str | None) -> str:
    if not text:
        return ""
    return _INTERNAL_ID_RE.sub("", text).strip()


def _format_ist_date_label(now_ist: datetime) -> str:
    return f"{now_ist.strftime('%A, %b')} {now_ist.day}, {now_ist.year}"


def _get_ist_greeting(now_ist: datetime) -> str:
    if now_ist.hour < 12:
        return "Good morning"
    if now_ist.hour < 17:
        return "Good afternoon"
    return "Good evening"


def _format_task_due_label(due_dt: datetime | None) -> str | None:
    if due_dt is None:
        return None
    dt_ist = due_dt.astimezone(IST)
    return f"{dt_ist.strftime('%b')} {dt_ist.day}"


def compute_consecutive_habit_streak(completed_dates: list[date], today_ist: date) -> int:
    """Compute consecutive completion days ending today or yesterday in IST."""
    if not completed_dates:
        return 0
    unique_days = sorted(set(completed_dates), reverse=True)
    yesterday = today_ist - timedelta(days=1)
    most_recent = unique_days[0]
    if most_recent not in (today_ist, yesterday):
        return 0
    streak = 0
    expected = most_recent
    for day in unique_days:
        if day == expected:
            streak += 1
            expected = expected - timedelta(days=1)
        else:
            break
    return streak


async def get_ui_state_summary(
    db: AsyncSession,
    *,
    include_health: bool = True,
    include_setup: bool = True,
    redis_client: Redis | None = None,
    user_name: str | None = None,
    tenant_id: str | None = None,
) -> dict[str, Any]:
    """Build `StateSummaryPayload` matching `src/server/jarvis/state-query-service.ts` 1:1."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    now_ist = get_ist_now()
    today_ist = now_ist.date()
    ist_date_key = today_ist.isoformat()
    month_start_ist = datetime(today_ist.year, today_ist.month, 1, tzinfo=IST)
    sixty_days_ago = today_ist - timedelta(days=60)

    tasks = (
        (
            await db.execute(
                select(JarvisTask)
                .where(JarvisTask.tenantId == tid)
                .order_by(JarvisTask.createdAt.asc())
            )
        )
        .scalars()
        .all()
    )
    habits = (
        (
            await db.execute(
                select(HabitDefinition)
                .where(HabitDefinition.tenantId == tid, HabitDefinition.isActive.is_(True))
                .order_by(HabitDefinition.sortOrder.asc())
            )
        )
        .scalars()
        .all()
    )
    habit_logs = (
        (
            await db.execute(
                select(HabitLog)
                .where(
                    HabitLog.tenantId == tid,
                    HabitLog.logDate >= sixty_days_ago,
                    HabitLog.completed.is_(True),
                )
                .order_by(HabitLog.logDate.desc())
            )
        )
        .scalars()
        .all()
    )
    goals = (
        (
            await db.execute(
                select(LifeGoal).where(LifeGoal.tenantId == tid).order_by(LifeGoal.createdAt.asc())
            )
        )
        .scalars()
        .all()
    )
    areas = (await db.execute(select(LifeArea).where(LifeArea.tenantId == tid))).scalars().all()
    area_name_by_id = {a.id: a.name for a in areas}
    finance_entries = (
        (
            await db.execute(
                select(FinanceEntry).where(
                    FinanceEntry.tenantId == tid, FinanceEntry.voidedAt.is_(None)
                )
            )
        )
        .scalars()
        .all()
    )
    schedules = (
        (await db.execute(select(ScheduleWindow).where(ScheduleWindow.tenantId == tid)))
        .scalars()
        .all()
    )
    settings = await get_jarvis_settings(db, tenant_id=tid)

    # Tasks
    open_rows: list[JarvisTask] = []
    completed_rows: list[JarvisTask] = []
    for t in tasks:
        norm = (t.status or "").lower()
        if norm in _COMPLETED_TASK_STATUSES:
            completed_rows.append(t)
        elif norm not in _CLOSED_TASK_STATUSES:
            open_rows.append(t)

    open_rows.sort(
        key=lambda t: (
            _PRIORITY_RANK.get((t.priority or "medium").lower(), 2),
            t.dueDate.timestamp() if t.dueDate else float("inf"),
            -(t.updatedAt or t.createdAt).timestamp(),
        )
    )
    completed_rows.sort(key=lambda t: (t.updatedAt or t.createdAt).timestamp(), reverse=True)

    mapped_open_tasks: list[dict[str, Any]] = []
    for t in open_rows:
        due_ymd = t.dueDate.astimezone(IST).date().isoformat() if t.dueDate else None
        is_due_today = due_ymd == ist_date_key
        is_overdue = bool(due_ymd and due_ymd < ist_date_key)
        mapped_open_tasks.append(
            {
                "id": t.id,
                "title": _strip_internal_ids(t.title) or t.title,
                "status": t.status,
                "priority": t.priority,
                "projectTag": t.projectTag,
                "dueDate": t.dueDate.isoformat() if t.dueDate else None,
                "dueLabel": _format_task_due_label(t.dueDate),
                "isDueToday": is_due_today,
                "isOverdue": is_overdue,
            }
        )

    due_today_count = sum(1 for t in mapped_open_tasks if t["isDueToday"])
    overdue_count = sum(1 for t in mapped_open_tasks if t["isOverdue"])
    recently_completed = [
        {
            "id": t.id,
            "title": _strip_internal_ids(t.title) or t.title,
            "updatedAt": (t.updatedAt or t.createdAt).isoformat(),
        }
        for t in completed_rows[:5]
    ]

    # Habits
    completed_dates_by_habit: dict[str, list[date]] = {}
    for log in habit_logs:
        completed_dates_by_habit.setdefault(log.habitName.lower(), []).append(log.logDate)

    habit_items: list[dict[str, Any]] = []
    for h in habits:
        dates = completed_dates_by_habit.get(h.name.lower(), [])
        completed_today = today_ist in dates
        habit_items.append(
            {
                "name": h.name,
                "description": h.description,
                "targetDays": h.targetDays,
                "completedToday": completed_today,
                "streak": compute_consecutive_habit_streak(dates, today_ist),
                "notes": None,
            }
        )
    done_today = sum(1 for h in habit_items if h["completedToday"])
    pending_today = max(0, len(habit_items) - done_today)

    # Finance & Money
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
    monthly_logged_income_rupees = round(monthly_income_paise / 100.0)
    monthly_expenses_rupees = round(monthly_expense_paise / 100.0)

    goal_by_kind = {g.kind: g for g in goals}
    loan_principal_goal = goal_by_kind.get("loan_principal")
    loan_remaining_goal = goal_by_kind.get("loan_remaining")
    loan_target_goal = goal_by_kind.get("monthly_loan_target") or goal_by_kind.get(
        "monthly_emi_target"
    )
    income_goal = goal_by_kind.get("income")
    family_goal = goal_by_kind.get("family_support")

    loan_state = compute_loan_state(
        initial_principal_rupees=loan_principal_goal.target if loan_principal_goal else None,
        stored_remaining_rupees=(
            loan_principal_goal.current
            if loan_principal_goal and loan_principal_goal.current is not None
            else (loan_remaining_goal.current if loan_remaining_goal else None)
        ),
        total_paid_rupees=total_loan_paid_paise / 100.0,
        monthly_target_rupees=loan_target_goal.target if loan_target_goal else None,
    )

    monthly_income_target = income_goal.current if income_goal else None
    monthly_savings = (
        monthly_logged_income_rupees - monthly_expenses_rupees
        if monthly_logged_income_rupees > 0 or monthly_expenses_rupees > 0
        else None
    )

    # Goals
    goal_items: list[dict[str, Any]] = []
    for g in goals:
        progress = compute_derived_goal_progress(
            kind=g.kind,
            target=g.target,
            current=g.current,
            loan_total_paid_rupees=loan_state.paidRupees if g.kind == "loan_principal" else None,
            monthly_income_rupees=float(monthly_logged_income_rupees),
        )
        effective_current = (
            progress["effectiveCurrent"] if progress["effectiveCurrent"] is not None else g.current
        )
        pct: int | None = progress["progressPct"] if g.target and g.target > 0 else None
        goal_items.append(
            {
                "id": g.id,
                "title": _strip_internal_ids(g.title) or g.title,
                "kind": g.kind,
                "horizon": g.horizon or "short",
                "status": g.status or "active",
                "current": effective_current,
                "target": g.target,
                "unit": g.unit,
                "progressPct": pct,
                "targetDate": g.targetDate.isoformat() if g.targetDate else None,
                "areaTitle": area_name_by_id.get(g.areaId) if g.areaId else None,
            }
        )
    active_goals = [g for g in goal_items if g["status"] not in ("archived", "paused")]

    # Schedules
    active_schedules = [s for s in schedules if s.isActive and not s.isPaused]
    schedule_items = [
        {
            "id": s.id,
            "name": _strip_internal_ids(s.name) or s.name,
            "kind": s.kind,
            "weekdays": list(s.weekdays or []),
            "startTime": s.startTime,
            "endTime": s.endTime,
        }
        for s in active_schedules
    ]

    # Services & Setup
    service_items: list[dict[str, Any]] = []
    errors_today = 0
    setup_items: list[dict[str, Any]] = []

    secret_statuses: dict[str, dict[str, Any]] = {}
    if include_health or include_setup:
        secret_statuses = await get_secret_status_map(
            db, ["gemini", "groq", "telegram_bot", "telegram_chat"]
        )

    if include_health:
        service_items.append(
            {"id": "postgres", "name": "PostgreSQL", "state": "live", "detail": "Connected"}
        )
        redis_live = False
        if redis_client is not None:
            try:
                redis_live = bool(await redis_client.ping())
            except (RedisError, OSError):
                redis_live = False
        service_items.append(
            {
                "id": "redis",
                "name": "Redis",
                "state": "live" if redis_live else "degraded",
                "detail": "Connected" if redis_live else "Unavailable",
            }
        )
        for prov_key, prov_label in (("gemini", "Gemini"), ("groq", "Groq")):
            cfg = bool(secret_statuses.get(prov_key, {}).get("configured"))
            service_items.append(
                {
                    "id": prov_key,
                    "name": prov_label,
                    "state": "live" if cfg else "degraded",
                    "detail": "Configured" if cfg else "Missing key",
                }
            )
        today_start_ist = datetime(today_ist.year, today_ist.month, today_ist.day, tzinfo=IST)
        usage_rows = (
            (await db.execute(select(LlmUsageLog).where(LlmUsageLog.createdAt >= today_start_ist)))
            .scalars()
            .all()
        )
        errors_today = sum(1 for r in usage_rows if r.errorKind or r.statusCode >= 400)

    live_count = sum(1 for s in service_items if s["state"] in ("live", "keyless"))
    degraded_count = max(0, len(service_items) - live_count)

    if include_setup:
        missing_core = [
            p for p in ("gemini", "groq") if not secret_statuses.get(p, {}).get("configured")
        ]
        if missing_core:
            setup_items.append(
                {
                    "id": "setup_ai_keys",
                    "label": f"Configure AI key{'s' if len(missing_core) > 1 else ''} ({', '.join(missing_core)})",
                    "detail": "Required for reliable specialist routing and fallback coverage.",
                    "href": "/admin/settings",
                    "actionLabel": "Configure",
                }
            )
        telegram_ok = bool(
            secret_statuses.get("telegram_bot", {}).get("configured")
            and secret_statuses.get("telegram_chat", {}).get("configured")
        )
        if not telegram_ok:
            setup_items.append(
                {
                    "id": "setup_telegram",
                    "label": "Connect Telegram bot for mobile approvals",
                    "detail": "Receive morning briefings and approve proposals from your phone.",
                    "href": "/admin/settings",
                    "actionLabel": "Connect",
                }
            )
        if len(habit_items) == 0:
            setup_items.append(
                {
                    "id": "setup_habit",
                    "label": "Add your first daily habit",
                    "detail": "Track daily streaks on Today and via quick voice/chat check-ins.",
                    "href": "/admin/chat?prompt=Create%20a%20daily%20habit%20for%20",
                    "actionLabel": "Add habit",
                }
            )
        active_resume_count = (
            await db.execute(
                select(func.count(ResumeDocument.id)).where(ResumeDocument.isActive.is_(True))
            )
        ).scalar_one()
        if active_resume_count == 0:
            setup_items.append(
                {
                    "id": "setup_resume",
                    "label": "Upload active resume PDF",
                    "detail": "Powers public /api/resume downloads and portfolio diff sync.",
                    "href": "/admin/resume",
                    "actionLabel": "Upload",
                }
            )
        expired_sites = (
            (
                await db.execute(
                    select(SiteConnection).where(
                        SiteConnection.loginState.in_(["expired", "blocked"])
                    )
                )
            )
            .scalars()
            .all()
        )
        if expired_sites:
            site_names = ", ".join(c.site for c in expired_sites)
            setup_items.append(
                {
                    "id": "setup_browser_logins",
                    "label": f"Reconnect expired portal logins ({site_names})",
                    "detail": "Portal 24h Session Vault expired or was blocked; renew before applying.",
                    "href": "/admin/settings/browser-logins",
                    "actionLabel": "Reconnect",
                }
            )

    salutation = (
        (settings.preferredAddress or "").strip() if settings and settings.preferredAddress else ""
    ) or (user_name.strip().split(" ")[0] if user_name and user_name.strip() else "Boss")

    return {
        "dateLabel": _format_ist_date_label(now_ist),
        "istDateKey": ist_date_key,
        "greeting": _get_ist_greeting(now_ist),
        "salutation": salutation,
        "goals": {
            "total": len(goal_items),
            "activeCount": len(active_goals),
            "items": goal_items,
        },
        "tasks": {
            "openCount": len(mapped_open_tasks),
            "completedCount": len(completed_rows),
            "dueTodayCount": due_today_count,
            "overdueCount": overdue_count,
            "open": mapped_open_tasks,
            "recentlyCompleted": recently_completed,
        },
        "habits": {
            "total": len(habit_items),
            "doneToday": done_today,
            "pendingToday": pending_today,
            "items": habit_items,
        },
        "money": {
            "loanConfigured": loan_state.configured,
            "loanPrincipalRupees": loan_state.initialPrincipalRupees,
            "loanPaidRupees": loan_state.paidRupees,
            "loanRemainingRupees": loan_state.remainingRupees,
            "loanPercentPaid": loan_state.paidPct,
            "monthlyLoanTargetRupees": loan_state.monthlyTargetRupees,
            "monthlyIncomeTargetRupees": monthly_income_target,
            "monthlyLoggedIncomeRupees": monthly_logged_income_rupees,
            "monthlyExpensesRupees": monthly_expenses_rupees,
            "monthlySavingsRupees": monthly_savings,
            "familyMonthlyTargetRupees": family_goal.target if family_goal else None,
        },
        "schedules": {
            "total": len(schedules),
            "activeCount": len(active_schedules),
            "items": schedule_items,
        },
        "services": {
            "liveCount": live_count,
            "totalCount": len(service_items),
            "degradedCount": degraded_count,
            "items": service_items,
            "errorsToday": errors_today,
        },
        "setup": {
            "remainingCount": len(setup_items),
            "items": setup_items,
        },
    }
