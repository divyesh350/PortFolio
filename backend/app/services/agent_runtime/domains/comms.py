"""
File: comms.py
Description: Scoped Gmail/Comms capability adapter keeping sends strictly proposal-gated.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from app.services.agent_runtime.broker import BrokerContext
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult


async def build_email_proposal_result(
    ctx: BrokerContext, *, to: list[str], subject: str, body: str, thread_id: str | None = None
) -> ToolResult:
    """Return a pending-review result without dispatching any outbound email."""
    if not to or not subject.strip():
        return ToolResult(
            call_id=ctx.operation_key or "comms_email_propose_send",
            tool="comms_email_propose_send",
            status="error",
            error_code=ToolErrorCode.INVALID_ARGUMENT,
            user_message="Recipient and subject are required to draft an email proposal.",
        )
    return ToolResult(
        call_id=ctx.operation_key or "comms_email_propose_send",
        tool="comms_email_propose_send",
        status="needs_approval",
        data={
            "to": to[:10],
            "subject": subject.strip()[:240],
            "bodyPreview": body[:500],
            "threadId": thread_id,
        },
        user_message="Email draft queued for approval; nothing has been sent.",
    )
