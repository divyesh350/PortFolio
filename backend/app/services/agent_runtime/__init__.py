"""
File: __init__.py
Description: JARVIS 2.0 Agent-First LangGraph runtime package.

Responsibilities:
    - Expose canonical runtime contracts, policy evaluator, typed tool broker,
      evidence validator, durable task service, and LangGraph runner.

Dependencies:
    - app.services.agent_runtime.contracts

Author: Divyesh
Created: 2026-12-28
"""

from app.services.agent_runtime.contracts import (
    EvidenceRef,
    LeadCandidate,
    ObservedField,
    RunState,
    RuntimeEvent,
    RuntimeEventType,
    TaskSpec,
    ToolErrorCode,
    ToolInvocation,
    ToolResult,
    TurnRequest,
    WritePolicy,
    is_valid_transition,
)

__all__ = [
    "EvidenceRef",
    "LeadCandidate",
    "ObservedField",
    "RunState",
    "RuntimeEvent",
    "RuntimeEventType",
    "TaskSpec",
    "ToolErrorCode",
    "ToolInvocation",
    "ToolResult",
    "TurnRequest",
    "WritePolicy",
    "is_valid_transition",
]
