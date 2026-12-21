"""Browser connections."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.browser.session_manager import (
    store_cookies_in_vault,
)
from app.core.utils import owned
from app.db.models.jarvis import (
    SessionVaultEntry,
    SiteConnection,
)

router = APIRouter()


def serialize_connection(c: SiteConnection) -> dict[str, Any]:
    return {
        "id": c.id,
        "site": c.site,
        "loginState": c.loginState,
        "authMode": c.authMode,
        "accountLabel": c.accountLabel,
        "providerName": c.providerName,
        "profileName": c.profileName,
        "lastVerifiedAt": c.lastVerifiedAt.isoformat() if c.lastVerifiedAt else None,
        "expiresAt": c.expiresAt.isoformat() if c.expiresAt else None,
        "lastHealthCheckAt": c.lastHealthCheckAt.isoformat() if c.lastHealthCheckAt else None,
        "lastError": c.lastError,
    }


def serialize_vault_entry(v: SessionVaultEntry) -> dict[str, Any]:
    return {
        "id": v.id,
        "site": v.site,
        "siteConnectionId": v.siteConnectionId,
        "domainFilter": v.domainFilter,
        "cookieCount": v.cookieCount,
        "payloadBytes": v.payloadBytes,
        "expiresAt": v.expiresAt.isoformat(),
        "revokedAt": v.revokedAt.isoformat() if v.revokedAt else None,
        "lastUsedAt": v.lastUsedAt.isoformat() if v.lastUsedAt else None,
    }


@router.get("/connections")
async def list_connections(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> list[dict[str, Any]]:
    rows = (
        (
            await db.execute(
                select(SiteConnection)
                .where(*owned(SiteConnection))
                .order_by(SiteConnection.site.asc())
            )
        )
        .scalars()
        .all()
    )
    return [serialize_connection(r) for r in rows]


@router.get("/connections/{site}")
async def get_connection(
    site: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    conn = (
        await db.execute(
            select(SiteConnection).where(*owned(SiteConnection)).where(SiteConnection.site == site)
        )
    ).scalar_one_or_none()
    if not conn:
        raise HTTPException(status_code=404, detail="Connection not found")
    return serialize_connection(conn)


@router.get("/vault")
async def list_vault_entries(
    _: SignedInAdmin,
    db: DatabaseSession,
    site: str | None = None,
) -> list[dict[str, Any]]:
    query = (
        select(SessionVaultEntry)
        .where(*owned(SessionVaultEntry))
        .order_by(desc(SessionVaultEntry.createdAt))
    )
    if site:
        query = query.where(SessionVaultEntry.site == site)
    rows = (await db.execute(query)).scalars().all()
    return [serialize_vault_entry(r) for r in rows]


class CookieImportRequest(BaseModel):
    site: str
    domainFilter: str = ""
    cookies: list[dict[str, Any]]
    accountLabel: str | None = None
    sourceBrowser: str = "desktop_browser"


@router.post("/vault/import", status_code=201)
async def import_vault_cookies(
    payload: CookieImportRequest,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Import cookies captured from user's own desktop browser into the portable Session Vault."""
    return await store_cookies_in_vault(
        db,
        site=payload.site,
        domain_filter=payload.domainFilter or payload.site,
        cookies=payload.cookies,
        provider_name=payload.sourceBrowser,
        account_label=payload.accountLabel,
    )


@router.delete("/vault/{entry_id}")
async def revoke_vault_entry(
    entry_id: str,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, bool]:
    entry = (
        await db.execute(
            select(SessionVaultEntry)
            .where(*owned(SessionVaultEntry))
            .where(SessionVaultEntry.id == entry_id)
        )
    ).scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=404, detail="Vault entry not found")
    entry.revokedAt = datetime.now(UTC)
    await db.commit()
    return {"success": True}
