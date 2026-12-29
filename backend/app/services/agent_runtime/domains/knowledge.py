"""
File: knowledge.py
Description: Obsidian vault, learning plan, and skills catalog capability adapter.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from app.services.agent_runtime.broker import BrokerContext
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult
from app.services.agent_runtime.policy import side_effect_allowed


def guard_skill_suggestion(ctx: BrokerContext) -> ToolResult | None:
    """Enforce `allow_skill_suggestion=False` before emitting any skill prompt."""
    if not side_effect_allowed(ctx.policy_ctx.effective_policy, "skill_suggestion"):
        return ToolResult(
            call_id=ctx.operation_key or "skills_suggest",
            tool="skills_suggest",
            status="blocked",
            error_code=ToolErrorCode.POLICY_DENIED,
            user_message="Skill suggestions are disabled for this turn.",
        )
    return None
