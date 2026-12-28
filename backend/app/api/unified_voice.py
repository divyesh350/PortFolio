"""
File: unified_voice.py
Description: Unified VoiceProvider API routes (`/api/voice/*`) with automatic fallback,
             SSE streaming, realtime WebSocket synthesis, voice cloning, agents, health, usage.

Routes:
    - POST /api/voice/tts           - Synthesize audio (MP3/WAV or JSON metadata)
    - POST /api/voice/stream        - Stream audio chunks via SSE (or raw bytes)
    - WS   /api/voice/realtime/ws   - Duplex realtime WebSocket synthesis
    - GET  /api/voice/voices        - List voices across configured providers
    - POST /api/voice/clone         - Clone a voice (Fish Audio / ElevenLabs)
    - POST /api/voice/agent         - Create hosted voice agent
    - POST /api/voice/agent/session - Issue short-lived voice agent session token
    - GET  /api/voice/health        - Health check across all voice providers
    - GET  /api/voice/usage         - Monthly usage & quota status

Dependencies:
    - fastapi
    - sqlalchemy.ext.asyncio
    - app.services.voice

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import time
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audio_input import MAX_AUDIO, read_audio, valid_audio
from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import (
    SESSION_COOKIE_NAME,
    TENANT_SESSION_COOKIE_NAME,
    AdminSessionPayload,
    verify_session_token,
    verify_tenant_token,
)
from app.core.utils import get_jarvis_settings, get_redis, redis_get_str, redis_set_str
from app.db.session import get_db_session
from app.services.orchestrator import run_neural_turn
from app.services.session_context import build_stt_context_hint, load_session_context
from app.services.voice import (
    STTRequest,
    STTService,
    TTSRequest,
    VoiceAgentConfig,
    VoiceProviderError,
    VoiceService,
    merge_voice_fallback_config,
)
from app.services.voice.base import clean_speech_text
from app.services.voice.speech_locale import stt_iso6391

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/voice", tags=["unified-voice"])


class UnifiedTTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    voiceId: str | None = None
    model: str | None = None
    format: str = "mp3"
    speed: float = Field(default=1.0, ge=0.25, le=4.0)
    latency: str = "normal"
    provider: str | None = None
    useCase: str = "tts"
    isLiveCall: bool = False
    responseType: str = "binary"  # "binary" | "json"


class CreateAgentRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    systemPrompt: str = Field(..., min_length=1, max_length=8000)
    voiceId: str = ""
    model: str = "live-3"
    tools: list[dict[str, Any]] = []
    metadata: dict[str, Any] = {}


class AgentSessionRequest(BaseModel):
    agentId: str = Field(..., min_length=1, max_length=200)
    provider: str | None = None


class LiveToolCallRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    arguments: dict[str, Any] = {}


def _to_tts_request(payload: UnifiedTTSRequest) -> TTSRequest:
    uc = (
        payload.useCase
        if payload.useCase in ("tts", "streaming", "realtime", "voice-agent")
        else "tts"
    )
    return TTSRequest(
        text=payload.text,
        voice_id=payload.voiceId,
        model=payload.model,
        format=payload.format,
        speed=payload.speed,
        latency=payload.latency,
        provider=payload.provider,
        use_case=uc,  # type: ignore[arg-type]
        is_live_call=payload.isLiveCall,
    )


def _authorize_ws(websocket: WebSocket) -> AdminSessionPayload | None:
    settings = get_settings()
    tenant_token = websocket.cookies.get(TENANT_SESSION_COOKIE_NAME)
    if tenant_token:
        tenant_key = (settings.tenant_jwt_key or settings.auth_secret).strip()
        if tenant_key:
            sess = verify_tenant_token(tenant_token, tenant_key)
            if sess is not None:
                return sess
    token = websocket.cookies.get(SESSION_COOKIE_NAME)
    if token:
        return verify_session_token(token, secret_override=settings.auth_secret or None)
    return None


@router.post("/tts")
async def synthesize_tts(
    payload: UnifiedTTSRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    """Synthesize speech with automatic provider fallback."""
    svc = VoiceService(db, get_redis(request))
    try:
        res = await svc.synthesize(_to_tts_request(payload))
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc

    headers = {
        "X-Voice-Provider": res.provider,
        "X-Voice-Engine": f"{res.provider}:{res.voice_id}",
        "X-Voice-Model": res.model,
        "X-Voice-Latency-Ms": str(res.latency_ms),
        "X-Voice-Fallback-Count": str(res.fallback_count),
        "X-Voice-Cached": "1" if res.cached else "0",
    }
    if res.trace_id:
        headers["X-Voice-Trace-Id"] = res.trace_id

    if payload.responseType == "json":
        body = json.dumps(
            {
                "audioBase64": base64.b64encode(res.audio).decode("ascii"),
                "contentType": res.content_type,
                "provider": res.provider,
                "model": res.model,
                "voiceId": res.voice_id,
                "latencyMs": res.latency_ms,
                "fallbackCount": res.fallback_count,
                "cached": res.cached,
                "traceId": res.trace_id,
            }
        )
        return Response(content=body, media_type="application/json", headers=headers)

    return Response(content=res.audio, media_type=res.content_type, headers=headers)


@router.post("/stream")
async def stream_tts(
    payload: UnifiedTTSRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    mode: Annotated[str, Query()] = "sse",
) -> StreamingResponse:
    """Stream synthesized audio chunks via SSE (`text/event-stream`) or raw audio bytes."""
    svc = VoiceService(db, get_redis(request))
    tts_req = _to_tts_request(payload)
    tts_req.use_case = "streaming"

    async def sse_gen():
        sent_meta = False
        try:
            async for chunk, provider_name, fallback_count in svc.stream_synthesize(tts_req):
                if not sent_meta:
                    meta = json.dumps(
                        {"type": "meta", "provider": provider_name, "fallbackCount": fallback_count}
                    )
                    yield f"data: {meta}\n\n"
                    sent_meta = True
                evt = json.dumps(
                    {
                        "type": "audio",
                        "provider": provider_name,
                        "chunkBase64": base64.b64encode(chunk).decode("ascii"),
                    }
                )
                yield f"data: {evt}\n\n"
            yield f"data: {json.dumps({'type': 'done'})}\n\n"
        except VoiceProviderError as exc:
            yield f"data: {json.dumps({'type': 'error', 'detail': str(exc)})}\n\n"

    async def raw_gen():
        async for chunk, _, _ in svc.stream_synthesize(tts_req):
            yield chunk

    if mode == "raw":
        return StreamingResponse(raw_gen(), media_type="audio/mpeg")
    return StreamingResponse(
        sse_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.websocket("/realtime/ws")
async def realtime_tts_ws(
    websocket: WebSocket,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> None:
    """Duplex live-call WebSocket: audio/text turns -> STT -> Orchestrator -> Fish/ElevenLabs TTS stream."""
    ws_admin = _authorize_ws(websocket)
    if ws_admin is None:
        await websocket.close(code=4401)
        return
    redis_client = getattr(websocket.app.state, "redis", None)
    sid = getattr(ws_admin, "sid", None)
    if redis_client is not None and sid:
        with contextlib.suppress(Exception):
            if await redis_client.get(f"revoked:sid:{sid}"):
                await websocket.close(code=4401)
                return
    from app.core.utils import account_context, resolve_account_scope, scope_redis_key

    ws_scope = resolve_account_scope(ws_admin)
    await websocket.accept()
    svc = VoiceService(db, redis_client)
    active_task: asyncio.Task[None] | None = None
    cancel_event = asyncio.Event()

    async def _cancel_active() -> None:
        nonlocal active_task
        cancel_event.set()
        if active_task is not None and not active_task.done():
            active_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await active_task
        active_task = None

    async def _stream_tts_over_ws(
        text: str,
        *,
        voice_id: str | None = None,
        model: str | None = None,
        provider: str | None = None,
        voice_service: VoiceService | None = None,
        emit_flush: bool = True,
        turn_id: str | None = None,
    ) -> None:
        tts_req = TTSRequest(
            text=text,
            voice_id=voice_id,
            model=model,
            provider=provider,
            use_case="realtime",
            is_live_call=True,
            cache_ttl_sec=0,
        )
        sent_meta = False
        started = time.monotonic()
        async for chunk, provider_name, fb_count in (voice_service or svc).stream_synthesize(
            tts_req
        ):
            if cancel_event.is_set():
                return
            if not sent_meta:
                logger.info(
                    "Voice first audio provider=%s elapsed_ms=%d",
                    provider_name,
                    int((time.monotonic() - started) * 1000),
                )
                meta_frame: dict[str, Any] = {
                    "type": "meta",
                    "provider": provider_name,
                    "fallbackCount": fb_count,
                }
                if turn_id:
                    meta_frame["turnId"] = turn_id
                await websocket.send_json(meta_frame)
                sent_meta = True
            audio_frame: dict[str, Any] = {
                "type": "audio",
                "provider": provider_name,
                "fallbackCount": fb_count,
                "chunkBase64": base64.b64encode(chunk).decode("ascii"),
            }
            if turn_id:
                audio_frame["turnId"] = turn_id
            await websocket.send_json(audio_frame)
        if emit_flush and not cancel_event.is_set():
            flush_frame: dict[str, Any] = {"type": "flush"}
            if turn_id:
                flush_frame["turnId"] = turn_id
            await websocket.send_json(flush_frame)

    async def _run_live_turn(msg: dict[str, Any], msg_type: str) -> None:
        last_reply = ""
        speech_task: asyncio.Task[None] | None = None
        turn_started = time.monotonic()
        turn_id = str(msg.get("turnId") or "").strip() or None
        session_id = str(msg.get("sessionId") or "").strip() or None
        try:
            if turn_id:
                idemp_key = scope_redis_key(ws_scope, f"jarvis:voice:turn:idemp:{turn_id}")
                cached = await redis_get_str(redis_client, idemp_key)
                if cached:
                    with contextlib.suppress(json.JSONDecodeError, TypeError):
                        parsed = json.loads(cached)
                        if isinstance(parsed, dict):
                            last_reply = str(parsed.get("reply") or "")
                            await websocket.send_json(
                                {
                                    "type": "turn_result",
                                    **parsed,
                                    "turnId": turn_id,
                                    "deduplicated": True,
                                }
                            )
                            if bool(msg.get("speakReply", True)) and last_reply:
                                speak_text = clean_speech_text(last_reply, max_chars=700)
                                if speak_text:
                                    await _stream_tts_over_ws(
                                        speak_text,
                                        voice_id=msg.get("voiceId"),
                                        model=msg.get("model"),
                                        provider=msg.get("provider"),
                                        turn_id=turn_id,
                                    )
                            return

            transcript = str(msg.get("transcript") or msg.get("text") or "").strip()
            stt_provider: str | None = None
            if msg_type == "audio_turn":
                audio_b64 = str(msg.get("audioBase64") or "").strip()
                if not audio_b64:
                    await websocket.send_json(
                        {"type": "error", "detail": "Empty audio payload.", "turnId": turn_id}
                    )
                    return
                try:
                    raw_bytes = (
                        base64.b64decode(audio_b64, validate=True)
                        if len(audio_b64) <= 4 * ((MAX_AUDIO + 2) // 3)
                        else b""
                    )
                except ValueError:
                    raw_bytes = b""
                if not valid_audio(raw_bytes, str(msg.get("contentType") or "audio/webm")):
                    await websocket.send_json(
                        {
                            "type": "error",
                            "detail": "Invalid audio. Record again or type your request.",
                            "turnId": turn_id,
                        }
                    )
                    return
                lang_hint = msg.get("language")
                if not lang_hint:
                    settings_row = await get_jarvis_settings(db, create_if_missing=False)
                    raw_prefs = (
                        settings_row.modelPreferences.get("voice")
                        if settings_row and isinstance(settings_row.modelPreferences, dict)
                        else None
                    )
                    merged = merge_voice_fallback_config(raw_prefs)
                    lang_hint = stt_iso6391(str(merged.get("speechLocale") or "en-IN"))
                session_ctx = await load_session_context(db, redis_client, session_id)
                stt_hint = build_stt_context_hint(
                    session_ctx,
                    explicit_hint=str(msg.get("contextHint") or "").strip() or None,
                )
                res_stt = await STTService(db, redis_client).transcribe(
                    STTRequest(
                        audio_bytes=raw_bytes,
                        filename=str(msg.get("filename") or "voice.webm"),
                        content_type=str(msg.get("contentType") or "audio/webm"),
                        language=lang_hint,
                        context_hint=stt_hint,
                    )
                )
                transcript = res_stt.text.strip()
                stt_provider = f"{res_stt.provider}/{res_stt.model}"
                if cancel_event.is_set():
                    return
                await websocket.send_json(
                    {
                        "type": "transcript",
                        "text": transcript,
                        "sttProvider": stt_provider,
                        "turnId": turn_id,
                    }
                )

            if not transcript:
                await websocket.send_json(
                    {"type": "error", "detail": "No speech detected.", "turnId": turn_id}
                )
                return

            async def _is_cancelled() -> bool:
                return cancel_event.is_set()

            async def _start_speech(reply: str) -> None:
                nonlocal speech_task, last_reply
                if reply:
                    last_reply = reply
                if speech_task is not None or not bool(msg.get("speakReply", True)):
                    return
                speak_text = clean_speech_text(reply, max_chars=700)
                if not speak_text or cancel_event.is_set():
                    return

                async def _speak() -> None:
                    # A separate DB session avoids concurrent operations on the
                    # orchestrator's AsyncSession while persistence finishes.
                    async with contextlib.aclosing(get_db_session()) as sessions:
                        async for voice_db in sessions:
                            await _stream_tts_over_ws(
                                speak_text,
                                voice_id=msg.get("voiceId"),
                                model=msg.get("model"),
                                provider=msg.get("provider"),
                                voice_service=VoiceService(voice_db, redis_client),
                                emit_flush=False,
                                turn_id=turn_id,
                            )

                speech_task = asyncio.create_task(_speak())

            logger.info(
                "Voice transcription ready elapsed_ms=%d",
                int((time.monotonic() - turn_started) * 1000),
            )
            with account_context(ws_scope.tenant_id, ws_scope.owner_id):
                turn_res = await run_neural_turn(
                    db,
                    redis_client,
                    prompt=transcript,
                    save_messages=bool(msg.get("saveMessages", True)),
                    agent_id=str(msg.get("agentId") or "auto"),
                    provider_override=msg.get("providerOverride"),
                    model_override=msg.get("modelOverride"),
                    session_id=session_id,
                    disconnect_check=_is_cancelled,
                    on_reply_ready=_start_speech,
                    voice_mode=True,
                )
            if cancel_event.is_set() or turn_res.get("cancelled"):
                return
            last_reply = str(turn_res.get("reply") or "")
            turn_payload = {
                **turn_res,
                "turnId": turn_id,
                "transcript": transcript,
                "sttProvider": stt_provider,
            }
            if turn_id:
                await redis_set_str(
                    redis_client,
                    scope_redis_key(ws_scope, f"jarvis:voice:turn:idemp:{turn_id}"),
                    json.dumps(turn_payload, default=str),
                    ex=600,
                )
            await websocket.send_json({"type": "turn_result", **turn_payload})
            if speech_task is None and last_reply:
                await _start_speech(last_reply)
            if speech_task is not None:
                await speech_task
            if not cancel_event.is_set():
                await websocket.send_json({"type": "flush"})
        except asyncio.CancelledError:
            raise
        except VoiceProviderError as exc:
            if not cancel_event.is_set():
                with contextlib.suppress(Exception):
                    await websocket.send_json(
                        {
                            "type": "error",
                            "detail": str(exc),
                            "reply": last_reply,
                            "turnId": turn_id,
                            "ttsFailed": True,
                        }
                    )
        except Exception:
            if not cancel_event.is_set():
                with contextlib.suppress(Exception):
                    await websocket.send_json(
                        {
                            "type": "error",
                            "detail": "Voice turn failed. Retry or continue in text chat.",
                            "reply": last_reply,
                            "turnId": turn_id,
                            "ttsFailed": False,
                        }
                    )

        finally:
            if speech_task is not None:
                if not speech_task.done():
                    speech_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await speech_task

    async def _run_raw_tts(msg: dict[str, Any]) -> None:
        try:
            text = str(msg.get("text") or "").strip()
            if not text:
                return
            await _stream_tts_over_ws(
                text,
                voice_id=msg.get("voiceId"),
                model=msg.get("model"),
                provider=msg.get("provider"),
                turn_id=str(msg.get("turnId") or "") or None,
            )
        except asyncio.CancelledError:
            raise
        except VoiceProviderError as exc:
            if not cancel_event.is_set():
                with contextlib.suppress(Exception):
                    await websocket.send_json({"type": "error", "detail": str(exc)})

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                msg = {"type": "text", "text": raw}

            msg_type = str(msg.get("type") or "text")
            if msg_type == "close":
                await _cancel_active()
                await websocket.close()
                return
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
                continue
            if msg_type == "cancel":
                if bool(msg.get("cancelTask", False)):
                    await _cancel_active()
                else:
                    cancel_event.set()
                await websocket.send_json({"type": "cancelled"})
                continue
            if msg_type in ("audio_turn", "text_turn"):
                await _cancel_active()
                cancel_event.clear()
                active_task = asyncio.create_task(_run_live_turn(msg, msg_type))
                continue

            await _cancel_active()
            cancel_event.clear()
            active_task = asyncio.create_task(_run_raw_tts(msg))
    except WebSocketDisconnect:
        await _cancel_active()
        return


@router.get("/voices")
async def list_voices(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    provider: Annotated[str | None, Query()] = None,
) -> dict[str, Any]:
    """List available voices across configured providers."""
    svc = VoiceService(db, get_redis(request))
    voices = await svc.list_voices(provider=provider)
    return {
        "voices": [
            {
                "id": v.id,
                "name": v.name,
                "provider": v.provider,
                "language": v.language,
                "gender": v.gender,
                "previewUrl": v.preview_url,
                "cloned": v.cloned,
            }
            for v in voices
        ]
    }


@router.post("/clone")
async def clone_voice(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    name: Annotated[str, Form()],
    file: Annotated[UploadFile, File()],
    provider: Annotated[str | None, Form()] = None,
    description: Annotated[str | None, Form()] = None,
) -> dict[str, str]:
    """Clone a voice on Fish Audio or ElevenLabs."""
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Reference audio file is empty.")
    svc = VoiceService(db, get_redis(request))
    try:
        return await svc.create_voice_clone(name, raw, provider=provider, description=description)
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 400, detail=str(exc)) from exc


@router.get("/realtime/token")
async def get_realtime_token(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    provider: Annotated[str | None, Query()] = None,
    agentId: Annotated[str | None, Query()] = None,
) -> dict[str, Any]:
    """Mint browser-safe live-call WebSocket token / signed URL (Fish Audio -> ElevenLabs -> Hybrid)."""
    svc = VoiceService(db, get_redis(request))
    return await svc.mint_realtime_token(provider=provider, agent_id=agentId)


@router.post("/transcribe")
async def unified_transcribe(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    file: Annotated[UploadFile, File()],
    provider: Annotated[str | None, Form()] = None,
    language: Annotated[str | None, Form()] = None,
    diarize: Annotated[bool, Form()] = False,
) -> dict[str, Any]:
    """Batch speech-to-text with fallback (ElevenLabs Scribe -> Fish ASR -> Groq -> Gemini)."""
    raw = await read_audio(file)
    stt = STTService(db, get_redis(request))
    try:
        res = await stt.transcribe(
            STTRequest(
                audio_bytes=raw,
                filename=file.filename or "voice.webm",
                content_type=file.content_type or "audio/webm",
                language=language,
                diarize=diarize,
                provider=provider,
            )
        )
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc
    return {
        "text": res.text,
        "provider": res.provider,
        "model": res.model,
        "latencyMs": res.latency_ms,
        "languageCode": res.language_code,
        "fallbackCount": res.fallback_count,
        "speakers": res.speakers,
    }


@router.get("/transcribe/token")
async def get_realtime_stt_token(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Mint a single-use Scribe Realtime WebSocket token for browser live captions."""
    stt = STTService(db, get_redis(request))
    try:
        return await stt.get_realtime_stt_token()
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc


@router.post("/live-tool")
async def execute_live_voice_tool(
    payload: LiveToolCallRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Execute a live-call tool (read-only portfolio search or approval-gated proposal)."""
    svc = VoiceService(db, get_redis(request))
    return await svc.execute_live_tool_call(payload.name, payload.arguments)


@router.post("/agent")
async def create_voice_agent(
    payload: CreateAgentRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, str]:
    """Create a hosted voice agent (Fish Audio -> ElevenAgents fallback)."""
    svc = VoiceService(db, get_redis(request))
    registry, fb, active_provider, _, settings_row = await svc.build_context()
    preferred = svc._override_for_use_case(settings_row, "voice-agent") or active_provider

    async def _create(prov: Any) -> tuple[str, str]:
        aid = await prov.create_voice_agent(
            VoiceAgentConfig(
                name=payload.name,
                system_prompt=payload.systemPrompt,
                voice_id=payload.voiceId,
                model=payload.model,
                tools=payload.tools,
                metadata=payload.metadata,
            )
        )
        return aid, prov.name

    try:
        (agent_id, used_provider), fb_count = await registry.execute_with_fallback(
            _create,
            primary_provider=preferred,
            fallback_config=fb,
            use_case="voice-agent",
        )
        return {
            "agentId": agent_id,
            "provider": used_provider,
            "fallbackCount": str(fb_count),
        }
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc


class AutoDiscoverAgentsRequest(BaseModel):
    provider: str | None = None
    forceRefresh: bool = True


@router.post("/agents/auto-discover")
async def auto_discover_voice_agents(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    payload: AutoDiscoverAgentsRequest | None = None,
) -> dict[str, Any]:
    """Auto-discover or provision Agent IDs for configured ElevenLabs & Fish Audio keys."""
    svc = VoiceService(db, get_redis(request))
    return await svc.auto_configure_agents(
        provider=payload.provider if payload else None,
        force_refresh=payload.forceRefresh if payload else True,
    )


@router.post("/agent/session")
async def create_voice_agent_session(
    payload: AgentSessionRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Issue a short-lived voice agent session token (Fish Audio -> ElevenAgents)."""
    svc = VoiceService(db, get_redis(request))
    registry, fb, active_provider, _, settings_row = await svc.build_context()
    preferred = (
        payload.provider
        or svc._override_for_use_case(settings_row, "voice-agent")
        or active_provider
    )
    try:
        sess, _ = await registry.execute_with_fallback(
            lambda p: p.create_agent_session(payload.agentId),
            primary_provider=preferred,
            fallback_config=fb,
            use_case="voice-agent",
        )
        return {
            "sessionId": sess.session_id,
            "agentId": sess.agent_id,
            "provider": sess.provider,
            "token": sess.token,
            "expiresAt": sess.expires_at,
            "websocketUrl": sess.websocket_url,
        }
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc


@router.get("/fallback-config")
async def get_voice_fallback_config(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return merged voice fallback & per-use-case provider configuration."""
    settings_row = await get_jarvis_settings(db, create_if_missing=False)
    raw = (
        settings_row.modelPreferences.get("voice")
        if settings_row and isinstance(settings_row.modelPreferences, dict)
        else None
    )
    return merge_voice_fallback_config(raw)


@router.post("/fallback-config")
async def update_voice_fallback_config(
    payload: dict[str, Any],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Persist voice fallback & per-use-case provider overrides in JarvisSettings."""
    settings_row = await get_jarvis_settings(db, create_if_missing=True)
    assert settings_row is not None
    existing = (
        dict(settings_row.modelPreferences)
        if isinstance(settings_row.modelPreferences, dict)
        else {}
    )
    current_voice = existing.get("voice") if isinstance(existing.get("voice"), dict) else {}
    merged_input = {**current_voice, **payload}
    merged = merge_voice_fallback_config(merged_input)
    existing["voice"] = merged
    settings_row.modelPreferences = existing
    await db.commit()
    return merged


@router.get("/health")
async def voice_health(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return readiness & health status for all voice providers."""
    svc = VoiceService(db, get_redis(request))
    return await svc.health_check_all()


@router.get("/usage")
async def voice_usage(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return monthly character/request usage and Murf quota telemetry."""
    svc = VoiceService(db, get_redis(request))
    return await svc.get_usage_stats()
