"""
File: tts_router.py
Description: Murf Falcon 2.1 streaming TTS + paired Edge-TTS failover router.

Responsibilities:
    - Fetch and cache Murf Falcon 2.1 voices merged with Edge-TTS curated presets.
    - Enforce monthly Murf char caps (`80%` non-live / `95%` live call switch) in Redis.
    - Synthesize MP3 audio via Murf Falcon 2.1 or Edge-TTS fallback (`edge-tts` Python).

Dependencies:
    - edge-tts
    - httpx
    - redis.asyncio

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import contextlib
import json
import os
import time
from typing import Any

import edge_tts
import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.outbound_guards import format_outbound_message
from app.db.models.jarvis import JarvisSettings, VoiceTwin
from app.router.circuit_breaker import is_cooling_down, set_cooldown
from app.services.secrets import resolve_secret
from app.services.state_snapshot import get_ist_today_date

EDGE_FALLBACK_VOICE_ID = "en-US-ChristopherNeural"
MURF_COOLDOWN_KEY = "jarvis:cooldown:murf:tts"
MURF_VOICES_CACHE_KEY = "murf:voices:cache"

CURATED_EDGE_VOICES = [
    {
        "id": "en-US-ChristopherNeural",
        "name": "Christopher (Edge US)",
        "provider": "edge",
        "gender": "male",
    },
    {"id": "en-US-GuyNeural", "name": "Guy (Edge US)", "provider": "edge", "gender": "male"},
    {
        "id": "en-IN-PrabhatNeural",
        "name": "Prabhat (Edge IN)",
        "provider": "edge",
        "gender": "male",
    },
    {
        "id": "en-IN-NeerjaNeural",
        "name": "Neerja (Edge IN)",
        "provider": "edge",
        "gender": "female",
    },
]


def _murf_month_key() -> str:
    today = get_ist_today_date()
    return f"jarvis:murf:chars:{today.strftime('%Y-%m')}"


async def list_available_voices(
    db: AsyncSession,
    redis_client: Redis | None,
) -> list[dict[str, Any]]:
    """Return cached Murf Falcon 2.1 voices merged with curated Edge-TTS voices."""
    murf_voices: list[dict[str, Any]] = []
    if redis_client is not None:
        try:
            cached = await redis_client.get(MURF_VOICES_CACHE_KEY)
            if cached:
                murf_voices = list(json.loads(cached))
        except (RedisError, OSError, json.JSONDecodeError):
            pass

    if not murf_voices:
        murf_key = await resolve_secret(db, "murf")
        if murf_key:
            try:
                async with httpx.AsyncClient(timeout=12.0) as client:
                    resp = await client.get(
                        "https://api.murf.ai/v1/speech/voices?model=falcon-2.1",
                        headers={"api-key": murf_key},
                    )
                    if resp.is_success:
                        raw = resp.json()
                        items = raw if isinstance(raw, list) else raw.get("voices") or []
                        murf_voices = [
                            {
                                "id": v.get("voiceId") or v.get("id"),
                                "name": v.get("displayName") or v.get("voiceId"),
                                "provider": "murf",
                                "gender": str(v.get("gender") or "").lower(),
                            }
                            for v in items[:40]
                            if isinstance(v, dict) and (v.get("voiceId") or v.get("id"))
                        ]
                        if redis_client is not None and murf_voices:
                            with contextlib.suppress(RedisError, OSError):
                                await redis_client.set(
                                    MURF_VOICES_CACHE_KEY, json.dumps(murf_voices), ex=86400
                                )
            except httpx.HTTPError:
                pass

    return [*murf_voices, *CURATED_EDGE_VOICES]


async def _synthesize_edge_mp3(text: str, voice_id: str) -> bytes:
    clean = format_outbound_message(text, voice_mode=True)[:1200] or "Ready."
    communicate = edge_tts.Communicate(clean, voice_id or EDGE_FALLBACK_VOICE_ID)
    chunks: list[bytes] = []
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            chunks.append(chunk["data"])
    return b"".join(chunks)


async def synthesize_speech_mp3(
    db: AsyncSession,
    redis_client: Redis | None,
    text: str,
    *,
    is_live_call: bool = True,
) -> tuple[bytes, str, int]:
    """Synthesize spoken MP3 via Murf Falcon 2.1 or Edge-TTS twin fallback."""
    clean = format_outbound_message(text, voice_mode=True)[:1200] or "Ready."
    settings = (
        await db.execute(select(JarvisSettings).where(JarvisSettings.id == "default"))
    ).scalar_one_or_none()

    active_provider = settings.activeVoiceProvider if settings else "edge"
    active_voice = (settings.activeVoiceId if settings else None) or EDGE_FALLBACK_VOICE_ID
    paired_edge = (settings.pairedEdgeVoiceId if settings else None) or EDGE_FALLBACK_VOICE_ID
    monthly_cap = settings.murfMonthlyCharCap if settings else 100000

    if active_provider == "murf" and settings and active_voice:
        twin = (
            await db.execute(select(VoiceTwin).where(VoiceTwin.murfVoiceId == active_voice))
        ).scalar_one_or_none()
        if twin:
            paired_edge = twin.edgeVoiceId

    started = time.perf_counter()
    if active_provider == "murf" and not await is_cooling_down(redis_client, MURF_COOLDOWN_KEY):
        murf_key = await resolve_secret(db, "murf")
        within_quota = True
        if redis_client is not None and monthly_cap > 0:
            try:
                used = int(await redis_client.get(_murf_month_key()) or 0)
                ratio = used / monthly_cap
                cutoff = 0.95 if is_live_call else 0.80
                if ratio >= cutoff:
                    within_quota = False
            except (RedisError, OSError, ValueError):
                pass

        if murf_key and within_quota:
            stream_url = os.getenv("MURF_STREAM_URL", "https://global.api.murf.ai/v1/speech/stream")
            try:
                async with httpx.AsyncClient(timeout=18.0) as client:
                    resp = await client.post(
                        stream_url,
                        headers={"api-key": murf_key, "Content-Type": "application/json"},
                        json={
                            "text": clean,
                            "voiceId": active_voice,
                            "model": "FALCON",
                            "format": "MP3",
                            "sampleRate": 24000,
                        },
                    )
                    if resp.is_success and resp.content:
                        if redis_client is not None:
                            with contextlib.suppress(RedisError, OSError):
                                await redis_client.incrby(_murf_month_key(), len(clean))
                        ms = max(1, int((time.perf_counter() - started) * 1000))
                        return resp.content, "murf", ms
                    await set_cooldown(redis_client, MURF_COOLDOWN_KEY, 1800)
            except httpx.HTTPError:
                await set_cooldown(redis_client, MURF_COOLDOWN_KEY, 600)

    audio = await _synthesize_edge_mp3(
        clean, paired_edge if active_provider == "murf" else active_voice
    )
    ms = max(1, int((time.perf_counter() - started) * 1000))
    return audio, "edge", ms
