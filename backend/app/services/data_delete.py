"""Owner-only preview and selective delete of personal JARVIS data."""

from __future__ import annotations

import contextlib
import logging
from typing import Any

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import (
    AccountScope,
    owned,
    owned_or_legacy_owner,
    redis_delete,
    resolve_account_scope,
    scope_redis_key,
    tenant_redis_key,
)
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    BrowserSiteConfig,
    CandidateApplyProfile,
    GmailTriageItem,
    JarvisChatSession,
    JarvisExecutionRun,
    JarvisMessage,
    JarvisProposal,
    JarvisToolCallEvent,
    JobApplication,
    KnowledgeEmbedding,
    MemoryTombstone,
    PersonaConfig,
    SessionVaultEntry,
    SiteConnection,
)
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisNotification,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    Reminder,
    ScheduleWindow,
    TaskDependency,
    TaskSubtask,
    WorkspaceProject,
)
from app.db.models.skills_artifacts import (
    EvaluationResult,
    JarvisArtifact,
    JarvisSkill,
    JarvisSkillRun,
    LearningEpisode,
    SkillVersion,
)
from app.services.b2_storage import delete_b2_object, resolve_b2_settings


def _life_owner_filter(model: Any, scope: AccountScope) -> tuple[Any, ...]:
    """Match legacy NULL owner rows only for the primary `default` owner, never across tenants/users."""
    if scope.owner_id == "default":
        return owned_or_legacy_owner(model, scope)
    return owned(model, scope)


logger = logging.getLogger(__name__)

CONFIRMATION_PHRASE = "DELETE MY DATA"
DEFAULT_PERSONA_PROMPT = "You are JARVIS."

DATA_CATEGORIES: dict[str, str] = {
    "chat": "Chat sessions, messages, proposals, and execution runs",
    "brain": "Brain memories, embeddings, and related uploaded documents",
    "lifeOs": "Life OS areas, goals, projects, tasks, habits, finance, and reminders",
    "gmail": "Cached Gmail triage items",
    "skills": "Skills, skill runs, and artifacts",
    "browser": "Browser sessions, site configs, and cookie vault",
    "career": "Job applications and candidate apply profile",
    "persona": "Persona history, then restore the default persona",
}


def _scope_pair(model: Any, scope: AccountScope) -> tuple[Any, Any]:
    return (model.tenantId == scope.tenant_id, model.ownerId == scope.owner_id)


async def _count(db: AsyncSession, model: Any, *filters: Any) -> int:
    result = await db.execute(select(func.count()).select_from(model).where(*filters))
    return int(result.scalar() or 0)


async def _delete(db: AsyncSession, model: Any, *filters: Any) -> int:
    result = await db.execute(delete(model).where(*filters))
    return int(result.rowcount or 0)


async def _ids(db: AsyncSession, column: Any, *filters: Any) -> list[str]:
    rows = (await db.execute(select(column).where(*filters))).scalars().all()
    return [str(row) for row in rows if row]


async def preview_personal_data(
    db: AsyncSession,
    admin: Any | None = None,
) -> dict[str, Any]:
    """Return live row counts for each deletable category."""
    scope = resolve_account_scope(admin)
    chat_sessions = await _ids(db, JarvisChatSession.id, *_scope_pair(JarvisChatSession, scope))
    chat_count = len(chat_sessions)
    if chat_sessions:
        chat_count += await _count(db, JarvisMessage, JarvisMessage.sessionId.in_(chat_sessions))
    if scope.owner_id == "default":
        chat_count += await _count(db, JarvisMessage, JarvisMessage.sessionId.is_(None))
    chat_count += await _count(db, JarvisProposal, *_scope_pair(JarvisProposal, scope))
    chat_count += await _count(db, JarvisExecutionRun, *_scope_pair(JarvisExecutionRun, scope))

    skill_ids = await _ids(db, JarvisSkill.id, *owned(JarvisSkill, scope))
    skill_count = len(skill_ids)
    if skill_ids:
        skill_count += await _count(db, JarvisSkillRun, JarvisSkillRun.skillId.in_(skill_ids))
    skill_count += await _count(db, JarvisArtifact, *_scope_pair(JarvisArtifact, scope))

    task_ids = await _ids(db, JarvisTask.id, *_life_owner_filter(JarvisTask, scope))
    life_count = (
        await _count(db, LifeArea, *_life_owner_filter(LifeArea, scope))
        + await _count(db, LifeGoal, *_life_owner_filter(LifeGoal, scope))
        + await _count(db, WorkspaceProject, *_life_owner_filter(WorkspaceProject, scope))
        + len(task_ids)
        + await _count(db, HabitDefinition, *_life_owner_filter(HabitDefinition, scope))
        + await _count(db, HabitLog, *_life_owner_filter(HabitLog, scope))
        + await _count(db, FinanceBudget, *_life_owner_filter(FinanceBudget, scope))
        + await _count(db, FinanceEntry, *_life_owner_filter(FinanceEntry, scope))
        + await _count(db, RecurringCommitment, *_life_owner_filter(RecurringCommitment, scope))
        + await _count(db, ScheduleWindow, *_life_owner_filter(ScheduleWindow, scope))
        + await _count(db, Reminder, *_life_owner_filter(Reminder, scope))
        + await _count(db, JarvisNotification, *_life_owner_filter(JarvisNotification, scope))
    )
    if task_ids:
        life_count += await _count(db, TaskSubtask, TaskSubtask.taskId.in_(task_ids))
        life_count += await _count(
            db,
            TaskDependency,
            TaskDependency.tenantId == scope.tenant_id,
            TaskDependency.ownerId == scope.owner_id,
        )

    counts = {
        "chat": chat_count,
        "brain": (
            await _count(db, KnowledgeEmbedding, *_scope_pair(KnowledgeEmbedding, scope))
            + await _count(db, MemoryTombstone, *_scope_pair(MemoryTombstone, scope))
        ),
        "lifeOs": life_count,
        "gmail": await _count(db, GmailTriageItem, *owned(GmailTriageItem, scope)),
        "skills": skill_count,
        "browser": (
            await _count(db, BrowserSession, *owned(BrowserSession, scope))
            + await _count(db, BrowserSiteConfig, *owned(BrowserSiteConfig, scope))
            + await _count(db, SessionVaultEntry, *owned(SessionVaultEntry, scope))
            + await _count(db, SiteConnection, *owned(SiteConnection, scope))
        ),
        "career": (
            await _count(db, JobApplication, *owned(JobApplication, scope))
            + await _count(db, CandidateApplyProfile, *owned(CandidateApplyProfile, scope))
        ),
        "persona": await _count(db, PersonaConfig, *owned(PersonaConfig, scope)),
    }
    return {
        "categories": [
            {
                "id": category_id,
                "label": label,
                "count": counts[category_id],
            }
            for category_id, label in DATA_CATEGORIES.items()
        ],
        "confirmationPhrase": CONFIRMATION_PHRASE,
        "kept": [
            "Login and admin auth",
            "API keys and Google OAuth tokens",
            "JARVIS and app settings",
            "Public portfolio CMS",
            "Obsidian vault Markdown and note index",
        ],
    }


async def _collect_b2_keys(
    db: AsyncSession,
    scope: AccountScope,
    categories: set[str],
) -> list[str]:
    keys: list[str] = []
    if "brain" in categories:
        rows = (
            await db.execute(
                select(KnowledgeEmbedding.b2ObjectKey).where(
                    *_scope_pair(KnowledgeEmbedding, scope),
                    KnowledgeEmbedding.b2ObjectKey.is_not(None),
                )
            )
        ).scalars()
        keys.extend(str(key) for key in rows if key)
    if "skills" in categories:
        rows = (
            await db.execute(
                select(JarvisArtifact.b2ObjectKey).where(
                    *_scope_pair(JarvisArtifact, scope),
                    JarvisArtifact.b2ObjectKey.is_not(None),
                )
            )
        ).scalars()
        keys.extend(str(key) for key in rows if key)
    if "browser" in categories:
        sessions = (
            await db.execute(
                select(BrowserSession.proofKey, BrowserSession.lastScreenshotKey).where(
                    *owned(BrowserSession, scope)
                )
            )
        ).all()
        for proof_key, screenshot_key in sessions:
            if proof_key:
                keys.append(str(proof_key))
            if screenshot_key:
                keys.append(str(screenshot_key))
    return keys


async def _delete_chat(db: AsyncSession, scope: AccountScope) -> dict[str, int]:
    session_ids = await _ids(db, JarvisChatSession.id, *_scope_pair(JarvisChatSession, scope))
    run_ids = await _ids(db, JarvisExecutionRun.id, *_scope_pair(JarvisExecutionRun, scope))
    deleted = {
        "messages": 0,
        "toolEvents": 0,
        "runs": 0,
        "proposals": 0,
        "sessions": 0,
    }
    if session_ids:
        deleted["messages"] += await _delete(
            db, JarvisMessage, JarvisMessage.sessionId.in_(session_ids)
        )
    if scope.owner_id == "default":
        deleted["messages"] += await _delete(db, JarvisMessage, JarvisMessage.sessionId.is_(None))
    if run_ids:
        deleted["toolEvents"] = await _delete(
            db, JarvisToolCallEvent, JarvisToolCallEvent.runId.in_(run_ids)
        )
    deleted["runs"] = await _delete(db, JarvisExecutionRun, *_scope_pair(JarvisExecutionRun, scope))
    deleted["proposals"] = await _delete(db, JarvisProposal, *_scope_pair(JarvisProposal, scope))
    deleted["sessions"] = await _delete(
        db, JarvisChatSession, *_scope_pair(JarvisChatSession, scope)
    )
    return deleted


async def _delete_brain(db: AsyncSession, scope: AccountScope) -> dict[str, int]:
    summaries = await db.execute(
        update(JarvisChatSession)
        .where(*_scope_pair(JarvisChatSession, scope))
        .values(summaryText=None, summaryUpToCreatedAt=None)
    )
    return {
        "embeddings": await _delete(
            db, KnowledgeEmbedding, *_scope_pair(KnowledgeEmbedding, scope)
        ),
        "tombstones": await _delete(db, MemoryTombstone, *_scope_pair(MemoryTombstone, scope)),
        "summariesCleared": int(summaries.rowcount or 0),
    }


async def _delete_life_os(db: AsyncSession, scope: AccountScope) -> dict[str, int]:
    task_ids = await _ids(db, JarvisTask.id, *_life_owner_filter(JarvisTask, scope))
    dep_owner_clause = (
        or_(TaskDependency.ownerId == scope.owner_id, TaskDependency.ownerId.is_(None))
        if scope.owner_id == "default"
        else TaskDependency.ownerId == scope.owner_id
    )
    deleted = {
        "dependencies": await _delete(
            db,
            TaskDependency,
            TaskDependency.tenantId == scope.tenant_id,
            dep_owner_clause,
        ),
        "subtasks": 0,
        "tasks": 0,
        "habitLogs": await _delete(db, HabitLog, *_life_owner_filter(HabitLog, scope)),
        "habits": await _delete(db, HabitDefinition, *_life_owner_filter(HabitDefinition, scope)),
        "ledger": await _delete(db, FinanceEntry, *_life_owner_filter(FinanceEntry, scope)),
        "budgets": await _delete(db, FinanceBudget, *_life_owner_filter(FinanceBudget, scope)),
        "commitments": await _delete(
            db, RecurringCommitment, *_life_owner_filter(RecurringCommitment, scope)
        ),
        "reminders": await _delete(db, Reminder, *_life_owner_filter(Reminder, scope)),
        "notifications": await _delete(
            db, JarvisNotification, *_life_owner_filter(JarvisNotification, scope)
        ),
        "schedules": await _delete(db, ScheduleWindow, *_life_owner_filter(ScheduleWindow, scope)),
        "projects": 0,
        "goals": 0,
        "areas": 0,
    }
    if task_ids:
        deleted["subtasks"] = await _delete(db, TaskSubtask, TaskSubtask.taskId.in_(task_ids))
        deleted["dependencies"] += await _delete(
            db, TaskDependency, TaskDependency.taskId.in_(task_ids)
        )
    deleted["tasks"] = await _delete(db, JarvisTask, *_life_owner_filter(JarvisTask, scope))
    deleted["projects"] = await _delete(
        db, WorkspaceProject, *_life_owner_filter(WorkspaceProject, scope)
    )
    deleted["goals"] = await _delete(db, LifeGoal, *_life_owner_filter(LifeGoal, scope))
    deleted["areas"] = await _delete(db, LifeArea, *_life_owner_filter(LifeArea, scope))
    return deleted


async def _delete_skills(db: AsyncSession, scope: AccountScope) -> dict[str, int]:
    skill_ids = await _ids(db, JarvisSkill.id, *owned(JarvisSkill, scope))
    runs = 0
    versions = 0
    if skill_ids:
        runs = await _delete(db, JarvisSkillRun, JarvisSkillRun.skillId.in_(skill_ids))
        versions = await _delete(db, SkillVersion, SkillVersion.skillId.in_(skill_ids))
    return {
        "runs": runs,
        "versions": versions,
        "episodes": await _delete(
            db,
            LearningEpisode,
            LearningEpisode.tenantId == scope.tenant_id,
            LearningEpisode.ownerId == scope.owner_id,
        ),
        "evaluations": await _delete(
            db,
            EvaluationResult,
            EvaluationResult.tenantId == scope.tenant_id,
            EvaluationResult.ownerId == scope.owner_id,
        ),
        "skills": await _delete(db, JarvisSkill, *owned(JarvisSkill, scope)),
        "artifacts": await _delete(db, JarvisArtifact, *_scope_pair(JarvisArtifact, scope)),
    }


async def _delete_browser(db: AsyncSession, scope: AccountScope) -> dict[str, int]:
    return {
        "vault": await _delete(db, SessionVaultEntry, *owned(SessionVaultEntry, scope)),
        "sessions": await _delete(db, BrowserSession, *owned(BrowserSession, scope)),
        "connections": await _delete(db, SiteConnection, *owned(SiteConnection, scope)),
        "sites": await _delete(db, BrowserSiteConfig, *owned(BrowserSiteConfig, scope)),
        "providers": await _delete(db, BrowserProviderConfig, *owned(BrowserProviderConfig, scope)),
    }


async def _reset_persona(db: AsyncSession, scope: AccountScope) -> dict[str, int]:
    deleted = await _delete(db, PersonaConfig, *owned(PersonaConfig, scope))
    # Legacy single-owner rows can sit outside owned() and still occupy the
    # historical unique index that allowed only one active persona.
    if scope.tenant_id == "default" and scope.owner_id == "default":
        deleted += await _delete(
            db,
            PersonaConfig,
            or_(PersonaConfig.tenantId.is_(None), PersonaConfig.tenantId == "default"),
            or_(PersonaConfig.ownerId.is_(None), PersonaConfig.ownerId == "default"),
        )
    await db.flush()
    await db.execute(
        update(PersonaConfig)
        .where(
            PersonaConfig.isActive.is_(True),
            PersonaConfig.tenantId == scope.tenant_id,
            PersonaConfig.ownerId == scope.owner_id,
        )
        .values(isActive=False)
    )
    db.add(
        PersonaConfig(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            version=1,
            systemPrompt=DEFAULT_PERSONA_PROMPT,
            changeSummary="Reset to default persona",
            isActive=True,
        )
    )
    await db.flush()
    return {"deleted": deleted, "reseeded": 1}


async def _purge_redis(redis_client: Any, scope: AccountScope, categories: set[str]) -> None:
    if redis_client is None:
        return
    suffixes = ["jarvis:state"]
    if "chat" in categories:
        suffixes.extend(["jarvis:chat", "jarvis:voice:turn"])
    if "brain" in categories:
        suffixes.append("jarvis:brain")
    keys = [scope_redis_key(scope, suffix) for suffix in suffixes]
    # Include legacy tenant-scoped keys only for the default single-owner account.
    if scope.owner_id == "default":
        keys.extend(tenant_redis_key(scope.tenant_id, suffix) for suffix in suffixes)
    await redis_delete(redis_client, *keys)
    scan = getattr(redis_client, "scan_iter", None)
    if scan is None:
        return
    prefixes = [scope_redis_key(scope, "jarvis:")]
    if "chat" in categories:
        prefixes.append(scope_redis_key(scope, "jarvis:voice:"))
    matched: list[str] = []
    with contextlib.suppress(Exception):
        for prefix in prefixes:
            async for key in scan(match=f"{prefix}*"):
                matched.append(key.decode() if isinstance(key, bytes) else str(key))
                if len(matched) >= 200:
                    break
        if matched:
            await redis_delete(redis_client, *matched)


async def delete_personal_data(
    db: AsyncSession,
    *,
    categories: list[str],
    confirmation_phrase: str,
    admin: Any | None = None,
    redis_client: Any | None = None,
) -> dict[str, Any]:
    """Delete selected personal data for the current owner scope."""
    if confirmation_phrase != CONFIRMATION_PHRASE:
        raise ValueError("Type DELETE MY DATA to confirm.")
    selected = []
    seen: set[str] = set()
    for raw in categories:
        category = str(raw).strip()
        if category not in DATA_CATEGORIES:
            raise ValueError(f"Unknown data category: {category}")
        if category not in seen:
            selected.append(category)
            seen.add(category)
    if not selected:
        raise ValueError("Select at least one data category.")

    scope = resolve_account_scope(admin)
    selected_set = set(selected)
    b2_keys = await _collect_b2_keys(db, scope, selected_set)
    deleted: dict[str, Any] = {}

    if "chat" in selected_set:
        deleted["chat"] = await _delete_chat(db, scope)
    if "brain" in selected_set:
        deleted["brain"] = await _delete_brain(db, scope)
    if "lifeOs" in selected_set:
        deleted["lifeOs"] = await _delete_life_os(db, scope)
    if "gmail" in selected_set:
        deleted["gmail"] = {
            "triage": await _delete(db, GmailTriageItem, *owned(GmailTriageItem, scope))
        }
    if "skills" in selected_set:
        deleted["skills"] = await _delete_skills(db, scope)
    if "browser" in selected_set:
        deleted["browser"] = await _delete_browser(db, scope)
    if "career" in selected_set:
        deleted["career"] = {
            "applications": await _delete(db, JobApplication, *owned(JobApplication, scope)),
            "profile": await _delete(
                db, CandidateApplyProfile, *owned(CandidateApplyProfile, scope)
            ),
        }
    if "persona" in selected_set:
        deleted["persona"] = await _reset_persona(db, scope)

    await db.commit()

    b2_deleted = 0
    cfg = await resolve_b2_settings(db)
    if cfg is not None:
        for key in dict.fromkeys(b2_keys):
            try:
                await delete_b2_object(cfg, key)
                b2_deleted += 1
            except Exception:
                logger.warning("B2 delete skipped for key ending %s", key[-12:])

    await _purge_redis(redis_client, scope, selected_set)
    return {
        "ok": True,
        "deleted": deleted,
        "b2Deleted": b2_deleted,
        "categories": selected,
    }


def is_owner_session(admin: Any) -> bool:
    role = str(getattr(admin, "role", "") or "").strip().lower()
    return role in {"owner", "admin"}
