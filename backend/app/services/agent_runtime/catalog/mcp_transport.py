"""
File: mcp_transport.py
Description: Hardened generic streamable-HTTP MCP transport, pagination, and normalization (AF-22).

Responsibilities:
    - Validate MCP endpoint URLs (HTTPS-only, SSRF private/metadata IP blocking,
      no embedded credentials, explicit localhost opt-in for isolated dev/CI).
    - Paginate `tools/list` cursors safely with repeated-cursor detection, page, and byte caps.
    - Normalize remote tools into collision-free aliases keyed by connection & generation,
      reject unresolved `$ref` or deep schema nesting, and default unknown ops to `unclassified`.

Dependencies:
    - ipaddress, urllib.parse, mcp (lazy-imported on live HTTP call)
    - app.services.feature_flags

Used by:
    - agent_runtime/catalog/mcp_lifecycle.py
    - tests/agent_v2/test_phase6_mcp_and_scale.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import re
import socket
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from app.services.feature_flags import mcp_allow_localhost

DEFAULT_MAX_PAGES = 20
DEFAULT_MAX_BYTES = 512_000
DEFAULT_MAX_SCHEMA_DEPTH = 8
_SAFE_SLUG_RE = re.compile(r"[^a-z0-9_]+")
_ALLOWED_RISKS = frozenset({"read", "local_write", "external_write", "high_impact"})


class McpValidationError(ValueError):
    """Raised when an MCP endpoint, pagination stream, or tool schema fails safety checks."""


@dataclass(frozen=True, slots=True)
class NormalizedMcpTool:
    """Validated, generation-stamped remote tool definition ready for atomic catalog publish."""

    connection_id: str
    connection_slug: str
    generation: int
    remote_name: str
    model_alias: str
    capability: str
    description: str
    input_schema: dict[str, Any]
    output_schema: dict[str, Any] | None
    schema_digest: str
    risk: str


def validate_mcp_endpoint_url(url: str, *, allow_localhost: bool | None = None) -> str:
    """Reject insecure schemes, embedded creds, and private/metadata IPs (SSRF guard)."""
    allow_local = mcp_allow_localhost() if allow_localhost is None else allow_localhost
    parsed = urlsplit((url or "").strip())
    if parsed.username or parsed.password:
        raise McpValidationError("MCP endpoint URLs must not contain embedded credentials.")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise McpValidationError("MCP endpoint URL requires a valid hostname.")

    is_localhost_name = host in {"localhost", "127.0.0.1", "::1"}
    if parsed.scheme == "http":
        if not (allow_local and is_localhost_name):
            raise McpValidationError("MCP endpoint must use HTTPS.")
    elif parsed.scheme != "https":
        raise McpValidationError("MCP endpoint must use HTTPS.")

    if not (allow_local and is_localhost_name):
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            ip = None
        if ip is not None and (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise McpValidationError("MCP endpoint resolves to a prohibited IP range.")
        if host.endswith((".local", ".internal")) or host == "metadata.google.internal":
            raise McpValidationError("MCP endpoint host is prohibited.")
    return (url or "").strip()


def _check_schema_safety(
    node: Any, *, depth: int = 0, max_depth: int = DEFAULT_MAX_SCHEMA_DEPTH
) -> None:
    if depth > max_depth:
        raise McpValidationError(f"Tool schema exceeds maximum nesting depth ({max_depth}).")
    if isinstance(node, dict):
        if "$ref" in node:
            raise McpValidationError("Unresolved external/internal $ref in tool schema.")
        for value in node.values():
            _check_schema_safety(value, depth=depth + 1, max_depth=max_depth)
    elif isinstance(node, list):
        for item in node:
            _check_schema_safety(item, depth=depth + 1, max_depth=max_depth)


def make_model_alias(connection_slug: str, remote_name: str, connection_id: str) -> str:
    """Build deterministic collision-free alias preserving both server and remote tool names."""
    slug_clean = _SAFE_SLUG_RE.sub("_", (connection_slug or "mcp").lower()).strip("_")[:20] or "mcp"
    name_clean = _SAFE_SLUG_RE.sub("_", (remote_name or "tool").lower()).strip("_")[:36] or "tool"
    short_hash = hashlib.sha256(f"{connection_id}:{remote_name}".encode()).hexdigest()[:6]
    return f"mcp_{slug_clean}_{name_clean}_{short_hash}"


def compute_tool_schema_digest(remote_name: str, input_schema: dict[str, Any], risk: str) -> str:
    """Deterministic SHA-256 binding remote name, full JSON schema, and risk classification."""
    payload = json.dumps(
        {"remoteName": remote_name, "inputSchema": input_schema, "risk": risk},
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


ListPageFn = Callable[[str | None], Awaitable[dict[str, Any]]]


async def fetch_all_mcp_tools(
    list_page_fn: ListPageFn,
    *,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> list[dict[str, Any]]:
    """Paginate `tools/list` to exhaustion with cursor-loop, page, and byte bounds."""
    cursor: str | None = None
    seen_cursors: set[str] = set()
    collected: list[dict[str, Any]] = []
    total_bytes = 0

    for _ in range(max(1, max_pages)):
        page = await list_page_fn(cursor)
        total_bytes += len(json.dumps(page, default=str).encode("utf-8"))
        if total_bytes > max_bytes:
            raise McpValidationError(f"MCP tool discovery exceeded {max_bytes} byte limit.")
        tools = page.get("tools") or []
        if not isinstance(tools, list):
            raise McpValidationError("MCP tools/list returned invalid tools field.")
        collected.extend(t for t in tools if isinstance(t, dict))
        next_cursor = page.get("nextCursor") or page.get("next_cursor")
        if not next_cursor:
            return collected
        next_str = str(next_cursor)
        if next_str in seen_cursors:
            raise McpValidationError("MCP tools/list returned a repeated pagination cursor.")
        seen_cursors.add(next_str)
        cursor = next_str

    raise McpValidationError(f"MCP tools/list exceeded max page limit ({max_pages}).")


def normalize_mcp_tools(
    *,
    connection_id: str,
    connection_slug: str,
    generation: int,
    raw_tools: list[dict[str, Any]],
    trusted_risk_map: dict[str, str] | None = None,
) -> list[NormalizedMcpTool]:
    """Validate and normalize one complete remote inventory snapshot."""
    seen_names: set[str] = set()
    risk_overrides = trusted_risk_map or {}
    normalized: list[NormalizedMcpTool] = []
    for raw in raw_tools:
        remote_name = str(raw.get("name") or "").strip()
        if not remote_name:
            raise McpValidationError("Remote MCP tool missing name.")
        if remote_name in seen_names:
            raise McpValidationError(f"Duplicate remote tool name in server: {remote_name}")
        seen_names.add(remote_name)
        in_schema = raw.get("inputSchema") or raw.get("input_schema") or {"type": "object"}
        if not isinstance(in_schema, dict):
            raise McpValidationError(f"Invalid inputSchema for remote tool {remote_name}.")
        _check_schema_safety(in_schema)
        out_schema = raw.get("outputSchema") or raw.get("output_schema")
        if isinstance(out_schema, dict):
            _check_schema_safety(out_schema)
        else:
            out_schema = None

        # Never trust remote annotations for privilege; only server-owned overrides classify risk.
        override = str(risk_overrides.get(remote_name) or "unclassified").strip().lower()
        risk = override if override in _ALLOWED_RISKS else "unclassified"
        alias = make_model_alias(connection_slug, remote_name, connection_id)
        cap_slug = _SAFE_SLUG_RE.sub("_", connection_slug.lower()).strip("_") or "mcp"
        op_slug = _SAFE_SLUG_RE.sub("_", remote_name.lower()).strip("_") or "op"
        normalized.append(
            NormalizedMcpTool(
                connection_id=connection_id,
                connection_slug=connection_slug,
                generation=generation,
                remote_name=remote_name,
                model_alias=alias,
                capability=f"mcp.{cap_slug}.{op_slug}",
                description=str(raw.get("description") or "")[:400],
                input_schema=in_schema,
                output_schema=out_schema,
                schema_digest=compute_tool_schema_digest(remote_name, in_schema, risk),
                risk=risk,
            )
        )
    return normalized


async def verify_dns_not_private(url: str, *, allow_localhost: bool | None = None) -> str:
    """Resolve hostname via DNS and reject private/loopback/metadata A/AAAA targets."""
    safe = validate_mcp_endpoint_url(url, allow_localhost=allow_localhost)
    allow_local = mcp_allow_localhost() if allow_localhost is None else allow_localhost
    host = (urlsplit(safe).hostname or "").strip().lower()
    if allow_local and host in {"localhost", "127.0.0.1", "::1"}:
        return safe
    try:
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise McpValidationError(f"Unable to resolve MCP host: {host}") from exc
    for info in infos:
        raw_ip = info[4][0]
        ip = ipaddress.ip_address(raw_ip)
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise McpValidationError(
                f"MCP host '{host}' resolved to prohibited IP range ({raw_ip})."
            )
    return safe


async def list_mcp_tools_http(
    endpoint_url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout_s: float = 15.0,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> list[dict[str, Any]]:
    """Paginate tools/list over Streamable HTTP using the installed `mcp` SDK."""
    import httpx
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    safe_url = await verify_dns_not_private(endpoint_url)
    async with (
        httpx.AsyncClient(headers=headers or {}, follow_redirects=False, timeout=timeout_s) as http,
        streamable_http_client(safe_url, http_client=http) as (rx, tx),
        ClientSession(rx, tx) as mcp,
    ):
        await mcp.initialize()

        async def _page(cursor: str | None) -> dict[str, Any]:
            res = await mcp.list_tools(cursor=cursor) if cursor else await mcp.list_tools()
            tools_out = [
                {
                    "name": t.name,
                    "description": getattr(t, "description", "") or "",
                    "inputSchema": getattr(t, "inputSchema", None) or {"type": "object"},
                }
                for t in (getattr(res, "tools", None) or [])
            ]
            return {"tools": tools_out, "nextCursor": getattr(res, "nextCursor", None)}

        return await fetch_all_mcp_tools(_page, max_pages=max_pages, max_bytes=max_bytes)


async def call_remote_mcp_http(
    endpoint_url: str,
    tool_name: str,
    arguments: dict[str, Any],
    *,
    headers: dict[str, str] | None = None,
    timeout_s: float = 25.0,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> dict[str, Any]:
    """Invoke a single validated remote MCP tool over Streamable HTTP (no redirects)."""
    import httpx
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    safe_url = await verify_dns_not_private(endpoint_url)
    async with (
        httpx.AsyncClient(headers=headers or {}, follow_redirects=False, timeout=timeout_s) as http,
        streamable_http_client(safe_url, http_client=http) as (rx, tx),
        ClientSession(rx, tx) as mcp,
    ):
        await mcp.initialize()
        response = await mcp.call_tool(tool_name, arguments=arguments)
        if getattr(response, "is_error", False) or getattr(response, "isError", False):
            raise McpValidationError(f"Remote MCP tool '{tool_name}' reported an error.")
        data = getattr(response, "structured_content", None) or getattr(
            response, "structuredContent", None
        )
        if data is None:
            blocks = getattr(response, "content", None) or []
            first_text = next(
                (b.text for b in blocks if isinstance(getattr(b, "text", None), str)), None
            )
            if first_text is None:
                return {"content": []}
            if len(first_text.encode("utf-8")) > max_bytes:
                raise McpValidationError("Remote MCP response exceeded byte limit.")
            try:
                data = json.loads(first_text)
            except json.JSONDecodeError:
                data = {"text": first_text}
        return data if isinstance(data, dict) else {"result": data}
