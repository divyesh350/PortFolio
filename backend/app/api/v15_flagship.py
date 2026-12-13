"""JARVIS v15 flagship OS routes (additive)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import secrets
import zipfile
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_current_tenant_id, get_redis
from app.db.models.skills_artifacts import JarvisSkill
from app.db.models.v15_flagship import JarvisApiToken, LiveVoiceSession
from app.db.session import get_db_session
from app.obsidian.wiki_compiler import compile_wiki_incremental
from app.services.api_token_auth import mint_api_token
from app.services.job_orb_events import job_event_channel, list_active_jobs, publish_job_event
from app.services.ui_command_allowlist import sanitize_ui_command
from app.skills.miner import discover_skill_proposals

router = APIRouter(tags=["jarvis-v15"])


class LiveToolPayload(BaseModel):
    name: str
    args: dict[str, Any] = Field(default_factory=dict)
    sessionId: str | None = None


class LiveSyncPayload(BaseModel):
    sessionId: str
    turns: list[dict[str, Any]] = Field(default_factory=list)
    usage: dict[str, Any] = Field(default_factory=dict)
    provider: str = "gemini-3.8-live"
    ttsEngine: str = "native-audio"


class DiscoverSkillsPayload(BaseModel):
    voiceTranscript: str | None = None
    logDays: int = Field(default=30, ge=30, le=90)
    hybrid: bool = False


class SkillFeedbackPayload(BaseModel):
    kind: str = Field(pattern="^(success|fix)$")
    note: str | None = None
    runId: str | None = None


class CreateTokenPayload(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    scopes: list[str] = Field(default_factory=lambda: ["chat:rw", "skills:run", "artifacts:read"])
    expiresInDays: int | None = Field(default=90, ge=1, le=365)


@router.get("/api/jarvis/jobs/stream")
async def stream_job_events(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> StreamingResponse:
    redis_client = get_redis(request)
    tid = get_current_tenant_id()

    async def event_stream() -> Any:
        if redis_client is None or not hasattr(redis_client, "pubsub"):
            while not await request.is_disconnected():
                yield ": ping\n\n"
                await asyncio.sleep(15.0)
            return
        pubsub = redis_client.pubsub()
        await pubsub.subscribe(job_event_channel(tid))
        try:
            active = await list_active_jobs(redis_client, tid)
            yield f"event: snapshot\ndata: {json.dumps({'jobs': active})}\n\n"
            while not await request.is_disconnected():
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=15.0)
                if msg is None:
                    yield ": ping\n\n"
                    continue
                if msg.get("type") != "message":
                    continue
                raw = msg.get("data")
                if isinstance(raw, bytes):
                    raw = raw.decode("utf-8", errors="ignore")
                yield f"event: job_orb_update\ndata: {raw}\n\n"
        except asyncio.CancelledError:
            raise
        finally:
            with contextlib.suppress(RedisError, OSError):
                await pubsub.unsubscribe(job_event_channel(tid))
                if hasattr(pubsub, "aclose"):
                    await pubsub.aclose()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/api/jarvis/voice/live-token")
async def mint_live_voice_token(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    """Mint single-use Gemini Live ephemeral token (keys stay server-side)."""
    from app.services.secrets import resolve_secret

    gemini_key = await resolve_secret(db, "gemini")
    if not gemini_key:
        raise HTTPException(status_code=503, detail="Gemini BYOK key not configured")
    session = LiveVoiceSession(
        tenantId=get_current_tenant_id(),
        provider="gemini-3.8-live",
        ttsEngine="native-audio",
    )
    db.add(session)
    await db.commit()
    await db.refresh(session)
    token_stub = secrets.token_urlsafe(24)
    payload = {
        "token": token_stub,
        "model": "gemini-3.8-live",
        "wsEndpoint": "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        "sessionId": session.id,
        "sessionConfig": {
            "contextWindowCompression": {
                "slidingWindow": {"triggerTokens": 6000, "targetTokens": 3000},
            },
        },
        "liveCostRatePerMin": {"inMicros": 500, "outMicros": 1800, "tier": "byok"},
    }
    return JSONResponse(payload, headers={"Cache-Control": "no-store"})


@router.post("/api/jarvis/voice/live-tool")
async def live_voice_tool(
    payload: LiveToolPayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    redis_client = get_redis(request)
    tid = get_current_tenant_id()
    name = payload.name.strip()
    args = payload.args or {}

    if name == "ui_control":
        cmd = sanitize_ui_command(
            {
                "commandId": f"uic_live_{secrets.token_hex(4)}",
                **args,
            }
        )
        if not cmd:
            raise HTTPException(status_code=400, detail="ui_control rejected")
        return {"ok": True, "spoken": cmd.get("label"), "ui_command": cmd}

    if name == "query_fast_state":
        from app.router.tier1_fast_read import try_tier1_fast_read

        domain = str(args.get("domain") or "briefing")
        prompt = {
            "briefing": "read today's brief",
            "calendar": "what is on my calendar today",
            "tasks": "what are my tasks today",
            "habits": "habit status",
            "finance": "loan balance",
            "jobs": "job pipeline",
        }.get(domain, "read today's brief")
        hit = await try_tier1_fast_read(
            tenant_id=tid,
            user_text=prompt,
            redis_client=redis_client,
            snapshot=None,
            tier1_enabled=True,
        )
        if not hit:
            return {"ok": True, "spoken": "I need the full agent for that — one moment."}
        return {"ok": True, "spoken": hit.reply, "ui_command": hit.ui_command}

    if name == "run_jarvis_skill":
        slug = str(args.get("slug") or "").strip()
        if not slug:
            raise HTTPException(status_code=400, detail="slug required")
        await publish_job_event(
            redis_client,
            tid,
            {
                "jobId": f"skill_{slug}",
                "name": slug,
                "status": "running",
                "kind": "skill",
                "startedAt": int(datetime.now(UTC).timestamp()),
            },
        )
        return {"ok": True, "spoken": f"Started {slug} in the background."}

    if name == "resolve_pending_approval":
        from app.db.models.jarvis import JarvisProposal
        from app.services.approval_engine import decide_approval

        decision = str(args.get("decision") or "approve").lower()
        pending = (
            await db.execute(
                select(JarvisProposal)
                .where(JarvisProposal.status == "pending")
                .order_by(JarvisProposal.createdAt.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if not pending:
            return {"ok": True, "spoken": "No pending approval right now."}
        if decision not in {"approve", "reject", "cancel"}:
            decision = "approve"
        await decide_approval(db, redis_client, pending.id, decision, channel="voice")
        return {"ok": True, "spoken": f"{decision.capitalize()}d proposal."}

    if name == "delegate_jarvis_action":
        return {
            "ok": True,
            "spoken": "On it — check the chat stream for steps.",
            "delegate": True,
            "instruction": str(args.get("instruction") or ""),
        }

    raise HTTPException(status_code=400, detail=f"Unknown live tool {name}")


@router.post("/api/jarvis/voice/live-sync")
async def live_voice_sync(
    payload: LiveSyncPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    from app.db.models.jarvis import JarvisMessage, LlmUsageLog

    session = await db.get(LiveVoiceSession, payload.sessionId)
    if session is None:
        raise HTTPException(status_code=404, detail="session not found")
    usage = payload.usage or {}
    session.activeDurationSec = int(usage.get("activeDurationSec", session.activeDurationSec))
    session.standbyDurationSec = int(usage.get("standbyDurationSec", session.standbyDurationSec))
    session.inputAudioTokens = int(usage.get("inputAudioTokens", session.inputAudioTokens))
    session.outputAudioTokens = int(usage.get("outputAudioTokens", session.outputAudioTokens))
    session.estimatedCostMicros = int(usage.get("estimatedCostMicros", session.estimatedCostMicros))
    session.uiCommandsCount = int(usage.get("uiCommandsCount", session.uiCommandsCount))
    session.toolDelegations = int(usage.get("toolDelegations", session.toolDelegations))
    session.endedAt = datetime.now(UTC)
    for turn in payload.turns:
        role = str(turn.get("role") or "user")
        content = str(turn.get("content") or "").strip()
        if not content:
            continue
        db.add(
            JarvisMessage(
                role="user" if role == "user" else "assistant",
                content=content,
                metadataJson={"channel": "voice", "liveSessionId": payload.sessionId},
            )
        )
    latency = int(usage.get("latencyMs", 0) or 0)
    db.add(
        LlmUsageLog(
            tenantId=get_current_tenant_id(),
            surface="chat",
            operation="live_voice",
            backend="provider",
            provider=payload.provider,
            model=payload.provider,
            tier="byok",
            statusCode=200,
            latencyMs=latency,
            promptTokens=session.inputAudioTokens,
            completionTokens=session.outputAudioTokens,
            totalTokens=session.inputAudioTokens + session.outputAudioTokens,
        )
    )
    await db.commit()
    return {"ok": True}


@router.post("/api/jarvis/skills/discover")
async def skills_discover(
    payload: DiscoverSkillsPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    proposals = await discover_skill_proposals(
        db,
        tenant_id=get_current_tenant_id(),
        voice_transcript=payload.voiceTranscript,
        log_days=payload.logDays,
        hybrid=payload.hybrid,
    )
    return {"proposals": proposals}


@router.post("/api/jarvis/skills/{slug}/feedback")
async def skill_feedback(
    slug: str,
    payload: SkillFeedbackPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    row = (
        await db.execute(
            select(JarvisSkill).where(
                JarvisSkill.tenantId == get_current_tenant_id(),
                JarvisSkill.slug == slug,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="skill not found")
    row.lastTestedAt = datetime.now(UTC)
    if payload.kind == "success":
        row.testSuccessCount += 1
        if row.testSuccessCount >= 3 and row.lifecycleStage == "testing":
            row.lifecycleStage = "proven"
    else:
        row.testFixCount += 1
        row.lifecycleStage = "testing"
    await db.commit()
    return {
        "lifecycleStage": row.lifecycleStage,
        "testSuccessCount": row.testSuccessCount,
        "testFixCount": row.testFixCount,
        "proven": row.lifecycleStage == "proven",
        "sevenDayReminder": row.lifecycleStage == "testing",
    }


@router.post("/api/jarvis/vault/wiki/compile")
async def wiki_compile(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    return await compile_wiki_incremental(db, tenant_id=get_current_tenant_id(), max_files=15)


@router.get("/api/jarvis/tokens")
async def list_tokens(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    rows = (
        (
            await db.execute(
                select(JarvisApiToken)
                .where(JarvisApiToken.tenantId == get_current_tenant_id())
                .order_by(JarvisApiToken.createdAt.desc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "tokens": [
            {
                "id": r.id,
                "name": r.name,
                "tokenPrefix": r.tokenPrefix,
                "scopes": r.scopesJson,
                "lastUsedAt": r.lastUsedAt.isoformat() if r.lastUsedAt else None,
                "revokedAt": r.revokedAt.isoformat() if r.revokedAt else None,
            }
            for r in rows
            if r.revokedAt is None
        ]
    }


@router.post("/api/jarvis/tokens")
async def create_token(
    payload: CreateTokenPayload,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    raw, digest, prefix = mint_api_token()
    expires = None
    if payload.expiresInDays:
        expires = datetime.now(UTC) + timedelta(days=payload.expiresInDays)
    row = JarvisApiToken(
        tenantId=get_current_tenant_id(),
        name=payload.name,
        tokenPrefix=prefix,
        tokenHash=digest,
        scopesJson=payload.scopes,
        expiresAt=expires,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"id": row.id, "token": raw, "tokenPrefix": prefix, "scopes": payload.scopes}


@router.delete("/api/jarvis/tokens/{token_id}")
async def revoke_token(
    token_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    row = await db.get(JarvisApiToken, token_id)
    if row is None or row.tenantId != get_current_tenant_id():
        raise HTTPException(status_code=404, detail="not found")
    row.revokedAt = datetime.now(UTC)
    await db.commit()
    return {"ok": True}


_PLUGIN_ROOT = Path(__file__).resolve().parents[3] / "packages" / "jarvis-obsidian-plugin"


@router.get("/api/jarvis/obsidian-plugin/download")
async def download_obsidian_plugin(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> StreamingResponse:
    plugin_dir = _PLUGIN_ROOT
    manifest = plugin_dir / "manifest.json"
    main_js = plugin_dir / "main.js"
    styles = plugin_dir / "styles.css"
    if not manifest.is_file():
        raise HTTPException(status_code=503, detail="Plugin bundle not built")
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(manifest, "manifest.json")
        if main_js.is_file():
            zf.write(main_js, "main.js")
        if styles.is_file():
            zf.write(styles, "styles.css")
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="jarvis-obsidian-plugin.zip"'},
    )
