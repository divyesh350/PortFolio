"""Explicitly requested, scoped GitHub connection and read-only pull request lookup."""

import os

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import resolve_account_scope
from app.db.models.mcp import McpConnection
from app.services.agent_runtime.adapters.github_mcp import Repo, connection, list_prs
from app.services.agent_runtime.catalog.mcp_lifecycle import (
    create_mcp_connection,
    revoke_mcp_connection,
)
from app.services.agent_runtime.catalog.mcp_transport import McpValidationError
from app.services.feature_flags import composio_enabled, dynamic_mcp_enabled
from app.services.secrets import resolve_secret

router = APIRouter(prefix="/connections/github")
mcp_router = APIRouter(prefix="/connections/mcp")


class McpCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slug: str = Field(min_length=2, max_length=64, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    displayName: str = Field(min_length=1, max_length=120)
    transport: str = Field(default="streamable_http", pattern=r"^(streamable_http|composio)$")
    endpointUrl: str = Field(min_length=8, max_length=500)
    credentialSecretRef: str | None = Field(default=None, max_length=128)
    protocolRevision: str = Field(default="2025-11-25", max_length=32)


@mcp_router.get("")
async def list_mcp_connections(admin: SignedInAdmin, db: DatabaseSession):
    scope = resolve_account_scope(admin)
    rows = (
        (
            await db.execute(
                select(McpConnection).where(
                    McpConnection.tenantId == scope.tenant_id,
                    McpConnection.ownerId == scope.owner_id,
                )
            )
        )
        .scalars()
        .all()
    )
    return {
        "enabled": dynamic_mcp_enabled(),
        "items": [
            {
                "id": r.id,
                "slug": r.slug,
                "displayName": r.displayName,
                "transport": r.transport,
                "endpointUrl": r.endpointUrl,
                "protocolRevision": r.protocolRevision,
                "status": r.status,
                "activeGeneration": r.activeGeneration,
                "lastRefreshedAt": r.lastRefreshedAt.isoformat() if r.lastRefreshedAt else None,
            }
            for r in rows
        ],
    }


@mcp_router.post("")
async def register_mcp_connection(
    body: McpCreateRequest, admin: SignedInAdmin, db: DatabaseSession
):
    if not dynamic_mcp_enabled():
        raise HTTPException(403, "Dynamic MCP plugins are disabled (JARVIS_DYNAMIC_MCP_ENABLED).")
    scope = resolve_account_scope(admin)
    try:
        conn = await create_mcp_connection(
            db,
            scope=scope,
            slug=body.slug,
            display_name=body.displayName,
            transport=body.transport,
            endpoint_url=body.endpointUrl,
            credential_secret_ref=body.credentialSecretRef,
            protocol_revision=body.protocolRevision,
        )
        await db.commit()
    except McpValidationError as exc:
        raise HTTPException(400, str(exc)) from None
    return {
        "id": conn.id,
        "slug": conn.slug,
        "status": conn.status,
        "activeGeneration": conn.activeGeneration,
    }


@mcp_router.delete("/{connection_id}")
async def disconnect_mcp_connection(connection_id: str, admin: SignedInAdmin, db: DatabaseSession):
    scope = resolve_account_scope(admin)
    revoked, gen = await revoke_mcp_connection(db, scope=scope, connection_id=connection_id)
    if not revoked:
        raise HTTPException(404, "MCP connection not found.")
    await db.commit()
    return {"id": connection_id, "status": "revoked", "activeGeneration": gen}


async def _composio_key(db: DatabaseSession) -> str:
    vault_key = await resolve_secret(db, "composio_api_key")
    return (vault_key or os.getenv("COMPOSIO_API_KEY") or "").strip()


async def _request(admin, db: DatabaseSession, *, authorize=False, repo=None):
    key = await _composio_key(db)
    if not composio_enabled() or not key:
        return {"status": "disabled"}
    scope = resolve_account_scope(admin)
    try:
        if repo is not None:
            return await list_prs(scope, repo, api_key=key)
        return await connection(scope, authorize=authorize, api_key=key)
    except Exception:
        raise HTTPException(
            503, "GitHub is unavailable. Check the connector and account permissions."
        ) from None


@router.get("")
async def github_health(admin: SignedInAdmin, db: DatabaseSession):
    return await _request(admin, db)


@router.post("/authorize")
async def github_authorize(admin: SignedInAdmin, db: DatabaseSession):
    return await _request(admin, db, authorize=True)


@router.post("/pulls")
async def github_pulls(repo: Repo, admin: SignedInAdmin, db: DatabaseSession):
    return await _request(admin, db, repo=repo)


@router.delete("")
async def github_disconnect(admin: SignedInAdmin, db: DatabaseSession):
    key = await _composio_key(db)
    if not composio_enabled() or not key:
        return {"status": "disabled", "revoked": False}
    from app.services.agent_runtime.adapters.github_mcp import session

    scope = resolve_account_scope(admin)
    try:
        async with session(scope, api_key=key) as router_sess:
            await router_sess.delete()
        return {"status": "disconnected", "revoked": True}
    except Exception:
        raise HTTPException(
            503, "Could not revoke the GitHub connector session. Retry or revoke in GitHub."
        ) from None
