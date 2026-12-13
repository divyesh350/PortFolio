"""
File: owner_main.py
Description: Isolated FastAPI entrypoint for JARVIS v13 Owner HQ (`owner_api` on :8001).

Responsibilities:
    - Serve `/api/owner/*` routes on a separate process and internal port (:8001),
      reachable exclusively from the `hq.*` Caddy site block.
    - Initialize async Postgres and Redis connections for owner operations.
    - Never mount tenant chat, browser, or public webhook routers.

Dependencies:
    - fastapi
    - redis.asyncio

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from redis.asyncio import Redis

from app.api.owner_hq import router as owner_hq_router
from app.core.config import get_settings
from app.db.session import get_db_manager
from app.owner.artifacts import router as owner_artifacts_router
from app.owner.command_center import router as owner_command_center_router
from app.owner.terminal import router as owner_terminal_router


@asynccontextmanager
async def owner_lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Initialize and cleanly tear down Redis and DB pools for owner_api."""
    settings = get_settings()
    redis_client = Redis.from_url(settings.redis_url, decode_responses=True)
    app.state.redis = redis_client
    try:
        yield
    finally:
        await redis_client.aclose()
        await get_db_manager().close()


app = FastAPI(
    title="JARVIS v14 Owner HQ API",
    version="14.0.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=owner_lifespan,
)


@app.get("/api/owner/health")
async def owner_health() -> dict[str, str]:
    """Liveness check for the isolated owner_api process."""
    return {"status": "ok", "plane": "owner_hq"}


app.include_router(owner_hq_router)
app.include_router(owner_command_center_router)
app.include_router(owner_artifacts_router)
app.include_router(owner_terminal_router)
