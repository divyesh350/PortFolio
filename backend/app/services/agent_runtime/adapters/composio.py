"""
File: composio.py
Description: Gated Composio connector adapter contract (disabled by default; ADR-006).

Responsibilities:
    - Provide typed connector discovery/health protocol with server-side TTL caching.
    - Fail closed with CONNECTION_REQUIRED / UNSUPPORTED when `JARVIS_COMPOSIO_ENABLED` is false
      or when the optional `composio` package is not installed.

Dependencies:
    - app.services.feature_flags
    - app.services.agent_runtime.contracts

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import time
from typing import Any, Protocol

from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult
from app.services.feature_flags import composio_enabled


class ComposioClientProtocol(Protocol):
    """Minimal contract allowing fake SDK injection in tests without installing `composio`."""

    async def list_connected_tools(self, *, entity_id: str) -> list[dict[str, Any]]: ...

    async def execute_action(
        self, *, entity_id: str, action: str, arguments: dict[str, Any]
    ) -> dict[str, Any]: ...


class ComposioAdapter:
    """Scoped, TTL-cached connector adapter over an injected or unavailable Composio client."""

    def __init__(
        self,
        client: ComposioClientProtocol | None = None,
        *,
        cache_ttl_seconds: int = 300,
    ) -> None:
        self._client = client
        self._ttl = max(30, int(cache_ttl_seconds))
        self._cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}

    def is_available(self) -> bool:
        return composio_enabled() and self._client is not None

    async def discover_tools(self, *, scope_key: str) -> list[dict[str, Any]]:
        if not self.is_available() or self._client is None:
            return []
        cached = self._cache.get(scope_key)
        now = time.monotonic()
        if cached is not None and cached[0] > now:
            return cached[1]
        tools = await self._client.list_connected_tools(entity_id=scope_key)
        self._cache[scope_key] = (now + self._ttl, tools)
        return tools

    def invalidate(self, *, scope_key: str) -> None:
        self._cache.pop(scope_key, None)

    async def execute(
        self, *, call_id: str, scope_key: str, action: str, arguments: dict[str, Any]
    ) -> ToolResult:
        if not composio_enabled():
            return ToolResult(
                call_id=call_id,
                tool=action,
                status="blocked",
                error_code=ToolErrorCode.UNSUPPORTED,
                user_message="Composio integration is disabled (JARVIS_COMPOSIO_ENABLED=false).",
            )
        if self._client is None:
            return ToolResult(
                call_id=call_id,
                tool=action,
                status="error",
                error_code=ToolErrorCode.CONNECTION_REQUIRED,
                user_message="Composio client is not configured for this account.",
            )
        payload = await self._client.execute_action(
            entity_id=scope_key, action=action, arguments=arguments
        )
        return ToolResult(
            call_id=call_id,
            tool=action,
            status="ok",
            provider="composio",
            data=payload if isinstance(payload, dict) else {"result": payload},
        )


class ComposioSdkClient:
    """Real AsyncComposio + Streamable-HTTP MCP client reusing `github_mcp.trusted`."""

    def __init__(self, *, api_key: str, toolkits: list[str] | None = None) -> None:
        self._api_key = api_key.strip()
        self._toolkits = toolkits

    async def list_connected_tools(self, *, entity_id: str) -> list[dict[str, Any]]:
        import httpx
        from composio import SESSION_PRESET_DIRECT_TOOLS, AsyncComposio
        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client

        from app.services.agent_runtime.adapters.github_mcp import trusted

        async with AsyncComposio(api_key=self._api_key) as client:
            kwargs: dict[str, Any] = {
                "user_id": f"jarvis_{entity_id.replace(':', '_')}",
                "session_preset": SESSION_PRESET_DIRECT_TOOLS,
                "mcp": True,
            }
            if self._toolkits:
                kwargs["toolkits"] = self._toolkits
            router = await client.create(**kwargs)
            try:
                url = trusted(
                    router.mcp.url,
                    {"backend.composio.dev", "mcp.composio.dev", "mcp.composio.io"},
                )
                async with (
                    httpx.AsyncClient(
                        headers=router.mcp.headers, follow_redirects=False, timeout=20.0
                    ) as http,
                    streamable_http_client(url, http_client=http) as (rx, tx),
                    ClientSession(rx, tx) as mcp,
                ):
                    await mcp.initialize()
                    res = await mcp.list_tools()
                    return [
                        {
                            "name": t.name,
                            "description": getattr(t, "description", "") or "",
                            "inputSchema": getattr(t, "inputSchema", None) or {"type": "object"},
                        }
                        for t in (getattr(res, "tools", None) or [])
                    ]
            finally:
                await router.delete()

    async def execute_action(
        self, *, entity_id: str, action: str, arguments: dict[str, Any]
    ) -> dict[str, Any]:
        import httpx
        from composio import SESSION_PRESET_DIRECT_TOOLS, AsyncComposio
        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client

        from app.services.agent_runtime.adapters.github_mcp import trusted

        async with AsyncComposio(api_key=self._api_key) as client:
            kwargs: dict[str, Any] = {
                "user_id": f"jarvis_{entity_id.replace(':', '_')}",
                "session_preset": SESSION_PRESET_DIRECT_TOOLS,
                "mcp": True,
            }
            if self._toolkits:
                kwargs["toolkits"] = self._toolkits
            router = await client.create(**kwargs)
            try:
                url = trusted(
                    router.mcp.url,
                    {"backend.composio.dev", "mcp.composio.dev", "mcp.composio.io"},
                )
                async with (
                    httpx.AsyncClient(
                        headers=router.mcp.headers, follow_redirects=False, timeout=25.0
                    ) as http,
                    streamable_http_client(url, http_client=http) as (rx, tx),
                    ClientSession(rx, tx) as mcp,
                ):
                    await mcp.initialize()
                    response = await mcp.call_tool(action, arguments=arguments)
                    if getattr(response, "is_error", False) or getattr(response, "isError", False):
                        raise RuntimeError(f"Composio action '{action}' failed.")
                    data = getattr(response, "structured_content", None) or getattr(
                        response, "structuredContent", None
                    )
                    return data if isinstance(data, dict) else {"result": str(response.content)}
            finally:
                await router.delete()
