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


async def recover_abandoned_gmail(db: AsyncSession) -> None:
    """Surface abandoned sends without re-sending a possibly delivered message."""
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
    for proposal in abandoned:
        proposal.status = "unknown"
        proposal.executionReceipt = {
            **(proposal.executionReceipt or {}),
            "status": "unknown",
            "result": {
                "ok": False,
                "error": "Delivery worker stopped before recording an outcome.",
            },
        }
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
        status = "unknown"
        result = {"ok": False, "error": "Delivery outcome requires reconciliation."}
    else:
        if result.get("ok") is True:
            status = "approved"
        elif result.get("retryable") is True and attempt < MAX_ATTEMPTS:
            status = "queued"
        else:
            status = "failed"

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
