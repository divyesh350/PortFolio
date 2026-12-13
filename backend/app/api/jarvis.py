"""
File: jarvis.py
Description: FastAPI endpoints for Public Recruiter AI, SSE Chat, Voice Turn, Voices, Messages,
             and Telegram Webhook.

Responsibilities:
    - Serve `/api/public/ask` with strict `isPublic = true` firewall and 15/hr IP rate limit.
    - Stream `/api/jarvis/chat` SSE events (`token`, `tool_start`, `tool_done`, `mutated_domains`, `done`, `error`).
    - Serve `/api/jarvis/voice-turn` (replay, Web Speech JSON, Groq Whisper audio -> MP3 stream).
    - Serve `/api/jarvis/voices`, `/api/jarvis/messages/{id}`, and `/api/telegram/webhook`.

Dependencies:
    - fastapi
    - httpx
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Annotated, Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.outbound_guards import format_outbound_message
from app.agents.workflow import TurnExecutionHooks, run_jarvis_turn
from app.core.auth import (
    check_distributed_rate_limit,
    get_trusted_client_ip,
    require_admin,
)
from app.core.redaction import redact_secrets
from app.core.security import AdminSessionPayload, verify_constant_time_secret
from app.core.utils import get_jarvis_settings, get_redis
from app.db.models.cms import Experience, Project, ResumeDocument, SkillGroup
from app.db.models.jarvis import JarvisMessage, JarvisProposal
from app.db.models.life_os import HabitLog, JarvisTask
from app.db.session import get_db_session
from app.google_workspace.tasks_sync import enqueue_google_task_push
from app.rag.hybrid_retriever import hybrid_retrieve
from app.router.model_factory import run_routed_completion
from app.services.approval_engine import decide_approval
from app.services.secrets import resolve_secret
from app.services.state_snapshot import get_ist_today_date, invalidate_state_snapshot
from app.services.ui_command_allowlist import sanitize_ui_command
from app.voice.stt import transcribe_audio_with_groq
from app.voice.tts_router import list_available_voices, synthesize_speech_mp3

router = APIRouter(tags=["jarvis"])

PUBLIC_ASK_MAX_CHARS = 300


def _sse_event(event: str, payload: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(payload)}\n\n"


# ---------------------------------------------------------------------------
# Public Recruiter AI (/api/public/ask) — strict isPublic = true firewall
# ---------------------------------------------------------------------------


class PublicAskPayload(BaseModel):
    question: str = Field(min_length=2, max_length=PUBLIC_ASK_MAX_CHARS)


@router.post("/api/public/ask")
async def public_ask(
    payload: PublicAskPayload,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    ip = get_trusted_client_ip(request)
    redis_client = getattr(request.app.state, "redis", None)
    from app.services.abuse_rules import check_public_recruiter_slug_allowed

    slug_allowed, _slug_remaining = await check_public_recruiter_slug_allowed(
        redis_client,
        slug="portfolio",
        daily_cap=500,
    )
    if not slug_allowed:
        return JSONResponse(
            status_code=429,
            content={"error": "Daily public recruiter quota reached for this profile."},
            headers={"X-RateLimit-Remaining": "0"},
        )

    allowed, remaining = await check_distributed_rate_limit(
        request,
        f"public_ask:{ip}",
        limit=15,
        window_ms=3600 * 1000,
    )
    if not allowed:
        return JSONResponse(
            status_code=429,
            content={
                "error": (
                    "Hourly recruiter assistant quota (15 questions/hour) reached. "
                    "Please email Divyesh directly or try again in an hour."
                )
            },
            headers={"X-RateLimit-Remaining": "0"},
        )

    projects = (
        (await db.execute(select(Project).where(Project.isPublished.is_(True)).limit(8)))
        .scalars()
        .all()
    )
    experiences = (
        (await db.execute(select(Experience).where(Experience.isPublished.is_(True)).limit(6)))
        .scalars()
        .all()
    )
    skills = (
        (await db.execute(select(SkillGroup).where(SkillGroup.isPublished.is_(True)).limit(8)))
        .scalars()
        .all()
    )
    active_resume = (
        await db.execute(select(ResumeDocument).where(ResumeDocument.isActive.is_(True)).limit(1))
    ).scalar_one_or_none()
    public_rag = await hybrid_retrieve(db, payload.question, top_k=4, public_only=True)

    context_lines = [
        f"Projects: {'; '.join(f'{p.title} ({", ".join(p.techStack[:5])})' for p in projects)}",
        f"Experience: {'; '.join(f'{e.role} at {e.company} ({e.period})' for e in experiences)}",
        f"Skills: {'; '.join(f'{s.title}: {", ".join(s.items[:8])}' for s in skills)}",
    ]
    if active_resume:
        context_lines.append(f"Resume Summary: {active_resume.summaryText[:1000]}")
    if public_rag:
        context_lines.append("Public Notes: " + " | ".join(c.content[:300] for c in public_rag))

    completion = await run_routed_completion(
        db=db,
        redis_client=get_redis(request),
        profile="public",
        surface="public_ask",
        messages=[
            {
                "role": "system",
                "content": (
                    "You are Divyesh Bakaraniya's public portfolio assistant for recruiters. "
                    "Answer concisely (max 250 tokens) using ONLY the verified public context below. "
                    "Never invent private personal details or credentials.\n\n"
                    + "\n".join(context_lines)
                ),
            },
            {"role": "user", "content": payload.question.strip()},
        ],
    )
    return JSONResponse(
        content={
            "answer": format_outbound_message(completion.text),
            "provider": completion.provider,
            "hasResumePdf": active_resume is not None,
            "remaining": remaining,
        },
        headers={"X-RateLimit-Remaining": str(remaining)},
    )


# ---------------------------------------------------------------------------
# SSE Chat & History (/api/jarvis/chat, /api/jarvis/messages/{id})
# ---------------------------------------------------------------------------


class ChatRequestPayload(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    voiceMode: bool = False


@router.get("/api/jarvis/chat")
async def get_chat_history(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    msgs = (
        (await db.execute(select(JarvisMessage).order_by(JarvisMessage.createdAt.asc()).limit(100)))
        .scalars()
        .all()
    )
    proposals = (
        (
            await db.execute(
                select(JarvisProposal)
                .where(JarvisProposal.status == "pending")
                .order_by(JarvisProposal.createdAt.desc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "messages": [
            {
                "id": m.id,
                "role": m.role,
                "content": m.content,
                "metadata": m.metadataJson,
                "createdAt": m.createdAt.isoformat(),
            }
            for m in msgs
        ],
        "proposals": [
            {
                "id": p.id,
                "kind": p.kind,
                "summary": p.summary,
                "status": p.status,
                "payload": p.payload,
            }
            for p in proposals
        ],
    }


@router.delete("/api/jarvis/chat")
async def clear_chat_history(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    await db.execute(delete(JarvisMessage))
    await db.commit()
    return {"success": True}


@router.post("/api/jarvis/chat")
async def stream_jarvis_chat(
    payload: ChatRequestPayload,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> StreamingResponse:
    redis_client = get_redis(request)

    async def event_stream() -> Any:
        queue: asyncio.Queue[str | None] = asyncio.Queue()

        async def _emit(event: str, data: Any) -> None:
            await queue.put(_sse_event(event, data))

        async def _emit_ui_command(p: dict[str, Any]) -> None:
            clean = sanitize_ui_command(p)
            if clean is not None:
                await _emit("ui_command", clean)

        hooks = TurnExecutionHooks(
            on_token=lambda d: _emit("token", {"delta": d}),
            on_tool_start=lambda name: _emit("tool_start", {"name": name}),
            on_tool_done=lambda name, ms, ok: _emit(
                "tool_done", {"name": name, "latencyMs": ms, "ok": ok}
            ),
            on_plan_created=lambda p: _emit("plan_created", p),
            on_agent_start=lambda p: _emit("agent_start", p),
            on_agent_done=lambda p: _emit("agent_done", p),
            on_rag_retrieved=lambda p: _emit("rag_retrieved", p),
            on_step_start=lambda p: _emit("step_start", p),
            on_thinking_delta=lambda p: _emit("thinking_delta", p),
            on_step_complete=lambda p: _emit("step_complete", p),
            on_browser_session_event=lambda p: _emit("browser_session_event", p),
            on_approval_required=lambda p: _emit("approval_required", p),
            on_ui_command=_emit_ui_command,
        )

        async def _run() -> None:
            try:
                result = await run_jarvis_turn(
                    db,
                    redis_client,
                    payload.message,
                    channel="voice" if payload.voiceMode else "web",
                    voice_mode=payload.voiceMode,
                    hooks=hooks,
                )
                if result.mutated_domains:
                    await _emit("mutated_domains", {"domains": result.mutated_domains})
                await _emit(
                    "done",
                    {
                        "reply": result.reply,
                        "messageId": result.assistant_message_id,
                        "assistantMessageId": result.assistant_message_id,
                        "proposals": result.created_proposals,
                        "createdProposals": result.created_proposals,
                        "actionChips": result.action_chips,
                        "mutatedDomains": result.mutated_domains,
                        "executionTrace": result.execution_trace,
                        "provider": result.execution_trace.get("provider"),
                        "model": result.execution_trace.get("model"),
                        "latencyMs": result.execution_trace.get("totalLatencyMs"),
                    },
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                safe_msg = redact_secrets(str(exc)).strip()[:240] or "Unexpected execution error."
                await _emit(
                    "error_diagnostic",
                    {
                        "code": "CHAT_TURN_FAILED",
                        "title": "Unable to Complete Request",
                        "explanation": safe_msg,
                        "remediationAction": {
                            "label": "Retry",
                            "type": "retry",
                            "retryPrompt": payload.message[:500],
                        },
                    },
                )
            finally:
                await queue.put(None)

        runner = asyncio.create_task(_run())
        try:
            while True:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=15.0)
                except TimeoutError:
                    yield ": ping\n\n"
                    continue
                if item is None:
                    break
                yield item
        finally:
            if not runner.done():
                runner.cancel()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/jarvis/messages/{message_id}")
async def get_jarvis_message(
    message_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    msg = (
        await db.execute(select(JarvisMessage).where(JarvisMessage.id == message_id))
    ).scalar_one_or_none()
    if msg is None:
        return JSONResponse(status_code=404, content={"error": "Message not found."})
    return JSONResponse(
        content={
            "message": {
                "id": msg.id,
                "role": msg.role,
                "content": msg.content,
                "metadata": msg.metadataJson,
                "createdAt": msg.createdAt.isoformat(),
            }
        },
        headers={"Cache-Control": "no-store"},
    )


# ---------------------------------------------------------------------------
# Voice Turn & Voices (/api/jarvis/voice-turn, /api/jarvis/voices)
# ---------------------------------------------------------------------------


@router.post("/api/jarvis/voice-turn")
async def voice_turn(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    t0 = time.perf_counter()
    redis_client = get_redis(request)
    content_type = request.headers.get("content-type", "")
    stt_ms = 0
    transcript = ""

    if "application/json" in content_type:
        body = await request.json()
        if body.get("replayText"):
            audio_bytes, tts_provider, tts_ms = await synthesize_speech_mp3(
                db, redis_client, str(body["replayText"]), is_live_call=True
            )
            return Response(
                content=audio_bytes,
                media_type="audio/mpeg",
                headers={
                    "X-Jarvis-TTS-Provider": tts_provider,
                    "Server-Timing": f"tts;dur={tts_ms}",
                },
            )
        if body.get("messageId"):
            msg = (
                await db.execute(select(JarvisMessage).where(JarvisMessage.id == body["messageId"]))
            ).scalar_one_or_none()
            if msg is None:
                raise HTTPException(status_code=404, detail="Message not found.")
            audio_bytes, tts_provider, tts_ms = await synthesize_speech_mp3(
                db, redis_client, msg.content, is_live_call=True
            )
            return Response(
                content=audio_bytes,
                media_type="audio/mpeg",
                headers={
                    "X-Jarvis-TTS-Provider": tts_provider,
                    "Server-Timing": f"tts;dur={tts_ms}",
                },
            )
        transcript = str(body.get("transcript") or "").strip()
    else:
        form = await request.form()
        audio_file = form.get("audio")
        if audio_file is None or not hasattr(audio_file, "read"):
            raise HTTPException(status_code=400, detail="Audio clip or transcript required.")
        raw_audio = await audio_file.read()
        transcript, stt_ms = await transcribe_audio_with_groq(
            db,
            raw_audio,
            filename=getattr(audio_file, "filename", None) or "audio.webm",
            content_type=getattr(audio_file, "content_type", None) or "audio/webm",
        )

    if not transcript:
        raise HTTPException(status_code=400, detail="Could not transcribe empty speech.")

    llm_start = time.perf_counter()
    turn_res = await run_jarvis_turn(db, redis_client, transcript, channel="voice", voice_mode=True)
    llm_ms = max(1, int((time.perf_counter() - llm_start) * 1000))
    audio_bytes, tts_provider, tts_ms = await synthesize_speech_mp3(
        db, redis_client, turn_res.reply, is_live_call=True
    )
    total_ms = max(1, int((time.perf_counter() - t0) * 1000))

    raw_steps = list(turn_res.execution_trace.get("steps") or [])[:6]
    compact_steps = [
        {
            "stepId": s.get("stepId"),
            "phase": s.get("phase"),
            "title": str(s.get("title") or "")[:90],
            "status": s.get("status", "ok"),
            "latencyMs": s.get("latencyMs"),
        }
        for s in raw_steps
        if isinstance(s, dict)
    ]
    reply_preview = quote(turn_res.reply[:1200], safe="")
    transcript_preview = quote(transcript[:300], safe="")
    steps_header = quote(json.dumps(compact_steps), safe="")
    headers: dict[str, str] = {
        "X-Jarvis-Assistant-Reply": reply_preview,
        "X-Jarvis-Transcript": transcript_preview,
        "X-Jarvis-Message-Id": turn_res.assistant_message_id or "",
        "X-Jarvis-TTS-Provider": tts_provider,
        "X-Jarvis-Mutated-Domains": ",".join(turn_res.mutated_domains),
        "X-Jarvis-Proposals-Changed": "true"
        if (turn_res.created_proposals or "proposals" in turn_res.mutated_domains)
        else "false",
        "X-Jarvis-Execution-Steps": steps_header,
        "Server-Timing": f"stt;dur={stt_ms}, llm;dur={llm_ms}, tts;dur={tts_ms}, total;dur={total_ms}",
    }
    if turn_res.created_proposals:
        headers["X-Jarvis-Created-Proposal"] = quote(
            json.dumps(turn_res.created_proposals[0]), safe=""
        )

    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers=headers,
    )


@router.get("/api/jarvis/voices")
async def get_voices(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    voices = await list_available_voices(db, get_redis(request))
    settings = await get_jarvis_settings(db)
    return JSONResponse(
        content={
            "voices": voices,
            "settings": {
                "activeVoiceProvider": settings.activeVoiceProvider if settings else "edge",
                "activeVoiceId": settings.activeVoiceId if settings else None,
                "voiceCallAutoSend": settings.voiceCallAutoSend if settings else True,
            },
        },
        headers={"Cache-Control": "no-store"},
    )


@router.patch("/api/jarvis/voices")
async def update_voices(
    body: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    settings = await get_jarvis_settings(db, create_if_missing=True)
    assert settings is not None
    for k in ("activeVoiceProvider", "activeVoiceId", "voiceCallAutoSend", "pairedEdgeVoiceId"):
        if k in body:
            setattr(settings, k, body[k])
    await db.commit()
    return {"success": True}


# ---------------------------------------------------------------------------
# Telegram Webhook (/api/telegram/webhook)
# ---------------------------------------------------------------------------


@router.post("/api/telegram/webhook")
async def telegram_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    expected_secret = await resolve_secret(db, "telegram_webhook")
    provided_secret = request.headers.get("x-telegram-bot-api-secret-token")
    if expected_secret and not verify_constant_time_secret(provided_secret, expected_secret):
        return JSONResponse(status_code=401, content={"error": "Invalid webhook secret"})

    update_payload = await request.json()
    bot_token = await resolve_secret(db, "telegram_bot")
    allowed_chat_id = await resolve_secret(db, "telegram_chat")
    redis_client = get_redis(request)

    # 1. Inline keyboard callback_query
    callback = update_payload.get("callback_query")
    if isinstance(callback, dict):
        cb_id = str(callback.get("id") or "")
        data = str(callback.get("data") or "")
        msg_obj = callback.get("message") or {}
        chat_id = str((msg_obj.get("chat") or {}).get("id") or "")
        if allowed_chat_id and chat_id != allowed_chat_id:
            return JSONResponse(status_code=200, content={"ok": True, "ignored": True})

        toast = "Done"
        if data.startswith(("task:done:", "task:todo:")):
            parts = data.split(":", 2)
            task = (
                await db.execute(select(JarvisTask).where(JarvisTask.id == parts[2]))
            ).scalar_one_or_none()
            if task:
                task.status = "completed" if parts[1] == "done" else "todo"
                task.syncStatus = "pending_push"
                await db.commit()
                await invalidate_state_snapshot(redis_client)
                background_tasks.add_task(enqueue_google_task_push, task.id)
                toast = "✅ Completed" if parts[1] == "done" else "⏳ Kept Pending"
        elif data.startswith(("habit:mark:", "habit:unmark:")):
            parts = data.split(":", 2)
            habit_name = parts[2]
            completed = parts[1] == "mark"
            today_ist = get_ist_today_date()
            existing = (
                await db.execute(
                    select(HabitLog).where(
                        HabitLog.habitName == habit_name, HabitLog.logDate == today_ist
                    )
                )
            ).scalar_one_or_none()
            if existing is None:
                db.add(HabitLog(habitName=habit_name, logDate=today_ist, completed=completed))
            else:
                existing.completed = completed
            await db.commit()
            await invalidate_state_snapshot(redis_client)
            toast = f"✅ Logged {habit_name}" if completed else f"✕ Unmarked {habit_name}"
        elif data.startswith(("prop:approve:", "prop:reject:")):
            parts = data.split(":", 2)
            prop_id = parts[2]
            decision = "approve" if parts[1] == "approve" else "reject"
            try:
                res = await decide_approval(db, redis_client, prop_id, decision, channel="telegram")
                toast = (
                    "✅ Already resolved"
                    if res.get("alreadyResolved")
                    else ("✅ Approved" if decision == "approve" else "✕ Rejected")
                )
            except (LookupError, ValueError):
                toast = "Proposal not found"

        if bot_token and cb_id:
            async with httpx.AsyncClient(timeout=8.0) as client:
                await client.post(
                    f"https://api.telegram.org/bot{bot_token}/answerCallbackQuery",
                    json={"callback_query_id": cb_id, "text": toast},
                )
        return JSONResponse(status_code=200, content={"ok": True})

    # 2. Inbound message
    message = update_payload.get("message") or {}
    chat_id = str((message.get("chat") or {}).get("id") or "")
    text = str(message.get("text") or "").strip()
    if not chat_id or (allowed_chat_id and chat_id != allowed_chat_id):
        return JSONResponse(status_code=200, content={"ok": True, "ignored": True})

    if not text and isinstance(message.get("voice"), dict) and bot_token:
        file_id = message["voice"].get("file_id")
        if file_id:
            async with httpx.AsyncClient(timeout=15.0) as client:
                meta = (
                    await client.get(
                        f"https://api.telegram.org/bot{bot_token}/getFile",
                        params={"file_id": file_id},
                    )
                ).json()
                file_path = meta.get("result", {}).get("file_path")
                if file_path:
                    audio_bytes = (
                        await client.get(
                            f"https://api.telegram.org/file/bot{bot_token}/{file_path}"
                        )
                    ).content
                    text, _ = await transcribe_audio_with_groq(
                        db, audio_bytes, filename="voice.ogg", content_type="audio/ogg"
                    )

    if text:
        result = await run_jarvis_turn(db, redis_client, text, channel="telegram")
        if bot_token:
            async with httpx.AsyncClient(timeout=10.0) as client:
                await client.post(
                    f"https://api.telegram.org/bot{bot_token}/sendMessage",
                    json={"chat_id": chat_id, "text": result.reply[:4000]},
                )

    return JSONResponse(status_code=200, content={"ok": True})
