"""
File: semantic_cache.py
Description: Layer 5 Redis semantic/content-hash cache for Firecrawl, Places, Obsidian notes,
             and compiled Master Dossier prefix (`jarvis:hot:dossier:v1`).

Responsibilities:
    - Cache Firecrawl URL fetch/scrape results (`15m` TTL).
    - Cache Google Places Text Search results (`10m` TTL).
    - Cache compiled Master Dossier (`jarvis:hot:dossier:v1`, `30m` TTL).
    - Compute SHA-256 content digests for zero-token skip on unchanged inputs/notes.

Dependencies:
    - redis.asyncio

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from redis.asyncio import Redis

from app.core.utils import redis_get_str, redis_set_str

FIRECRAWL_TTL_SECONDS = 15 * 60
PLACES_TTL_SECONDS = 10 * 60
HOT_DOSSIER_KEY = "jarvis:hot:dossier:v1"
HOT_DOSSIER_TTL_SECONDS = 30 * 60


def content_sha256(raw: str | bytes) -> str:
    """Compute deterministic SHA-256 hex digest."""
    data = raw.encode("utf-8") if isinstance(raw, str) else raw
    return hashlib.sha256(data).hexdigest()


async def get_cached_json(redis_client: Redis | None, key: str) -> Any | None:
    """Fetch JSON value from Redis cache if available."""
    raw = await redis_get_str(redis_client, key)
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


async def set_cached_json(
    redis_client: Redis | None,
    key: str,
    value: Any,
    ttl_seconds: int,
) -> None:
    """Store JSON value in Redis cache with explicit TTL."""
    await redis_set_str(redis_client, key, json.dumps(value), ex=max(10, ttl_seconds))


def firecrawl_cache_key(url_or_query: str) -> str:
    """Build Redis cache key for Firecrawl scrape/search."""
    return f"jarvis:cache:firecrawl:{content_sha256(url_or_query.strip().lower())[:24]}"


def places_cache_key(query: str) -> str:
    """Build Redis cache key for Google Places search."""
    return f"jarvis:cache:places:{content_sha256(query.strip().lower())[:24]}"


async def get_hot_dossier(redis_client: Redis | None) -> str | None:
    """Read cached `[COMPILED MASTER DOSSIER]` prefix from Redis."""
    val = await redis_get_str(redis_client, HOT_DOSSIER_KEY)
    return val or None


async def set_hot_dossier(redis_client: Redis | None, dossier_text: str) -> None:
    """Cache `[COMPILED MASTER DOSSIER]` prefix in Redis."""
    if not dossier_text.strip():
        return
    await redis_set_str(redis_client, HOT_DOSSIER_KEY, dossier_text, ex=HOT_DOSSIER_TTL_SECONDS)
