"""
File: artifacts.py
Description: Artifact metadata & media capability adapter enforcing B2 storage policy.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from app.services.agent_runtime.broker import BrokerContext
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult
from app.services.agent_runtime.policy import side_effect_allowed


def guard_artifact_write(ctx: BrokerContext) -> ToolResult | None:
    """Block artifact persistence when temporary/no-artifact policy is active."""
    if not side_effect_allowed(ctx.policy_ctx.effective_policy, "artifact"):
        return ToolResult(
            call_id=ctx.operation_key or "artifact_create",
            tool="artifact_create",
            status="blocked",
            error_code=ToolErrorCode.POLICY_DENIED,
            user_message="Artifact writes are disabled by active privacy settings.",
        )
    return None
