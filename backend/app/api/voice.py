"""
File: voice.py
Description: Voice AI API endpoints for Today Orb click-to-speak & Chat Voice Stage.
             Supports Groq Whisper / Gemini audio transcription, Edge TTS & Murf speech
             synthesis, Gemini Live token config, and unified voice turn execution.

Routes:
    - POST /api/jarvis/voice/transcribe
    - POST /api/jarvis/voice/speak
    - POST /api/jarvis/voice/live-token
    - POST /api/jarvis/voice/turn

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import base64
import contextlib
import json
import logging
import time
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audio_input import read_audio
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_jarvis_settings, get_redis, redis_get_str, redis_set_str
from app.db.session import get_db_session
from app.services.orchestrator import run_neural_turn
from app.services.secrets import resolve_many_secrets
from app.services.session_context import build_stt_context_hint, load_session_context
from app.services.voice import STTRequest, STTService, TTSRequest, VoiceProviderError, VoiceService
from app.services.voice.base import clean_speech_text
from app.services.voice.speech_locale import stt_iso6391
from app.services.voice.types import merge_voice_fallback_config

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/jarvis/voice", tags=["voice"])


class SpeakRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=3000)
    voiceId: str | None = None
    provider: str | None = None


class VoiceTurnRequest(BaseModel):
    transcript: str = Field(..., min_length=1, max_length=4000)
    agentId: str = "auto"
    providerOverride: str | None = None
    modelOverride: str | None = None
    speakReply: bool = True
    saveMessages: bool = True
    sessionId: str | None = None
    turnId: str | None = None


def _voice_idemp_key(request: Request, turn_id: str | None) -> str | None:
    hdrs = getattr(request, "headers", None)
    key = (
        (turn_id or "").strip()
        or (hdrs.get("x-idempotency-key") if hdrs else None)
        or (hdrs.get("idempotency-key") if hdrs else None)
    )
    return key.strip() if key and key.strip() else None


async def _load_cached_voice_turn(
    redis_client: Redis | None, idemp_key: str | None
) -> dict[str, Any] | None:
    if not idemp_key:
        return None
    cached = await redis_get_str(redis_client, f"jarvis:voice:turn:idemp:{idemp_key}")
    if not cached:
        return None
    with contextlib.suppress(json.JSONDecodeError, TypeError):
        parsed = json.loads(cached)
        if isinstance(parsed, dict):
            return {**parsed, "deduplicated": True}
    return None


async def _save_cached_voice_turn(
    redis_client: Redis | None, idemp_key: str | None, result: dict[str, Any]
) -> None:
    if not idemp_key or result.get("cancelled"):
        return
    compact = dict(result)
    dumped = json.dumps(compact, default=str)
    if len(dumped) > 250_000 and "audioBase64" in compact:
        compact["audioBase64"] = None
        dumped = json.dumps(compact, default=str)
    await redis_set_str(redis_client, f"jarvis:voice:turn:idemp:{idemp_key}", dumped, ex=600)


async def _stt_language_hint(db: AsyncSession) -> str | None:
    settings_row = await get_jarvis_settings(db, create_if_missing=False)
    raw_prefs = (
        settings_row.modelPreferences.get("voice")
        if settings_row and isinstance(settings_row.modelPreferences, dict)
        else None
    )
    merged = merge_voice_fallback_config(raw_prefs)
    return stt_iso6391(str(merged.get("speechLocale") or "en-IN"))


async def _transcribe_audio_bytes(
    db: AsyncSession,
    audio_bytes: bytes,
    filename: str,
    content_type: str,
    *,
    redis_client: Redis | None = None,
) -> tuple[str, str]:
    try:
        lang = await _stt_language_hint(db)
        res = await STTService(db, redis_client).transcribe(
            STTRequest(
                audio_bytes=audio_bytes,
                filename=filename,
                content_type=content_type,
                language=lang,
            )
        )
        return res.text, f"{res.provider}/{res.model}"
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc


async def _synthesize_speech_mp3(
    db: AsyncSession,
    text: str,
    *,
    voice_id: str | None = None,
    provider: str | None = None,
    redis_client: Redis | None = None,
) -> tuple[bytes, str]:
    svc = VoiceService(db, redis_client)
    res = await svc.synthesize(
        TTSRequest(
            text=text,
            voice_id=voice_id,
            provider=provider,
            use_case="tts",
        )
    )
    return res.audio, f"{res.provider}:{res.voice_id}"


@router.post("/transcribe")
async def transcribe_voice(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    file: Annotated[UploadFile, File()],
) -> dict[str, Any]:
    """Transcribe recorded microphone audio into text via unified STTService."""
    t0 = time.monotonic()
    raw = await read_audio(file)
    text, provider = await _transcribe_audio_bytes(
        db,
        raw,
        file.filename or "audio.webm",
        file.content_type or "audio/webm",
        redis_client=get_redis(request),
    )
    return {
        "text": text,
        "provider": provider,
        "latencyMs": int((time.monotonic() - t0) * 1000),
    }


@router.post("/speak")
async def speak_text(
    payload: SpeakRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    """Synthesize spoken MP3 audio for an assistant reply via unified VoiceService."""
    try:
        audio_bytes, engine = await _synthesize_speech_mp3(
            db,
            payload.text,
            voice_id=payload.voiceId,
            provider=payload.provider,
            redis_client=get_redis(request),
        )
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc
    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers={"X-Voice-Engine": engine},
    )


@router.post("/live-token")
async def issue_live_voice_token(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Provide Live Voice session status and configured voice provider readiness."""
    secrets = await resolve_many_secrets(
        db,
        [
            "gemini",
            "groq",
            "fish_audio_tts",
            "fish_audio_agents",
            "murf",
            "elevenlabs",
            "elevenlabs_agent_id",
            "openai",
            "azure_speech",
            "google_tts",
        ],
    )
    settings_row = await get_jarvis_settings(db, create_if_missing=False)
    gemini_key = secrets.get("gemini")
    groq_key = secrets.get("groq")
    eleven_key = secrets.get("elevenlabs")
    fish_key = secrets.get("fish_audio_tts") or secrets.get("fish_audio_agents")
    return {
        "mode": "hybrid"
        if (groq_key or gemini_key or eleven_key or secrets.get("fish_audio_tts"))
        else "browser_speech",
        "activeVoiceProvider": settings_row.activeVoiceProvider if settings_row else "edge",
        "voiceEngineMode": settings_row.voiceEngineMode if settings_row else "classic",
        "geminiConfigured": bool(gemini_key),
        "groqWhisperConfigured": bool(groq_key),
        "fishConfigured": bool(fish_key),
        "fishSttConfigured": bool(secrets.get("fish_audio_tts")),
        "murfConfigured": bool(secrets.get("murf")),
        "elevenlabsConfigured": bool(eleven_key),
        "elevenlabsAgentConfigured": bool(secrets.get("elevenlabs_agent_id")),
        "openaiConfigured": bool(secrets.get("openai")),
        "azureConfigured": bool(secrets.get("azure_speech")),
        "googleTtsConfigured": bool(secrets.get("google_tts")),
        "edgeTtsReady": True,
        "liveCostRatePerMin": {"tier": "free"},
    }


@router.post("/turn")
async def voice_turn(
    payload: VoiceTurnRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Execute a voice command turn through the multi-agent orchestrator and return TTS audio."""
    redis_client = getattr(request.app.state, "redis", None)
    idemp_key = _voice_idemp_key(request, payload.turnId)
    if cached := await _load_cached_voice_turn(redis_client, idemp_key):
        return cached

    turn_res = await run_neural_turn(
        db,
        redis_client,
        prompt=payload.transcript,
        save_messages=payload.saveMessages,
        agent_id=payload.agentId,
        provider_override=payload.providerOverride,
        model_override=payload.modelOverride,
        session_id=payload.sessionId,
        disconnect_check=request.is_disconnected,
    )

    audio_b64: str | None = None
    voice_engine: str | None = None
    if (
        not turn_res.get("cancelled")
        and not await request.is_disconnected()
        and payload.speakReply
        and turn_res.get("reply")
    ):
        try:
            speak_text = clean_speech_text(str(turn_res["reply"]), max_chars=700)
            mp3_bytes, voice_engine = await _synthesize_speech_mp3(
                db, speak_text, redis_client=redis_client
            )
            if mp3_bytes:
                audio_b64 = base64.b64encode(mp3_bytes).decode("ascii")
        except VoiceProviderError as exc:
            logger.warning("TTS synthesis failed: %s", exc)
            turn_res = {**turn_res, "ttsError": str(exc)}
        except Exception as exc:
            logger.warning("TTS synthesis failed (falling back to browser speech): %s", exc)

    response_payload = {
        **turn_res,
        "turnId": idemp_key,
        "transcript": payload.transcript,
        "audioBase64": audio_b64,
        "voiceEngine": voice_engine,
    }
    await _save_cached_voice_turn(redis_client, idemp_key, response_payload)
    return response_payload


@router.post("/audio-turn")
async def voice_audio_turn(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    file: Annotated[UploadFile, File()],
    agentId: Annotated[str, Form()] = "auto",
    providerOverride: Annotated[str | None, Form()] = None,
    modelOverride: Annotated[str | None, Form()] = None,
    speakReply: Annotated[bool, Form()] = True,
    sessionId: Annotated[str | None, Form()] = None,
    language: Annotated[str | None, Form()] = None,
    turnId: Annotated[str | None, Form()] = None,
    contextHint: Annotated[str | None, Form()] = None,
) -> dict[str, Any]:
    """Single-request audio upload -> STT -> Multi-Agent Orchestrator -> TTS MP3 response."""
    redis_client = getattr(request.app.state, "redis", None)
    idemp_key = _voice_idemp_key(request, turnId)
    if cached := await _load_cached_voice_turn(redis_client, idemp_key):
        return cached

    raw = await read_audio(file)
    lang_hint = language or await _stt_language_hint(db)
    session_ctx = await load_session_context(db, redis_client, sessionId)
    stt_hint = build_stt_context_hint(session_ctx, explicit_hint=contextHint)
    try:
        res_stt = await STTService(db, redis_client).transcribe(
            STTRequest(
                audio_bytes=raw,
                filename=file.filename or "voice.webm",
                content_type=file.content_type or "audio/webm",
                language=lang_hint,
                context_hint=stt_hint,
            )
        )
        transcript, stt_provider = res_stt.text, f"{res_stt.provider}/{res_stt.model}"
    except VoiceProviderError as exc:
        raise HTTPException(status_code=exc.status_code or 503, detail=str(exc)) from exc
    turn_res = await run_neural_turn(
        db,
        redis_client,
        prompt=transcript,
        save_messages=True,
        agent_id=agentId,
        provider_override=providerOverride,
        model_override=modelOverride,
        session_id=sessionId,
        disconnect_check=request.is_disconnected,
    )

    audio_b64: str | None = None
    voice_engine: str | None = None
    if (
        not turn_res.get("cancelled")
        and not await request.is_disconnected()
        and speakReply
        and turn_res.get("reply")
    ):
        try:
            speak_text = clean_speech_text(str(turn_res["reply"]), max_chars=700)
            mp3_bytes, voice_engine = await _synthesize_speech_mp3(
                db, speak_text, redis_client=redis_client
            )
            if mp3_bytes:
                audio_b64 = base64.b64encode(mp3_bytes).decode("ascii")
        except VoiceProviderError as exc:
            logger.warning("TTS synthesis failed: %s", exc)
            turn_res = {**turn_res, "ttsError": str(exc)}
        except Exception as exc:
            logger.warning("TTS synthesis failed: %s", exc)

    response_payload = {
        **turn_res,
        "turnId": idemp_key,
        "transcript": transcript,
        "sttProvider": stt_provider,
        "audioBase64": audio_b64,
        "voiceEngine": voice_engine,
    }
    await _save_cached_voice_turn(redis_client, idemp_key, response_payload)
    return response_payload
