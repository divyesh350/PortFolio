"""Reserve, dispatch, and reconcile ActionOperation rows for approved writes."""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.jarvis import JarvisProposal
from app.db.models.workflow import ActionOperation


def operation_key_for(proposal: JarvisProposal) -> str:
    material = f"{proposal.tenantId}:{proposal.ownerId}:{proposal.kind}:{proposal.payloadHash}:{proposal.id}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def stamp_proposal_operation_key(proposal: JarvisProposal) -> str:
    from app.db.models.base import new_id

    if not proposal.id:
        proposal.id = new_id()
    if not proposal.operationKey:
        proposal.operationKey = operation_key_for(proposal)
    return proposal.operationKey


async def _load_operation(db: AsyncSession, proposal: JarvisProposal) -> ActionOperation | None:
    key = stamp_proposal_operation_key(proposal)
    stmt = select(ActionOperation).where(
        ActionOperation.tenantId == proposal.tenantId,
        ActionOperation.ownerId == proposal.ownerId,
        ActionOperation.operationKey == key,
    )
    result = await db.execute(stmt)
    for item in result.scalars().all():
        if (
            isinstance(item, ActionOperation)
            and item.operationKey == key
            and item.tenantId == proposal.tenantId
            and item.ownerId == proposal.ownerId
        ):
            return item
    return None


async def reserve_operation(
    db: AsyncSession,
    proposal: JarvisProposal,
    *,
    actor_id: str,
) -> ActionOperation:
    existing = await _load_operation(db, proposal)
    if existing is not None:
        return existing
    operation = ActionOperation(
        tenantId=proposal.tenantId,
        ownerId=proposal.ownerId,
        operationKey=stamp_proposal_operation_key(proposal),
        proposalId=proposal.id,
        actorId=actor_id or proposal.ownerId,
        channel=proposal.source or "approval",
        kind=proposal.kind,
        destinationKey=proposal.destinationKey or proposal.kind,
        payloadHash=proposal.payloadHash,
        resourceVersion=proposal.resourceVersion,
        status="reserved",
        attempts=0,
        expiresAt=proposal.expiresAt,
    )
    db.add(operation)
    await db.flush()
    return operation


async def mark_operation_dispatching(
    db: AsyncSession, operation: ActionOperation
) -> ActionOperation:
    operation.status = "dispatching"
    operation.attempts = int(operation.attempts or 0) + 1
    operation.updatedAt = datetime.now(UTC)
    await db.flush()
    return operation


async def mark_operation_succeeded(
    db: AsyncSession,
    operation: ActionOperation,
    *,
    receipt: dict[str, Any],
    provider_receipt_id: str | None = None,
) -> ActionOperation:
    operation.status = "succeeded"
    operation.providerReceiptJson = receipt
    operation.providerReceiptId = provider_receipt_id
    operation.completedAt = datetime.now(UTC)
    operation.errorCode = None
    await db.flush()
    return operation


async def mark_operation_failed(
    db: AsyncSession,
    operation: ActionOperation,
    *,
    error_code: str,
    receipt: dict[str, Any] | None = None,
) -> ActionOperation:
    operation.status = "failed"
    operation.errorCode = error_code
    if receipt is not None:
        operation.providerReceiptJson = receipt
    operation.completedAt = datetime.now(UTC)
    await db.flush()
    return operation


async def mark_operation_unknown(
    db: AsyncSession,
    operation: ActionOperation,
    *,
    error_code: str,
) -> ActionOperation:
    operation.status = "unknown"
    operation.errorCode = error_code
    operation.completedAt = datetime.now(UTC)
    await db.flush()
    return operation


def replay_result(operation: ActionOperation) -> dict[str, Any] | None:
    if operation.status == "succeeded" and isinstance(operation.providerReceiptJson, dict):
        stored = operation.providerReceiptJson
        result = stored.get("result") if isinstance(stored.get("result"), dict) else stored
        return {
            "success": True,
            "proposalId": operation.proposalId,
            "status": "approved",
            "execution": result,
        }
    if operation.status == "unknown":
        return {
            "success": False,
            "proposalId": operation.proposalId,
            "status": "unknown",
            "execution": {
                "ok": False,
                "error": "Execution outcome requires reconciliation.",
            },
        }
    return None
