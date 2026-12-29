"""
File: receipts_pg.py
Description: PostgreSQL-backed `ReceiptStore` reusing `ActionOperation` and `queue_crud_proposal`
             for idempotent tool execution and approval-gated writes (AF-10, AF-13, AF-23).

Responsibilities:
    - Look up completed tool receipts keyed by `(tenant, owner, run_id, call_id)`.
    - Reserve `ActionOperation` rows before non-idempotent/remote write dispatch so retries
      and worker crashes never duplicate external effects.
    - Mark timed-out remote writes `unknown` for reconciliation rather than retrying blindly.
    - Route `propose_crud` approvals through existing `life_os_crud.queue_crud_proposal`.

Dependencies:
    - sqlalchemy[asyncio]
    - app.db.models.workflow
    - app.services.agent_runtime.{broker,contracts}

Used by:
    - agent_runtime/{orchestrator_v2,specialist,catalog/live_handlers}.py
    - tests/agent_v2/test_phase8a_live_registry.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.workflow import ActionOperation
from app.services.agent_runtime.broker import BrokerContext, ToolDef
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult


def tool_operation_key(scope_key: str, run_id: str, call_id: str) -> str:
    """Compute stable SHA-256 operation key for a single run/tool invocation."""
    raw = f"tool:{scope_key}:{run_id}:{call_id}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _parse_scope(scope_key: str) -> tuple[str, str]:
    tenant, _, owner = scope_key.partition(":")
    return (tenant or "default", owner or "default")


class PgReceiptStore:
    """Durable `ReceiptStore` backed by the existing `ActionOperation` ledger."""

    def __init__(self, db: AsyncSession | None = None) -> None:
        self._db = db

    async def find_completed(self, scope_key: str, run_id: str, call_id: str) -> ToolResult | None:
        if self._db is None:
            return None
        tenant_id, owner_id = _parse_scope(scope_key)
        key = tool_operation_key(scope_key, run_id, call_id)
        row = (
            await self._db.execute(
                select(ActionOperation).where(
                    ActionOperation.tenantId == tenant_id,
                    ActionOperation.ownerId == owner_id,
                    ActionOperation.operationKey == key,
                )
            )
        ).scalar_one_or_none()
        if row is None:
            return None
        if row.status == "unknown":
            return ToolResult(
                call_id=call_id,
                tool=row.kind,
                status="error",
                error_code=ToolErrorCode.AMBIGUOUS_OUTCOME,
                user_message="Previous operation outcome is unknown; reconcile before retrying.",
            )
        if row.status == "succeeded" and isinstance(row.providerReceiptJson, dict):
            saved = row.providerReceiptJson.get("toolResult")
            if isinstance(saved, dict):
                return ToolResult.model_validate(saved)
        return None

    async def store_completed(
        self, scope_key: str, run_id: str, call_id: str, result: ToolResult
    ) -> None:
        if self._db is None:
            return
        tenant_id, owner_id = _parse_scope(scope_key)
        key = tool_operation_key(scope_key, run_id, call_id)
        existing = (
            await self._db.execute(
                select(ActionOperation).where(
                    ActionOperation.tenantId == tenant_id,
                    ActionOperation.ownerId == owner_id,
                    ActionOperation.operationKey == key,
                )
            )
        ).scalar_one_or_none()
        payload_hash = hashlib.sha256(
            json.dumps(result.data, sort_keys=True, default=str).encode("utf-8")
        ).hexdigest()[:48]
        receipt_json = {"toolResult": result.model_dump(mode="json")}
        now = datetime.now(UTC)
        if existing is not None:
            existing.status = "succeeded"
            existing.providerReceiptJson = receipt_json
            existing.completedAt = now
            existing.updatedAt = now
            await self._db.flush()
            return
        self._db.add(
            ActionOperation(
                tenantId=tenant_id,
                ownerId=owner_id,
                operationKey=key,
                actorId=owner_id,
                channel="agent_runtime_v2",
                kind=result.tool[:80],
                destinationKey=(result.provider or "builtin")[:120],
                payloadHash=payload_hash,
                status="succeeded",
                attempts=1,
                providerReceiptJson=receipt_json,
                completedAt=now,
                updatedAt=now,
            )
        )
        await self._db.flush()

    async def reserve_remote_operation(
        self,
        *,
        scope_key: str,
        run_id: str,
        call_id: str,
        tool_name: str,
        destination: str,
        arguments: dict[str, Any],
    ) -> ActionOperation | None:
        """Reserve an `ActionOperation` row BEFORE dispatching a non-idempotent remote write."""
        if self._db is None:
            return None
        tenant_id, owner_id = _parse_scope(scope_key)
        key = tool_operation_key(scope_key, run_id, call_id)
        existing = (
            await self._db.execute(
                select(ActionOperation).where(
                    ActionOperation.tenantId == tenant_id,
                    ActionOperation.ownerId == owner_id,
                    ActionOperation.operationKey == key,
                )
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing
        payload_hash = hashlib.sha256(
            json.dumps(arguments, sort_keys=True, default=str).encode("utf-8")
        ).hexdigest()[:48]
        op = ActionOperation(
            tenantId=tenant_id,
            ownerId=owner_id,
            operationKey=key,
            actorId=owner_id,
            channel="mcp_remote",
            kind=tool_name[:80],
            destinationKey=destination[:120],
            payloadHash=payload_hash,
            status="dispatching",
            attempts=1,
            updatedAt=datetime.now(UTC),
        )
        self._db.add(op)
        await self._db.flush()
        return op

    async def create_or_find_proposal(
        self,
        ctx: BrokerContext,
        definition: ToolDef,
        args: BaseModel,
        call_id: str,
    ) -> ToolResult:
        """Queue an editable approval-gated proposal via existing service pathways."""
        if definition.name == "propose_crud" and ctx.db is not None:
            from app.services.life_os_crud import queue_crud_proposal

            payload = args.model_dump(mode="json")
            out = await queue_crud_proposal(
                ctx.db,
                entity=str(payload.get("entity") or ""),
                operation=str(payload.get("operation") or ""),
                data=dict(payload.get("data") or {}),
                target_id=payload.get("targetId"),
                match_title=payload.get("matchTitle"),
                summary=payload.get("summary"),
                session_id=ctx.conversation_id,
                source="jarvis_v2",
            )
            prop_id = out.get("proposalId") if isinstance(out, dict) else None
            if prop_id:
                return ToolResult(
                    call_id=call_id,
                    tool=definition.name,
                    status="needs_approval",
                    proposal_id=str(prop_id),
                    data=out,
                    user_message=f"Queued approval proposal for {payload.get('entity')} ({payload.get('operation')}).",
                )
            return ToolResult(
                call_id=call_id,
                tool=definition.name,
                status="error",
                error_code=ToolErrorCode.INVALID_ARGUMENT,
                user_message=str(
                    (out or {}).get("error")
                    if isinstance(out, dict)
                    else "Could not queue proposal."
                ),
            )

        # Fallback pending proposal envelope for non-Life-OS approval-gated capabilities.
        return ToolResult(
            call_id=call_id,
            tool=definition.name,
            status="needs_approval",
            data=args.model_dump(mode="json"),
            user_message=f"Approval required before executing {definition.name}.",
        )
