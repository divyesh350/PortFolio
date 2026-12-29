"""
File: developer.py
Description: Developer capability adapter bridging GitHub MCP & QA reads.

Dependencies:
    - app.services.agent_runtime.adapters.github_mcp

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from typing import Any

from app.core.utils import AccountScope
from app.services.agent_runtime.adapters.github_mcp import Repo, list_prs
from app.services.agent_runtime.broker import BrokerContext
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult


async def execute_github_prs_read(
    ctx: BrokerContext, args: Any, *, api_key: str | None = None
) -> ToolResult:
    """Delegate open PR listing through existing scoped GitHub MCP reader."""
    scope = AccountScope(tenant_id=ctx.policy_ctx.tenant_id, owner_id=ctx.policy_ctx.owner_id)
    try:
        repo = Repo(owner=args.owner, repo=args.repo)
        data = await list_prs(scope, repo, api_key=api_key)
        return ToolResult(
            call_id=ctx.operation_key or "code_prs_read",
            tool="code_prs_read",
            status="ok",
            data=data,
            provider="github_mcp",
        )
    except Exception as exc:
        return ToolResult(
            call_id=ctx.operation_key or "code_prs_read",
            tool="code_prs_read",
            status="error",
            error_code=ToolErrorCode.CONNECTION_REQUIRED,
            user_message=f"GitHub PR lookup unavailable ({type(exc).__name__}).",
        )
