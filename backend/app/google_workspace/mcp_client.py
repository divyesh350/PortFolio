"""
File: mcp_client.py
Description: Dynamic per-service Streamable HTTP MCP client (`mcp` SDK 2.3+) connecting
             JARVIS to Google's official hosted Workspace `/mcp/v1self` endpoints.

Responsibilities:
    - Maintain the canonical v11 Google Workspace MCP service registry (Gmail draft-only,
      Calendar, Drive, Docs, Sheets, Slides, Contacts) with strict safety whitelists.
    - Discover and cache filtered OpenAI-compatible tool definitions in Redis (24h TTL).
    - Execute lazy per-turn MCP tool calls via `streamable_http_client` + `ClientSession`.
    - Enforce safety guardrails: block `gmail.send` / send actions & destructive Drive ops,
      gate Calendar `delete_event` behind `JarvisProposal`, redact secrets, cap output text,
      and attach clickable `gmail_open_draft` ActionChips on Gmail drafts.

Dependencies:
    - httpx
    - mcp (ClientSession, mcp.client.streamable_http.streamable_http_client)
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.outbound_guards import (
    build_gmail_draft_action_chip,
    build_proposal_action_chips,
    strip_internal_ids,
)
from app.core.redaction import redact_secrets
from app.core.utils import redis_get_str, redis_incr, redis_set_str
from app.db.models.jarvis import JarvisProposal
from app.google_workspace.auth import (
    GoogleAuthError,
    assert_google_request_url_allowed,
    get_google_access_token,
    invalidate_google_access_token,
)
from app.services.state_snapshot import get_ist_today_date, invalidate_state_snapshot

MCP_SCHEMA_CACHE_TTL_SECONDS = 86400
MAX_MCP_TEXT_OUTPUT_CHARS = 4000

_FORBIDDEN_MCP_TOOLS: frozenset[str] = frozenset(
    {
        "send_message",
        "send_email",
        "send_draft",
        "gmail_send",
        "delete_file",
        "permanently_delete_file",
        "share_file",
        "create_permission",
        "update_permission",
    }
)


@dataclass(frozen=True, slots=True)
class GoogleMcpServiceSpec:
    """Metadata and safety policy for one Google Workspace MCP server."""

    namespace: str
    prefix: str
    endpoint: str
    allowed_tools: tuple[str, ...]
    read_only_tools: frozenset[str]
    proposal_gated_tools: frozenset[str] = frozenset()


GOOGLE_MCP_SERVICES: dict[str, GoogleMcpServiceSpec] = {
    "google_gmail": GoogleMcpServiceSpec(
        namespace="google_gmail",
        prefix="gmail",
        endpoint="https://gmailmcp.googleapis.com/mcp/v1self",
        allowed_tools=("search_threads", "get_message", "create_draft", "manage_labels"),
        read_only_tools=frozenset({"search_threads", "get_message"}),
    ),
    "google_calendar": GoogleMcpServiceSpec(
        namespace="google_calendar",
        prefix="calendar",
        endpoint="https://calendarmcp.googleapis.com/mcp/v1self",
        allowed_tools=(
            "list_events",
            "find_free_time",
            "create_event",
            "update_event",
            "delete_event",
        ),
        read_only_tools=frozenset({"list_events", "find_free_time"}),
        proposal_gated_tools=frozenset({"delete_event"}),
    ),
    "google_drive": GoogleMcpServiceSpec(
        namespace="google_drive",
        prefix="drive",
        endpoint="https://drivemcp.googleapis.com/mcp/v1self",
        allowed_tools=("search_files", "read_file_content", "create_file", "copy_file"),
        read_only_tools=frozenset({"search_files", "read_file_content"}),
    ),
    "google_docs": GoogleMcpServiceSpec(
        namespace="google_docs",
        prefix="docs",
        endpoint="https://docsmcp.googleapis.com/mcp/v1self",
        allowed_tools=("get_document", "create_document", "append_or_update_text"),
        read_only_tools=frozenset({"get_document"}),
    ),
    "google_sheets": GoogleMcpServiceSpec(
        namespace="google_sheets",
        prefix="sheets",
        endpoint="https://sheetsmcp.googleapis.com/mcp/v1self",
        allowed_tools=("get_spreadsheet", "read_range", "append_rows", "update_range"),
        read_only_tools=frozenset({"get_spreadsheet", "read_range"}),
    ),
    "google_slides": GoogleMcpServiceSpec(
        namespace="google_slides",
        prefix="slides",
        endpoint="https://slidesmcp.googleapis.com/mcp/v1self",
        allowed_tools=(
            "get_presentation",
            "create_presentation",
            "replace_text_placeholders",
        ),
        read_only_tools=frozenset({"get_presentation"}),
    ),
    "google_contacts": GoogleMcpServiceSpec(
        namespace="google_contacts",
        prefix="contacts",
        endpoint="https://peoplemcp.googleapis.com/mcp/v1",
        allowed_tools=("search_contacts",),
        read_only_tools=frozenset({"search_contacts"}),
    ),
}


def _fn(
    name: str, description: str, props: dict[str, Any], required: list[str] | None = None
) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": props,
                **({"required": required} if required else {}),
            },
        },
    }


# Lean offline-safe OpenAI-compatible schemas bound dynamically per turn via slice_tools_by_namespaces()
BUILTIN_GOOGLE_MCP_TOOLS: dict[str, list[dict[str, Any]]] = {
    "google_gmail": [
        _fn(
            "gmail_search_threads",
            "Search Gmail threads by query (e.g. 'is:unread', 'from:recruiter').",
            {"query": {"type": "string"}, "maxResults": {"type": "integer"}},
            ["query"],
        ),
        _fn(
            "gmail_get_message",
            "Read a Gmail message/thread body safely with secret redaction.",
            {"messageId": {"type": "string"}},
            ["messageId"],
        ),
        _fn(
            "gmail_create_draft",
            "Save a Gmail draft (draft-only; NEVER sends email) and return an Open Draft ActionChip.",
            {
                "to": {"type": "string"},
                "subject": {"type": "string"},
                "body": {"type": "string"},
                "threadId": {"type": "string"},
            },
            ["to", "subject", "body"],
        ),
        _fn(
            "gmail_manage_labels",
            "Add or remove Gmail labels on a message without sending.",
            {
                "messageId": {"type": "string"},
                "addLabelIds": {"type": "array", "items": {"type": "string"}},
                "removeLabelIds": {"type": "array", "items": {"type": "string"}},
            },
            ["messageId"],
        ),
    ],
    "google_calendar": [
        _fn(
            "calendar_list_events",
            "List upcoming Google Calendar events in Asia/Kolkata.",
            {
                "calendarId": {"type": "string"},
                "timeMin": {"type": "string"},
                "timeMax": {"type": "string"},
            },
        ),
        _fn(
            "calendar_find_free_time",
            "Check free/busy availability slots across a time window.",
            {"timeMin": {"type": "string"}, "timeMax": {"type": "string"}},
            ["timeMin", "timeMax"],
        ),
        _fn(
            "calendar_create_event",
            "Create a Google Calendar event (RFC3339 timestamps).",
            {
                "summary": {"type": "string"},
                "startTime": {"type": "string"},
                "endTime": {"type": "string"},
                "description": {"type": "string"},
                "location": {"type": "string"},
            },
            ["summary", "startTime", "endTime"],
        ),
        _fn(
            "calendar_update_event",
            "Update an existing Google Calendar event.",
            {
                "eventId": {"type": "string"},
                "summary": {"type": "string"},
                "startTime": {"type": "string"},
                "endTime": {"type": "string"},
            },
            ["eventId"],
        ),
        _fn(
            "calendar_delete_event",
            "Queue a JarvisProposal to delete a Google Calendar event (requires explicit approval).",
            {
                "eventId": {"type": "string"},
                "summary": {"type": "string"},
                "calendarId": {"type": "string"},
            },
            ["eventId"],
        ),
    ],
    "google_drive": [
        _fn(
            "drive_search_files",
            "Search Google Drive files by name or MIME query.",
            {"query": {"type": "string"}},
            ["query"],
        ),
        _fn(
            "drive_read_file_content",
            "Read content from a Google Drive file.",
            {"fileId": {"type": "string"}},
            ["fileId"],
        ),
        _fn(
            "drive_create_file",
            "Create a new file in Google Drive.",
            {
                "name": {"type": "string"},
                "content": {"type": "string"},
                "mimeType": {"type": "string"},
            },
            ["name"],
        ),
        _fn(
            "drive_copy_file",
            "Duplicate a Google Drive file.",
            {"fileId": {"type": "string"}, "name": {"type": "string"}},
            ["fileId"],
        ),
    ],
    "google_docs": [
        _fn(
            "docs_get_document",
            "Fetch full text & structure of a Google Doc.",
            {"documentId": {"type": "string"}},
            ["documentId"],
        ),
        _fn(
            "docs_create_document",
            "Create a new Google Doc with optional initial body text.",
            {"title": {"type": "string"}, "content": {"type": "string"}},
            ["title"],
        ),
        _fn(
            "docs_append_or_update_text",
            "Append or replace text inside an existing Google Doc.",
            {"documentId": {"type": "string"}, "text": {"type": "string"}},
            ["documentId", "text"],
        ),
    ],
    "google_sheets": [
        _fn(
            "sheets_get_spreadsheet",
            "Fetch sheet metadata & tab names for a Google Spreadsheet.",
            {"spreadsheetId": {"type": "string"}},
            ["spreadsheetId"],
        ),
        _fn(
            "sheets_read_range",
            "Read cells from an A1 range in a Google Sheet.",
            {"spreadsheetId": {"type": "string"}, "range": {"type": "string"}},
            ["spreadsheetId", "range"],
        ),
        _fn(
            "sheets_append_rows",
            "Append rows onto a Google Sheet tab.",
            {
                "spreadsheetId": {"type": "string"},
                "range": {"type": "string"},
                "values": {
                    "type": "array",
                    "items": {"type": "array", "items": {"type": "string"}},
                },
            },
            ["spreadsheetId", "range", "values"],
        ),
        _fn(
            "sheets_update_range",
            "Update cells in an A1 range in a Google Sheet.",
            {
                "spreadsheetId": {"type": "string"},
                "range": {"type": "string"},
                "values": {
                    "type": "array",
                    "items": {"type": "array", "items": {"type": "string"}},
                },
            },
            ["spreadsheetId", "range", "values"],
        ),
    ],
    "google_slides": [
        _fn(
            "slides_get_presentation",
            "Fetch slide structure and text from a Google Slides presentation.",
            {"presentationId": {"type": "string"}},
            ["presentationId"],
        ),
        _fn(
            "slides_create_presentation",
            "Create a new Google Slides deck.",
            {"title": {"type": "string"}},
            ["title"],
        ),
        _fn(
            "slides_replace_text_placeholders",
            "Replace {{placeholder}} tokens across a Google Slides presentation.",
            {
                "presentationId": {"type": "string"},
                "replacements": {"type": "object"},
            },
            ["presentationId", "replacements"],
        ),
    ],
    "google_contacts": [
        _fn(
            "contacts_search_contacts",
            "Search Google Contacts by name or email for drafting emails.",
            {"query": {"type": "string"}},
            ["query"],
        ),
    ],
}

# Build canonical lookup table from prefixed LLM tool name -> (namespace, remote MCP tool name)
TOOL_NAME_LOOKUP: dict[str, tuple[str, str]] = {}
for _ns, _spec in GOOGLE_MCP_SERVICES.items():
    for _raw_tool in _spec.allowed_tools:
        TOOL_NAME_LOOKUP[f"{_spec.prefix}_{_raw_tool}"] = (_ns, _raw_tool)


def resolve_google_mcp_tool(llm_tool_name: str) -> tuple[str, str] | None:
    """Resolve an LLM-exposed tool name into `(namespace, mcp_tool_name)`."""
    if llm_tool_name in TOOL_NAME_LOOKUP:
        return TOOL_NAME_LOOKUP[llm_tool_name]
    if "__" in llm_tool_name:
        ns, raw = llm_tool_name.split("__", 1)
        if ns in GOOGLE_MCP_SERVICES:
            return (ns, raw)
    return None


def assert_google_mcp_tool_allowed(namespace: str, raw_tool_name: str) -> GoogleMcpServiceSpec:
    """Verify namespace exists and remote tool is explicitly whitelisted & safe."""
    norm_tool = (raw_tool_name or "").strip()
    if norm_tool.lower() in _FORBIDDEN_MCP_TOOLS or (
        "send" in norm_tool.lower() and namespace == "google_gmail"
    ):
        raise GoogleAuthError(
            f'Blocked Google MCP tool "{norm_tool}": autonomous sending/destructive action forbidden.',
            code="forbidden_scope_or_endpoint",
        )
    spec = GOOGLE_MCP_SERVICES.get(namespace)
    if spec is None:
        raise GoogleAuthError(f'Unknown Google MCP namespace "{namespace}".', code="oauth_failed")
    if norm_tool not in spec.allowed_tools:
        raise GoogleAuthError(
            f'Google MCP tool "{norm_tool}" is not permitted under "{namespace}" safety whitelist.',
            code="forbidden_scope_or_endpoint",
        )
    assert_google_request_url_allowed(spec.endpoint)
    return spec


def filter_google_mcp_tools(
    spec: GoogleMcpServiceSpec,
    remote_tools: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Filter discovered MCP tools strictly down to `spec.allowed_tools` with prefixed LLM names."""
    allowed = set(spec.allowed_tools)
    filtered: list[dict[str, Any]] = []
    for item in remote_tools:
        raw_name = str(item.get("name") or "").strip()
        if not raw_name or raw_name not in allowed:
            continue
        if raw_name.lower() in _FORBIDDEN_MCP_TOOLS:
            continue
        input_schema = item.get("inputSchema") or {"type": "object", "properties": {}}
        filtered.append(
            {
                "type": "function",
                "function": {
                    "name": f"{spec.prefix}_{raw_name}",
                    "description": str(item.get("description") or raw_name)[:240],
                    "parameters": input_schema,
                },
            }
        )
    return filtered


def _schema_cache_key(namespace: str) -> str:
    return f"jarvis:google:mcp:tools:v1:{namespace}"


async def get_google_service_tools(
    db: AsyncSession | None,
    redis_client: Redis | None,
    namespace: str,
    *,
    force_remote_discovery: bool = False,
) -> list[dict[str, Any]]:
    """Return 24h Redis-cached OpenAI tool schemas for one Google MCP namespace."""
    spec = GOOGLE_MCP_SERVICES.get(namespace)
    if spec is None:
        return []

    cache_key = _schema_cache_key(namespace)
    if not force_remote_discovery:
        raw = await redis_get_str(redis_client, cache_key)
        if raw:
            try:
                loaded = json.loads(raw)
                if isinstance(loaded, list) and loaded:
                    return loaded
            except json.JSONDecodeError:
                pass

    if force_remote_discovery and db is not None:
        try:
            token = await get_google_access_token(db, redis_client)
            async with (
                httpx.AsyncClient(
                    headers={"Authorization": f"Bearer {token}"},
                    timeout=15.0,
                ) as http_client,
                streamable_http_client(spec.endpoint, http_client=http_client) as (
                    read_stream,
                    write_stream,
                ),
                ClientSession(read_stream, write_stream) as session,
            ):
                await session.initialize()
                listed = await session.list_tools()
                remote_dicts = [
                    {
                        "name": getattr(t, "name", ""),
                        "description": getattr(t, "description", ""),
                        "inputSchema": getattr(t, "inputSchema", None)
                        or {"type": "object", "properties": {}},
                    }
                    for t in getattr(listed, "tools", []) or []
                ]
                filtered = filter_google_mcp_tools(spec, remote_dicts)
                if filtered:
                    await redis_set_str(
                        redis_client,
                        cache_key,
                        json.dumps(filtered),
                        ex=MCP_SCHEMA_CACHE_TTL_SECONDS,
                    )
                    return filtered
        except (GoogleAuthError, httpx.HTTPError, OSError, RuntimeError, ValueError):
            pass

    fallback = list(BUILTIN_GOOGLE_MCP_TOOLS.get(namespace, []))
    if fallback:
        await redis_set_str(
            redis_client,
            cache_key,
            json.dumps(fallback),
            ex=MCP_SCHEMA_CACHE_TTL_SECONDS,
        )
    return fallback


async def get_google_tool_catalog(
    db: AsyncSession | None,
    redis_client: Redis | None,
    namespaces: list[str],
) -> dict[str, list[dict[str, Any]]]:
    """Load only the requested Google MCP namespaces into a catalog dict for tool slicing."""
    catalog: dict[str, list[dict[str, Any]]] = {}
    for ns in namespaces:
        if ns in GOOGLE_MCP_SERVICES:
            catalog[ns] = await get_google_service_tools(db, redis_client, ns)
    return catalog


def _extract_mcp_result_payload(result: Any) -> tuple[str, dict[str, Any] | None]:
    structured = getattr(result, "structuredContent", None)
    text_parts: list[str] = []
    for block in getattr(result, "content", []) or []:
        txt = getattr(block, "text", None)
        if isinstance(txt, str) and txt.strip():
            text_parts.append(txt.strip())

    raw_text = "\n".join(text_parts).strip()
    if not raw_text and structured is not None:
        raw_text = json.dumps(structured, default=str)

    parsed_json = structured if isinstance(structured, dict) else None
    if parsed_json is None and raw_text.startswith("{"):
        try:
            loaded = json.loads(raw_text)
            if isinstance(loaded, dict):
                parsed_json = loaded
        except json.JSONDecodeError:
            parsed_json = None

    safe_text = strip_internal_ids(redact_secrets(raw_text))
    if len(safe_text) > MAX_MCP_TEXT_OUTPUT_CHARS:
        safe_text = safe_text[:MAX_MCP_TEXT_OUTPUT_CHARS] + "\n...[truncated]"
    return safe_text, parsed_json


async def _track_daily_mcp_counter(redis_client: Redis | None, namespace: str) -> None:
    if redis_client is None:
        return
    day_key = get_ist_today_date().isoformat()
    key = f"jarvis:google:mcp:daily_count:{day_key}:{namespace}"
    await redis_incr(redis_client, key, 1, ex=172800)


async def _invoke_remote_mcp_tool(
    endpoint: str,
    access_token: str,
    tool_name: str,
    arguments: dict[str, Any],
) -> Any:
    assert_google_request_url_allowed(endpoint)
    async with (
        httpx.AsyncClient(
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=25.0,
        ) as http_client,
        streamable_http_client(endpoint, http_client=http_client) as (read_stream, write_stream),
        ClientSession(read_stream, write_stream) as session,
    ):
        await session.initialize()
        return await session.call_tool(tool_name, arguments)


async def call_google_mcp_tool(
    db: AsyncSession,
    redis_client: Redis | None,
    namespace: str,
    raw_tool_name: str,
    arguments: dict[str, Any],
    *,
    channel: str = "web",
    approved_by_proposal: bool = False,
    mcp_invoker: Any = None,
) -> dict[str, Any]:
    """Safely invoke one whitelisted Google Workspace MCP tool via Streamable HTTP."""
    spec = assert_google_mcp_tool_allowed(namespace, raw_tool_name)

    # Guard Calendar deletions behind JarvisProposal approval
    if raw_tool_name in spec.proposal_gated_tools and not approved_by_proposal:
        event_id = str(arguments.get("eventId") or arguments.get("event_id") or "").strip()
        summary = str(arguments.get("summary") or "Calendar event").strip()
        calendar_id = str(arguments.get("calendarId") or "primary").strip()
        payload = {
            "eventId": event_id,
            "summary": summary,
            "calendarId": calendar_id,
        }
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[
            :24
        ]
        prop_summary = f"Delete Google Calendar event: {summary}"
        prop = JarvisProposal(
            source=channel,
            kind="delete_calendar_event",
            summary=prop_summary,
            payload=payload,
            payloadHash=digest,
            status="pending",
            expiresAt=datetime.now(UTC) + timedelta(hours=24),
        )
        db.add(prop)
        await db.commit()
        await db.refresh(prop)
        await invalidate_state_snapshot(redis_client)
        return {
            "ok": True,
            "isWrite": True,
            "requiresApproval": True,
            "proposal": {
                "id": prop.id,
                "kind": prop.kind,
                "summary": prop.summary,
                "status": prop.status,
            },
            "actionChips": build_proposal_action_chips(
                prop.id, approve_label="Approve Event Delete", reject_label="Keep Event"
            ),
        }

    # Block any attempt inside arguments to trigger send/delivery flags
    if (
        namespace == "google_gmail"
        and raw_tool_name == "create_draft"
        and arguments.get("send") is True
    ):
        raise GoogleAuthError(
            "Autonomous email sending is forbidden; Gmail drafts are draft-only.",
            code="forbidden_scope_or_endpoint",
        )

    invoker = mcp_invoker or _invoke_remote_mcp_tool
    token = await get_google_access_token(db, redis_client)
    try:
        result = await invoker(spec.endpoint, token, raw_tool_name, arguments)
    except (httpx.HTTPStatusError, RuntimeError) as exc:
        if "401" in str(exc) or "unauthorized" in str(exc).lower():
            await invalidate_google_access_token(redis_client)
            fresh = await get_google_access_token(db, redis_client, force_refresh=True)
            result = await invoker(spec.endpoint, fresh, raw_tool_name, arguments)
        else:
            raise

    await _track_daily_mcp_counter(redis_client, namespace)
    safe_text, parsed_json = _extract_mcp_result_payload(result)
    is_write = raw_tool_name not in spec.read_only_tools
    response: dict[str, Any] = {
        "ok": not bool(getattr(result, "isError", False)),
        "isWrite": is_write,
        "namespace": namespace,
        "tool": raw_tool_name,
        "output": safe_text,
    }
    if parsed_json is not None:
        response["data"] = parsed_json

    if namespace == "google_gmail" and raw_tool_name == "create_draft" and response["ok"]:
        draft_id = ""
        if isinstance(parsed_json, dict):
            draft_id = str(
                parsed_json.get("id")
                or parsed_json.get("draftId")
                or (parsed_json.get("draft") or {}).get("id")
                or ""
            ).strip()
        if not draft_id:
            m = re.search(r"\b(r[-_a-zA-Z0-9]{6,})\b", safe_text)
            if m:
                draft_id = m.group(1)
        draft_url = (
            f"https://mail.google.com/mail/u/0/#drafts?compose={draft_id}"
            if draft_id
            else "https://mail.google.com/mail/u/0/#drafts"
        )
        response["draftUrl"] = draft_url
        response["actionChips"] = [build_gmail_draft_action_chip(draft_url)]

    return response
