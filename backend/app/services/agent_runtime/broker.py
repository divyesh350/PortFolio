"""
File: broker.py
Description: Single typed ToolRegistry and execution broker for built-in, MCP, and Composio tools.

Responsibilities:
    - Maintain one canonical catalog of tool definitions with server-owned risk and capability metadata.
    - Provide semantic/keyword tool discovery (`search_tools`) so the model never relies on a fixed
      keyword-sliced 8-tool subset.
    - Validate arguments with Pydantic, evaluate PolicyContext, check/claim idempotent receipts,
      and return normalized ToolResult objects with standardized ToolErrorCode values.

Dependencies:
    - pydantic
    - app.services.agent_runtime.contracts
    - app.services.agent_runtime.policy

Used by:
    - agent_runtime/{nodes/tools,graph,run_service,adapters/*}.py
    - tests/agent_v2/test_policy.py

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ValidationError

from app.services.agent_runtime.contracts import (
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
)
from app.services.agent_runtime.policy import (
    PolicyContext,
    ToolRisk,
    evaluate_tool_permission,
)

ToolHandler = Callable[[Any, BaseModel], Awaitable[ToolResult]]


class ReceiptStore(Protocol):
    """Protocol for idempotent receipt lookup and proposal queueing."""

    async def find_completed(
        self, scope_key: str, run_id: str, call_id: str
    ) -> ToolResult | None: ...

    async def store_completed(
        self, scope_key: str, run_id: str, call_id: str, result: ToolResult
    ) -> None: ...

    async def create_or_find_proposal(
        self,
        ctx: BrokerContext,
        definition: ToolDef,
        args: BaseModel,
        call_id: str,
    ) -> ToolResult: ...


@dataclass(frozen=True, slots=True)
class ToolDef:
    """Server-owned tool specification. Risk and capability can never be set by the model."""

    name: str
    description: str
    args_model: type[BaseModel]
    risk: ToolRisk
    capability: str
    handler: ToolHandler
    idempotent: bool = True
    connection_required: bool = False
    connector_id: str = "builtin"
    tags: tuple[str, ...] = field(default_factory=tuple)
    version: str = "1.0.0"
    providers: tuple[str, ...] = field(default_factory=tuple)
    requires: tuple[str, ...] = field(default_factory=tuple)
    limitations: tuple[str, ...] = field(default_factory=tuple)
    data_scope: str = "account_scoped"
    cost_tier: Literal["free", "metered", "paid"] = "free"
    default_timeout_s: float = 30.0
    generation: int = 1
    schema_digest: str = ""

    def computed_schema_digest(self) -> str:
        """Return stable SHA-256 digest binding tool identity to its input schema & risk."""
        if self.schema_digest:
            return self.schema_digest
        payload = json.dumps(
            {
                "name": self.name,
                "version": self.version,
                "capability": self.capability,
                "risk": self.risk,
                "schema": self.args_model.model_json_schema(),
            },
            sort_keys=True,
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]

    def summary_entry(self) -> dict[str, Any]:
        """Return compact discovery summary without full JSON parameter schema."""
        return {
            "name": self.name,
            "description": self.description[:220],
            "risk": self.risk,
            "capability": self.capability,
            "connector": self.connector_id,
            "providers": list(self.providers),
            "costTier": self.cost_tier,
            "limitations": list(self.limitations),
            "schemaDigest": self.computed_schema_digest(),
            "generation": self.generation,
        }

    def manifest_entry(self) -> dict[str, Any]:
        """Return safe full schema manifest exposed to the model (no handler/secrets)."""
        return {
            "name": self.name,
            "description": self.description,
            "risk": self.risk,
            "capability": self.capability,
            "connector": self.connector_id,
            "connectionRequired": self.connection_required,
            "providers": list(self.providers),
            "requires": list(self.requires),
            "limitations": list(self.limitations),
            "dataScope": self.data_scope,
            "costTier": self.cost_tier,
            "version": self.version,
            "schemaDigest": self.computed_schema_digest(),
            "generation": self.generation,
            "parameters": self.args_model.model_json_schema(),
        }


@dataclass(slots=True)
class BrokerContext:
    """Per-invocation context passed from the graph runtime into the broker."""

    policy_ctx: PolicyContext
    run_id: str
    conversation_id: str
    task_id: str | None = None
    approved_proposal_id: str | None = None
    expected_schema_digest: str | None = None
    catalog_generation: int | None = None
    operation_key: str | None = None
    free_only: bool = False
    channel: str = "chat"
    db: Any = None
    redis: Any = None
    extras: dict[str, Any] = field(default_factory=dict)

    @property
    def scope_key(self) -> str:
        return f"{self.policy_ctx.tenant_id}:{self.policy_ctx.owner_id}"


class ToolRegistry:
    """Single canonical registry replacing duplicated tool maps across the backend."""

    def __init__(self) -> None:
        self._tools: dict[str, ToolDef] = {}

    def register(self, definition: ToolDef, *, replace: bool = False) -> None:
        if not replace and definition.name in self._tools:
            raise ValueError(f"Tool already registered: {definition.name}")
        self._tools[definition.name] = definition

    def get(self, name: str) -> ToolDef | None:
        return self._tools.get(name)

    def list_names(self) -> list[str]:
        return sorted(self._tools.keys())

    def list_manifest(self, *, connector_id: str | None = None) -> list[dict[str, Any]]:
        defs = self._tools.values()
        if connector_id is not None:
            defs = [d for d in defs if d.connector_id == connector_id]
        return [d.manifest_entry() for d in sorted(defs, key=lambda d: d.name)]

    def search(self, query: str, *, limit: int = 12) -> list[dict[str, Any]]:
        """Rank tools by token overlap across name, description, capability, and tags."""
        terms = [t for t in query.lower().split() if t]
        if not terms:
            return self.list_manifest()[:limit]
        scored: list[tuple[int, ToolDef]] = []
        for tool in self._tools.values():
            hay = " ".join(
                [tool.name, tool.description, tool.capability, tool.connector_id, *tool.tags]
            ).lower()
            score = sum(
                3 if term in tool.name.lower() else (1 if term in hay else 0) for term in terms
            )
            if score > 0:
                scored.append((score, tool))
        scored.sort(key=lambda item: (-item[0], item[1].name))
        return [tool.manifest_entry() for _, tool in scored[:limit]]


class InMemoryReceiptStore:
    """Simple per-run receipt store used in unit tests and read-only dry runs."""

    def __init__(self) -> None:
        self._completed: dict[tuple[str, str, str], ToolResult] = {}
        self.proposals: list[tuple[str, str, dict[str, Any]]] = []

    async def find_completed(self, scope_key: str, run_id: str, call_id: str) -> ToolResult | None:
        return self._completed.get((scope_key, run_id, call_id))

    async def store_completed(
        self, scope_key: str, run_id: str, call_id: str, result: ToolResult
    ) -> None:
        self._completed[(scope_key, run_id, call_id)] = result

    async def create_or_find_proposal(
        self,
        ctx: BrokerContext,
        definition: ToolDef,
        args: BaseModel,
        call_id: str,
    ) -> ToolResult:
        proposal_id = f"prop-{call_id}"
        self.proposals.append((proposal_id, definition.name, args.model_dump(mode="json")))
        return ToolResult(
            call_id=call_id,
            tool=definition.name,
            status="needs_approval",
            proposal_id=proposal_id,
            user_message=f"Approval required before executing {definition.name}.",
        )


def _failure(
    call: ToolInvocation,
    code: ToolErrorCode,
    message: str,
    *,
    retryable: bool = False,
) -> ToolResult:
    return ToolResult(
        call_id=call.call_id,
        tool=call.name,
        status="blocked" if code == ToolErrorCode.POLICY_DENIED else "error",
        error_code=code,
        retryable=retryable,
        user_message=message,
    )


async def invoke_tool(
    ctx: BrokerContext,
    call: ToolInvocation,
    registry: ToolRegistry,
    receipts: ReceiptStore,
) -> ToolResult:
    """Validate, authorize, deduplicate, and dispatch a single tool invocation."""
    definition = registry.get(call.name)
    if definition is None:
        return _failure(
            call,
            ToolErrorCode.UNKNOWN_TOOL,
            f"Unknown tool '{call.name}'.",
        )

    if (
        ctx.expected_schema_digest is not None
        and definition.computed_schema_digest() != ctx.expected_schema_digest
    ):
        return _failure(
            call,
            ToolErrorCode.INVALID_ARGUMENT,
            f"Tool '{call.name}' schema changed since selection; refresh discovery and retry.",
        )

    if ctx.catalog_generation is not None and definition.generation != ctx.catalog_generation:
        return _failure(
            call,
            ToolErrorCode.POLICY_DENIED,
            f"Tool '{call.name}' generation is stale or revoked.",
        )

    if ctx.free_only and definition.cost_tier == "paid":
        return _failure(
            call,
            ToolErrorCode.POLICY_DENIED,
            f"Tool '{call.name}' requires a paid provider blocked by active cost policy.",
        )

    try:
        args = definition.args_model.model_validate(call.arguments)
    except ValidationError as exc:
        return _failure(
            call,
            ToolErrorCode.INVALID_ARGUMENT,
            f"Invalid arguments for '{call.name}': {exc.error_count()} validation error(s).",
        )

    verdict = evaluate_tool_permission(
        ctx.policy_ctx,
        capability=definition.capability,
        risk=definition.risk,
        is_approved_proposal=bool(ctx.approved_proposal_id),
    )
    if verdict == "deny":
        return _failure(
            call,
            ToolErrorCode.POLICY_DENIED,
            f"Action '{definition.name}' is blocked by active policy or user constraints.",
        )
    if verdict == "approval_required":
        return await receipts.create_or_find_proposal(ctx, definition, args, call.call_id)

    prior = await receipts.find_completed(ctx.scope_key, ctx.run_id, call.call_id)
    if prior is not None:
        return prior

    result = await definition.handler(ctx, args)
    if definition.idempotent and result.status in {"ok", "empty"}:
        await receipts.store_completed(ctx.scope_key, ctx.run_id, call.call_id, result)
    return result
