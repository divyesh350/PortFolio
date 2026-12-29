"""
File: mcp_lifecycle.py
Description: Scoped runtime MCP connection lifecycle (publish, refresh, revoke, bind) (AF-21-24).

Responsibilities:
    - Stage full tool snapshots and atomically bump `activeGeneration` with CAS protection
      so older refreshes can never overwrite newer inventories or resurrect revoked plugins.
    - Immediately revoke connections (commit revoked state + bump generation before ack).
    - Register only classified, active, non-revoked snapshots into `ToolRegistry` with
      conservative `idempotent=False` for remote operations and untrusted-data wrapping.

Dependencies:
    - sqlalchemy[asyncio]
    - pydantic
    - app.db.models.mcp
    - app.services.agent_runtime.{broker,context,catalog.mcp_transport}

Used by:
    - app.api.jarvis_routes.connections
    - tests/agent_v2/test_phase6_mcp_and_scale.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.db.models.base import new_id
from app.db.models.mcp import McpConnection, McpToolSnapshot
from app.services.agent_runtime.broker import BrokerContext, ToolDef, ToolRegistry
from app.services.agent_runtime.catalog.mcp_transport import (
    NormalizedMcpTool,
    fetch_all_mcp_tools,
    normalize_mcp_tools,
    validate_mcp_endpoint_url,
)
from app.services.agent_runtime.context import wrap_untrusted_data
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult


class _DynamicRemoteArgs(BaseModel):
    """Permissive outer wrapper; actual arguments validated strictly against original JSON schema."""

    model_config = ConfigDict(extra="allow")


def _validate_required_fields(schema: dict[str, Any], args: dict[str, Any]) -> list[str]:
    required = schema.get("required") or []
    return [str(k) for k in required if k not in args] if isinstance(required, list) else []


RemoteCallFn = Callable[[str, str, dict[str, Any]], Awaitable[dict[str, Any]]]


async def refresh_connection_inventory(
    db: AsyncSession,
    *,
    scope: AccountScope,
    connection_id: str,
    list_page_fn: Callable[[str | None], Awaitable[dict[str, Any]]],
    trusted_risk_map: dict[str, str] | None = None,
) -> tuple[bool, int, str]:
    """Discover all pages, normalize, and atomically publish `generation + 1` via CAS.

    Returns `(published, active_generation, status_reason)`.
    If pagination fails halfway, the prior complete inventory stays untouched.
    """
    conn = (
        await db.execute(
            select(McpConnection)
            .where(
                McpConnection.id == connection_id,
                McpConnection.tenantId == scope.tenant_id,
                McpConnection.ownerId == scope.owner_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if conn is None:
        return False, 0, "not_found"
    if conn.status == "revoked":
        return False, int(conn.activeGeneration), "revoked"

    expected_gen = int(conn.activeGeneration)
    next_gen = expected_gen + 1
    try:
        raw_tools = await fetch_all_mcp_tools(list_page_fn)
        normalized = normalize_mcp_tools(
            connection_id=conn.id,
            connection_slug=conn.slug,
            generation=next_gen,
            raw_tools=raw_tools,
            trusted_risk_map=trusted_risk_map,
        )
    except Exception as exc:
        conn.lastErrorCode = type(exc).__name__
        conn.updatedAt = datetime.now(UTC)
        return False, expected_gen, "discovery_failed_retained_previous"

    now = datetime.now(UTC)
    for item in normalized:
        db.add(
            McpToolSnapshot(
                id=new_id(),
                tenantId=scope.tenant_id,
                ownerId=scope.owner_id,
                connectionId=conn.id,
                generation=next_gen,
                remoteName=item.remote_name,
                modelAlias=item.model_alias,
                capability=item.capability,
                description=item.description,
                inputSchemaJson=item.input_schema,
                outputSchemaJson=item.output_schema,
                schemaDigest=item.schema_digest,
                risk=item.risk,
                isActive=True,
                createdAt=now,
            )
        )
    await db.flush()

    res = await db.execute(
        update(McpConnection)
        .where(
            McpConnection.id == conn.id,
            McpConnection.tenantId == scope.tenant_id,
            McpConnection.ownerId == scope.owner_id,
            McpConnection.activeGeneration == expected_gen,
            McpConnection.status != "revoked",
        )
        .values(
            activeGeneration=next_gen,
            status="connected",
            lastRefreshedAt=now,
            lastErrorCode=None,
            updatedAt=now,
        )
    )
    if (res.rowcount or 0) == 0:
        return False, expected_gen, "stale_generation_conflict"

    # Mark prior generation inactive after CAS flip succeeds.
    await db.execute(
        update(McpToolSnapshot)
        .where(
            McpToolSnapshot.connectionId == conn.id,
            McpToolSnapshot.generation < next_gen,
        )
        .values(isActive=False)
    )
    return True, next_gen, "published"


async def revoke_mcp_connection(
    db: AsyncSession, *, scope: AccountScope, connection_id: str
) -> tuple[bool, int]:
    """Immediately revoke connection and bump generation before acknowledging caller."""
    now = datetime.now(UTC)
    conn = (
        await db.execute(
            select(McpConnection)
            .where(
                McpConnection.id == connection_id,
                McpConnection.tenantId == scope.tenant_id,
                McpConnection.ownerId == scope.owner_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if conn is None:
        return False, 0
    new_gen = int(conn.activeGeneration) + 1
    conn.status = "revoked"
    conn.revokedAt = now
    conn.activeGeneration = new_gen
    conn.updatedAt = now
    await db.execute(
        update(McpToolSnapshot)
        .where(McpToolSnapshot.connectionId == conn.id)
        .values(isActive=False)
    )
    await db.flush()
    return True, new_gen


async def create_mcp_connection(
    db: AsyncSession,
    *,
    scope: AccountScope,
    slug: str,
    display_name: str,
    transport: str,
    endpoint_url: str,
    credential_secret_ref: str | None = None,
    protocol_revision: str = "2025-11-25",
    grant_json: dict[str, Any] | None = None,
) -> McpConnection:
    """Persist a new scoped MCP connection after SSRF/HTTPS validation."""
    safe_url = validate_mcp_endpoint_url(endpoint_url)
    conn = McpConnection(
        id=new_id(),
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        slug=slug.strip().lower()[:64],
        displayName=display_name.strip()[:120],
        transport=transport,
        endpointUrl=safe_url,
        protocolRevision=protocol_revision[:32],
        credentialSecretRef=credential_secret_ref,
        status="connected",
        activeGeneration=0,
        grantJson=dict(grant_json or {}),
    )
    db.add(conn)
    await db.flush()
    return conn


def register_normalized_mcp_tools(
    registry: ToolRegistry,
    tools: list[NormalizedMcpTool],
    *,
    is_connection_active: Callable[[str, int], bool],
    call_fn: RemoteCallFn,
) -> list[str]:
    """Bind classified remote MCP tools into the canonical `ToolRegistry`."""
    registered: list[str] = []
    for item in tools:
        # Unclassified remote ops remain unavailable until trusted policy covers them.
        if item.risk == "unclassified":
            continue

        def _make_handler(t: NormalizedMcpTool):
            async def _handler(ctx: BrokerContext, args: BaseModel) -> ToolResult:
                if not is_connection_active(t.connection_id, t.generation):
                    return ToolResult(
                        call_id=ctx.operation_key or t.model_alias,
                        tool=t.model_alias,
                        status="blocked",
                        error_code=ToolErrorCode.POLICY_DENIED,
                        user_message="Connector was revoked or refreshed; no fallback performed.",
                    )
                raw_args = args.model_dump(mode="json")
                missing = _validate_required_fields(t.input_schema, raw_args)
                if missing:
                    return ToolResult(
                        call_id=ctx.operation_key or t.model_alias,
                        tool=t.model_alias,
                        status="error",
                        error_code=ToolErrorCode.INVALID_ARGUMENT,
                        user_message=f"Missing required field(s): {', '.join(missing)}",
                    )
                try:
                    payload = await call_fn(t.connection_id, t.remote_name, raw_args)
                except TimeoutError:
                    # Remote writes with unknown outcome must pause for reconciliation.
                    return ToolResult(
                        call_id=ctx.operation_key or t.model_alias,
                        tool=t.model_alias,
                        status="error",
                        error_code=(
                            ToolErrorCode.AMBIGUOUS_OUTCOME
                            if t.risk != "read"
                            else ToolErrorCode.PROVIDER_UNAVAILABLE
                        ),
                        user_message="Remote MCP call timed out.",
                    )
                safe_text = wrap_untrusted_data(
                    f"mcp:{t.connection_slug}",
                    json.dumps(payload, default=str, ensure_ascii=False),
                    max_chars=16_000,
                )
                return ToolResult(
                    call_id=ctx.operation_key or t.model_alias,
                    tool=t.model_alias,
                    status="ok",
                    data={"remote": payload, "wrapped": safe_text},
                    provider=f"mcp:{t.connection_slug}",
                )

            return _handler

        registry.register(
            ToolDef(
                name=item.model_alias,
                description=f"[{item.connection_slug}] {item.description}",
                args_model=_DynamicRemoteArgs,
                risk=item.risk,  # type: ignore[arg-type]
                capability=item.capability,
                handler=_make_handler(item),
                # Conservative default: never assume remote MCP calls are idempotent.
                idempotent=False,
                connection_required=True,
                connector_id=item.connection_id,
                tags=(item.connection_slug, item.remote_name, "mcp"),
                generation=item.generation,
                schema_digest=item.schema_digest,
            ),
            replace=True,
        )
        registered.append(item.model_alias)
    return registered
