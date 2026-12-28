"""Authoritative proposal decision and execution service."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.session_manager import decide_submission
from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import FinanceEntry
from app.services.approval_drafts import as_utc
from app.services.approvals.task_review_graph import (
    mark_thread_resume_pending,
)
from app.services.life_os_crud import execute_crud_proposal, invalidate_life_os_snapshot_cache
from app.services.proposal_lock import lock_proposal
from app.services.skill_architect import materialize_skill_from_proposal
from app.services.telemetry_bus import start_run

logger = logging.getLogger(__name__)


async def decide_proposal_with_side_effect(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    proposal: JarvisProposal,
    action: str,
    revision: int | None = None,
    payload_hash: str | None = None,
    idempotency_key: str | None = None,
    commit: bool = True,
) -> dict[str, Any]:
    """Reserve an approval before dispatch and persist its outcome."""
    if action not in ("approve", "reject"):
        raise HTTPException(400, "Invalid proposal decision.")
    proposal_id = proposal.id
    proposal = await lock_proposal(db, proposal_id)
    if proposal is None:
        raise HTTPException(404, "Proposal not found.")
    if proposal.status == "draft":
        raise HTTPException(422, "This draft is incomplete and cannot be approved yet.")
    if proposal.status != "pending":
        raise HTTPException(409, f"Proposal already {proposal.status}.")
    if revision is not None and int(revision) != int(proposal.revision or 1):
        raise HTTPException(409, "This approval is stale. Refresh and review the current revision.")
    if payload_hash and payload_hash not in {proposal.payloadHash, proposal.payloadHash[:24]}:
        raise HTTPException(409, "This approval is stale. Refresh and review the current revision.")
    if idempotency_key:
        proposal.destinationKey = proposal.destinationKey or idempotency_key[:120]

    now = datetime.now(UTC)
    kind = proposal.kind
    summary = proposal.summary
    region = "finance" if "finance" in kind else "ops"
    payload = proposal.payload
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
    invalid = None
    expires_at = as_utc(proposal.expiresAt)
    if expires_at is None or expires_at <= now:
        invalid = "expired"
    elif not isinstance(payload, dict) or not any(
        hmac.compare_digest(proposal.payloadHash, expected) for expected in (digest, digest[:24])
    ):
        invalid = "invalidated"
    if invalid:
        proposal.status = invalid
        proposal.resolvedAt = now
        await mark_thread_resume_pending(
            db,
            proposal=proposal,
            decision_id=f"invalid:{proposal.id}:{invalid}",
        )
        if commit:
            await db.commit()
        else:
            await db.flush()
        code = 410 if invalid == "expired" else 409
        raise HTTPException(code, f"Proposal {invalid}. Prepare a new proposal.")

    from app.services.action_ledger import (
        mark_operation_dispatching,
        mark_operation_failed,
        mark_operation_succeeded,
        mark_operation_unknown,
        replay_result,
        reserve_operation,
        stamp_proposal_operation_key,
    )

    stamp_proposal_operation_key(proposal)
    operation = await reserve_operation(db, proposal, actor_id=proposal.actorId or proposal.ownerId)
    replayed = replay_result(operation)
    if replayed is not None:
        return replayed

    supported = {
        "workspace_write",
        "finance_expense",
        "life_os_crud",
        "finance_crud",
        "skill_create",
        "gmail_send",
        "browser_apply_submit",
    }
    if action == "approve" and kind not in supported:
        raise HTTPException(422, "This proposal cannot be executed.")
    if kind == "browser_apply_submit":
        if action == "approve":
            await mark_operation_dispatching(db, operation)
        else:
            operation.status = "cancelled"
        proposal.decidedBy = proposal.actorId or proposal.ownerId
        if action == "approve":
            proposal.approvedAt = now
        submit_scope = AccountScope(
            tenant_id=str(proposal.tenantId or "default"),
            owner_id=str(proposal.ownerId or "default"),
        )
        submit_res = await decide_submission(
            db, redis_client, proposal_id, action, scope=submit_scope, commit=False
        )
        pending_cmd = submit_res.pop("_pendingCommand", None)
        if action == "approve":
            if submit_res.get("success") is False:
                await mark_operation_failed(
                    db, operation, error_code="browser_submit_failed", receipt=submit_res
                )
            else:
                # Worker has not confirmed click/submission yet; stay dispatching until callback.
                submit_res["status"] = "dispatching"
        await mark_thread_resume_pending(
            db,
            proposal=proposal,
            decision_id=str(idempotency_key or operation.operationKey or proposal.id),
        )
        if commit:
            await db.commit()
        else:
            await db.flush()
        if pending_cmd and redis_client is not None:
            from redis.exceptions import RedisError

            from app.browser.session_manager import browser_ctrl_channel

            sid = pending_cmd["sessionId"]
            try:
                listeners = await redis_client.publish(
                    browser_ctrl_channel(sid), json.dumps(pending_cmd["command"])
                )
            except (RedisError, OSError):
                listeners = 0
            if not listeners and action == "approve":
                raise HTTPException(
                    503,
                    "Approval recorded. Delivery unconfirmed. Check the application manually before retrying.",
                )
        return submit_res
    proposal.resolvedAt = now
    proposal.decidedBy = proposal.actorId or proposal.ownerId
    if action == "approve":
        proposal.approvedAt = now
    if action == "approve" and kind == "gmail_send":
        proposal.status = "queued"
        proposal.executionReceipt = {"action": "approve", "status": "queued", "attempts": 0}
        await mark_operation_dispatching(db, operation)
        await mark_thread_resume_pending(
            db,
            proposal=proposal,
            decision_id=str(idempotency_key or operation.operationKey or proposal.id),
        )
        if commit:
            await db.commit()
        else:
            await db.flush()
        return {"success": True, "proposalId": proposal_id, "status": "queued", "execution": {}}

    proposal.status = "executing" if action == "approve" else "rejected"
    if action == "reject":
        proposal.executionReceipt = {"action": "reject", "status": "rejected"}
        operation.status = "cancelled"
        await mark_thread_resume_pending(
            db,
            proposal=proposal,
            decision_id=str(idempotency_key or operation.operationKey or proposal.id),
        )
    elif action == "approve":
        await mark_operation_dispatching(db, operation)

    # start_run commits the locked state transition and run in the same transaction.
    handle = await start_run(
        db,
        redis_client,
        trigger_type="approval",
        trigger_ref_id=proposal_id,
        scope=AccountScope(proposal.tenantId, proposal.ownerId),
        title=f"Approval · {summary}",
        active_region=region,
        commit=commit,
    )
    result: dict[str, Any] = {}
    status = "rejected"
    if action == "approve":
        local_task = kind == "life_os_crud" and payload.get("entity") == "task"
        committing = False
        try:
            if kind == "finance_expense":
                from app.services.finance_amounts import parse_finance_amount

                parsed = parse_finance_amount(payload, allow_missing=False)
                if parsed is None:
                    raise ValueError("Enter an amount in rupees")
                entry = FinanceEntry(
                    tenantId=proposal.tenantId,
                    ownerId=proposal.ownerId,
                    amount=parsed.rupees,
                    amountPaise=parsed.paise,
                    type=str(payload.get("type") or "expense"),
                    category=str(payload.get("category") or "general"),
                    description=str(payload.get("description") or summary),
                )
                db.add(entry)
                await db.flush()
                result = {"ok": True, "kind": kind, "id": entry.id}
            elif kind in ("life_os_crud", "finance_crud"):
                result = await execute_crud_proposal(db, proposal)
            elif kind == "workspace_write":
                from app.services.workspace_actions import execute

                result = await execute(db, proposal)
            elif kind == "skill_create":
                result = await materialize_skill_from_proposal(db, proposal)
            status = "failed" if result.get("ok") is False else "approved"
            proposal.status = status
            proposal.executionReceipt = {
                "action": action,
                "status": status,
                "runId": handle.run.id,
                "result": result,
            }
            if status == "approved":
                await mark_operation_succeeded(
                    db,
                    operation,
                    receipt=proposal.executionReceipt,
                    provider_receipt_id=str(result.get("id") or "") or None,
                )
            else:
                await mark_operation_failed(
                    db, operation, error_code="execution_failed", receipt=proposal.executionReceipt
                )
            await mark_thread_resume_pending(
                db,
                proposal=proposal,
                decision_id=str(idempotency_key or operation.operationKey or proposal.id),
            )
            committing = True
            if commit:
                await db.commit()
            else:
                await db.flush()
        except Exception as error:
            # When participating in a caller-owned atomic transaction (commit=False),
            # never call db.rollback() or swallow the failure — let the batch abort cleanly.
            if not commit:
                logger.warning(
                    "Proposal %s execution failed inside atomic transaction: %s",
                    proposal_id,
                    type(error).__name__,
                )
                raise
            # Commit or transport errors may leave the outcome ambiguous. Preserve a
            # committed receipt and never turn an unknown outcome into a retry.
            logger.warning(
                "Proposal %s execution interrupted: %s", proposal_id, type(error).__name__
            )
            await db.rollback()
            from app.db.session import apply_rls_scope

            await apply_rls_scope(
                db,
                tenant_id=str(proposal.tenantId or "default"),
                owner_id=str(proposal.ownerId or "default"),
            )
            await db.refresh(proposal)
            await db.refresh(handle.run)
            status = proposal.status
            if status == "executing":
                if local_task and not committing:
                    status = "failed"
                    code = getattr(getattr(error, "orig", None), "sqlstate", None)
                    result = {
                        "ok": False,
                        "error": "Task write rolled back. Check database migrations through 0024."
                        if code in ("42703", "42P01")
                        else "Task write rolled back. No task changes were committed.",
                    }
                else:
                    status = "unknown"
                    result = {"ok": False, "error": "Execution outcome requires reconciliation."}
                proposal.status = status
                proposal.executionReceipt = {
                    "action": action,
                    "status": status,
                    "runId": handle.run.id,
                    "result": result,
                }
                operation = await reserve_operation(
                    db, proposal, actor_id=proposal.actorId or proposal.ownerId
                )
                if status == "unknown":
                    await mark_operation_unknown(db, operation, error_code="ambiguous_timeout")
                else:
                    await mark_operation_failed(
                        db,
                        operation,
                        error_code="execution_failed",
                        receipt=proposal.executionReceipt,
                    )
                await db.commit()
            elif proposal.executionReceipt:
                result = proposal.executionReceipt.get("result", {})

    success = status in ("approved", "rejected")
    if kind in ("life_os_crud", "finance_crud", "finance_expense") and status == "approved":
        await invalidate_life_os_snapshot_cache(redis_client)
    await handle.emit(
        "tool_done",
        region,
        f"Proposal {status}: {summary}",
        tool_id="finance" if region == "finance" else "life_os",
        tool_name="decide_proposal",
        orbit_id="money" if region == "finance" else "tasks",
        status="ok" if success else "error",
        payload={"proposalId": proposal_id, "action": action, "execution": result},
    )
    await handle.finish("completed" if success else "failed", f"Proposal {status}")
    return {
        "success": success,
        "proposalId": proposal_id,
        "status": status,
        "execution": result,
    }
