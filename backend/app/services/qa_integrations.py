"""Fixed, bounded tester operations. Never return provider payloads or credentials."""

import asyncio
import base64
import json
import re
import time
from http.client import HTTPSConnection
from urllib.parse import quote

import httpx
from arq import create_pool
from arq.connections import RedisSettings

from app.core.config import get_settings
from app.db.session import get_db_manager
from app.services.llm_router import call_llm
from app.services.secrets import resolve_many_secrets
from app.services.voice.providers import (
    CartesiaVoiceProvider,
    ElevenLabsProvider,
    FishAudioProvider,
    MurfVoiceProvider,
)
from app.services.voice.stt import STTService
from app.services.voice.types import (
    DEFAULT_PROVIDER_MODELS,
    DEFAULT_PROVIDER_VOICES,
    STTRequest,
    TTSRequest,
    VoiceProviderConfig,
)

CHAT = ("groq", "openrouter", "nvidia")
VOICE = {
    "elevenlabs": ElevenLabsProvider,
    "fish_audio_tts": FishAudioProvider,
    "murf": MurfVoiceProvider,
    "cartesia": CartesiaVoiceProvider,
}
WHISPER_TTS_ORDER = ("fish_audio_tts", "elevenlabs", "murf", "cartesia")
SEARCH = ("firecrawl", "tavily")
MODEL_LIST = {
    "mistral": "https://api.mistral.ai/v1/models",
    "openai": "https://api.openai.com/v1/models",
    "anthropic": "https://api.anthropic.com/v1/models",
    "deepseek": "https://api.deepseek.com/models",
}
LABELS = {
    "groq": "Groq · inference",
    "nvidia": "NVIDIA · inference",
    "openrouter": "OpenRouter · inference",
    **{k: f"{k.title()} · model access" for k in MODEL_LIST},
    **{k: f"{k.title()} · search" for k in SEARCH},
    "cartesia": "Cartesia · speech",
    "elevenlabs": "ElevenLabs · speech",
    "murf": "Murf · speech",
    "fish_audio_tts": "Fish Audio · speech",
    "whisper": "Groq Whisper · transcription",
    "telegram_bot": "Telegram · bot identity",
    "browserless_token": "Browserless · render",
    "anchor_api_key": "Anchor · session API",
    "local": "Local Chromium · form automation",
}
PHRASE = "The blue train arrives at nine."


async def admin_keys(names):
    async with get_db_manager().get_active_session_maker()() as db:
        values = await resolve_many_secrets(db, list(names))
    return {name: val for name, val in values.items() if val and name in names}


async def search(name, key, query):
    async with httpx.AsyncClient(timeout=12) as client:
        if name == "firecrawl":
            r = await client.post(
                "https://api.firecrawl.dev/v2/search",
                headers={"Authorization": "Bearer " + key},
                json={"query": query, "limit": 3, "sources": ["web"]},
            )
            data = r.raise_for_status().json()["data"]
            rows = data.get("web", []) if isinstance(data, dict) else data
        else:
            r = await client.post(
                "https://api.tavily.com/search",
                headers={"Authorization": "Bearer " + key},
                json={"query": query, "max_results": 3},
            )
            rows = r.raise_for_status().json()["results"]
        return [
            {
                "title": str(i.get("title", ""))[:120],
                "url": str(i.get("url", ""))[:300],
                "excerpt": str(i.get("content") or i.get("description") or "")[:400],
            }
            for i in rows
            if i.get("url")
        ][:3]


async def sources(keys, query):
    for name in SEARCH:
        if name in keys:
            try:
                rows = await search(name, keys[name], query[:300])
                if rows:
                    return name, rows
            except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError):
                continue
    return None, []


def token_check(name, key):
    # Use a dedicated connection to keep tokens in URL paths out of HTTP client logs.
    telegram = name == "telegram_bot"
    conn = HTTPSConnection(
        "api.telegram.org" if telegram else "production-sfo.browserless.io", timeout=15
    )
    try:
        if telegram:
            conn.request("GET", "/bot" + quote(key, safe=":") + "/getMe")
        else:
            conn.request(
                "POST",
                "/content?token=" + quote(key, safe=""),
                json.dumps({"html": "<h1>JARVIS demo</h1>"}),
                {"Content-Type": "application/json"},
            )
        r = conn.getresponse()
        data = r.read(65536)
        if r.status != 200:
            return False, f"HTTP {r.status}"
        ok = json.loads(data).get("ok") is True if telegram else b"<h1>JARVIS demo</h1>" in data
        return ok, "Bot authenticated" if telegram else "Rendered sample HTML"
    finally:
        conn.close()


async def local_browser():
    pool = await create_pool(RedisSettings.from_dsn(get_settings().redis_url))
    try:
        job = await pool.enqueue_job("qa_form_job", _expires=20)
        return await job.result(timeout=30) is True
    finally:
        await pool.aclose()


async def synth(name, key):
    provider = "fish-audio" if name == "fish_audio_tts" else name
    cfg = VoiceProviderConfig(
        name=provider,
        enabled=True,
        priority=1,
        api_key=key,
        default_voice_id=DEFAULT_PROVIDER_VOICES[provider],
        default_model=DEFAULT_PROVIDER_MODELS[provider],
        retry_attempts=0,
    )
    audio = (await VOICE[name](cfg).synthesize(TTSRequest(text=PHRASE))).audio
    if not 256 < len(audio) < 500000 or not (
        audio.startswith((b"ID3", b"RIFF")) or audio[0] == 255
    ):
        raise ValueError("Invalid audio")
    return audio


async def probe(name, keys):
    if name == "local":
        return await local_browser(), "Filled and submitted an offline sample form", {}
    if name == "whisper":
        audio = None
        voice_used = None
        for voice in WHISPER_TTS_ORDER:
            if voice not in keys:
                continue
            try:
                audio = await asyncio.wait_for(synth(voice, keys[voice]), timeout=8.0)
                voice_used = voice
                break
            except (TimeoutError, ValueError, httpx.HTTPError):
                continue
        if audio is None or voice_used is None:
            raise ValueError("No speech provider generated a transcription sample")
        is_wav = audio.startswith(b"RIFF")
        filename = "sample.wav" if is_wav else "sample.mp3"
        content_type = "audio/wav" if is_wav else "audio/mpeg"
        out = await STTService(None)._transcribe_groq(
            keys["groq"],
            STTRequest(
                audio_bytes=audio,
                filename=filename,
                content_type=content_type,
            ),
            language="en",
        )
        ok = {"blue", "train", "arrives"}.issubset(re.findall("[a-z]+", out.text.lower()))
        return ok, f"Recognized sample words using {voice_used}", {}
    key = keys[name]
    if name in VOICE:
        audio = await synth(name, key)
        return True, "Generated sample audio", {"audio": base64.b64encode(audio).decode()}
    if name in CHAT:
        reply = await call_llm(
            None,
            None,
            isolated_keys={name: key},
            free_only=True,
            system_prompt="Return only the requested word.",
            user_prompt="Say ready",
            max_tokens=160,
        )
        return (
            bool(reply.get("text")),
            f"{reply.get('model')} · {len(reply.get('attempts', []))} attempts",
            {},
        )
    if name in SEARCH:
        rows = await search(name, key, "Python programming language documentation")
        return bool(rows), f"{len(rows)} search results", {}
    if name in ("telegram_bot", "browserless_token"):
        ok, msg = await asyncio.to_thread(token_check, name, key)
        return ok, msg, {}
    async with httpx.AsyncClient(timeout=12) as client:
        if name == "anchor_api_key":
            r = await client.get(
                "https://api.anchorbrowser.io/v1/sessions", headers={"anchor-api-key": key}
            )
            r.raise_for_status()
            return isinstance(r.json(), (dict, list)), "Session API responded", {}
        headers = (
            {"x-api-key": key, "anthropic-version": "2023-06-01"}
            if name == "anthropic"
            else {"Authorization": "Bearer " + key}
        )
        r = await client.get(MODEL_LIST[name], headers=headers)
        return bool(r.raise_for_status().json().get("data")), "Model catalog accessible", {}


def available(name, keys):
    return (
        name == "local"
        or (name == "whisper" and "groq" in keys and any(v in keys for v in VOICE))
        or name in keys
    )


async def report(name, keys):
    start = time.monotonic()
    extra = {}
    try:
        ok, detail, extra = await asyncio.wait_for(probe(name, keys), timeout=45)
        if not ok and not detail.startswith("HTTP "):
            detail = "Expected result missing"
    except httpx.HTTPStatusError as exc:
        ok, detail = False, f"HTTP {exc.response.status_code}"
    except TimeoutError:
        ok, detail = False, "Timed out"
    except ValueError as exc:
        ok, detail = False, str(exc) or "Invalid probe configuration"
    except Exception:
        ok, detail = False, "Check credentials, quota and service availability"
    return dict(ok=ok, detail=detail, ms=round((time.monotonic() - start) * 1000), **extra)
