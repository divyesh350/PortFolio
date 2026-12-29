"""Explicitly requested, scoped GitHub connection and read-only pull request lookup."""

import os

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import resolve_account_scope
from app.db.models.mcp import McpConnection, McpToolSnapshot
from app.services.agent_runtime.adapters.github_mcp import Repo, connection, list_prs
from app.services.agent_runtime.catalog.mcp_lifecycle import (
    create_mcp_connection,
    refresh_connection_inventory,
    revoke_mcp_connection,
)
from app.services.agent_runtime.catalog.mcp_loader import (
    invalidate_mcp_cache,
    sync_composio_toolkit,
)
from app.services.agent_runtime.catalog.mcp_transport import (
    McpValidationError,
    list_mcp_tools_http,
)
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


class McpPolicyUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str | None = Field(default=None, pattern=r"^(connected|degraded|revoked)$")
    trustedRiskMap: dict[str, str] | None = None
    allowedCapabilities: list[str] | None = None


@mcp_router.get("")
async def list_mcp_connections(admin: SignedInAdmin, db: DatabaseSession):
    from sqlalchemy import func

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
    items = []
    for r in rows:
        tool_count = int(
            (
                await db.execute(
                    select(func.count(McpToolSnapshot.id)).where(
                        McpToolSnapshot.connectionId == r.id,
                        McpToolSnapshot.generation == r.activeGeneration,
                        McpToolSnapshot.isActive.is_(True),
                    )
                )
            ).scalar()
            or 0
        )
        items.append(
            {
                "id": r.id,
                "slug": r.slug,
                "displayName": r.displayName,
                "transport": r.transport,
                "endpointUrl": r.endpointUrl,
                "protocolRevision": r.protocolRevision,
                "status": r.status,
                "activeGeneration": r.activeGeneration,
                "discoveredToolCount": tool_count,
                "grant": r.grantJson or {},
                "lastErrorCode": r.lastErrorCode,
                "lastRefreshedAt": r.lastRefreshedAt.isoformat() if r.lastRefreshedAt else None,
            }
        )
    return {"enabled": dynamic_mcp_enabled(), "items": items}


@mcp_router.post("/{connection_id}/refresh")
async def refresh_mcp_connection_route(
    connection_id: str, admin: SignedInAdmin, db: DatabaseSession
):
    if not dynamic_mcp_enabled():
        raise HTTPException(403, "Dynamic MCP plugins are disabled (JARVIS_DYNAMIC_MCP_ENABLED).")
    scope = resolve_account_scope(admin)
    conn = (
        await db.execute(
            select(McpConnection).where(
                McpConnection.id == connection_id,
                McpConnection.tenantId == scope.tenant_id,
                McpConnection.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if conn is None:
        raise HTTPException(404, "MCP connection not found.")
    headers: dict[str, str] = {}
    if conn.credentialSecretRef:
        secret_val = await resolve_secret(db, conn.credentialSecretRef)
        if secret_val:
            headers["Authorization"] = f"Bearer {secret_val}"
    grant = conn.grantJson if isinstance(conn.grantJson, dict) else {}
    risk_map = grant.get("trustedRiskMap") if isinstance(grant.get("trustedRiskMap"), dict) else {}

    async def _list_page(cursor: str | None) -> dict[str, object]:
        del cursor
        tools = await list_mcp_tools_http(conn.endpointUrl, headers=headers)
        return {"tools": tools, "nextCursor": None}

    ok, gen, reason = await refresh_connection_inventory(
        db,
        scope=scope,
        connection_id=conn.id,
        list_page_fn=_list_page,
        trusted_risk_map=risk_map,
    )
    embedded = 0
    if ok:
        from app.services.agent_runtime.catalog.mcp_loader import refresh_tool_embeddings

        embedded = await refresh_tool_embeddings(
            db, scope=scope, connection_id=conn.id, generation=gen
        )
    invalidate_mcp_cache(scope)
    await db.commit()
    return {
        "id": conn.id,
        "published": ok,
        "activeGeneration": gen,
        "reason": reason,
        "embeddedTools": embedded,
    }


@mcp_router.post("/composio/sync")
async def sync_composio_mcp_route(admin: SignedInAdmin, db: DatabaseSession):
    if not dynamic_mcp_enabled() or not composio_enabled():
        raise HTTPException(
            403,
            "Both JARVIS_DYNAMIC_MCP_ENABLED and JARVIS_COMPOSIO_ENABLED must be enabled.",
        )
    key = await _composio_key(db)
    if not key:
        raise HTTPException(503, "Composio API key is not configured.")
    from app.services.agent_runtime.adapters.composio import ComposioAdapter, ComposioSdkClient

    scope = resolve_account_scope(admin)
    try:
        ok, gen, reason = await sync_composio_toolkit(
            db, scope=scope, adapter=ComposioAdapter(client=ComposioSdkClient(api_key=key))
        )
    except Exception:
        raise HTTPException(
            503, "Composio discovery failed. Verify connector credentials and permissions."
        ) from None
    embedded = 0
    if ok:
        from app.services.agent_runtime.catalog.mcp_loader import refresh_tool_embeddings

        conn_row = (
            await db.execute(
                select(McpConnection).where(
                    McpConnection.tenantId == scope.tenant_id,
                    McpConnection.ownerId == scope.owner_id,
                    McpConnection.slug == "composio",
                )
            )
        ).scalar_one_or_none()
        if conn_row is not None:
            embedded = await refresh_tool_embeddings(
                db, scope=scope, connection_id=conn_row.id, generation=gen
            )
    await db.commit()
    return {
        "published": ok,
        "activeGeneration": gen,
        "reason": reason,
        "embeddedTools": embedded,
    }


@mcp_router.patch("/{connection_id}/policy")
async def update_mcp_connection_policy(
    connection_id: str, body: McpPolicyUpdateRequest, admin: SignedInAdmin, db: DatabaseSession
):
    scope = resolve_account_scope(admin)
    conn = (
        await db.execute(
            select(McpConnection).where(
                McpConnection.id == connection_id,
                McpConnection.tenantId == scope.tenant_id,
                McpConnection.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if conn is None:
        raise HTTPException(404, "MCP connection not found.")
    if body.status == "revoked":
        _, gen = await revoke_mcp_connection(db, scope=scope, connection_id=conn.id)
        await db.commit()
        return {"id": conn.id, "status": "revoked", "activeGeneration": gen}
    grant = dict(conn.grantJson or {})
    if body.trustedRiskMap is not None:
        grant["trustedRiskMap"] = {
            str(k): str(v)
            for k, v in body.trustedRiskMap.items()
            if v in {"read", "local_write", "external_write", "high_impact", "unclassified"}
        }
    if body.allowedCapabilities is not None:
        grant["allowedCapabilities"] = [str(c) for c in body.allowedCapabilities[:50]]
    conn.grantJson = grant
    if body.status is not None and conn.status != "revoked":
        conn.status = body.status
    # Bump generation so cached manifests/approvals bound to prior policy invalidate immediately.
    conn.activeGeneration = int(conn.activeGeneration) + 1
    invalidate_mcp_cache(scope)
    await db.commit()
    return {
        "id": conn.id,
        "status": conn.status,
        "activeGeneration": conn.activeGeneration,
        "grant": conn.grantJson,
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
    invalidate_mcp_cache(scope)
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
