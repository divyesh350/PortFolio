"""Rebuild JARVIS.md router indexes."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.session import get_db_session
from app.obsidian.router_index import rebuild_vault_routers

router = APIRouter(tags=["jarvis-vault-routers"])


@router.post("/api/jarvis/vault/routers/rebuild")
async def rebuild_routers(
    db: Annotated[AsyncSession, Depends(get_db_session)],
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> dict[str, list[str]]:
    written = await rebuild_vault_routers(db)
    await db.commit()
    return {"written": list(written.keys())}
