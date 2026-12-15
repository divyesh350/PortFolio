"""
File: jarvis.py
Description: JARVIS Chat, Skills, Artifacts endpoints (single-user).

Routes:
    - GET  /api/jarvis/messages              - Get chat history
    - POST /api/jarvis/messages              - Send message
    - GET  /api/jarvis/skills                - List skills
    - POST /api/jarvis/skills                - Create skill
    - GET  /api/jarvis/skills/{slug}         - Get skill
    - PATCH /api/jarvis/skills/{slug}        - Update skill
    - DELETE /api/jarvis/skills/{slug}       - Delete skill
    - POST /api/jarvis/skills/{slug}/run     - Run skill
    - GET  /api/jarvis/artifacts             - List artifacts
    - POST /api/jarvis/artifacts             - Create artifact
    - GET  /api/jarvis/artifacts/{id}        - Get artifact
    - PATCH /api/jarvis/artifacts/{id}       - Update artifact
    - DELETE /api/jarvis/artifacts/{id}      - Delete artifact
    - GET  /api/jarvis/proposals             - List proposals
    - POST /api/jarvis/proposals/{id}/decide - Decide proposal

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import (
    JarvisMessage,
    JarvisProposal,
    JarvisSettings,
    PersonaConfig,
)
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill, JarvisSkillRun
from app.db.session import get_db_session

router = APIRouter(prefix="/api/jarvis", tags=["jarvis"])


# ---------------------------------------------------------------------------
# Request/Response Models
# ---------------------------------------------------------------------------


class MessageCreate(BaseModel):
    role: str
    content: str
    metadata: dict[str, Any] | None = None


class SkillCreate(BaseModel):
    slug: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=200)
    description: str
    category: str = "ops"
    vaultPath: str
    referenceFilesJson: list[str] = []
    defaultModel: str = "auto"
    defaultEffort: str = "medium"
    outputKind: str = "markdown"
    requiresApproval: bool = False
    isPinnedToDeck: bool = True
    isSystemTemplate: bool = False


class SkillUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    category: str | None = None
    vaultPath: str | None = None
    referenceFilesJson: list[str] | None = None
    defaultModel: str | None = None
    defaultEffort: str | None = None
    outputKind: str | None = None
    requiresApproval: bool | None = None
    isPinnedToDeck: bool | None = None
    isSystemTemplate: bool | None = None


class SkillRunRequest(BaseModel):
    model: str = "auto"
    effort: str = "medium"
    inputParams: dict[str, Any] | None = None


class ArtifactCreate(BaseModel):
    title: str
    kind: str
    sourceType: str
    sourceRefId: str | None = None
    tagsJson: list[str] = []
    summary: str | None = None
    contentText: str | None = None
    b2ObjectKey: str | None = None
    obsidianPath: str | None = None
    isPinnedApp: bool = False
    isArchived: bool = False


class ArtifactUpdate(BaseModel):
    title: str | None = None
    kind: str | None = None
    tagsJson: list[str] | None = None
    summary: str | None = None
    contentText: str | None = None
    isPinnedApp: bool | None = None
    isArchived: bool | None = None


class ProposalDecision(BaseModel):
    action: str  # "approve" | "reject"
    reason: str | None = None


# ---------------------------------------------------------------------------
# Chat Messages
# ---------------------------------------------------------------------------


@router.get("/messages")
async def list_messages(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    limit: int = Query(default=50, ge=1, le=200),
    before: datetime | None = None,
) -> list[dict[str, Any]]:
    query = select(JarvisMessage).order_by(desc(JarvisMessage.createdAt)).limit(limit)
    if before:
        query = query.where(JarvisMessage.createdAt < before)
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": m.id,
            "role": m.role,
            "content": m.content,
            "metadata": m.metadataJson,
            "createdAt": m.createdAt.isoformat(),
        }
        for m in reversed(rows)  # Return oldest first
    ]


@router.post("/messages")
async def create_message(
    payload: MessageCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    msg = JarvisMessage(
        role=payload.role,
        content=payload.content,
        metadataJson=payload.metadata,
    )
    db.add(msg)
    await db.commit()
    await db.refresh(msg)
    return {
        "id": msg.id,
        "role": msg.role,
        "content": msg.content,
        "metadata": msg.metadataJson,
        "createdAt": msg.createdAt.isoformat(),
    }


# ---------------------------------------------------------------------------
# Skills
# ---------------------------------------------------------------------------


@router.get("/skills")
async def list_skills(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    pinned_only: bool = False,
) -> list[dict[str, Any]]:
    query = select(JarvisSkill).order_by(JarvisSkill.createdAt.desc())
    if pinned_only:
        query = query.where(JarvisSkill.isPinnedToDeck.is_(True))
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": s.id,
            "slug": s.slug,
            "name": s.name,
            "description": s.description,
            "category": s.category,
            "vaultPath": s.vaultPath,
            "referenceFilesJson": s.referenceFilesJson,
            "defaultModel": s.defaultModel,
            "defaultEffort": s.defaultEffort,
            "outputKind": s.outputKind,
            "requiresApproval": s.requiresApproval,
            "isPinnedToDeck": s.isPinnedToDeck,
            "isSystemTemplate": s.isSystemTemplate,
            "lastRunAt": s.lastRunAt.isoformat() if s.lastRunAt else None,
            "lastRunStatus": s.lastRunStatus,
            "lifecycleStage": s.lifecycleStage,
            "testSuccessCount": s.testSuccessCount,
            "testFixCount": s.testFixCount,
            "createdAt": s.createdAt.isoformat(),
        }
        for s in rows
    ]


@router.post("/skills", status_code=201)
async def create_skill(
    payload: SkillCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    existing = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == payload.slug))
    ).scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=409, detail=f"Skill with slug '{payload.slug}' already exists"
        )
    skill = JarvisSkill(
        slug=payload.slug,
        name=payload.name,
        description=payload.description,
        category=payload.category,
        vaultPath=payload.vaultPath,
        referenceFilesJson=payload.referenceFilesJson,
        defaultModel=payload.defaultModel,
        defaultEffort=payload.defaultEffort,
        outputKind=payload.outputKind,
        requiresApproval=payload.requiresApproval,
        isPinnedToDeck=payload.isPinnedToDeck,
        isSystemTemplate=payload.isSystemTemplate,
    )
    db.add(skill)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.get("/skills/{slug}")
async def get_skill(
    slug: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    return {
        "id": skill.id,
        "slug": skill.slug,
        "name": skill.name,
        "description": skill.description,
        "category": skill.category,
        "vaultPath": skill.vaultPath,
        "referenceFilesJson": skill.referenceFilesJson,
        "defaultModel": skill.defaultModel,
        "defaultEffort": skill.defaultEffort,
        "outputKind": skill.outputKind,
        "requiresApproval": skill.requiresApproval,
        "isPinnedToDeck": skill.isPinnedToDeck,
        "isSystemTemplate": skill.isSystemTemplate,
        "lastRunAt": skill.lastRunAt.isoformat() if skill.lastRunAt else None,
        "lastRunStatus": skill.lastRunStatus,
        "lifecycleStage": skill.lifecycleStage,
        "testSuccessCount": skill.testSuccessCount,
        "testFixCount": skill.testFixCount,
        "createdAt": skill.createdAt.isoformat(),
    }


@router.patch("/skills/{slug}")
async def update_skill(
    slug: str,
    payload: SkillUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(skill, field, val)
    await db.commit()
    await db.refresh(skill)
    return {"id": skill.id, "slug": skill.slug, "name": skill.name}


@router.delete("/skills/{slug}")
async def delete_skill(
    slug: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")
    await db.delete(skill)
    await db.commit()
    return {"success": True}


@router.post("/skills/{slug}/run")
async def run_skill(
    slug: str,
    payload: SkillRunRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    skill = (
        await db.execute(select(JarvisSkill).where(JarvisSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        raise HTTPException(status_code=404, detail="Skill not found")

    # Create skill run record
    run = JarvisSkillRun(
        skillId=skill.id,
        triggerSource="manual",
        modelRequested=payload.model,
        effortLevel=payload.effort,
        inputParamsJson=payload.inputParams,
        status="running",
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)

    # TODO: Actually execute the skill via ARQ/LLM
    # For now, return the run record
    return {
        "runId": run.id,
        "skillId": skill.id,
        "status": "running",
        "message": "Skill execution queued",
    }


# ---------------------------------------------------------------------------
# Artifacts
# ---------------------------------------------------------------------------


@router.get("/artifacts")
async def list_artifacts(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    archived: bool = False,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    query = (
        select(JarvisArtifact)
        .where(JarvisArtifact.isArchived == archived)
        .order_by(desc(JarvisArtifact.createdAt))
        .limit(limit)
    )
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": a.id,
            "title": a.title,
            "kind": a.kind,
            "sourceType": a.sourceType,
            "sourceRefId": a.sourceRefId,
            "tagsJson": a.tagsJson,
            "summary": a.summary,
            "contentText": a.contentText,
            "sizeBytes": a.sizeBytes,
            "b2ObjectKey": a.b2ObjectKey,
            "obsidianPath": a.obsidianPath,
            "isPinnedApp": a.isPinnedApp,
            "isArchived": a.isArchived,
            "createdAt": a.createdAt.isoformat(),
        }
        for a in rows
    ]


@router.post("/artifacts", status_code=201)
async def create_artifact(
    payload: ArtifactCreate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = JarvisArtifact(
        title=payload.title,
        kind=payload.kind,
        sourceType=payload.sourceType,
        sourceRefId=payload.sourceRefId,
        tagsJson=payload.tagsJson,
        summary=payload.summary,
        contentText=payload.contentText,
        b2ObjectKey=payload.b2ObjectKey,
        obsidianPath=payload.obsidianPath,
        isPinnedApp=payload.isPinnedApp,
        isArchived=payload.isArchived,
    )
    db.add(artifact)
    await db.commit()
    await db.refresh(artifact)
    return {"id": artifact.id, "title": artifact.title}


@router.get("/artifacts/{artifact_id}")
async def get_artifact(
    artifact_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    return {
        "id": artifact.id,
        "title": artifact.title,
        "kind": artifact.kind,
        "sourceType": artifact.sourceType,
        "sourceRefId": artifact.sourceRefId,
        "tagsJson": artifact.tagsJson,
        "summary": artifact.summary,
        "contentText": artifact.contentText,
        "sizeBytes": artifact.sizeBytes,
        "b2ObjectKey": artifact.b2ObjectKey,
        "obsidianPath": artifact.obsidianPath,
        "isPinnedApp": artifact.isPinnedApp,
        "isArchived": artifact.isArchived,
        "createdAt": artifact.createdAt.isoformat(),
    }


@router.patch("/artifacts/{artifact_id}")
async def update_artifact(
    artifact_id: str,
    payload: ArtifactUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(artifact, field, val)
    await db.commit()
    await db.refresh(artifact)
    return {"id": artifact.id, "title": artifact.title}


@router.delete("/artifacts/{artifact_id}")
async def delete_artifact(
    artifact_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    artifact = (
        await db.execute(select(JarvisArtifact).where(JarvisArtifact.id == artifact_id))
    ).scalar_one_or_none()
    if not artifact:
        raise HTTPException(status_code=404, detail="Artifact not found")
    await db.delete(artifact)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Proposals
# ---------------------------------------------------------------------------


@router.get("/proposals")
async def list_proposals(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    status: str | None = None,
) -> list[dict[str, Any]]:
    query = select(JarvisProposal).order_by(desc(JarvisProposal.createdAt))
    if status:
        query = query.where(JarvisProposal.status == status)
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": p.id,
            "source": p.source,
            "kind": p.kind,
            "summary": p.summary,
            "payload": p.payload,
            "payloadHash": p.payloadHash,
            "status": p.status,
            "expiresAt": p.expiresAt.isoformat(),
            "resolvedAt": p.resolvedAt.isoformat() if p.resolvedAt else None,
            "createdAt": p.createdAt.isoformat(),
        }
        for p in rows
    ]


@router.post("/proposals/{proposal_id}/decide")
async def decide_proposal(
    proposal_id: str,
    payload: ProposalDecision,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    proposal = (
        await db.execute(select(JarvisProposal).where(JarvisProposal.id == proposal_id))
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Proposal not found")
    if proposal.status != "pending":
        raise HTTPException(status_code=400, detail=f"Proposal already {proposal.status}")

    if payload.action == "approve":
        proposal.status = "approved"
    elif payload.action == "reject":
        proposal.status = "rejected"
    else:
        raise HTTPException(status_code=400, detail="Invalid action. Use 'approve' or 'reject'")

    proposal.resolvedAt = datetime.now()
    await db.commit()
    return {"success": True, "proposalId": proposal.id, "status": proposal.status}


# ---------------------------------------------------------------------------
# Settings & Persona
# ---------------------------------------------------------------------------


@router.get("/settings")
async def get_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    settings = (await db.execute(select(JarvisSettings))).scalar_one_or_none()
    if not settings:
        settings = JarvisSettings()
        db.add(settings)
        await db.commit()
        await db.refresh(settings)
    return {
        "assistantName": settings.assistantName,
        "activeVoiceProvider": settings.activeVoiceProvider,
        "activeVoiceId": settings.activeVoiceId,
        "voiceCallAutoSend": settings.voiceCallAutoSend,
        "modelPreferences": settings.modelPreferences,
        "orchestrationMode": settings.orchestrationMode,
        "maxParallelAgents": settings.maxParallelAgents,
        "ragTopK": settings.ragTopK,
        "murfMonthlyCharCap": settings.murfMonthlyCharCap,
        "reserveMurfForLiveCall": settings.reserveMurfForLiveCall,
        "pairedEdgeVoiceId": settings.pairedEdgeVoiceId,
        "behaviorStyleTone": settings.behaviorStyleTone,
        "behaviorWarmth": settings.behaviorWarmth,
        "behaviorEnthusiasm": settings.behaviorEnthusiasm,
        "behaviorEmoji": settings.behaviorEmoji,
        "behaviorVisualAnswers": settings.behaviorVisualAnswers,
        "behaviorHeadersLists": settings.behaviorHeadersLists,
        "voiceEngineMode": settings.voiceEngineMode,
        "liveVoiceStandbySec": settings.liveVoiceStandbySec,
        "runtimePreset": settings.runtimePreset,
        "wikiAutoCompileEnabled": settings.wikiAutoCompileEnabled,
        "tier1FastReadsEnabled": settings.tier1FastReadsEnabled,
    }


@router.patch("/settings")
async def update_settings(
    payload: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    settings = (await db.execute(select(JarvisSettings))).scalar_one_or_none()
    if not settings:
        settings = JarvisSettings()
        db.add(settings)

    allowed_fields = {
        "assistantName",
        "activeVoiceProvider",
        "activeVoiceId",
        "voiceCallAutoSend",
        "modelPreferences",
        "orchestrationMode",
        "maxParallelAgents",
        "ragTopK",
        "murfMonthlyCharCap",
        "reserveMurfForLiveCall",
        "pairedEdgeVoiceId",
        "behaviorStyleTone",
        "behaviorWarmth",
        "behaviorEnthusiasm",
        "behaviorEmoji",
        "behaviorVisualAnswers",
        "behaviorHeadersLists",
        "voiceEngineMode",
        "liveVoiceStandbySec",
        "runtimePreset",
        "wikiAutoCompileEnabled",
        "tier1FastReadsEnabled",
    }
    for field, val in payload.items():
        if field in allowed_fields:
            setattr(settings, field, val)

    await db.commit()
    await db.refresh(settings)
    return {"success": True, "settings": await get_settings(None, db)}


@router.get("/persona")
async def get_persona(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    persona = (
        await db.execute(select(PersonaConfig).order_by(desc(PersonaConfig.version)))
    ).scalar_one_or_none()
    if not persona:
        return {"systemPrompt": "", "changeSummary": "", "isActive": True, "version": 0}
    return {
        "id": persona.id,
        "version": persona.version,
        "systemPrompt": persona.systemPrompt,
        "changeSummary": persona.changeSummary,
        "isActive": persona.isActive,
        "createdAt": persona.createdAt.isoformat(),
    }


@router.post("/persona", status_code=201)
async def create_persona(
    payload: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    latest = (
        await db.execute(select(PersonaConfig).order_by(desc(PersonaConfig.version)))
    ).scalar_one_or_none()
    next_version = (latest.version + 1) if latest else 1

    # Deactivate previous
    if latest:
        latest.isActive = False

    persona = PersonaConfig(
        version=next_version,
        systemPrompt=payload.get("systemPrompt", ""),
        changeSummary=payload.get("changeSummary", ""),
        isActive=True,
    )
    db.add(persona)
    await db.commit()
    await db.refresh(persona)
    return {"id": persona.id, "version": persona.version}
