"""
File: mcp_loader.py
Description: Generation-cached loader for active `McpToolSnapshot` rows, Composio multi-toolkit
             sync, and semantic tool-description embedding search (AF-16, AF-21-24).

Responsibilities:
    - Load active, non-revoked, generation-matched `McpToolSnapshot` rows into `ToolRegistry`
      with live generation re-check at dispatch time (revoked tools fail even from stale caches).
    - Cache normalized snapshots keyed by `(scope, connection_generation_map)` and invalidate
      immediately on refresh, policy update, or revocation.
    - Sync multi-toolkit Composio discoveries into the exact same `McpConnection` +
      `McpToolSnapshot` tables (`transport='composio'`).
    - Compute & rank public-safe tool description embeddings reusing `resume_service.embed`
      and `rag.memory_compactor.cosine_similarity` (zero user secrets embedded).

Dependencies:
    - sqlalchemy[asyncio]
    - app.core.utils
    - app.db.models.mcp
    - app.rag.memory_compactor
    - app.services.agent_runtime.catalog.{mcp_lifecycle,mcp_transport}

Used by:
    - agent_runtime/catalog/live_handlers.py
    - app.api.jarvis_routes.connections
    - tests/agent_v2/test_phase9_full_integration.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.db.models.mcp import McpConnection, McpToolSnapshot
from app.rag.memory_compactor import cosine_similarity
from app.services.agent_runtime.adapters.composio import ComposioAdapter
from app.services.agent_runtime.broker import ToolRegistry
from app.services.agent_runtime.catalog.mcp_lifecycle import (
    RemoteCallFn,
    create_mcp_connection,
    refresh_connection_inventory,
    register_normalized_mcp_tools,
)
from app.services.agent_runtime.catalog.mcp_transport import (
    NormalizedMcpTool,
    call_remote_mcp_http,
)
from app.services.secrets import resolve_secret

# In-process generation-keyed snapshot cache: scope_key -> (conn_id->gen, tools)
_SNAPSHOT_CACHE: dict[str, tuple[dict[str, int], list[NormalizedMcpTool]]] = {}
# Public-safe tool embedding cache: tool_name::schema_digest -> vector
_TOOL_EMBED_CACHE: dict[str, list[float]] = {}


def invalidate_mcp_cache(scope: AccountScope) -> None:
    """Drop cached MCP tool snapshots immediately on connect/refresh/policy/revoke."""
    _SNAPSHOT_CACHE.pop(f"{scope.tenant_id}:{scope.owner_id}", None)


async def load_active_mcp_snapshots(
    db: AsyncSession, *, scope: AccountScope
) -> tuple[dict[str, int], list[NormalizedMcpTool]]:
    """Return `(active_conn_generations, normalized_tools)` reusing generation cache."""
    conns = (
        (
            await db.execute(
                select(McpConnection).where(
                    McpConnection.tenantId == scope.tenant_id,
                    McpConnection.ownerId == scope.owner_id,
                    McpConnection.status == "connected",
                )
            )
        )
        .scalars()
        .all()
    )
    gen_map = {c.id: int(c.activeGeneration) for c in conns}
    scope_key = f"{scope.tenant_id}:{scope.owner_id}"
    cached = _SNAPSHOT_CACHE.get(scope_key)
    if cached is not None and cached[0] == gen_map:
        return gen_map, cached[1]
    if not conns:
        _SNAPSHOT_CACHE[scope_key] = ({}, [])
        return {}, []

    by_id = {c.id: c for c in conns}
    rows = (
        (
            await db.execute(
                select(McpToolSnapshot).where(
                    McpToolSnapshot.tenantId == scope.tenant_id,
                    McpToolSnapshot.ownerId == scope.owner_id,
                    McpToolSnapshot.connectionId.in_(list(by_id.keys())),
                    McpToolSnapshot.isActive.is_(True),
                )
            )
        )
        .scalars()
        .all()
    )
    normalized: list[NormalizedMcpTool] = []
    for row in rows:
        conn = by_id.get(row.connectionId)
        if conn is None or int(row.generation) != int(conn.activeGeneration):
            continue
        normalized.append(
            NormalizedMcpTool(
                connection_id=row.connectionId,
                connection_slug=conn.slug,
                generation=int(row.generation),
                remote_name=row.remoteName,
                model_alias=row.modelAlias,
                capability=row.capability,
                description=row.description or "",
                input_schema=dict(row.inputSchemaJson or {"type": "object"}),
                output_schema=dict(row.outputSchemaJson) if row.outputSchemaJson else None,
                schema_digest=row.schemaDigest,
                risk=row.risk,
            )
        )
        if row.embedding is not None:
            vec_key = f"{row.modelAlias}::{row.schemaDigest}"
            _TOOL_EMBED_CACHE[vec_key] = [float(v) for v in row.embedding]
    _SNAPSHOT_CACHE[scope_key] = (gen_map, normalized)
    return gen_map, normalized


async def bind_active_mcp_tools(
    db: AsyncSession,
    *,
    scope: AccountScope,
    registry: ToolRegistry,
    call_fn: RemoteCallFn | None = None,
    active_check: Callable[[str, int], bool] | None = None,
) -> list[str]:
    """Load active authorized MCP tools into the canonical `ToolRegistry`."""
    gen_map, tools = await load_active_mcp_snapshots(db, scope=scope)
    if not tools:
        return []

    async def _default_call(conn_id: str, remote_name: str, args: dict[str, Any]) -> dict[str, Any]:
        # Re-verify live DB status & generation immediately before egress so cross-worker
        # revocations or policy bumps cannot be bypassed via stale in-process caches.
        live = (
            await db.execute(
                select(McpConnection).where(
                    McpConnection.id == conn_id,
                    McpConnection.tenantId == scope.tenant_id,
                    McpConnection.ownerId == scope.owner_id,
                )
            )
        ).scalar_one_or_none()
        if live is None or live.status != "connected":
            invalidate_mcp_cache(scope)
            raise PermissionError("Connection unavailable or revoked.")
        if int(live.activeGeneration) != gen_map.get(conn_id):
            invalidate_mcp_cache(scope)
            raise PermissionError("Connection generation changed; refresh tool catalog.")
        headers: dict[str, str] = {}
        if live.credentialSecretRef:
            sec = await resolve_secret(db, live.credentialSecretRef)
            if sec:
                headers["Authorization"] = f"Bearer {sec}"
        return await call_remote_mcp_http(live.endpointUrl, remote_name, args, headers=headers)

    def _default_active(conn_id: str, gen: int) -> bool:
        scope_key = f"{scope.tenant_id}:{scope.owner_id}"
        live_map = _SNAPSHOT_CACHE.get(scope_key, (gen_map, []))[0]
        return live_map.get(conn_id) == gen

    return register_normalized_mcp_tools(
        registry,
        tools,
        is_connection_active=active_check or _default_active,
        call_fn=call_fn or _default_call,
    )


async def sync_composio_toolkit(
    db: AsyncSession,
    *,
    scope: AccountScope,
    adapter: ComposioAdapter,
    slug: str = "composio",
    display_name: str = "Composio Connectors",
    endpoint_url: str = "https://mcp.composio.dev/mcp",
    trusted_risk_map: dict[str, str] | None = None,
) -> tuple[bool, int, str]:
    """Sync multi-toolkit Composio tools into `McpConnection` + `McpToolSnapshot`."""
    if not adapter.is_available():
        return False, 0, "composio_disabled_or_unconfigured"
    existing = (
        await db.execute(
            select(McpConnection).where(
                McpConnection.tenantId == scope.tenant_id,
                McpConnection.ownerId == scope.owner_id,
                McpConnection.slug == slug,
            )
        )
    ).scalar_one_or_none()
    if existing is None:
        existing = await create_mcp_connection(
            db,
            scope=scope,
            slug=slug,
            display_name=display_name,
            transport="composio",
            endpoint_url=endpoint_url,
        )
    scope_key = f"{scope.tenant_id}:{scope.owner_id}"
    adapter.invalidate(scope_key=scope_key)
    raw_items = await adapter.discover_tools(scope_key=scope_key)

    async def _single_page(_cursor: str | None) -> dict[str, Any]:
        return {"tools": raw_items, "nextCursor": None}

    ok, gen, reason = await refresh_connection_inventory(
        db,
        scope=scope,
        connection_id=existing.id,
        list_page_fn=_single_page,
        trusted_risk_map=trusted_risk_map,
    )
    invalidate_mcp_cache(scope)
    return ok, gen, reason


EmbedFn = Callable[[str, bool], Awaitable[list[float]]]


async def refresh_tool_embeddings(
    db: AsyncSession,
    *,
    scope: AccountScope,
    connection_id: str,
    generation: int,
    embed_fn: EmbedFn | None = None,
    embedding_version: str = "gemini-embedding-2",
) -> int:
    """Compute and persist public-safe pgvector embeddings onto active `McpToolSnapshot` rows."""
    rows = (
        (
            await db.execute(
                select(McpToolSnapshot).where(
                    McpToolSnapshot.tenantId == scope.tenant_id,
                    McpToolSnapshot.ownerId == scope.owner_id,
                    McpToolSnapshot.connectionId == connection_id,
                    McpToolSnapshot.generation == generation,
                    McpToolSnapshot.isActive.is_(True),
                )
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return 0
    if embed_fn is None:
        from app.services.resume_service import embed

        async def _default_embed(text: str, is_query: bool) -> list[float]:
            return await embed(db, text, query=is_query)

        embed_fn = _default_embed
    updated = 0
    for row in rows:
        public_text = f"{row.remoteName} {row.capability} {row.description}".strip()[:2000]
        try:
            vec = await embed_fn(public_text, False)
        except Exception:
            continue
        if not vec or len(vec) != 768:
            continue
        row.embedding = [float(v) for v in vec]
        row.embeddingVersion = embedding_version
        _TOOL_EMBED_CACHE[f"{row.modelAlias}::{row.schemaDigest}"] = row.embedding
        updated += 1
    if updated:
        await db.flush()
    return updated


async def semantic_scores_for_tools(
    registry: ToolRegistry,
    *,
    query: str,
    embed_fn: EmbedFn,
) -> dict[str, float]:
    """Compute cosine similarity scores over public-safe tool descriptions only."""
    q_text = (query or "").strip()
    if not q_text:
        return {}
    try:
        q_vec = await embed_fn(q_text, True)
    except Exception:
        return {}
    scores: dict[str, float] = {}
    for name in registry.list_names():
        tdef = registry.get(name)
        if tdef is None:
            continue
        cache_key = f"{tdef.name}::{tdef.computed_schema_digest()}"
        vec = _TOOL_EMBED_CACHE.get(cache_key)
        if vec is None:
            desc = f"{tdef.name} {tdef.capability} {tdef.description}".strip()
            try:
                vec = await embed_fn(desc, False)
                _TOOL_EMBED_CACHE[cache_key] = vec
            except Exception:
                continue
        sim = cosine_similarity(q_vec, vec)
        if sim > 0.0:
            scores[tdef.name] = sim
    return scores
