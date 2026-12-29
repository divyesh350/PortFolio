"""
File: health.py
Description: Healthcheck endpoint for single-user Portfolio + JARVIS Platform.

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError

from app.db.session import get_db_manager
from app.services.approvals.task_review_graph import is_checkpointer_ready
from app.services.feature_flags import (
    agent_runtime_version,
    context_manager_v2_enabled,
    dynamic_catalog_mode,
    dynamic_mcp_enabled,
)

router = APIRouter(tags=["health"])


def _runtime_diagnostics() -> dict[str, object]:
    """Expose non-secret runtime flags and checkpointer readiness."""
    return {
        "agentRuntime": agent_runtime_version(),
        "contextManagerV2": context_manager_v2_enabled(),
        "dynamicCatalogMode": dynamic_catalog_mode(),
        "dynamicMcpEnabled": dynamic_mcp_enabled(),
        "checkpointerReady": is_checkpointer_ready(),
    }


@router.get("/api/health")
async def healthcheck(request: Request) -> JSONResponse:
    """Verify database and Redis readiness."""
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
                "redis": "connected" if redis_ok else "unavailable",
                **_runtime_diagnostics(),
            },
        )

    return JSONResponse(
        status_code=200,
        content={
            "status": "ok",
            "database": "connected",
            "target": db_status.active_target,
            "redis": "connected" if redis_ok else "unavailable",
            **_runtime_diagnostics(),
        },
    )
