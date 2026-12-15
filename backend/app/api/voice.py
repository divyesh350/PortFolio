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
import io
import logging
import time
from typing import Annotated, Any

import edge_tts
import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import JarvisSettings
from app.db.session import get_db_session
from app.services.orchestrator import run_neural_turn
from app.services.secrets import resolve_secret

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


async def _transcribe_audio_bytes(
    db: AsyncSession, audio_bytes: bytes, filename: str, content_type: str
) -> tuple[str, str]:
    groq_key = await resolve_secret(db, "groq")
    if groq_key:
        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {groq_key}"},
                    files={
                        "file": (
                            filename or "voice.webm",
                            audio_bytes,
                            content_type or "audio/webm",
                        )
                    },
                    data={"model": "whisper-large-v3-turbo", "response_format": "json"},
                )
                if resp.is_success:
                    text = str(resp.json().get("text") or "").strip()
                    if text:
                        return text, "groq/whisper-large-v3-turbo"
        except httpx.HTTPError as exc:
            logger.warning("Groq Whisper transcription failed: %s", exc)

    gemini_key = await resolve_secret(db, "gemini")
    if gemini_key:
        try:
            b64 = base64.b64encode(audio_bytes).decode("ascii")
            mime = content_type if content_type.startswith("audio/") else "audio/webm"
            url = (
                "https://generativelanguage.googleapis.com/v1beta/models/"
                f"gemini-2.5-flash:generateContent?key={gemini_key}"
            )
            body = {
                "contents": [
                    {
                        "role": "user",
                        "parts": [
                            {
                                "text": "Transcribe the user's speech accurately. Return ONLY the transcript text."
                            },
                            {"inlineData": {"mimeType": mime, "data": b64}},
                        ],
                    }
                ]
            }
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(url, json=body)
                if resp.is_success:
                    parts = (
                        resp.json().get("candidates", [{}])[0].get("content", {}).get("parts", [])
                    )
                    text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
                    if text:
                        return text, "gemini-2.5-flash-audio"
        except httpx.HTTPError as exc:
            logger.warning("Gemini audio transcription failed: %s", exc)

    raise HTTPException(
        status_code=503,
        detail="No speech transcription key available (configure Groq or Gemini API key in Settings).",
    )


async def _synthesize_speech_mp3(
    db: AsyncSession, text: str, *, voice_id: str | None = None
) -> tuple[bytes, str]:
    settings_row = (await db.execute(select(JarvisSettings).limit(1))).scalar_one_or_none()
    chosen_voice = (
        voice_id
        or (settings_row.pairedEdgeVoiceId if settings_row else None)
        or "en-US-ChristopherNeural"
    )
    clean_text = text.replace("**", "").replace("`", "")[:1600]
    comm = edge_tts.Communicate(clean_text, chosen_voice)
    buf = io.BytesIO()
    async for chunk in comm.stream():
        if chunk.get("type") == "audio" and chunk.get("data"):
            buf.write(chunk["data"])
    return buf.getvalue(), f"edge-tts:{chosen_voice}"


@router.post("/transcribe")
async def transcribe_voice(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    file: Annotated[UploadFile, File()],
) -> dict[str, Any]:
    """Transcribe recorded microphone audio into text."""
    t0 = time.monotonic()
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty audio upload.")
    text, provider = await _transcribe_audio_bytes(
        db, raw, file.filename or "audio.webm", file.content_type or "audio/webm"
    )
    return {
        "text": text,
        "provider": provider,
        "latencyMs": int((time.monotonic() - t0) * 1000),
    }


@router.post("/speak")
async def speak_text(
    payload: SpeakRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    """Synthesize spoken MP3 audio for an assistant reply."""
    audio_bytes, engine = await _synthesize_speech_mp3(db, payload.text, voice_id=payload.voiceId)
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
    """Provide Live Voice session status (Gemini Live config if available, else Hybrid)."""
    gemini_key = await resolve_secret(db, "gemini")
    groq_key = await resolve_secret(db, "groq")
    return {
        "mode": "hybrid" if (groq_key or gemini_key) else "browser_speech",
        "geminiConfigured": bool(gemini_key),
        "groqWhisperConfigured": bool(groq_key),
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
            mp3_bytes, voice_engine = await _synthesize_speech_mp3(db, str(turn_res["reply"]))
            if mp3_bytes:
                audio_b64 = base64.b64encode(mp3_bytes).decode("ascii")
        except Exception as exc:
            logger.warning("TTS synthesis failed (falling back to browser speech): %s", exc)

    return {
        **turn_res,
        "transcript": payload.transcript,
        "audioBase64": audio_b64,
        "voiceEngine": voice_engine,
    }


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
) -> dict[str, Any]:
    """Single-request audio upload -> STT -> Multi-Agent Orchestrator -> TTS MP3 response."""
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty audio upload.")
    transcript, stt_provider = await _transcribe_audio_bytes(
        db, raw, file.filename or "voice.webm", file.content_type or "audio/webm"
    )
    redis_client = getattr(request.app.state, "redis", None)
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
            mp3_bytes, voice_engine = await _synthesize_speech_mp3(db, str(turn_res["reply"]))
            if mp3_bytes:
                audio_b64 = base64.b64encode(mp3_bytes).decode("ascii")
        except Exception as exc:
            logger.warning("TTS synthesis failed: %s", exc)

    return {
        **turn_res,
        "transcript": transcript,
        "sttProvider": stt_provider,
        "audioBase64": audio_b64,
        "voiceEngine": voice_engine,
    }
