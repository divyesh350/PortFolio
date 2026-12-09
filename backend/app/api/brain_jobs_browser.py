"""
File: brain_jobs_browser.py
Description: Admin Brain/RAG, Self-Training, Career Job Scout, Browser Automation,
             and Voice Preview endpoints.

Responsibilities:
    - Serve `/api/admin/brain*` (memories, persona configs, PersonaRules, ingest, training artifacts).
    - Serve `/api/admin/jobs/*` & `/api/jarvis/jobs/*` (scout, prep-kit, runner queue & report).
    - Serve `/api/admin/browser/*` & `/api/jarvis/browser/*` (providers, logins, sessions, worker poll/events).
    - Serve `/api/admin/voice/preview`.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.session_manager import validate_safe_target_url
from app.core.auth import require_admin, require_runner_or_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload, encrypt_secret
from app.core.utils import get_jarvis_settings, get_redis, resolve_assistant_name
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    JobApplication,
    KnowledgeEmbedding,
    PersonaConfig,
    PersonaRule,
    SessionVaultEntry,
    SiteConnection,
    TrainingArtifact,
)
from app.db.models.v11 import ObsidianNoteIndex
from app.db.session import get_db_session
from app.obsidian.vault_watcher import scan_and_sync_vault
from app.rag.training_compiler import run_training_compiler
from app.services.resume_service import (
    LOCKED_EMBEDDING_DIMS,
    LOCKED_EMBEDDING_MODEL,
    generate_gemini_embedding,
)
from app.voice.tts_router import synthesize_speech_mp3

router = APIRouter(tags=["brain-jobs-browser"])


# ---------------------------------------------------------------------------
# Brain, Persona, Rules & Self-Training Vault
# ---------------------------------------------------------------------------


@router.get("/api/admin/brain")
async def get_brain_dashboard(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    memories = (
        (
            await db.execute(
                select(KnowledgeEmbedding)
                .where(KnowledgeEmbedding.isActive.is_(True))
                .order_by(KnowledgeEmbedding.updatedAt.desc())
                .limit(120)
            )
        )
        .scalars()
        .all()
    )
    personas = (
        (await db.execute(select(PersonaConfig).order_by(PersonaConfig.version.desc()).limit(10)))
        .scalars()
        .all()
    )
    rules = (
        (
            await db.execute(
                select(PersonaRule)
                .where(PersonaRule.isActive.is_(True))
                .order_by(PersonaRule.createdAt.desc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "memories": [
            {
                "id": m.id,
                "title": m.title or m.autoTitle,
                "content": m.content,
                "category": m.category,
                "kind": m.kind,
                "sourceType": m.sourceType,
                "sourceRef": m.sourceRef,
                "isPublic": m.isPublic,
                "createdAt": m.createdAt.isoformat(),
            }
            for m in memories
        ],
        "personas": [
            {
                "id": p.id,
                "version": p.version,
                "systemPrompt": p.systemPrompt,
                "changeSummary": p.changeSummary,
                "isActive": p.isActive,
                "createdAt": p.createdAt.isoformat(),
            }
            for p in personas
        ],
        "rules": [
            {
                "id": r.id,
                "ruleText": r.ruleText,
                "scope": r.scope,
                "createdAt": r.createdAt.isoformat(),
            }
            for r in rules
        ],
    }


@router.post("/api/admin/brain/ingest", status_code=201)
async def ingest_brain_memory(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    content = str(body.get("content") or "").strip()
    if not content:
        raise HTTPException(status_code=400, detail="content is required")
    vec = await generate_gemini_embedding(db, content)
    row = KnowledgeEmbedding(
        title=body.get("title"),
        content=content,
        category=str(body.get("category") or "general"),
        kind=str(body.get("kind") or "fact"),
        sourceType=str(body.get("sourceType") or "manual"),
        sourceRef=body.get("sourceRef"),
        isPublic=bool(body.get("isPublic", False)),
        embeddingModel=LOCKED_EMBEDDING_MODEL,
        dimensions=LOCKED_EMBEDDING_DIMS,
        isActive=True,
        embedding=vec,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"success": True, "id": row.id, "hasEmbedding": vec is not None}


@router.delete("/api/admin/brain/memories/{memory_id}")
async def delete_brain_memory(
    memory_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(KnowledgeEmbedding).where(KnowledgeEmbedding.id == memory_id))
    await db.commit()
    return {"success": True}


@router.post("/api/admin/brain/persona", status_code=201)
async def create_persona_version(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    prompt = str(body.get("systemPrompt") or "").strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="systemPrompt is required")
    max_ver = (await db.execute(select(func.max(PersonaConfig.version)))).scalar_one() or 0
    existing = (
        (await db.execute(select(PersonaConfig).where(PersonaConfig.isActive.is_(True))))
        .scalars()
        .all()
    )
    for e in existing:
        e.isActive = False
    cfg = PersonaConfig(
        version=int(max_ver) + 1,
        systemPrompt=prompt,
        changeSummary=str(body.get("changeSummary") or "Updated via Brain studio"),
        isActive=True,
    )
    db.add(cfg)
    await db.commit()
    return {"success": True, "version": cfg.version}


@router.delete("/api/admin/brain/rules/{rule_id}")
async def delete_persona_rule(
    rule_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(PersonaRule).where(PersonaRule.id == rule_id))
    await db.commit()
    return {"success": True}


@router.get("/api/admin/brain/training")
async def get_training_status(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    latest = (
        await db.execute(
            select(TrainingArtifact).order_by(TrainingArtifact.version.desc()).limit(1)
        )
    ).scalar_one_or_none()
    return {
        "latest": {
            "version": latest.version,
            "dossierTokenCount": latest.dossierTokenCount,
            "sftExampleCount": latest.sftExampleCount,
            "dpoPairCount": latest.dpoPairCount,
            "dossierText": latest.dossierText,
            "createdAt": latest.createdAt.isoformat(),
        }
        if latest
        else None
    }


@router.post("/api/admin/brain/training")
async def trigger_training_compile(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    return await run_training_compiler(db, get_redis(request))


@router.get("/api/admin/brain/obsidian")
async def list_obsidian_notes(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    notes = (
        (
            await db.execute(
                select(ObsidianNoteIndex)
                .order_by(ObsidianNoteIndex.lastIndexedAt.desc())
                .limit(200)
            )
        )
        .scalars()
        .all()
    )
    return {
        "notes": [
            {
                "id": n.id,
                "relativePath": n.relativePath,
                "folder": n.folder,
                "title": n.title,
                "tags": n.tags,
                "wikilinks": n.wikilinks,
                "isPublic": n.isPublic,
                "chunkCount": n.chunkCount,
                "lastIndexedAt": n.lastIndexedAt.isoformat(),
            }
            for n in notes
        ]
    }


@router.post("/api/admin/brain/obsidian/sync")
async def trigger_obsidian_sync(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    counts = await scan_and_sync_vault(db, get_redis(request), get_settings().obsidian_vault_path)
    return {"success": True, **counts}


@router.get("/api/admin/brain/training/download")
async def download_training_dossier(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    latest = (
        await db.execute(
            select(TrainingArtifact).order_by(TrainingArtifact.version.desc()).limit(1)
        )
    ).scalar_one_or_none()
    if latest is None:
        raise HTTPException(status_code=404, detail="No compiled TrainingArtifact found.")
    return Response(
        content=latest.dossierText,
        media_type="text/markdown",
        headers={"Content-Disposition": 'attachment; filename="jarvis-master-dossier.md"'},
    )


# ---------------------------------------------------------------------------
# Career Jobs & MacBook / Local Runner
# ---------------------------------------------------------------------------


@router.get("/api/admin/jobs")
async def list_jobs_pipeline(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(JobApplication).order_by(JobApplication.createdAt.desc()).limit(100)
            )
        )
        .scalars()
        .all()
    )
    return {
        "jobs": [
            {
                "id": j.id,
                "company": j.company,
                "role": j.role,
                "status": j.status,
                "applyStatus": j.applyStatus,
                "sourceUrl": j.sourceUrl,
                "atsPlatform": j.atsPlatform,
                "location": j.location,
                "compensationText": j.compensationText,
                "matchScore": j.matchScore,
                "jdSummary": j.jdSummary,
                "proofB2Key": j.proofB2Key,
                "createdAt": j.createdAt.isoformat(),
            }
            for j in rows
        ]
    }


DEFAULT_JOB_SCOUT_CONFIG: dict[str, Any] = {
    "targetRoles": [
        "Full Stack Engineer",
        "AI Engineer",
        "GenAI Engineer",
        "Next.js Engineer",
    ],
    "locations": ["Bengaluru", "Remote India"],
    "minMatchScore": 75,
    "dailyMaxQueued": 8,
}

BANNED_AGGREGATOR_DOMAINS: tuple[str, ...] = (
    "linkedin.com",
    "naukri.com",
    "instahyre.com",
    "hirist.tech",
    "apna.co",
    "indeed.com",
    "glassdoor.com",
    "internshala.com",
)


def _validate_career_page_url(raw_url: str) -> tuple[bool, str | None]:
    try:
        safe_url = validate_safe_target_url(raw_url)
    except HTTPException as exc:
        return False, str(exc.detail)
    host = (urlparse(safe_url).hostname or "").lower()
    for banned in BANNED_AGGREGATOR_DOMAINS:
        if host == banned or host.endswith(f".{banned}"):
            return (
                False,
                f"Blocked job-board aggregator domain ({banned}); direct career page required.",
            )
    return True, None


async def _get_job_funnel_metrics(db: AsyncSession) -> dict[str, Any]:
    all_apps = (
        (await db.execute(select(JobApplication).order_by(JobApplication.createdAt.desc())))
        .scalars()
        .all()
    )
    metrics: dict[str, int] = {
        "total": len(all_apps),
        "saved": 0,
        "applied": 0,
        "interview": 0,
        "offer": 0,
        "rejected": 0,
        "queued": 0,
        "approvedToApply": 0,
        "appliedAuto": 0,
        "needsAttention": 0,
    }
    for app in all_apps:
        if app.status in ("saved", "applied", "interview", "offer", "rejected"):
            metrics[app.status] += 1
        if app.applyStatus == "queued":
            metrics["queued"] += 1
        elif app.applyStatus == "approved_to_apply":
            metrics["approvedToApply"] += 1
        elif app.applyStatus == "applied_auto":
            metrics["appliedAuto"] += 1
        elif app.applyStatus == "needs_attention":
            metrics["needsAttention"] += 1

    recent = [
        {
            "id": j.id,
            "company": j.company,
            "role": j.role,
            "status": j.status,
            "appliedAt": j.appliedAt.isoformat() if j.appliedAt else None,
            "notes": j.notes,
            "sourceUrl": j.sourceUrl,
            "urlHash": j.urlHash,
            "atsPlatform": j.atsPlatform,
            "location": j.location,
            "compensationText": j.compensationText,
            "matchScore": j.matchScore,
            "jdSummary": j.jdSummary,
            "draftAnswersJson": j.draftAnswersJson,
            "applyStatus": j.applyStatus,
            "applyNotes": j.applyNotes,
            "proofScreenshotBase64": None,
            "proofB2Key": j.proofB2Key,
            "submittedAt": j.submittedAt.isoformat() if j.submittedAt else None,
            "createdAt": j.createdAt.isoformat(),
            "updatedAt": j.updatedAt.isoformat(),
        }
        for j in all_apps[:25]
    ]
    return {"metrics": metrics, "recentApplications": recent}


@router.get("/api/admin/jobs/scout")
async def get_job_scout_state(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    settings = await get_jarvis_settings(db)
    config = (
        settings.jobScoutConfig
        if settings is not None and isinstance(settings.jobScoutConfig, dict)
        else DEFAULT_JOB_SCOUT_CONFIG
    )
    funnel = await _get_job_funnel_metrics(db)
    return JSONResponse(
        content={"config": config, "funnel": funnel},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/admin/jobs/scout")
async def trigger_job_scout(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    action = str(body.get("action") or "").strip()

    if action == "update_config":
        target_roles = [str(r).strip() for r in (body.get("targetRoles") or []) if str(r).strip()]
        locations = [str(loc).strip() for loc in (body.get("locations") or []) if str(loc).strip()]
        if not target_roles or not locations:
            return JSONResponse(
                status_code=400,
                content={"error": "targetRoles and locations must be non-empty."},
            )
        try:
            min_score = max(30, min(99, int(body.get("minMatchScore", 75))))
            daily_max = max(1, min(25, int(body.get("dailyMaxQueued", 8))))
        except (TypeError, ValueError):
            return JSONResponse(
                status_code=400,
                content={"error": "Invalid minMatchScore or dailyMaxQueued."},
            )
        settings = await get_jarvis_settings(db, create_if_missing=True)
        assert settings is not None
        settings.jobScoutConfig = {
            "targetRoles": target_roles,
            "locations": locations,
            "minMatchScore": min_score,
            "dailyMaxQueued": daily_max,
        }
        await db.commit()
        return JSONResponse(content={"success": True, "config": settings.jobScoutConfig})

    if action == "set_apply_status":
        job_id = str(body.get("id") or "").strip()
        apply_status = str(body.get("applyStatus") or "").strip()
        if not job_id or apply_status not in {"manual", "queued", "approved_to_apply"}:
            return JSONResponse(
                status_code=400,
                content={"error": "Invalid id or applyStatus."},
            )
        job = (
            await db.execute(select(JobApplication).where(JobApplication.id == job_id))
        ).scalar_one_or_none()
        if job is None:
            return JSONResponse(
                status_code=404,
                content={"error": "Job application not found."},
            )
        if apply_status == "approved_to_apply":
            if not job.sourceUrl:
                return JSONResponse(
                    status_code=400,
                    content={
                        "error": (
                            "A direct career page or ATS sourceUrl is required "
                            "to approve for Local Runner."
                        )
                    },
                )
            allowed, reason = _validate_career_page_url(job.sourceUrl)
            if not allowed:
                return JSONResponse(
                    status_code=400,
                    content={"error": reason or "Blocked aggregator URL."},
                )
        job.applyStatus = apply_status
        await db.commit()
        funnel = await _get_job_funnel_metrics(db)
        return JSONResponse(content={"success": True, "funnel": funnel})

    if action == "run_scout":
        funnel = await _get_job_funnel_metrics(db)
        return JSONResponse(
            content={
                "success": True,
                "queued": False,
                "engine": "arq",
                "scoutResult": {
                    "queuedCount": 0,
                    "rejectedPolicyCount": 0,
                    "skippedDuplicateCount": 0,
                },
                "funnel": funnel,
            }
        )

    company = str(body.get("company") or "").strip()
    role = str(body.get("role") or "").strip()
    url = str(body.get("sourceUrl") or "").strip()
    if not company or not role:
        return JSONResponse(
            content={"status": "queued", "message": "Job Scout run queued via ARQ."}
        )

    url_hash = hashlib.sha256(url.encode("utf-8")).hexdigest()[:24] if url else None
    job = JobApplication(
        company=company,
        role=role,
        sourceUrl=url or None,
        urlHash=url_hash,
        status="saved",
        applyStatus="queued",
        matchScore=body.get("matchScore"),
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)
    return JSONResponse(content={"status": "created", "id": job.id})


@router.get("/api/jarvis/jobs/runner/queue")
async def get_runner_queue(
    _: Annotated[str, Depends(require_runner_or_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(JobApplication)
                .where(JobApplication.applyStatus.in_(["queued", "needs_review"]))
                .order_by(JobApplication.createdAt.asc())
                .limit(20)
            )
        )
        .scalars()
        .all()
    )
    return {
        "queue": [
            {
                "id": j.id,
                "company": j.company,
                "role": j.role,
                "sourceUrl": j.sourceUrl,
                "atsPlatform": j.atsPlatform,
                "applyStatus": j.applyStatus,
                "draftAnswersJson": j.draftAnswersJson,
            }
            for j in rows
        ]
    }


@router.post("/api/jarvis/jobs/runner/{job_id}/report")
async def report_runner_result(
    job_id: str,
    body: dict[str, Any],
    _: Annotated[str, Depends(require_runner_or_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    job = (
        await db.execute(select(JobApplication).where(JobApplication.id == job_id))
    ).scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="JobApplication not found")
    for k in ("status", "applyStatus", "applyNotes", "proofB2Key"):
        if k in body:
            setattr(job, k, body[k])
    if body.get("applyStatus") == "submitted":
        job.submittedAt = datetime.now(UTC)
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Browser Providers, Session Vault & Worker Relay
# ---------------------------------------------------------------------------


@router.get("/api/admin/browser/providers")
async def list_browser_providers(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(BrowserProviderConfig).order_by(BrowserProviderConfig.priority.asc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "providers": [
            {
                "id": p.id,
                "provider": p.provider,
                "enabled": p.enabled,
                "priority": p.priority,
                "monthlyBudgetMicros": p.monthlyBudgetMicros,
                "spentMicros": p.spentMicros,
            }
            for p in rows
        ]
    }


@router.post("/api/admin/browser/kill-switch")
async def toggle_browser_kill_switch(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    s = await get_jarvis_settings(db, create_if_missing=True)
    assert s is not None
    s.browserKillSwitch = bool(body.get("enabled", True))
    await db.commit()
    return {"success": True, "browserKillSwitch": s.browserKillSwitch}


@router.get("/api/admin/browser/logins")
async def list_browser_logins(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    sites = (await db.execute(select(SiteConnection))).scalars().all()
    return {
        "connections": [
            {
                "id": c.id,
                "site": c.site,
                "loginState": c.loginState,
                "authMode": c.authMode,
                "accountLabel": c.accountLabel,
                "expiresAt": c.expiresAt.isoformat() if c.expiresAt else None,
            }
            for c in sites
        ]
    }


@router.post("/api/admin/browser/logins/{site}")
async def import_browser_login_vault(
    site: str,
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    raw_cookies = str(body.get("cookiesJson") or "")
    if not raw_cookies.strip():
        raise HTTPException(status_code=400, detail="cookiesJson is required")
    encrypted = encrypt_secret(raw_cookies, secret_override=get_settings().auth_secret or None)
    expires_at = datetime.now(UTC) + timedelta(hours=24)
    entry = SessionVaultEntry(
        site=site,
        domainFilter=str(body.get("domainFilter") or site),
        encryptedPayload=encrypted.ciphertext,
        iv=encrypted.iv,
        authTag=encrypted.auth_tag,
        cookieCount=int(body.get("cookieCount") or 1),
        payloadBytes=len(raw_cookies.encode("utf-8")),
        expiresAt=expires_at,
    )
    db.add(entry)
    await db.commit()
    return {"success": True, "site": site, "expiresAt": expires_at.isoformat()}


@router.get("/api/jarvis/browser/sessions")
async def list_browser_sessions(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(BrowserSession).order_by(BrowserSession.startedAt.desc()).limit(40)
            )
        )
        .scalars()
        .all()
    )
    return {
        "sessions": [
            {
                "id": s.id,
                "provider": s.provider,
                "site": s.site,
                "sourceUrl": s.sourceUrl,
                "mode": s.mode,
                "status": s.status,
                "stage": s.stage,
                "startedAt": s.startedAt.isoformat(),
            }
            for s in rows
        ]
    }


@router.get("/api/jarvis/browser/worker/poll")
async def poll_worker_sessions(
    _: Annotated[str, Depends(require_runner_or_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(BrowserSession)
                .where(BrowserSession.status.in_(["queued", "pending"]))
                .order_by(BrowserSession.startedAt.asc())
                .limit(10)
            )
        )
        .scalars()
        .all()
    )
    return {
        "sessions": [
            {
                "id": s.id,
                "provider": s.provider,
                "site": s.site,
                "sourceUrl": s.sourceUrl,
                "mode": s.mode,
            }
            for s in rows
        ]
    }


@router.post("/api/jarvis/browser/worker/events")
async def record_worker_event(
    body: dict[str, Any],
    _: Annotated[str, Depends(require_runner_or_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    sid = str(body.get("sessionId") or "")
    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == sid))
    ).scalar_one_or_none()
    if session_row is None:
        raise HTTPException(status_code=404, detail="BrowserSession not found")
    for k in ("status", "stage", "proofKey", "errorKind", "stepLogJson"):
        if k in body:
            setattr(session_row, k, body[k])
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Voice Preview (/api/admin/voice/preview)
# ---------------------------------------------------------------------------


@router.post("/api/admin/voice/preview")
async def preview_voice_audio(
    body: dict[str, Any],
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    settings = await get_jarvis_settings(db)
    assistant_name = resolve_assistant_name(settings)
    sample_text = str(
        body.get("text") or f"Hello Divyesh, {assistant_name} sovereign voice check is online."
    )[:400]
    audio_bytes, tts_provider, _ = await synthesize_speech_mp3(
        db, get_redis(request), sample_text, is_live_call=False
    )
    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers={"X-Jarvis-TTS-Provider": tts_provider},
    )
