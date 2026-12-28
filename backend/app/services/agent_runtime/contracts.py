"""
File: contracts.py
Description: Canonical typed contracts for the JARVIS 2.0 agent-first runtime.

Responsibilities:
    - Define RunState enum and validated transition graph aligned with `run_state.py`.
    - Define immutable WritePolicy, TurnRequest, ToolInvocation, ToolResult,
      EvidenceRef, TaskSpec, ObservedField, LeadCandidate, and RuntimeEvent DTOs.
    - Provide standardized ToolErrorCode values and mapping helpers to legacy statuses.

Dependencies:
    - pydantic

Used by:
    - agent_runtime/{policy,broker,evidence,graph,run_service,task_service,memory}.py
    - tests/agent_v2/*.py

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class RunState(StrEnum):
    """Canonical lifecycle states for interactive turns and background tasks."""

    QUEUED = "queued"
    RUNNING = "running"
    WAITING_APPROVAL = "waiting_approval"
    WAITING_INPUT = "waiting_input"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"
    PARTIAL = "partial"


TERMINAL_RUN_STATES: frozenset[RunState] = frozenset(
    {
        RunState.SUCCEEDED,
        RunState.FAILED,
        RunState.CANCELLED,
        RunState.PARTIAL,
    }
)

ALLOWED_RUN_TRANSITIONS: dict[RunState, frozenset[RunState]] = {
    RunState.QUEUED: frozenset({RunState.RUNNING, RunState.CANCELLED, RunState.FAILED}),
    RunState.RUNNING: frozenset(
        {
            RunState.WAITING_APPROVAL,
            RunState.WAITING_INPUT,
            RunState.SUCCEEDED,
            RunState.PARTIAL,
            RunState.FAILED,
            RunState.CANCELLED,
        }
    ),
    RunState.WAITING_APPROVAL: frozenset({RunState.RUNNING, RunState.CANCELLED, RunState.FAILED}),
    RunState.WAITING_INPUT: frozenset({RunState.RUNNING, RunState.CANCELLED, RunState.FAILED}),
    RunState.SUCCEEDED: frozenset(),
    RunState.FAILED: frozenset(),
    RunState.CANCELLED: frozenset(),
    RunState.PARTIAL: frozenset(),
}

LEGACY_TO_CANONICAL_STATE: dict[str, RunState] = {
    "queued": RunState.QUEUED,
    "running": RunState.RUNNING,
    "paused": RunState.WAITING_APPROVAL,
    "waiting_approval": RunState.WAITING_APPROVAL,
    "waiting_input": RunState.WAITING_INPUT,
    "completed": RunState.SUCCEEDED,
    "succeeded": RunState.SUCCEEDED,
    "failed": RunState.FAILED,
    "cancelled": RunState.CANCELLED,
    "canceled": RunState.CANCELLED,
    "partial": RunState.PARTIAL,
}

CANONICAL_TO_LEGACY_DB_STATUS: dict[RunState, str] = {
    RunState.QUEUED: "queued",
    RunState.RUNNING: "running",
    RunState.WAITING_APPROVAL: "paused",
    RunState.WAITING_INPUT: "paused",
    RunState.SUCCEEDED: "completed",
    RunState.FAILED: "failed",
    RunState.CANCELLED: "cancelled",
    RunState.PARTIAL: "partial",
}


def is_valid_transition(current: RunState | str, target: RunState | str) -> bool:
    """Return True if transitioning from current state to target state is allowed."""
    cur = current if isinstance(current, RunState) else LEGACY_TO_CANONICAL_STATE.get(str(current))
    nxt = target if isinstance(target, RunState) else LEGACY_TO_CANONICAL_STATE.get(str(target))
    if cur is None or nxt is None:
        return False
    return nxt in ALLOWED_RUN_TRANSITIONS[cur]


class ToolErrorCode(StrEnum):
    """Standardized error codes emitted by the typed tool broker."""

    CONNECTION_REQUIRED = "CONNECTION_REQUIRED"
    AUTH_EXPIRED = "AUTH_EXPIRED"
    RATE_LIMIT = "RATE_LIMIT"
    NOT_FOUND = "NOT_FOUND"
    INVALID_ARGUMENT = "INVALID_ARGUMENT"
    UNSUPPORTED = "UNSUPPORTED"
    PROVIDER_UNAVAILABLE = "PROVIDER_UNAVAILABLE"
    POLICY_DENIED = "POLICY_DENIED"
    APPROVAL_EXPIRED = "APPROVAL_EXPIRED"
    AMBIGUOUS_OUTCOME = "AMBIGUOUS_OUTCOME"
    BUDGET_EXCEEDED = "BUDGET_EXCEEDED"
    UNKNOWN_TOOL = "UNKNOWN_TOOL"


class RuntimeEventType(StrEnum):
    """Canonical monotonic SSE / event-journal event types (PRD §8)."""

    RUN_CREATED = "run.created"
    RUN_STATE = "run.state"
    MESSAGE_DELTA = "message.delta"
    MESSAGE_COMMITTED = "message.committed"
    TOOL_STARTED = "tool.started"
    TOOL_RESULT = "tool.result"
    APPROVAL_REQUIRED = "approval.required"
    INPUT_REQUIRED = "input.required"
    TASK_CREATED = "task.created"
    TASK_UPDATED = "task.updated"
    TASK_COMPLETED = "task.completed"
    TASK_FAILED = "task.failed"
    TASK_CANCELLED = "task.cancelled"
    MEMORY_RECEIPT = "memory.receipt"
    NOTIFICATION_CREATED = "notification.created"
    HEARTBEAT = "heartbeat"
    SNAPSHOT_REQUIRED = "snapshot.required"


class WritePolicy(BaseModel):
    """Immutable write-capability policy for a turn or delegated task."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    allow_memory_write: bool = True
    allow_skill_suggestion: bool = True
    allow_artifact_write: bool = True
    allow_background_task: bool = True
    allow_external_write: bool = False
    allow_local_crud: bool = False
    denied_capabilities: tuple[str, ...] = ()

    def intersect(self, other: WritePolicy) -> WritePolicy:
        """Intersect two policies so a child or client can only restrict, never widen."""
        return WritePolicy(
            allow_memory_write=self.allow_memory_write and other.allow_memory_write,
            allow_skill_suggestion=self.allow_skill_suggestion and other.allow_skill_suggestion,
            allow_artifact_write=self.allow_artifact_write and other.allow_artifact_write,
            allow_background_task=self.allow_background_task and other.allow_background_task,
            allow_external_write=self.allow_external_write and other.allow_external_write,
            allow_local_crud=self.allow_local_crud and other.allow_local_crud,
            denied_capabilities=tuple(
                sorted(set(self.denied_capabilities) | set(other.denied_capabilities))
            ),
        )


TEMPORARY_TURN_POLICY = WritePolicy(
    allow_memory_write=False,
    allow_skill_suggestion=False,
    allow_artifact_write=False,
    allow_background_task=False,
    allow_external_write=False,
    allow_local_crud=False,
)


class TurnRequest(BaseModel):
    """Validated request DTO for a unified JARVIS turn."""

    model_config = ConfigDict(extra="forbid")

    conversation_id: str = Field(min_length=1, max_length=128)
    client_turn_id: UUID
    text: str = Field(min_length=1, max_length=32_000)
    channel: Literal["chat", "voice", "today"] = "chat"
    temporary: bool = False
    # Intersected with server/owner limits; clients cannot grant capabilities.
    preferences: WritePolicy | None = None


class ToolInvocation(BaseModel):
    """Normalized tool invocation emitted by the lead or specialist model."""

    model_config = ConfigDict(extra="forbid")

    call_id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)
    arguments: dict[str, Any] = Field(default_factory=dict)


class EvidenceRef(BaseModel):
    """Server-owned immutable source proof attached to tool results and leads."""

    model_config = ConfigDict(extra="forbid")

    evidence_id: str
    source_kind: Literal["connector", "web", "browser", "memory", "user", "database"]
    source_title: str
    source_url: str | None = None
    observed_at: str
    excerpt: str | None = None
    field_ids: list[str] = Field(default_factory=list)
    provider: str | None = None


class ToolResult(BaseModel):
    """Normalized result emitted by every built-in, MCP, or Composio tool handler."""

    model_config = ConfigDict(extra="forbid")

    call_id: str
    tool: str
    status: Literal["ok", "empty", "partial", "error", "blocked", "needs_approval"]
    data: dict[str, Any] = Field(default_factory=dict)
    evidence: list[EvidenceRef] = Field(default_factory=list)
    error_code: ToolErrorCode | str | None = None
    retryable: bool = False
    user_message: str | None = None
    proposal_id: str | None = None
    provider: str | None = None


class TaskSpec(BaseModel):
    """Structured specification for delegating an isolated specialist task."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=200)
    objective: str = Field(min_length=1, max_length=4_000)
    agent_role: Literal[
        "research",
        "career",
        "business",
        "developer",
        "life",
        "learning",
        "general",
    ] = "general"
    deliverable: str = Field(min_length=1, max_length=2_000)
    constraints: list[str] = Field(default_factory=list)
    dependency_ids: list[str] = Field(default_factory=list)


class ObservedField(BaseModel):
    """Single lead field backed by explicit server-verified evidence references."""

    model_config = ConfigDict(extra="forbid")

    value: str | int | float | None = None
    evidence_ids: list[str] = Field(default_factory=list)
    status: Literal["verified", "unverified", "missing", "conflict"] = "missing"


class LeadCandidate(BaseModel):
    """Evidence-aware local business lead DTO (PRD §6.1)."""

    model_config = ConfigDict(extra="forbid")

    candidate_id: str
    name: ObservedField
    category: ObservedField
    address: ObservedField
    phone: ObservedField = Field(default_factory=ObservedField)
    email: ObservedField = Field(default_factory=ObservedField)
    rating: ObservedField = Field(default_factory=ObservedField)
    review_count: ObservedField = Field(default_factory=ObservedField)
    website: ObservedField = Field(default_factory=ObservedField)
    website_status: Literal[
        "confirmed_site",
        "no_site_found",
        "not_listed",
        "unverified",
        "conflict",
    ] = "not_listed"
    website_checks: list[str] = Field(default_factory=list)
    location_match: bool = False
    category_match: bool = False
    priority_reason: str | None = None
    sources: list[EvidenceRef] = Field(default_factory=list)


class RuntimeEvent(BaseModel):
    """Canonical event envelope persisted in JarvisEventJournal and streamed via SSE."""

    model_config = ConfigDict(extra="forbid")

    event_id: str
    seq: int = Field(ge=1)
    type: RuntimeEventType
    run_id: str | None = None
    task_id: str | None = None
    conversation_id: str | None = None
    occurred_at: str
    data: dict[str, Any] = Field(default_factory=dict)
