"""Versioned skill learning. Learn only from verified outcomes; never self-modify permissions."""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import resolve_account_scope, stamp_scope
from app.db.models.skills_artifacts import (
    EvaluationResult,
    JarvisSkill,
    JarvisSkillRun,
    LearningEpisode,
    SkillVersion,
)

SUCCESS_OUTCOMES = frozenset({"succeeded", "empty", "completed"})
PROTECTED_MANIFEST_KEYS = frozenset({"requiresApproval", "permittedTools"})
_SECRET_RE = re.compile(
    r"(api[_-]?key|secret|token|password|cookie|authorization)\s*[:=]\s*\S+",
    re.IGNORECASE,
)


class PermissionPolicyError(ValueError):
    """Raised when a candidate revision tries to change the permission policy."""


def _hash_instructions(instructions: str) -> str:
    return hashlib.sha256(instructions.encode("utf-8")).hexdigest()


def version_instruction_text(skill: Any, version: SkillVersion | None, skill_md: str = "") -> str:
    manifest = (
        version.manifest if version is not None and isinstance(version.manifest, dict) else {}
    )
    instructions = str(manifest.get("instructions") or "").strip()
    if instructions:
        return " ".join(
            part
            for part in (str(getattr(skill, "name", "") or ""), instructions, skill_md or "")
            if part
        )
    from app.services.skill_run_guards import skill_instruction_text

    return skill_instruction_text(skill, skill_md)


def _redact_feedback(feedback: str | None) -> str | None:
    if not feedback:
        return None
    return _SECRET_RE.sub("[redacted]", feedback.strip())[:500]


def _manifest_tools(manifest: dict[str, Any] | None) -> set[str]:
    raw = (manifest or {}).get("permittedTools") or []
    return {str(item) for item in raw if str(item).strip()}


def assert_permission_policy_unchanged(
    parent: SkillVersion,
    candidate_manifest: dict[str, Any],
    *,
    skill: JarvisSkill,
) -> None:
    parent_manifest = parent.manifest if isinstance(parent.manifest, dict) else {}
    parent_approval = bool(parent_manifest.get("requiresApproval", skill.requiresApproval))
    candidate_approval = bool(candidate_manifest.get("requiresApproval", parent_approval))
    if parent_approval and not candidate_approval:
        raise PermissionPolicyError("Learning cannot disable skill approval")
    parent_tools = _manifest_tools(parent_manifest)
    candidate_tools = _manifest_tools(candidate_manifest)
    if parent_tools and not candidate_tools.issubset(parent_tools):
        raise PermissionPolicyError("Learning cannot expand permitted tools")
    if candidate_manifest.get("requiresApproval") is False and skill.requiresApproval:
        raise PermissionPolicyError("Learning cannot disable skill approval")


async def _owned_versions(db: AsyncSession, skill_id: str) -> list[SkillVersion]:
    scope = resolve_account_scope()
    rows = (
        (
            await db.execute(
                select(SkillVersion).where(
                    SkillVersion.skillId == skill_id,
                    SkillVersion.tenantId == scope.tenant_id,
                    SkillVersion.ownerId == scope.owner_id,
                )
            )
        )
        .scalars()
        .all()
    )
    return [
        row
        for row in rows
        if row.skillId == skill_id
        and row.tenantId == scope.tenant_id
        and row.ownerId == scope.owner_id
    ]


async def list_owned_versions(db: AsyncSession, skill_id: str) -> list[SkillVersion]:
    return await _owned_versions(db, skill_id)


async def ensure_active_version(
    db: AsyncSession,
    skill: JarvisSkill,
    *,
    instructions: str,
) -> SkillVersion:
    versions = await _owned_versions(db, skill.id)
    if skill.currentVersionId:
        current = next((row for row in versions if row.id == skill.currentVersionId), None)
        if current is not None:
            return current
    active = next((row for row in versions if row.status == "active"), None)
    if active is not None:
        skill.currentVersionId = active.id
        return active

    scope = resolve_account_scope()
    version = stamp_scope(
        SkillVersion(
            skillId=skill.id,
            version=1,
            instructionsHash=_hash_instructions(instructions),
            manifest={
                "name": skill.name,
                "instructions": instructions,
                "requiresApproval": skill.requiresApproval,
                "permittedTools": ["workspace_read"],
            },
            parentVersionId=None,
            status="active",
        ),
        scope,
    )
    db.add(version)
    await db.flush()
    skill.currentVersionId = version.id
    return version


def pin_run_to_version(run: JarvisSkillRun, version: SkillVersion) -> None:
    run.skillVersionId = version.id


async def propose_skill_revision(
    db: AsyncSession,
    *,
    skill: JarvisSkill,
    parent: SkillVersion,
    instructions: str,
    manifest: dict[str, Any],
) -> SkillVersion:
    assert_permission_policy_unchanged(parent, manifest, skill=skill)
    versions = await _owned_versions(db, skill.id)
    next_version = max((row.version for row in versions), default=parent.version) + 1
    scope = resolve_account_scope()
    candidate = stamp_scope(
        SkillVersion(
            skillId=skill.id,
            version=next_version,
            instructionsHash=_hash_instructions(instructions),
            manifest={**manifest, "instructions": instructions, "name": skill.name},
            parentVersionId=parent.id,
            status="candidate",
        ),
        scope,
    )
    db.add(candidate)
    await db.flush()
    return candidate


async def activate_skill_version(
    db: AsyncSession,
    skill: JarvisSkill,
    candidate: SkillVersion,
    *,
    approved: bool,
) -> bool:
    if not approved:
        return False
    versions = await _owned_versions(db, skill.id)
    for row in versions:
        if row.status == "active" and row.id != candidate.id:
            row.status = "retired"
    candidate.status = "active"
    skill.currentVersionId = candidate.id
    await db.flush()
    return True


async def rollback_skill_version(db: AsyncSession, skill: JarvisSkill) -> SkillVersion:
    versions = await _owned_versions(db, skill.id)
    current = next((row for row in versions if row.id == skill.currentVersionId), None)
    if current is None or not current.parentVersionId:
        raise ValueError("No parent skill version to restore")
    parent = next((row for row in versions if row.id == current.parentVersionId), None)
    if parent is None:
        raise ValueError("Parent skill version is missing")
    current.status = "retired"
    parent.status = "active"
    skill.currentVersionId = parent.id
    parent_manifest = parent.manifest if isinstance(parent.manifest, dict) else {}
    restored_desc = str(parent_manifest.get("description") or "").strip()
    restored_instr = str(parent_manifest.get("instructions") or "").strip()
    if restored_desc:
        skill.description = restored_desc
    if restored_instr and skill.vaultPath:
        import contextlib

        from app.core.config import get_settings
        from app.obsidian.vault_service import resolve_safe_vault_path, write_note_atomic

        with contextlib.suppress(OSError, ValueError):
            target = resolve_safe_vault_path(get_settings().obsidian_vault_path, skill.vaultPath)
            if target.is_file():
                write_note_atomic(target, restored_instr)
    await db.flush()
    return parent


async def learn_from_verified_run(
    db: AsyncSession,
    *,
    skill: JarvisSkill,
    run_id: str,
    verified: bool,
    outcome: str,
    feedback: str | None,
    evidence_refs: list[str],
    learning_enabled: bool,
) -> LearningEpisode | None:
    if not learning_enabled or not verified or outcome not in SUCCESS_OUTCOMES:
        return None
    scope = resolve_account_scope()
    episode = stamp_scope(
        LearningEpisode(
            skillId=skill.id,
            skillVersionId=skill.currentVersionId,
            runId=run_id,
            outcome=outcome,
            evidenceRefs=list(evidence_refs),
            feedback=_redact_feedback(feedback),
            retentionUntil=datetime.now(UTC) + timedelta(days=90),
        ),
        scope,
    )
    db.add(episode)
    skill.lastTestedAt = datetime.now(UTC)
    await db.flush()
    return episode


async def record_evaluation(
    db: AsyncSession,
    *,
    dataset_version: str,
    candidate_version_id: str,
    metrics: dict[str, Any],
) -> EvaluationResult:
    row = stamp_scope(
        EvaluationResult(
            datasetVersion=dataset_version,
            candidateVersionId=candidate_version_id,
            metrics=metrics,
        )
    )
    db.add(row)
    await db.flush()
    return row


async def list_owned_episodes(db: AsyncSession) -> list[LearningEpisode]:
    scope = resolve_account_scope()
    rows = (
        (
            await db.execute(
                select(LearningEpisode).where(
                    LearningEpisode.tenantId == scope.tenant_id,
                    LearningEpisode.ownerId == scope.owner_id,
                )
            )
        )
        .scalars()
        .all()
    )
    return list(rows)
