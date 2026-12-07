"""
File: stt.py
Description: Groq Whisper audio transcription service (`whisper-large-v3-turbo`).

Dependencies:
    - httpx

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import time

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.secrets import resolve_secret

GROQ_WHISPER_MODEL = "whisper-large-v3-turbo"
GROQ_WHISPER_PROMPT = (
    "Divyesh, JARVIS, Mezudion, Fresh Pallet, ProInfra, Bengaluru, rupees, paise, "
    "loan, EMI, gym, habit, task, reminder, Obsidian, Neon, Redis."
)


async def transcribe_audio_with_groq(
    db: AsyncSession,
    audio_bytes: bytes,
    *,
    filename: str = "audio.webm",
    content_type: str = "audio/webm",
) -> tuple[str, int]:
    """Transcribe audio bytes via Groq Whisper API and return `(transcript, latency_ms)`."""
    api_key = await resolve_secret(db, "groq")
    if not api_key:
        raise ValueError("GROQ_API_KEY is required for Whisper audio transcription.")

    started = time.perf_counter()
    files = {"file": (filename, audio_bytes, content_type)}
    data = {
        "model": GROQ_WHISPER_MODEL,
        "prompt": GROQ_WHISPER_PROMPT,
        "response_format": "json",
        "language": "en",
    }
    headers = {"Authorization": f"Bearer {api_key}"}

    async with httpx.AsyncClient(timeout=25.0) as client:
        resp = await client.post(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            headers=headers,
            data=data,
            files=files,
        )
    latency_ms = max(1, int((time.perf_counter() - started) * 1000))
    if not resp.is_success:
        raise ValueError(f"Groq Whisper failed (HTTP {resp.status_code}): {resp.text[:200]}")
    text = str(resp.json().get("text") or "").strip()
    return text, latency_ms
