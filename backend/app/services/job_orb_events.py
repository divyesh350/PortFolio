"""Redis pub/sub + hash state for orb-tethered background jobs."""

from __future__ import annotations

import json
import time
from typing import Any

from redis.asyncio import Redis

from app.core.utils import tenant_redis_key

JOBS_ACTIVE_SUFFIX = "jarvis:jobs:active:v1"
JOBS_EVENTS_SUFFIX = "jarvis:jobs:events"
ACTIVE_JOBS_TTL = 3600


def job_event_channel(tenant_id: str) -> str:
    return tenant_redis_key(tenant_id, JOBS_EVENTS_SUFFIX)


async def publish_job_event(
    redis_client: Redis | None,
    tenant_id: str,
    payload: dict[str, Any],
) -> None:
    if redis_client is None:
        return
    body = json.dumps({**payload, "ts": int(time.time())})
    await redis_client.publish(job_event_channel(tenant_id), body)
    job_id = payload.get("jobId")
    if not job_id:
        return
    hash_key = tenant_redis_key(tenant_id, JOBS_ACTIVE_SUFFIX)
    status = str(payload.get("status", "running"))
    if status in {"completed", "failed", "cancelled"}:
        await redis_client.hdel(hash_key, job_id)
    else:
        await redis_client.hset(hash_key, job_id, body)
        await redis_client.expire(hash_key, ACTIVE_JOBS_TTL)


async def list_active_jobs(
    redis_client: Redis | None,
    tenant_id: str,
) -> list[dict[str, Any]]:
    if redis_client is None:
        return []
    hash_key = tenant_redis_key(tenant_id, JOBS_ACTIVE_SUFFIX)
    raw_map = await redis_client.hgetall(hash_key)
    out: list[dict[str, Any]] = []
    for raw in raw_map.values():
        try:
            out.append(json.loads(raw))
        except json.JSONDecodeError:
            continue
    out.sort(key=lambda x: x.get("startedAt", 0), reverse=True)
    return out[:8]
