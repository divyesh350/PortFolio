"""
File: health.py
Description: Healthcheck endpoint preserving v10 `/api/health` contract with M1 failover & Redis telemetry.

Responsibilities:
    - Return HTTP 200 `{ "status": "ok", "database": "connected", ... }` when DB is healthy.
    - Return HTTP 503 `{ "status": "degraded", "database": "unavailable", ... }` when DB is unreachable.
    - Report Redis connectivity and active DB failover target without leaking secrets.

Dependencies:
    - fastapi
    - redis.asyncio

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError

from app.db.session import get_db_manager

router = APIRouter(tags=["health"])


@router.get("/api/health")
async def healthcheck(request: Request) -> JSONResponse:
    """Verify database and Redis readiness, triggering Neon failover if local PG fails."""
    db_mgr = get_db_manager()
    db_status = await db_mgr.check_health_and_route()

    redis_ok = False
    redis_client = getattr(request.app.state, "redis", None)
    if redis_client is not None:
        try:
            redis_ok = bool(await redis_client.ping())
        except (RedisError, OSError):
            redis_ok = False

    if db_status.active_target == "unavailable":
        return JSONResponse(
            status_code=503,
            content={
                "status": "degraded",
                "database": "unavailable",
                "target": db_status.active_target,
                "failoverMode": db_status.failover_mode,
                "redis": "connected" if redis_ok else "unavailable",
            },
        )

    return JSONResponse(
        status_code=200,
        content={
            "status": "ok",
            "database": "connected",
            "target": db_status.active_target,
            "failoverMode": db_status.failover_mode,
            "redis": "connected" if redis_ok else "unavailable",
        },
    )
