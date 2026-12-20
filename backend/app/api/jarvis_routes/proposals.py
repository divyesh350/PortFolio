"""Jarvis proposals."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.jarvis_routes.shared import _get_redis
from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import (
    JarvisProposal,
)
from app.db.session import get_db_session
from app.services.orchestrator import (
    decide_proposal_with_side_effect,
)

router = APIRouter()


class ProposalDecision(BaseModel):
    action: str  # "approve" | "reject"
    reason: str | None = None


class BatchProposalDecision(BaseModel):
    proposalIds: list[str]
    action: str  # "approve" | "reject"


@router.get("/proposals")
async def list_proposals(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    status: str | None = None,
) -> list[dict[str, Any]]:
    query = select(JarvisProposal).order_by(desc(JarvisProposal.createdAt))
    if status:
        query = query.where(JarvisProposal.status == status)
    rows = (await db.execute(query)).scalars().all()
    return [
        {
            "id": p.id,
            "source": p.source,
            "kind": p.kind,
            "summary": p.summary,
            "payload": p.payload,
            "payloadHash": p.payloadHash,
            "executionReceipt": p.executionReceipt,
            "status": p.status,
            "expiresAt": p.expiresAt.isoformat(),
            "resolvedAt": p.resolvedAt.isoformat() if p.resolvedAt else None,
            "createdAt": p.createdAt.isoformat(),
        }
        for p in rows
    ]


@router.post("/proposals/{proposal_id}/decide")
async def decide_proposal(
    proposal_id: str,
    payload: ProposalDecision,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    proposal = (
        await db.execute(select(JarvisProposal).where(JarvisProposal.id == proposal_id))
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Proposal not found")
    if proposal.status != "pending":
        raise HTTPException(status_code=409, detail=f"Proposal already {proposal.status}")
    if payload.action not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail="Invalid action. Use 'approve' or 'reject'")

    return await decide_proposal_with_side_effect(
        db,
        _get_redis(request),
        proposal=proposal,
        action=payload.action,
    )


@router.post("/proposals/batch-decide")
async def batch_decide_proposals(
    payload: BatchProposalDecision,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Approve or reject multiple pending proposals in sequence."""
    if payload.action not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail="Invalid action. Use 'approve' or 'reject'")
    results: list[dict[str, Any]] = []
    if (
        payload.action == "approve"
        and (
            await db.execute(
                select(JarvisProposal.id)
                .where(
                    JarvisProposal.id.in_(payload.proposalIds[:20]),
                    JarvisProposal.kind == "browser_apply_submit",
                )
                .limit(1)
            )
        ).scalar_one_or_none()
    ):
        raise HTTPException(409, "Review each browser submission individually.")
    for pid in payload.proposalIds[:20]:
        prop = (
            await db.execute(select(JarvisProposal).where(JarvisProposal.id == pid))
        ).scalar_one_or_none()
        if prop and prop.status == "pending":
            res = await decide_proposal_with_side_effect(
                db, _get_redis(request), proposal=prop, action=payload.action
            )
            results.append(res)
    return {"success": True, "count": len(results), "results": results}
