"""Dispatch approved Gmail proposals from a persistent PostgreSQL queue."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta

from redis.asyncio import Redis
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisProposal
from app.services.gmail_monitor import execute_gmail_send_proposal
from app.services.telemetry_bus import start_run

logger = logging.getLogger(__name__)

RETRY_DELAY = timedelta(seconds=30)
ABANDONED_AFTER = timedelta(minutes=10)
MAX_ATTEMPTS = 3


async def check_gmail_message_receipt(db: AsyncSession, proposal: JarvisProposal) -> str | None:
    """Look up an ambiguous send via its deterministic RFC Message-ID before staying unknown."""
    from urllib.parse import quote

    import httpx

    from app.services.gmail_monitor import get_valid_google_access_token

    if not proposal.tenantId or not proposal.ownerId:
        return None
    try:
        savepoint = db.begin_nested() if hasattr(db, "begin_nested") else None
        if savepoint is not None:
            async with savepoint:
                access_token, _ = await get_valid_google_access_token(
                    db, scope=AccountScope(proposal.tenantId, proposal.ownerId)
                )
        else:
            access_token, _ = await get_valid_google_access_token(
                db, scope=AccountScope(proposal.tenantId, proposal.ownerId)
            )
        if not access_token:
            return None
        query = quote(f"rfc822msgid:approval-{proposal.id}@jarvis.invalid", safe="")
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                f"https://gmail.googleapis.com/gmail/v1/users/me/messages?q={query}&maxResults=1",
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if not resp.is_success:
                return None
            messages = resp.json().get("messages") or []
            if messages and isinstance(messages[0].get("id"), str):
                return messages[0]["id"]
    except Exception as exc:
        logger.warning("Gmail receipt lookup skipped for %s: %s", proposal.id, type(exc).__name__)
    return None


async def recover_abandoned_gmail(db: AsyncSession) -> None:
    """Reconcile abandoned sends via RFC Message-ID receipt before marking unknown."""
    abandoned = (
        await db.scalars(
            select(JarvisProposal)
            .where(
                JarvisProposal.kind == "gmail_send",
                JarvisProposal.status == "executing",
                JarvisProposal.updatedAt <= datetime.now(UTC) - ABANDONED_AFTER,
            )
            .order_by(JarvisProposal.updatedAt, JarvisProposal.id)
            .limit(25)
            .with_for_update(skip_locked=True)
        )
    ).all()
    from app.services.action_ledger import (
        mark_operation_succeeded,
        mark_operation_unknown,
        reserve_operation,
        stamp_proposal_operation_key,
    )

    for proposal in abandoned:
        stamp_proposal_operation_key(proposal)
        operation = await reserve_operation(db, proposal, actor_id=proposal.ownerId)
        receipt_id = await check_gmail_message_receipt(db, proposal)
        if receipt_id:
            proposal.status = "approved"
            proposal.executionReceipt = {
                **(proposal.executionReceipt or {}),
                "status": "approved",
                "result": {"ok": True, "messageId": receipt_id, "reconciled": True},
            }
            await mark_operation_succeeded(
                db,
                operation,
                receipt=proposal.executionReceipt,
                provider_receipt_id=receipt_id,
            )
            continue
        proposal.status = "unknown"
        proposal.executionReceipt = {
            **(proposal.executionReceipt or {}),
            "status": "unknown",
            "result": {
                "ok": False,
                "error": "Delivery worker stopped before recording an outcome.",
            },
        }
        if operation.status not in {"succeeded", "failed", "cancelled"}:
            await mark_operation_unknown(db, operation, error_code="abandoned")
    await db.commit()


async def dispatch_queued_gmail(db: AsyncSession, redis_client: Redis | None) -> bool:
    """Reserve and process one approved message. Only pre-send failures are retried."""
    now = datetime.now(UTC)
    attempts = JarvisProposal.executionReceipt["attempts"].as_integer()
    proposal = (
        await db.scalars(
            select(JarvisProposal)
            .where(
                JarvisProposal.kind == "gmail_send",
                JarvisProposal.status == "queued",
                or_(
                    attempts == 0,
                    *(
                        and_(
                            attempts == attempt,
                            JarvisProposal.updatedAt <= now - RETRY_DELAY * 2 ** (attempt - 1),
                        )
                        for attempt in range(1, MAX_ATTEMPTS)
                    ),
                ),
            )
            .order_by(JarvisProposal.updatedAt, JarvisProposal.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
    ).first()
    if proposal is None:
        return False

    proposal_id = proposal.id
    summary = proposal.summary
    attempt = int((proposal.executionReceipt or {}).get("attempts", 0)) + 1
    proposal.status = "executing"
    proposal.executionReceipt = {"action": "approve", "status": "executing", "attempts": attempt}
    from app.services.action_ledger import (
        mark_operation_dispatching,
        mark_operation_failed,
        mark_operation_succeeded,
        mark_operation_unknown,
        reserve_operation,
        stamp_proposal_operation_key,
    )

    stamp_proposal_operation_key(proposal)
    operation = await reserve_operation(db, proposal, actor_id=proposal.ownerId)
    if operation.status == "succeeded":
        proposal.status = "approved"
        await db.commit()
        return True
    if operation.status == "unknown":
        proposal.status = "unknown"
        await db.commit()
        return True
    await mark_operation_dispatching(db, operation)
    # Commit the claim and its run before making an external request.
    handle = await start_run(
        db,
        redis_client,
        trigger_type="approval",
        scope=AccountScope(proposal.tenantId, proposal.ownerId),
        trigger_ref_id=proposal_id,
        title=f"Gmail delivery · {summary}",
        active_region="ops",
    )
    run_id = handle.run.id
    try:
        async with asyncio.timeout(90):
            result = await execute_gmail_send_proposal(db, proposal)
    except Exception as error:
        logger.warning("Gmail delivery %s interrupted: %s", proposal_id, type(error).__name__)
        await db.rollback()
        await db.refresh(handle.run)
        await db.refresh(proposal)
        operation = await reserve_operation(db, proposal, actor_id=proposal.ownerId)
        status = "unknown"
        result = {"ok": False, "error": "Delivery outcome requires reconciliation."}
        await mark_operation_unknown(db, operation, error_code="ambiguous_timeout")
    else:
        if result.get("ok") is True:
            status = "approved"
            await mark_operation_succeeded(
                db, operation, receipt={"status": status, "result": result}
            )
        elif result.get("retryable") is True and attempt < MAX_ATTEMPTS:
            status = "queued"
        else:
            status = "failed"
            await mark_operation_failed(
                db, operation, error_code="gmail_send_failed", receipt={"result": result}
            )

    await db.refresh(proposal, with_for_update=True)
    proposal.status = status
    proposal.executionReceipt = {
        "action": "approve",
        "status": status,
        "attempts": attempt,
        "runId": run_id,
        "result": result,
    }
    await db.commit()
    await handle.emit(
        "tool_done",
        "ops",
        f"Gmail delivery {status}",
        tool_id="gmail",
        tool_name="send",
        status="ok" if status == "approved" else "error",
        payload={"proposalId": proposal_id},
    )
    await handle.finish(
        "completed" if status == "approved" else "failed", f"Gmail delivery {status}"
    )
    return True
