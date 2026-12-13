"""Personal access token (jvp_...) verification for Obsidian plugin."""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_current_tenant_id
from app.db.models.v15_flagship import JarvisApiToken
from app.db.session import get_db_session

TOKEN_PREFIX = "jvp_"


def mint_api_token() -> tuple[str, str, str]:
    """Return (raw_token, sha256_hex, display_prefix)."""
    body = secrets.token_hex(32)
    raw = f"{TOKEN_PREFIX}{body}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return raw, digest, raw[:10]


def hash_api_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


async def require_api_token(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
    required_scope: str | None = None,
) -> JarvisApiToken:
    auth = request.headers.get("authorization") or ""
    if not auth.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token")
    raw = auth.split(" ", 1)[1].strip()
    if not raw.startswith(TOKEN_PREFIX):
        raise HTTPException(status_code=401, detail="Invalid token prefix")
    digest = hash_api_token(raw)
    row = (
        await db.execute(select(JarvisApiToken).where(JarvisApiToken.tokenHash == digest))
    ).scalar_one_or_none()
    if row is None or row.revokedAt is not None:
        raise HTTPException(status_code=401, detail="Token revoked or unknown")
    if row.expiresAt and row.expiresAt.replace(tzinfo=UTC) < datetime.now(UTC):
        raise HTTPException(status_code=401, detail="Token expired")
    tid = get_current_tenant_id()
    if row.tenantId != tid:
        raise HTTPException(status_code=403, detail="Cross-tenant token denied")
    scopes: list[Any] = row.scopesJson if isinstance(row.scopesJson, list) else []
    if required_scope and required_scope not in scopes:
        raise HTTPException(status_code=403, detail=f"Missing scope {required_scope}")
    row.lastUsedAt = datetime.now(UTC)
    await db.commit()
    return row
