"""
File: tool_registry.py
Description: Unified Connected Tools & Integrations Registry for JARVIS Today HUD.
             Inspects real configuration, DB state, and active/today execution metrics.

Responsibilities:
    - Enumerate all JARVIS connectors & individual callable tools.
    - Map each connector to a Neural Core brain region and human-readable orbit node.
    - Compute real-time health (`connected`, `degraded`, `unconfigured`, `running`),
      active run counts, 24h run counts, and last run status.

Dependencies:
    - sqlalchemy
    - pathlib

Used by:
    - backend/app/api/jarvis.py

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import asyncio
import os
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import AccountScope, owned, resolve_account_scope
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    JarvisExecutionRun,
    JarvisProposal,
    JarvisSettings,
    JarvisToolCallEvent,
    KnowledgeEmbedding,
    SessionVaultEntry,
    SiteConnection,
)
from app.db.models.life_os import (
    FinanceBudget,
    HabitDefinition,
    JarvisTask,
    LifeGoal,
    ScheduleWindow,
)
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.models.platform import TelegramLink
from app.db.models.skills_artifacts import JarvisArtifact
from app.services.secrets import get_secret_status_map
from app.services.skill_queries import count_owned_skills


async def build_connected_tools_snapshot(
    db: AsyncSession, *, scope: AccountScope | None = None
) -> dict[str, Any]:
    """Build real-time status & run telemetry for every JARVIS tool connector."""

    active_scope = scope or resolve_account_scope()
    settings = get_settings()
    now = datetime.now(UTC)
    day_start = now - timedelta(hours=24)

    secrets_map = await get_secret_status_map(
        db,
        [
            "gemini",
            "groq",
            "mistral",
            "openrouter",
            "openai",
            "anthropic",
            "deepseek",
            "nvidia",
            "firecrawl",
            "tavily",
            "google_places",
            "murf",
            "telegram_bot",
            "telegram_chat",
            "b2_bucket",
            "b2_key_id",
            "google_client_id",
            "google_client_secret",
            "browserless_token",
            "kernel_api_key",
            "anchor_api_key",
        ],
    )

    jarvis_settings = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings, active_scope)))
    ).scalar_one_or_none()

    # Counts from DB
    notes_count = int((await db.execute(select(func.count(ObsidianNoteIndex.id)))).scalar() or 0)
    memories_count = int(
        (
            await db.execute(
                select(func.count(KnowledgeEmbedding.id)).where(
                    KnowledgeEmbedding.isActive.is_(True)
                )
            )
        ).scalar()
        or 0
    )
    tasks_open = int(
        (
            await db.execute(
                select(func.count(JarvisTask.id)).where(JarvisTask.status != "completed")
            )
        ).scalar()
        or 0
    )
    goals_active = int(
        (
            await db.execute(select(func.count(LifeGoal.id)).where(LifeGoal.status == "active"))
        ).scalar()
        or 0
    )
    habits_active = int(
        (
            await db.execute(
                select(func.count(HabitDefinition.id)).where(HabitDefinition.isActive.is_(True))
            )
        ).scalar()
        or 0
    )
    schedules_active = int(
        (
            await db.execute(
                select(func.count(ScheduleWindow.id)).where(ScheduleWindow.isActive.is_(True))
            )
        ).scalar()
        or 0
    )
    budgets_count = int((await db.execute(select(func.count(FinanceBudget.id)))).scalar() or 0)
    pending_proposals = int(
        (
            await db.execute(
                select(func.count(JarvisProposal.id)).where(JarvisProposal.status == "pending")
            )
        ).scalar()
        or 0
    )
    skills_count = await count_owned_skills(db)
    artifacts_count = int(
        (
            await db.execute(
                select(func.count(JarvisArtifact.id)).where(JarvisArtifact.isArchived.is_(False))
            )
        ).scalar()
        or 0
    )
    browser_providers = int(
        (
            await db.execute(
                select(func.count(BrowserProviderConfig.id)).where(
                    BrowserProviderConfig.enabled.is_(True)
                )
            )
        ).scalar()
        or 0
    )
    site_connections = int((await db.execute(select(func.count(SiteConnection.id)))).scalar() or 0)
    vault_cookies = int(
        (
            await db.execute(
                select(func.count(SessionVaultEntry.id)).where(
                    SessionVaultEntry.revokedAt.is_(None),
                    SessionVaultEntry.expiresAt > now,
                )
            )
        ).scalar()
        or 0
    )
    running_browser = int(
        (
            await db.execute(
                select(func.count(BrowserSession.id)).where(BrowserSession.status == "running")
            )
        ).scalar()
        or 0
    )

    # Active & 24h tool call telemetry grouped by toolId
    running_rows = (
        (
            await db.execute(
                select(JarvisToolCallEvent)
                .join(JarvisExecutionRun, JarvisExecutionRun.id == JarvisToolCallEvent.runId)
                .where(
                    JarvisExecutionRun.status == "running",
                    JarvisToolCallEvent.toolId.is_not(None),
                )
                .order_by(JarvisToolCallEvent.createdAt.desc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )
    active_by_tool: dict[str, JarvisToolCallEvent] = {}
    for ev in running_rows:
        if ev.toolId and ev.toolId not in active_by_tool:
            active_by_tool[ev.toolId] = ev

    recent_events = (
        (
            await db.execute(
                select(JarvisToolCallEvent)
                .where(
                    JarvisToolCallEvent.createdAt >= day_start,
                    JarvisToolCallEvent.toolId.is_not(None),
                )
                .order_by(JarvisToolCallEvent.createdAt.desc())
                .limit(500)
            )
        )
        .scalars()
        .all()
    )
    runs_today_by_tool: dict[str, int] = {}
    last_event_by_tool: dict[str, JarvisToolCallEvent] = {}
    for ev in recent_events:
        if not ev.toolId:
            continue
        if ev.eventType in ("tool_start", "tool_done", "vault_sync", "browser_step"):
            runs_today_by_tool[ev.toolId] = runs_today_by_tool.get(ev.toolId, 0) + 1
        if ev.toolId not in last_event_by_tool:
            last_event_by_tool[ev.toolId] = ev

    vault_exists = await asyncio.to_thread(os.path.isdir, settings.obsidian_vault_path)
    gemini_ready = secrets_map["gemini"]["configured"]
    groq_ready = secrets_map["groq"]["configured"]
    mistral_ready = secrets_map["mistral"]["configured"]
    openrouter_ready = secrets_map["openrouter"]["configured"]
    nvidia_ready = secrets_map["nvidia"]["configured"]
    firecrawl_ready = secrets_map["firecrawl"]["configured"]
    telegram_configured = (
        secrets_map["telegram_bot"]["configured"] and secrets_map["telegram_chat"]["configured"]
    )
    telegram_verified = False
    if telegram_configured:
        telegram_verified = (
            await db.scalar(
                select(func.count())
                .select_from(TelegramLink)
                .where(
                    TelegramLink.verifiedAt.is_not(None),
                    TelegramLink.revokedAt.is_(None),
                    *owned(TelegramLink, active_scope),
                )
            )
            or 0
        ) > 0
    telegram_ready = telegram_configured and telegram_verified
    google_oauth_ready = (
        secrets_map["google_client_id"]["configured"]
        and secrets_map["google_client_secret"]["configured"]
    )
    google_linked = bool(jarvis_settings and jarvis_settings.googleConnectedEmail)
    b2_ready = secrets_map["b2_bucket"]["configured"] and secrets_map["b2_key_id"]["configured"]
    neon_ready = bool(settings.neon_backup_url.strip())
    cloud_browser_ready = (
        secrets_map["browserless_token"]["configured"]
        or secrets_map["kernel_api_key"]["configured"]
        or secrets_map["anchor_api_key"]["configured"]
        or browser_providers > 0
    )

    raw_connectors: list[dict[str, Any]] = [
        {
            "id": "obsidian",
            "name": "Obsidian Vault & MCP",
            "category": "Knowledge",
            "regionId": "rag",
            "orbitId": "vault",
            "orbitLabel": "Vault",
            "baseStatus": "connected" if vault_exists else "degraded",
            "healthDetail": (
                f"{notes_count} indexed notes · watchdog active"
                if vault_exists
                else f"Vault dir not mounted ({settings.obsidian_vault_path})"
            ),
            "metricLabel": f"{notes_count} notes",
            "href": "/obsidian",
            "tools": [
                {"name": "search_obsidian_vault", "kind": "read", "approval": False},
                {"name": "capture_thought", "kind": "write", "approval": False},
                {"name": "append_daily_journal", "kind": "write", "approval": False},
                {"name": "save_research_report", "kind": "write", "approval": False},
                {"name": "sync_vault", "kind": "sync", "approval": False},
            ],
        },
        {
            "id": "brain_rag",
            "name": "Brain · Hybrid RAG",
            "category": "Memory",
            "regionId": "rag",
            "orbitId": "brain",
            "orbitLabel": "Brain",
            "baseStatus": "connected" if gemini_ready or memories_count > 0 else "degraded",
            "healthDetail": (
                f"{memories_count} active memories · "
                f"{'pgvector 768d + FTS' if gemini_ready else 'lexical FTS only (no GEMINI_API_KEY)'}"
            ),
            "metricLabel": f"{memories_count} nodes",
            "href": "/brain",
            "tools": [
                {"name": "hybrid_retrieve", "kind": "read", "approval": False},
                {"name": "add_memory", "kind": "write", "approval": False},
                {"name": "memory_compactor", "kind": "maintenance", "approval": False},
            ],
        },
        {
            "id": "life_os",
            "name": "Life OS Engine",
            "category": "Operations",
            "regionId": "ops",
            "orbitId": "tasks",
            "orbitLabel": "Tasks",
            "baseStatus": "connected",
            "healthDetail": (
                f"{tasks_open} open tasks · {habits_active} habits · "
                f"{goals_active} goals · {schedules_active} routines"
            ),
            "metricLabel": f"{tasks_open} open",
            "href": "/life-os",
            "tools": [
                {"name": "list_tasks", "kind": "read", "approval": False},
                {"name": "create_task", "kind": "write", "approval": False},
                {"name": "log_habit", "kind": "write", "approval": False},
                {"name": "create_reminder", "kind": "write", "approval": False},
                {"name": "run_schedule", "kind": "action", "approval": False},
            ],
        },
        {
            "id": "finance",
            "name": "Finance & Approvals",
            "category": "Finance",
            "regionId": "finance",
            "orbitId": "money",
            "orbitLabel": "Money",
            "baseStatus": "connected",
            "healthDetail": f"{budgets_count} budgets · {pending_proposals} pending approvals",
            "metricLabel": f"{pending_proposals} pending" if pending_proposals else "gated",
            "href": "/life-os",
            "tools": [
                {"name": "budget_summary", "kind": "read", "approval": False},
                {"name": "log_expense", "kind": "write", "approval": True},
                {"name": "decide_proposal", "kind": "approval", "approval": False},
            ],
        },
        {
            "id": "browser",
            "name": "Browser Automation",
            "category": "Execution",
            "regionId": "tools",
            "orbitId": "browser",
            "orbitLabel": "Browser",
            "baseStatus": (
                "running"
                if running_browser > 0
                else ("connected" if cloud_browser_ready else "unconfigured")
            ),
            "healthDetail": (
                f"{running_browser} active · {site_connections} sites · {vault_cookies} vault sessions"
            ),
            "metricLabel": f"{running_browser} live"
            if running_browser
            else f"{site_connections} sites",
            "href": "/browser",
            "tools": [
                {"name": "open_browser_session", "kind": "action", "approval": True},
                {"name": "site_health_check", "kind": "read", "approval": False},
            ],
        },
        {
            "id": "google",
            "name": "Google Workspace",
            "category": "Integrations",
            "regionId": "ops",
            "orbitId": "google",
            "orbitLabel": "Google",
            "baseStatus": (
                "connected"
                if google_linked
                else ("degraded" if google_oauth_ready else "unconfigured")
            ),
            "healthDetail": (
                f"Linked: {jarvis_settings.googleConnectedEmail}"
                if google_linked and jarvis_settings
                else (
                    "OAuth configured · link account via login"
                    if google_oauth_ready
                    else "GOOGLE_CLIENT_ID not set"
                )
            ),
            "metricLabel": "linked" if google_linked else "oauth",
            "href": "/settings",
            "tools": [
                {"name": "google_sso", "kind": "auth", "approval": False},
                {"name": "google_tasks_sync", "kind": "sync", "approval": False},
                {"name": "calendar_sync", "kind": "read", "approval": False},
            ],
        },
        {
            "id": "telegram",
            "name": "Telegram Bot",
            "category": "Channels",
            "regionId": "voice",
            "orbitId": "telegram",
            "orbitLabel": "Telegram",
            "baseStatus": (
                "connected"
                if telegram_ready
                else ("degraded" if telegram_configured else "unconfigured")
            ),
            "healthDetail": (
                "Bot token, chat ID, and verified private chat"
                if telegram_ready
                else (
                    "Configured, but the private chat is unverified. Check GET /api/telegram/status."
                    if telegram_configured
                    else "Set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID"
                )
            ),
            "metricLabel": (
                "bot ready" if telegram_ready else ("unverified" if telegram_configured else "off")
            ),
            "href": "/settings",
            "tools": [
                {"name": "send_telegram", "kind": "write", "approval": False},
                {"name": "telegram_status", "kind": "read", "approval": False},
            ],
        },
        {
            "id": "skills",
            "name": "Skills & Artifacts",
            "category": "Automation",
            "regionId": "planner",
            "orbitId": "skills",
            "orbitLabel": "Skills",
            "baseStatus": "connected",
            "healthDetail": f"{skills_count} skills · {artifacts_count} active artifacts",
            "metricLabel": f"{skills_count} skills",
            "href": "/skills",
            "tools": [
                {"name": "run_skill", "kind": "action", "approval": False},
                {"name": "create_artifact", "kind": "write", "approval": False},
            ],
        },
        {
            "id": "providers",
            "name": "AI & Web Search",
            "category": "Models",
            "regionId": "strategy",
            "orbitId": "models",
            "orbitLabel": "Models",
            "baseStatus": (
                "connected"
                if (gemini_ready or groq_ready or openrouter_ready or mistral_ready or nvidia_ready)
                else "unconfigured"
            ),
            "healthDetail": ", ".join(
                name
                for name, ok in [
                    ("Gemini", gemini_ready),
                    ("Groq", groq_ready),
                    ("NVIDIA", nvidia_ready),
                    ("Mistral", mistral_ready),
                    ("OpenRouter", openrouter_ready),
                    ("Firecrawl", firecrawl_ready),
                ]
                if ok
            )
            or "No LLM API keys configured (local deterministic fallback)",
            "metricLabel": (
                f"{sum([gemini_ready, groq_ready, nvidia_ready, mistral_ready, openrouter_ready, firecrawl_ready])} keys"
            ),
            "href": "/settings",
            "tools": [
                {"name": "llm_reason", "kind": "compute", "approval": False},
                {"name": "web_research", "kind": "read", "approval": False},
            ],
        },
        {
            "id": "backup_infra",
            "name": "B2 Storage & Neon DR",
            "category": "Infrastructure",
            "regionId": "tools",
            "orbitId": "backup",
            "orbitLabel": "Backup",
            "baseStatus": "connected" if b2_ready or neon_ready else "unconfigured",
            "healthDetail": (
                f"B2: {'ready' if b2_ready else 'off'} · Neon DR: {'ready' if neon_ready else 'off'}"
            ),
            "metricLabel": "DR ready" if (b2_ready and neon_ready) else "local",
            "href": "/settings",
            "tools": [
                {"name": "storage_guard", "kind": "maintenance", "approval": False},
                {"name": "nightly_b2_backup", "kind": "backup", "approval": False},
            ],
        },
    ]

    connectors: list[dict[str, Any]] = []
    for item in raw_connectors:
        cid = item["id"]
        active_ev = active_by_tool.get(cid)
        last_ev = last_event_by_tool.get(cid)
        is_running = active_ev is not None or item["baseStatus"] == "running"
        status = "running" if is_running else item["baseStatus"]
        connectors.append(
            {
                **item,
                "status": status,
                "isRunning": is_running,
                "activeToolName": active_ev.toolName if active_ev else None,
                "activeSummary": active_ev.summary if active_ev else None,
                "runsToday": runs_today_by_tool.get(cid, 0),
                "lastRunAt": last_ev.createdAt.isoformat() if last_ev else None,
                "lastRunStatus": last_ev.status if last_ev else None,
                "lastSummary": last_ev.summary if last_ev else None,
            }
        )

    return {
        "connectors": connectors,
        "summary": {
            "total": len(connectors),
            "connected": sum(1 for c in connectors if c["status"] in ("connected", "running")),
            "running": sum(1 for c in connectors if c["isRunning"]),
            "degraded": sum(1 for c in connectors if c["status"] == "degraded"),
            "unconfigured": sum(1 for c in connectors if c["status"] == "unconfigured"),
            "runsTodayTotal": sum(c["runsToday"] for c in connectors),
        },
    }
