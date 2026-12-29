"""
File: career.py
Description: Assist-only Career domain capability adapter (never auto-submits applications).

Dependencies:
    - app.services.agent_runtime.{broker,contracts}

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from typing import Any

from app.services.agent_runtime.broker import BrokerContext
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult


async def execute_career_resume_read(ctx: BrokerContext) -> ToolResult:
    """Read scoped active resume summary without exposing unrelated Life OS/finance data."""
    try:
        from app.services.resume_service import get_latest_resume_summary

        summary = await get_latest_resume_summary(ctx.db)
        return ToolResult(
            call_id=ctx.operation_key or "career_resume_read",
            tool="career_resume_read",
            status="ok" if summary else "empty",
            data={"resume": summary} if summary else {"resume": None},
            provider="career_db",
        )
    except Exception as exc:
        return ToolResult(
            call_id=ctx.operation_key or "career_resume_read",
            tool="career_resume_read",
            status="error",
            error_code=ToolErrorCode.PROVIDER_UNAVAILABLE,
            user_message=f"Resume summary unavailable ({type(exc).__name__}).",
        )


def draft_cover_letter_payload(
    *, role_title: str, highlights: list[str], jd_keywords: list[str]
) -> dict[str, Any]:
    """Produce an unsubmitted, review-only cover letter draft payload."""
    return {
        "role": role_title.strip(),
        "status": "draft_only_never_submitted",
        "matchedKeywords": jd_keywords[:12],
        "highlights": highlights[:6],
    }
