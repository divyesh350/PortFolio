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
