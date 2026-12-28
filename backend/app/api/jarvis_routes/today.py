"""JARVIS today."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter
from sqlalchemy import desc, func, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import owned, resolve_account_scope
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import (
    GmailTriageItem,
    JarvisProposal,
    JarvisSettings,
)
from app.db.models.life_os import (
    JarvisTask,
    Reminder,
    ScheduleWindow,
)
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill
from app.services.datetime_parser import local_day_bounds_utc, resolve_settings_timezone
from app.services.gmail_monitor import inbox_query, serialize_triage_item
from app.services.telemetry_bus import (
    load_recent_snapshot,
)
from app.services.today_metrics import today_metrics
from app.services.tool_registry import build_connected_tools_snapshot

router = APIRouter()


@router.get("/today")
async def get_today_overview(
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Return unified scoped Today Neural Core snapshot (pulse, routines, tools, orbit, telemetry)."""
    scope = resolve_account_scope(admin)
    settings_row = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    tz_name = resolve_settings_timezone(settings_row)
    now_local, start, end = local_day_bounds_utc(datetime.now(UTC), tz_name=tz_name)
    today_date = now_local.date()
    month_start = now_local.replace(day=1, hour=0, minute=0, second=0, microsecond=0).astimezone(
        UTC
    )
    due = JarvisTask.dueDate
    pending = JarvisTask.status.not_in(("done", "completed", "cancelled", "canceled"))
    reminder_count = (
        select(func.count(Reminder.id))
        .where(
            Reminder.isCompleted.is_(False),
            Reminder.isPaused.is_(False),
            Reminder.dueAt >= start,
            Reminder.dueAt < end,
            *owned(Reminder, scope),
        )
        .scalar_subquery()
    )
    counts = await db.execute(
        select(
            func.count(JarvisTask.id).label("task_total"),
            func.count().filter(JarvisTask.status.in_(("done", "completed"))),
            func.count().filter(pending, due < start),
            func.count().filter(pending, due >= start, due < end),
            func.count().filter(pending, due >= end, due < end + timedelta(days=2)),
            reminder_count,
        ).where(*owned(JarvisTask, scope))
    )
    tasks_total, tasks_done, overdue, due_today, upcoming, reminders = counts.one()

    metrics = (await db.execute(today_metrics(today_date, month_start, scope=scope))).one()
    (
        habits_total,
        habits_done,
        budget_count,
        budget_limit_paise,
        month_spent_paise,
        active_memories,
        indexed_notes,
    ) = map(int, metrics)

    pending_now = datetime.now(UTC)
    pending_proposals_rows = (
        (
            await db.execute(
                select(JarvisProposal)
                .where(
                    JarvisProposal.tenantId == scope.tenant_id,
                    JarvisProposal.ownerId == scope.owner_id,
                    JarvisProposal.status == "pending",
                    (JarvisProposal.expiresAt.is_(None) | (JarvisProposal.expiresAt > pending_now)),
                )
                .order_by(desc(JarvisProposal.createdAt))
            )
        )
        .scalars()
        .all()
    )

    schedules = (
        (
            await db.execute(
                select(ScheduleWindow).where(
                    ScheduleWindow.isActive.is_(True),
                    *owned(ScheduleWindow, scope),
                )
            )
        )
        .scalars()
        .all()
    )
    routines: list[dict[str, Any]] = [
        {
            "id": "sys-storage-guard",
            "name": "Storage Guard",
            "timeIst": "02:15",
            "kind": "system",
            "isSystem": True,
            "skillSlug": None,
            "lastRunAt": None,
            "lastRunStatus": None,
        },
        {
            "id": "sys-memory-compactor",
            "name": "Memory Compactor",
            "timeIst": "02:30",
            "kind": "system",
            "isSystem": True,
            "skillSlug": None,
            "lastRunAt": None,
            "lastRunStatus": None,
        },
        {
            "id": "sys-b2-backup",
            "name": "Nightly B2 Backup",
            "timeIst": "03:30",
            "kind": "system",
            "isSystem": True,
            "skillSlug": None,
            "lastRunAt": None,
            "lastRunStatus": None,
        },
    ]
    for sch in schedules:
        routines.append(
            {
                "id": sch.id,
                "name": sch.name,
                "timeIst": sch.startTime,
                "kind": sch.kind,
                "isSystem": False,
                "skillSlug": sch.skillSlug,
                "lastRunAt": sch.lastRunAt.isoformat() if sch.lastRunAt else None,
                "lastRunStatus": sch.lastRunStatus,
            }
        )
    routines.sort(key=lambda r: r["timeIst"])

    pinned_skills = (
        (
            await db.execute(
                select(JarvisSkill)
                .where(*owned(JarvisSkill, scope), JarvisSkill.isPinnedToDeck.is_(True))
                .order_by(JarvisSkill.createdAt.desc())
                .limit(12)
            )
        )
        .scalars()
        .all()
    )
    active_resume = (
        await db.execute(
            select(ResumeDocument)
            .where(
                ResumeDocument.isActive.is_(True),
                ResumeDocument.tenantId == scope.tenant_id,
                ResumeDocument.ownerId == scope.owner_id,
            )
            .order_by(ResumeDocument.version.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    recent_artifacts = (
        (
            await db.execute(
                select(JarvisArtifact)
                .where(
                    JarvisArtifact.tenantId == scope.tenant_id,
                    JarvisArtifact.ownerId == scope.owner_id,
                    JarvisArtifact.isArchived.is_(False),
                )
                .order_by(desc(JarvisArtifact.createdAt))
                .limit(6)
            )
        )
        .scalars()
        .all()
    )

    tools_snapshot = await build_connected_tools_snapshot(db, scope=scope)
    telemetry_snapshot = await load_recent_snapshot(db, limit_events=40, scope=scope)

    orbit_items: list[dict[str, Any]] = [
        {
            "id": "vault",
            "label": "Vault",
            "title": "Obsidian Vault",
            "category": "Knowledge",
            "description": f"{indexed_notes} indexed Markdown notes with wikilinks & watchdog.",
            "href": "/obsidian",
            "toolId": "obsidian",
            "actionKind": "vault_sync",
            "branches": [
                {"label": "Index", "items": [f"{indexed_notes} notes", "Watchdog live"]},
                {"label": "Tools", "items": ["Capture thought", "Daily journal", "Search"]},
                {"label": "Links", "items": ["Brain graph", "Obsidian viewer"]},
            ],
        },
        {
            "id": "brain",
            "label": "Brain",
            "title": "Memory & RAG Graph",
            "category": "Memory",
            "description": f"{active_memories} active memories with pgvector + FTS hybrid links.",
            "href": "/brain",
            "toolId": "brain_rag",
            "actionKind": "brain_compact",
            "branches": [
                {"label": "Vectors", "items": [f"{active_memories} active", "gemini-embedding-2"]},
                {"label": "Edges", "items": ["Provenance refs", "Wikilinks", "Cosine >= 0.74"]},
                {"label": "Actions", "items": ["Explore graph", "Test retrieval"]},
            ],
        },
        {
            "id": "tasks",
            "label": "Tasks",
            "title": "Life OS & Routines",
            "category": "Operations",
            "description": f"{tasks_done}/{tasks_total} tasks complete · {habits_done}/{habits_total} habits today.",
            "href": "/life-os",
            "toolId": "life_os",
            "actionKind": None,
            "branches": [
                {
                    "label": "Today",
                    "items": [
                        f"{tasks_total - tasks_done} open tasks",
                        f"{habits_total} habits",
                    ],
                },
                {"label": "Routines", "items": [f"{len(routines)} scheduled IST"]},
                {"label": "Workspace", "items": ["Open Life OS"]},
            ],
        },
        {
            "id": "money",
            "label": "Money",
            "title": "Finance & Approvals",
            "category": "Finance",
            "description": f"{len(pending_proposals_rows)} pending proposals · ₹{month_spent_paise / 100:,.0f} spent this month.",
            "href": "/life-os",
            "toolId": "finance",
            "actionKind": None,
            "branches": [
                {
                    "label": "Month",
                    "items": [f"₹{month_spent_paise / 100:,.0f} spent", f"{budget_count} budgets"],
                },
                {
                    "label": "Guard",
                    "items": [f"{len(pending_proposals_rows)} pending", "24h expiry"],
                },
                {"label": "Ledger", "items": ["Proposal-gated writes"]},
            ],
        },
        {
            "id": "browser",
            "label": "Browser",
            "title": "Browser Automation",
            "category": "Execution",
            "description": "Playwright / cloud browser sessions & site health checks.",
            "href": "/browser",
            "toolId": "browser",
            "actionKind": None,
            "branches": [
                {"label": "Runtime", "items": ["CDP & Cloud providers", "SSRF guarded"]},
                {"label": "Vault", "items": ["Encrypted cookies", "Submit gated"]},
                {"label": "Console", "items": ["Open Browser Dock"]},
            ],
        },
        {
            "id": "resume",
            "label": "Resume",
            "title": f"Resume v{active_resume.version}" if active_resume else "Resume Studio",
            "category": "Career",
            "description": "Active portfolio resume synced with CMS and Recruiter AI.",
            "href": "/recruiter",
            "toolId": "providers",
            "actionKind": None,
            "branches": [
                {
                    "label": "Version",
                    "items": [
                        f"v{active_resume.version} active" if active_resume else "No active PDF"
                    ],
                },
                {"label": "Used By", "items": ["Recruiter AI", "Portfolio download"]},
                {"label": "Manage", "items": ["Test Recruiter AI"]},
            ],
        },
        {
            "id": "google",
            "label": "Google",
            "title": "Google Workspace",
            "category": "Integrations",
            "description": (
                f"Connected as {settings_row.googleConnectedEmail}"
                if settings_row and settings_row.googleConnectedEmail
                else "Google SSO, Calendar & Tasks sync."
            ),
            "href": "/settings",
            "toolId": "google",
            "actionKind": None,
            "branches": [
                {
                    "label": "Account",
                    "items": [
                        settings_row.googleConnectedEmail
                        if settings_row and settings_row.googleConnectedEmail
                        else "SSO OAuth"
                    ],
                },
                {"label": "Sync", "items": ["Tasks two-way", "Calendar ID"]},
                {"label": "Config", "items": ["Open Settings"]},
            ],
        },
        {
            "id": "telegram",
            "label": "Telegram",
            "title": "Telegram Channel",
            "category": "Channels",
            "description": "Bot webhook & outbound briefings to your personal chat.",
            "href": "/settings",
            "toolId": "telegram",
            "actionKind": None,
            "branches": [
                {"label": "Transport", "items": ["Bot API", "Webhook secret"]},
                {"label": "Alerts", "items": ["Briefings", "Approvals"]},
                {"label": "Status", "items": ["Check settings"]},
            ],
        },
        {
            "id": "skills",
            "label": "Skills",
            "title": "Skills & Artifacts",
            "category": "Automation",
            "description": f"{len(pinned_skills)} pinned skills · {len(recent_artifacts)} recent artifacts.",
            "href": "/skills",
            "toolId": "skills",
            "actionKind": None,
            "branches": [
                {
                    "label": "Pinned",
                    "items": [s.name for s in pinned_skills[:3]] or ["No pinned skills"],
                },
                {
                    "label": "Outputs",
                    "items": [a.title[:26] for a in recent_artifacts[:3]] or ["No artifacts yet"],
                },
                {"label": "Studio", "items": ["Open Skills"]},
            ],
        },
        {
            "id": "models",
            "label": "Models",
            "title": "AI & Search Providers",
            "category": "Compute",
            "description": "Configured LLM, embedding, voice, and web search keys.",
            "href": "/settings",
            "toolId": "providers",
            "actionKind": None,
            "branches": [
                {"label": "Models", "items": ["Gemini Flash", "Groq / OpenRouter"]},
                {"label": "Embeddings", "items": ["gemini-embedding-2 768d"]},
                {"label": "Search", "items": ["Firecrawl web"]},
            ],
        },
        {
            "id": "backup",
            "label": "Backup",
            "title": "B2 Storage & Neon DR",
            "category": "Infrastructure",
            "description": "Nightly 02:15 storage guard & 03:30 Backblaze B2 / Neon DR.",
            "href": "/settings",
            "toolId": "backup_infra",
            "actionKind": None,
            "branches": [
                {"label": "Schedule", "items": ["02:15 Storage Guard", "03:30 B2 Backup"]},
                {"label": "Policy", "items": ["<= 1 GB Postgres cap"]},
                {"label": "Target", "items": ["Backblaze B2", "Neon DR"]},
            ],
        },
    ]

    generated_at = datetime.now(UTC).isoformat()
    cards = {
        "tasks": {
            "status": "empty" if tasks_total == 0 else "ok",
            "freshness": generated_at,
            "href": "/life-os",
        },
        "habits": {
            "status": "empty" if habits_total == 0 else "ok",
            "freshness": generated_at,
            "href": "/life-os",
        },
        "budget": {
            "status": "empty" if budget_limit_paise <= 0 else "ok",
            "freshness": generated_at,
            "href": "/life-os",
        },
        "memory": {
            "status": "empty" if active_memories == 0 else "ok",
            "freshness": generated_at,
            "href": "/brain",
        },
        "gmail": {
            "status": ("ok" if settings_row and settings_row.googleConnectedEmail else "empty"),
            "freshness": generated_at,
            "href": "/mail",
        },
    }

    return {
        "generatedAt": generated_at,
        "cards": cards,
        "assistantName": settings_row.assistantName if settings_row else "JARVIS",
        "timezones": (
            settings_row.dashboardTimezonesJson
            if settings_row and isinstance(settings_row.dashboardTimezonesJson, list)
            else ["Asia/Kolkata", "America/Los_Angeles", "America/New_York"]
        ),
        "briefing": {
            "day": today_date.isoformat(),
            "timezone": tz_name,
            "overdue": overdue,
            "dueToday": due_today,
            "upcoming": upcoming,
            "reminders": reminders,
        },
        "pulse": {
            "tasks": {"completed": tasks_done, "total": tasks_total},
            "habits": {"completed": habits_done, "total": habits_total},
            "budget": {
                "spentPaise": month_spent_paise,
                "limitPaise": budget_limit_paise,
                "percent": (
                    min(100, round(month_spent_paise / budget_limit_paise * 100))
                    if budget_limit_paise > 0
                    else 0
                ),
            },
            "memory": {
                "activeMemories": active_memories,
                "indexedNotes": indexed_notes,
                "pendingProposals": len(pending_proposals_rows),
            },
        },
        "routines": routines,
        "tools": tools_snapshot,
        "skills": [
            {
                "id": s.id,
                "slug": s.slug,
                "name": s.name,
                "category": s.category,
                "description": s.description,
                "lastRunAt": s.lastRunAt.isoformat() if s.lastRunAt else None,
                "lastRunStatus": s.lastRunStatus,
            }
            for s in pinned_skills
        ],
        "pendingProposals": [
            {
                "id": p.id,
                "source": p.source,
                "kind": p.kind,
                "summary": p.summary,
                "payload": p.payload,
                "payloadHash": p.payloadHash,
                "revision": p.revision,
                "status": p.status,
                "expiresAt": p.expiresAt.isoformat() if p.expiresAt else None,
                "createdAt": p.createdAt.isoformat() if p.createdAt else None,
            }
            for p in pending_proposals_rows
        ],
        "gmailAttention": [
            serialize_triage_item(g)
            for g in (
                await db.execute(
                    inbox_query(scope)
                    .where(
                        GmailTriageItem.requiresAttention.is_(True),
                        GmailTriageItem.status == "unread",
                    )
                    .order_by(desc(GmailTriageItem.receivedAt))
                    .limit(6)
                )
            )
            .scalars()
            .all()
        ],
        "orbitItems": orbit_items,
        "telemetry": telemetry_snapshot,
    }
