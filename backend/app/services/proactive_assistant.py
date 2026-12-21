"""
File: proactive_assistant.py
Description: Timezone-aware, quiet-hours-respecting Proactive Personal Assistant
             engine for JARVIS (Daily Briefings, Overdue Task Nudges, Schedule
             Summaries, Job Follow-up Alerts, and Notification Deduplication).

Responsibilities:
    - Generate structured, factual daily briefings from real DB state (overdue/today
      tasks, upcoming reminders, active schedules, pending approvals, due job follow-ups).
    - Respect `JarvisSettings` timezone (`primaryTimezone`), opt-in proactive toggles
      (`proactiveBriefingEnabled`, `proactiveOverdueNudgeEnabled`,
       `proactiveJobFollowupEnabled`, `proactiveTelegramEnabled`), and configurable
      quiet hours (`quietHoursEnabled`, `quietHoursStart`, `quietHoursEnd`).
    - Persist notifications idempotently via `JarvisNotification.dedupeKey` to prevent
      duplicate alerts across worker restarts or repeated APScheduler runs.

Dependencies:
    - sqlalchemy
    - redis.asyncio

Used by:
    - app.main (APScheduler periodic tick)
    - app.api.jarvis (briefing & proactive status endpoints)

Author: Divyesh
Created: 2026-12-17
"""

from __future__ import annotations

import contextlib
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import owned, resolve_account_scope
from app.db.models.jarvis import JarvisProposal, JarvisSettings, JobApplication
from app.db.models.life_os import (
    HabitDefinition,
    HabitLog,
    JarvisNotification,
    JarvisTask,
    Reminder,
    ScheduleWindow,
)
from app.services.datetime_parser import (
    format_local_datetime,
    is_within_quiet_hours,
    local_day_bounds_utc,
    parse_hhmm,
    resolve_settings_timezone,
    resolve_timezone,
)

logger = logging.getLogger(__name__)


def _task_due_utc(task: JarvisTask) -> datetime | None:
    if task.dueDate is None:
        return None
    return task.dueDate if task.dueDate.tzinfo is not None else task.dueDate.replace(tzinfo=UTC)


def _focus_window(
    now: datetime,
    tasks: list[JarvisTask],
    schedules: list[ScheduleWindow],
    reminders: list[Reminder],
    settings: JarvisSettings | None,
) -> dict[str, Any] | None:
    """Suggest one bounded block using known Life OS windows. Never book time."""
    if not tasks or is_within_quiet_hours(settings, now_utc=now):
        return None
    start = now.replace(second=0, microsecond=0)
    if start < now:
        start += timedelta(minutes=1)
    start = max(start, now.replace(hour=8, minute=0, second=0, microsecond=0))
    deadline = now.replace(hour=21, minute=0, second=0, microsecond=0)
    if getattr(settings, "quietHoursEnabled", False):
        hour, minute = parse_hhmm(settings.quietHoursStart, "22:00")
        quiet = deadline.replace(hour=hour, minute=minute)
        if quiet > now:
            deadline = min(deadline, quiet)
    busy = []
    for schedule in schedules:
        try:
            begin = datetime.strptime(schedule.startTime, "%H:%M").time()
            end = datetime.strptime(schedule.endTime, "%H:%M").time() if schedule.endTime else None
        except (ValueError, TypeError):
            continue
        left = datetime.combine(now.date(), begin, now.tzinfo)
        right = (
            datetime.combine(now.date(), end, now.tzinfo) if end else left + timedelta(minutes=1)
        )
        if right <= left:
            right += timedelta(days=1)
        days = {str(w).lower()[:3] for w in schedule.weekdays or []}
        for offset in (timedelta(days=-1), timedelta()):
            day = left + offset
            if not days or day.strftime("%a").lower() in days:
                busy.append((day, right + offset))
    for reminder in reminders:
        if reminder.dueAt:
            point = reminder.dueAt.astimezone(now.tzinfo)
            busy.append((point, point + timedelta(minutes=1)))
    priority = {"urgent": 0, "high": 1, "medium": 2, "low": 3}
    ordered = sorted(
        tasks, key=lambda task: (priority.get(task.priority, 2), _task_due_utc(task) or deadline)
    )
    for left, right in [*sorted(busy), (deadline, deadline)]:
        if start >= deadline:
            return None
        available = int((min(left, deadline) - start).total_seconds() // 60)
        for task in ordered:
            due = _task_due_utc(task)
            minutes = min(45, max(1, task.estimatedMinutes or 25))
            if minutes > available or (
                due and due > now and start + timedelta(minutes=minutes) > due
            ):
                continue
            return {
                "title": task.title,
                "start": start.strftime("%H:%M"),
                "end": (start + timedelta(minutes=minutes)).strftime("%H:%M"),
                "minutes": minutes,
                "availableMinutes": available,
                "reason": "Overdue" if due and due < now else "Due today",
            }
        start = max(start, right)
    return None


async def build_daily_briefing_payload(
    db: AsyncSession,
    *,
    now_utc: datetime | None = None,
) -> dict[str, Any]:
    """Assemble factual daily briefing summary from live DB state in configured timezone."""
    settings_row = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    tz_name = resolve_settings_timezone(settings_row)
    ref_utc = now_utc or datetime.now(UTC)
    now_local, day_start_utc, day_end_utc = local_day_bounds_utc(ref_utc, tz_name=tz_name)
    local_date_str = now_local.date().isoformat()

    open_tasks = (
        (
            await db.execute(
                select(JarvisTask)
                .where(JarvisTask.status.not_in(("done", "completed", "cancelled", "canceled")))
                .order_by(JarvisTask.dueDate.asc().nulls_last(), JarvisTask.createdAt.desc())
                .limit(200)
            )
        )
        .scalars()
        .all()
    )

    overdue_tasks: list[JarvisTask] = []
    due_today_tasks: list[JarvisTask] = []
    upcoming_tasks: list[JarvisTask] = []
    unscheduled_tasks: list[JarvisTask] = []
    for t in open_tasks:
        due = _task_due_utc(t)
        if due is None:
            unscheduled_tasks.append(t)
        elif due < ref_utc and due < day_start_utc:
            overdue_tasks.append(t)
        elif day_start_utc <= due < day_end_utc:
            if due < ref_utc:
                overdue_tasks.append(t)
            else:
                due_today_tasks.append(t)
        else:
            upcoming_tasks.append(t)

    due_reminders = (
        (
            await db.execute(
                select(Reminder)
                .where(
                    Reminder.isCompleted.is_(False),
                    Reminder.isPaused.is_(False),
                    Reminder.dueAt <= day_end_utc,
                )
                .order_by(Reminder.dueAt.asc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )

    today_weekday = now_local.strftime("%a").lower()[:3]
    all_schedules = (
        (
            await db.execute(
                select(ScheduleWindow).where(
                    ScheduleWindow.isActive.is_(True),
                    ScheduleWindow.isPaused.is_(False),
                )
            )
        )
        .scalars()
        .all()
    )
    today_schedules = [
        s
        for s in all_schedules
        if not s.weekdays
        or any(str(w).strip().lower()[:3] == today_weekday for w in (s.weekdays or []))
    ]
    today_schedules.sort(key=lambda s: str(s.startTime or "99:99"))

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
    today_habit_logs = (
        (
            await db.execute(
                select(HabitLog).where(
                    HabitLog.logDate == now_local.date(),
                    HabitLog.completed.is_(True),
                )
            )
        )
        .scalars()
        .all()
    )
    done_habits = {h.habitName for h in today_habit_logs}
    pending_habits = [h.name for h in habits if h.name not in done_habits]

    pending_proposals = int(
        (
            await db.execute(
                select(func.count(JarvisProposal.id)).where(JarvisProposal.status == "pending")
            )
        ).scalar()
        or 0
    )

    due_followups = (
        (
            await db.execute(
                select(JobApplication)
                .where(*owned(JobApplication))
                .where(
                    JobApplication.status.in_(["submitted", "interview", "awaiting_approval"]),
                    JobApplication.followUpAt.is_not(None),
                    JobApplication.followUpAt <= day_end_utc,
                )
                .order_by(JobApplication.followUpAt.asc())
                .limit(20)
            )
        )
        .scalars()
        .all()
    )

    dismissed = set(
        (
            await db.execute(
                select(JarvisNotification.dedupeKey).where(
                    JarvisNotification.webDismissedAt.is_not(None),
                    JarvisNotification.webDismissedAt >= day_start_utc,
                    JarvisNotification.webDismissedAt < day_end_utc,
                )
            )
        )
        .scalars()
        .all()
    )
    hide_overdue = f"proactive:overdue_nudge:{local_date_str}" in dismissed
    hide_briefing = f"proactive:daily_briefing:{local_date_str}" in dismissed
    visible_followups = [
        job
        for job in due_followups
        if f"proactive:job_followup:{job.id}:{local_date_str}" not in dismissed
    ]
    suggestions: list[dict[str, Any]] = []
    if overdue_tasks and not hide_overdue:
        suggestions.append(
            {
                "kind": "overdue_tasks",
                "title": f"Clear or reschedule {len(overdue_tasks)} overdue task(s)",
                "detail": ", ".join(t.title for t in overdue_tasks[:3]),
                "actionHref": "/life-os?tab=tasks",
            }
        )
    if pending_proposals > 0:
        suggestions.append(
            {
                "kind": "pending_approvals",
                "title": f"Review {pending_proposals} pending approval(s)",
                "detail": "Approve or reject queued writes before execution.",
                "actionHref": "/chat",
            }
        )
    if visible_followups:
        suggestions.append(
            {
                "kind": "job_followup",
                "title": f"{len(visible_followups)} job application follow-up(s) due",
                "detail": ", ".join(f"{j.role} @ {j.company}" for j in visible_followups[:3]),
                "actionHref": "/browser",
            }
        )
    if pending_habits:
        suggestions.append(
            {
                "kind": "habits",
                "title": f"{len(pending_habits)} habit(s) remaining today",
                "detail": ", ".join(pending_habits[:4]),
                "actionHref": "/life-os?tab=habits",
            }
        )

    hour_local = now_local.hour
    greeting = (
        "Good morning"
        if hour_local < 12
        else ("Good afternoon" if hour_local < 17 else "Good evening")
    )
    summary_parts = [
        f"{len(open_tasks)} open tasks ({len(overdue_tasks)} overdue, {len(due_today_tasks)} due later today)",
        f"{len(due_reminders)} active reminder(s)",
        f"{len(today_schedules)} routine(s) scheduled",
    ]
    if due_followups:
        summary_parts.append(f"{len(due_followups)} job follow-up(s)")
    if pending_proposals:
        summary_parts.append(f"{pending_proposals} pending approval(s)")

    return {
        "date": local_date_str,
        "dismissed": hide_briefing,
        "localMinutes": now_local.hour * 60 + now_local.minute,
        "focusWindow": None
        if hide_briefing
        else _focus_window(
            now_local,
            (overdue_tasks if not hide_overdue else []) + due_today_tasks,
            all_schedules,
            due_reminders,
            settings_row,
        ),
        "timezone": tz_name,
        "quietHoursActive": is_within_quiet_hours(settings_row, now_utc=ref_utc),
        "greeting": greeting,
        "headline": f"{greeting} — " + " · ".join(summary_parts) + ".",
        "counts": {
            "openTasks": len(open_tasks),
            "overdueTasks": len(overdue_tasks),
            "dueTodayTasks": len(due_today_tasks),
            "upcomingTasks": len(upcoming_tasks),
            "unscheduledTasks": len(unscheduled_tasks),
            "dueReminders": len(due_reminders),
            "todaySchedules": len(today_schedules),
            "pendingHabits": len(pending_habits),
            "pendingProposals": pending_proposals,
            "dueJobFollowups": len(due_followups),
        },
        "overdue": [
            {
                "id": t.id,
                "title": t.title,
                "priority": t.priority,
                "dueDisplay": format_local_datetime(t.dueDate, tz_name),
            }
            for t in overdue_tasks[:10]
        ],
        "dueToday": [
            {
                "id": t.id,
                "title": t.title,
                "priority": t.priority,
                "dueDisplay": format_local_datetime(t.dueDate, tz_name),
            }
            for t in due_today_tasks[:10]
        ],
        "reminders": [
            {
                "id": r.id,
                "title": r.title,
                "dueDisplay": format_local_datetime(r.dueAt, tz_name),
                "category": r.category,
            }
            for r in due_reminders[:10]
        ],
        "schedules": [
            {
                "id": s.id,
                "name": s.name,
                "startTime": s.startTime,
                "kind": s.kind,
            }
            for s in today_schedules[:10]
        ],
        "jobFollowups": [
            {
                "id": j.id,
                "company": j.company,
                "role": j.role,
                "status": j.status,
                "followUpDisplay": format_local_datetime(j.followUpAt, tz_name),
            }
            for j in due_followups[:10]
        ],
        "suggestions": [] if hide_briefing else suggestions,
    }


async def _upsert_notification(
    db: AsyncSession,
    *,
    dedupe_key: str,
    kind: str,
    title: str,
    body: str,
    priority: str = "normal",
    action_href: str | None = None,
    source_type: str | None = None,
    source_id: str | None = None,
    metadata: dict[str, Any] | None = None,
    send_telegram: bool = False,
) -> tuple[JarvisNotification, bool]:
    """Create a deduplicated `JarvisNotification`; return `(row, created)`."""
    existing = (
        await db.execute(
            select(JarvisNotification)
            .where(*owned(JarvisNotification))
            .where(JarvisNotification.dedupeKey == dedupe_key)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing, False

    row = JarvisNotification(
        tenantId=resolve_account_scope().tenant_id,
        ownerId=resolve_account_scope().owner_id,
        dedupeKey=dedupe_key,
        kind=kind,
        title=title[:180],
        body=body[:2000],
        priority=priority,
        actionHref=action_href,
        sourceType=source_type,
        sourceId=source_id,
        aiGenerated=True,
        metadataJson=metadata,
    )
    if send_telegram:
        with contextlib.suppress(Exception):
            from app.api.telegram import _send_telegram_message

            res = await _send_telegram_message(db, f"{title}\n{body}")
            if res.success:
                row.telegramSentAt = datetime.now(UTC)
            else:
                row.telegramError = (res.error or "")[:300] or None

    db.add(row)
    await db.flush()
    return row, True


async def run_proactive_tick(
    db: AsyncSession,
    redis_client: Redis | None = None,
    *,
    now_utc: datetime | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """
    Evaluate proactive rules (briefings, due reminders, overdue nudges, job follow-ups)
    while respecting opt-in flags, quiet hours, timezone, and strict deduplication.
    """
    del redis_client
    ref_utc = now_utc or datetime.now(UTC)
    settings_row = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    tz_name = resolve_settings_timezone(settings_row)
    now_local = ref_utc.astimezone(resolve_timezone(tz_name))
    today_str = now_local.date().isoformat()

    if not force and is_within_quiet_hours(settings_row, now_utc=ref_utc):
        return {
            "skipped": True,
            "reason": "quiet_hours",
            "timezone": tz_name,
            "createdNotifications": 0,
        }

    brief_enabled = bool(getattr(settings_row, "proactiveBriefingEnabled", True))
    overdue_enabled = bool(getattr(settings_row, "proactiveOverdueNudgeEnabled", True))
    job_followup_enabled = bool(getattr(settings_row, "proactiveJobFollowupEnabled", True))
    telegram_enabled = bool(getattr(settings_row, "proactiveTelegramEnabled", False))

    created = 0
    briefing = await build_daily_briefing_payload(db, now_utc=ref_utc)

    # 1. Daily morning briefing after configured local time
    if brief_enabled:
        bh, bm = parse_hhmm(getattr(settings_row, "proactiveBriefingTime", "08:30"), "08:30")
        now_min = now_local.hour * 60 + now_local.minute
        if force or now_min >= (bh * 60 + bm):
            _, was_created = await _upsert_notification(
                db,
                dedupe_key=f"proactive:daily_briefing:{today_str}",
                kind="daily_briefing",
                title=f"Daily Briefing · {today_str}",
                body=briefing["headline"],
                priority="normal",
                action_href="/today",
                source_type="proactive_briefing",
                metadata={"counts": briefing["counts"], "timezone": tz_name},
                send_telegram=telegram_enabled,
            )
            if was_created:
                created += 1

    # 2. Due reminders (dispatched once per reminder due window)
    due_reminders = (
        (
            await db.execute(
                select(Reminder)
                .where(
                    Reminder.isCompleted.is_(False),
                    Reminder.isPaused.is_(False),
                    Reminder.dueAt <= ref_utc,
                )
                .order_by(Reminder.dueAt.asc())
                .limit(20)
            )
        )
        .scalars()
        .all()
    )
    for rem in due_reminders:
        due_bucket = rem.dueAt.strftime("%Y%m%d%H%M") if rem.dueAt else today_str
        _, was_created = await _upsert_notification(
            db,
            dedupe_key=f"proactive:reminder:{rem.id}:{due_bucket}",
            kind="reminder_due",
            title=f"Reminder: {rem.title}",
            body=(
                rem.message
                or rem.rationale
                or f"Scheduled for {format_local_datetime(rem.dueAt, tz_name)}"
            ),
            priority="high",
            action_href="/life-os?tab=reminders",
            source_type="reminder",
            source_id=rem.id,
            send_telegram=telegram_enabled,
        )
        if was_created:
            rem.lastDispatchedAt = ref_utc
            created += 1

    # 3. Overdue task summary nudge (once per local day)
    if overdue_enabled and briefing["counts"]["overdueTasks"] > 0:
        overdue_titles = ", ".join(item["title"] for item in briefing["overdue"][:3])
        _, was_created = await _upsert_notification(
            db,
            dedupe_key=f"proactive:overdue_nudge:{today_str}",
            kind="overdue_summary",
            title=f"{briefing['counts']['overdueTasks']} Overdue Task(s)",
            body=f"Still open past due time: {overdue_titles}. Say 'reschedule the first one to tomorrow morning' or review in Life OS.",
            priority="normal",
            action_href="/life-os?tab=tasks",
            source_type="tasks",
            send_telegram=False,
        )
        if was_created:
            created += 1

    # 4. Due job application follow-up nudges (deduped by application + date)
    if job_followup_enabled:
        due_apps = (
            (
                await db.execute(
                    select(JobApplication)
                    .where(*owned(JobApplication))
                    .where(
                        JobApplication.status.in_(["submitted", "interview"]),
                        JobApplication.followUpAt.is_not(None),
                        JobApplication.followUpAt <= ref_utc,
                    )
                    .order_by(JobApplication.followUpAt.asc())
                    .limit(15)
                )
            )
            .scalars()
            .all()
        )
        for app_row in due_apps:
            if app_row.lastFollowUpNotifiedAt and (
                ref_utc - app_row.lastFollowUpNotifiedAt
            ) < timedelta(hours=20):
                continue
            _, was_created = await _upsert_notification(
                db,
                dedupe_key=f"proactive:job_followup:{app_row.id}:{today_str}",
                kind="job_followup",
                title=f"Follow up: {app_row.role} @ {app_row.company}",
                body=f"Scheduled follow-up due ({format_local_datetime(app_row.followUpAt, tz_name)}). Current status: {app_row.status}.",
                priority="normal",
                action_href="/browser",
                source_type="job_application",
                source_id=app_row.id,
                send_telegram=telegram_enabled,
            )
            if was_created:
                app_row.lastFollowUpNotifiedAt = ref_utc
                created += 1

    await db.commit()
    return {
        "skipped": False,
        "timezone": tz_name,
        "createdNotifications": created,
        "briefing": briefing,
    }


async def list_recent_notifications(db: AsyncSession, *, limit: int = 30) -> list[dict[str, Any]]:
    """Return active/recent notifications ordered newest-first."""
    rows = (
        (
            await db.execute(
                select(JarvisNotification)
                .where(*owned(JarvisNotification))
                .where(JarvisNotification.webDismissedAt.is_(None))
                .order_by(desc(JarvisNotification.createdAt))
                .limit(max(1, min(100, limit)))
            )
        )
        .scalars()
        .all()
    )
    return [
        {
            "id": n.id,
            "dedupeKey": n.dedupeKey,
            "kind": n.kind,
            "title": n.title,
            "body": n.body,
            "priority": n.priority,
            "actionHref": n.actionHref,
            "sourceType": n.sourceType,
            "sourceId": n.sourceId,
            "aiGenerated": n.aiGenerated,
            "webReadAt": n.webReadAt.isoformat() if n.webReadAt else None,
            "createdAt": n.createdAt.isoformat() if n.createdAt else None,
        }
        for n in rows
    ]
