"""Dashboard aggregates share one statement and do not load full ORM rows."""

from datetime import date, datetime

from sqlalchemy import func, select

from app.db.models.jarvis import KnowledgeEmbedding
from app.db.models.life_os import FinanceBudget, FinanceEntry, HabitDefinition, HabitLog
from app.db.models.obsidian import ObsidianNoteIndex


def today_metrics(day: date, month_start: datetime):
    active = HabitDefinition.isActive.is_(True)
    active_names = select(HabitDefinition.name).where(active)
    completed = (
        select(func.count())
        .select_from(HabitLog)
        .where(
            HabitLog.logDate == day,
            HabitLog.completed.is_(True),
            HabitLog.habitName.in_(active_names),
        )
    )
    spending = select(func.coalesce(func.sum(FinanceEntry.amountPaise), 0)).where(
        FinanceEntry.voidedAt.is_(None),
        FinanceEntry.type == "expense",
        FinanceEntry.date >= month_start,
    )
    memories = select(func.count(KnowledgeEmbedding.id)).where(
        KnowledgeEmbedding.isActive.is_(True)
    )
    return select(
        select(func.count())
        .select_from(HabitDefinition)
        .where(active)
        .scalar_subquery()
        .label("habit_total"),
        completed.scalar_subquery().label("habit_done"),
        func.count(FinanceBudget.id).label("budget_count"),
        func.coalesce(func.sum(FinanceBudget.monthlyLimitPaise), 0).label("budget_limit"),
        spending.scalar_subquery().label("spent"),
        memories.scalar_subquery().label("memories"),
        select(func.count(ObsidianNoteIndex.id)).scalar_subquery().label("notes"),
    ).where(FinanceBudget.isActive.is_(True))
