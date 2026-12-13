"""Gmail triage cache for Command Center (read/draft only)."""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.redaction import redact_secrets
from app.core.security import AdminSessionPayload
from app.core.utils import get_current_tenant_id, get_redis, redis_get_str, redis_set_str
from app.db.session import get_db_session

router = APIRouter(tags=["jarvis-inbox"])

CACHE_TTL = 600


def triage_key(tenant_id: str) -> str:
    return f"t:{tenant_id}:jarvis:inbox:triage:v1"


class TriageRefreshPayload(BaseModel):
    threads: list[dict[str, Any]] | None = None


@router.get("/api/jarvis/inbox/triage")
async def get_inbox_triage(
    request: Request,
    _db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    tid = get_current_tenant_id()
    raw = await redis_get_str(get_redis(request), triage_key(tid))
    if not raw:
        return {"items": []}
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return {"items": []}


@router.post("/api/jarvis/inbox/triage/refresh")
async def refresh_inbox_triage(
    payload: TriageRefreshPayload,
    request: Request,
    _db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, Any]:
    """Accept client-computed triage (from Gmail read APIs) and cache redacted summaries."""
    tid = get_current_tenant_id()
    if payload.threads is None:
        cached = await redis_get_str(get_redis(request), triage_key(tid))
        if cached:
            try:
                return json.loads(cached)
            except json.JSONDecodeError:
                pass
        return {"items": []}
    items: list[dict[str, Any]] = []
    for row in (payload.threads or [])[:5]:
        items.append(
            {
                "threadId": redact_secrets(str(row.get("threadId", "")))[:64],
                "sender": redact_secrets(str(row.get("sender", "Unknown")))[:120],
                "subject": redact_secrets(str(row.get("subject", "")))[:200],
                "reason": redact_secrets(str(row.get("reason", "")))[:240],
            }
        )
    body = {
        "items": items,
        "refreshedAt": __import__("datetime").datetime.now(__import__("datetime").UTC).isoformat(),
    }
    await redis_set_str(get_redis(request), triage_key(tid), json.dumps(body), ex=CACHE_TTL)
    return body
