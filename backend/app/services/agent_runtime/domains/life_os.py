"""
File: life_os.py
Description: Scoped Life OS capability adapter preserving focus & approval boundaries (AF-18).

Responsibilities:
    - Route task/habit/goal/finance reads strictly to the requested entity family so task
      queries never pull finance or mail records into memory/context.
    - Delegate mutations strictly to `life_os_crud.py` proposal creation (never raw SQL).

Dependencies:
    - app.services.agent_runtime.{broker,contracts}

Used by:
    - agent_runtime/{react_subgraph,specialist}.py
    - tests/agent_v2/test_phase2_catalog.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from typing import Any

from app.services.agent_runtime.broker import BrokerContext
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult


async def execute_life_os_read(
    ctx: BrokerContext,
    args: Any,
    *,
    entity_override: str | None = None,
    reader_fn: Any | None = None,
) -> ToolResult:
    """Execute a scoped single-entity Life OS read with strict cross-domain isolation."""
    entity = entity_override or str(getattr(args, "entity", "tasks") or "tasks")
    if reader_fn is None:
        from app.services.life_os_crud import read_life_os_entity

        reader_fn = read_life_os_entity

    try:
        payload = await reader_fn(
            ctx.db,
            entity=entity,
            search=getattr(args, "search", None),
            status=getattr(args, "status", None),
            due=getattr(args, "due", None),
            limit=int(getattr(args, "limit", 20) or 20),
            offset=int(getattr(args, "offset", 0) or 0),
        )
    except Exception as exc:
        return ToolResult(
            call_id=ctx.operation_key or f"life_os_{entity}",
            tool=f"life_os_{entity}_read",
            status="error",
            error_code=ToolErrorCode.PROVIDER_UNAVAILABLE,
            retryable=True,
            user_message=f"Could not read {entity} ({type(exc).__name__}).",
        )
    has_items = bool(payload.get("items"))
    return ToolResult(
        call_id=ctx.operation_key or f"life_os_{entity}",
        tool=f"life_os_{entity}_read",
        status="ok" if has_items else "empty",
        data=payload,
        provider="life_os_db",
    )
