"""Writers for Tier-1 briefing and calendar Redis caches."""

from __future__ import annotations

import json
from typing import Any

from redis.asyncio import Redis

from app.core.utils import redis_set_str, tenant_redis_key

BRIEFING_KEY_SUFFIX = "jarvis:briefing:latest:v1"
CALENDAR_KEY_SUFFIX = "jarvis:calendar:agenda:v1"
BRIEFING_TTL = 86400
CALENDAR_TTL = 600


async def set_latest_briefing_cache(
    redis_client: Redis | None,
    tenant_id: str,
    *,
    summary_text: str,
    artifact_id: str | None = None,
) -> None:
    payload = {
        "summaryText": summary_text,
        "artifactId": artifact_id,
        "generatedAt": None,
    }
    await redis_set_str(
        redis_client,
        tenant_redis_key(tenant_id, BRIEFING_KEY_SUFFIX),
        json.dumps(payload),
        ex=BRIEFING_TTL,
    )


async def set_calendar_agenda_cache(
    redis_client: Redis | None,
    tenant_id: str,
    *,
    today: list[dict[str, Any]],
    tomorrow: list[dict[str, Any]],
) -> None:
    payload = {"today": today, "tomorrow": tomorrow}
    await redis_set_str(
        redis_client,
        tenant_redis_key(tenant_id, CALENDAR_KEY_SUFFIX),
        json.dumps(payload),
        ex=CALENDAR_TTL,
    )
