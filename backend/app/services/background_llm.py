"""
File: background_llm.py
Description: Offloaded background LLM helpers (Obsidian note tagging, rolling summary,
             PersonaRule detection, Job Scout pre-filter) routed to Cloudflare Workers AI,
             Local CPU LLM, NVIDIA NIM, or Kilo Code (never spending Gemini/Groq daily quotas).

Responsibilities:
    - Route all background classification/tagging/summarization via `profile="background"`.
    - Enforce `privacy_sensitive=True` on personal journals/finance so Kilo Code is excluded.

Dependencies:
    - sqlalchemy
    - redis.asyncio

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_jarvis_settings, resolve_assistant_name
from app.router.model_factory import run_routed_completion

logger = logging.getLogger(__name__)


async def generate_background_tags(
    db: AsyncSession,
    redis_client: Redis | None,
    title: str,
    content: str,
    *,
    privacy_sensitive: bool = True,
) -> list[str]:
    """Auto-tag Obsidian notes or Brain chunks using offloaded background LLMs."""
    try:
        res = await run_routed_completion(
            db=db,
            redis_client=redis_client,
            profile="background",
            privacy_sensitive=privacy_sensitive,
            surface="background_tagging",
            messages=[
                {
                    "role": "system",
                    "content": (
                        "Return strictly a JSON array of 2-5 concise lowercase tags "
                        '(e.g. ["system-design", "fastapi"]) for the note below.'
                    ),
                },
                {"role": "user", "content": f"Title: {title}\n\n{content[:2000]}"},
            ],
        )
        parsed = json.loads(res.text)
        if isinstance(parsed, list):
            return [str(t).strip().lower() for t in parsed[:5] if str(t).strip()]
    except (
        RuntimeError,
        ValueError,
        json.JSONDecodeError,
        httpx.HTTPError,
        RedisError,
        OSError,
    ) as exc:
        logger.debug("Background tagging skipped: %s", exc)
    return []


async def refresh_rolling_summary_offloaded(
    db: AsyncSession,
    redis_client: Redis | None,
    previous_summary: str,
    user_input: str,
    assistant_reply: str,
) -> str | None:
    """Update rolling conversation summary offloaded to background LLM pool."""
    try:
        settings = await get_jarvis_settings(db)
        assistant_name = resolve_assistant_name(settings)
        res = await run_routed_completion(
            db=db,
            redis_client=redis_client,
            profile="background",
            privacy_sensitive=True,
            surface="rolling_summary",
            messages=[
                {
                    "role": "system",
                    "content": (
                        "Compress the updated rolling conversation state into <= 120 words. "
                        "Keep only active goals, decisions, and unresolved follow-ups."
                    ),
                },
                {
                    "role": "user",
                    "content": (
                        f"Previous:\n{previous_summary[:1000]}\n\n"
                        f"Turn:\nUser: {user_input[:500]}\n{assistant_name}: {assistant_reply[:600]}"
                    ),
                },
            ],
        )
        summary = res.text.strip()[:1200]
        if redis_client is not None and summary:
            await redis_client.set("jarvis:hot:rolling_summary:v1", summary, ex=86400)
        return summary
    except (
        RuntimeError,
        ValueError,
        json.JSONDecodeError,
        httpx.HTTPError,
        RedisError,
        OSError,
    ) as exc:
        logger.debug("Rolling summary offload skipped: %s", exc)
        return None


async def prefilter_job_match_offloaded(
    db: AsyncSession,
    redis_client: Redis | None,
    candidate_summary: str,
    jd_text: str,
) -> dict[str, Any] | None:
    """Pre-filter Job Scout JDs offloaded to Cloudflare Workers AI / Local LLM / Kilo."""
    try:
        res = await run_routed_completion(
            db=db,
            redis_client=redis_client,
            profile="background",
            privacy_sensitive=False,
            surface="job_scout_prefilter",
            messages=[
                {
                    "role": "system",
                    "content": (
                        'Score role fit 0-100 as JSON: {"score": int, "reason": str}. '
                        "Keep reason under 25 words."
                    ),
                },
                {
                    "role": "user",
                    "content": f"Candidate:\n{candidate_summary[:1000]}\n\nJD:\n{jd_text[:2000]}",
                },
            ],
        )
        data = json.loads(res.text)
        if isinstance(data, dict):
            return data
    except (
        RuntimeError,
        ValueError,
        json.JSONDecodeError,
        httpx.HTTPError,
        RedisError,
        OSError,
    ) as exc:
        logger.debug("Job Scout pre-filter skipped: %s", exc)
    return None
