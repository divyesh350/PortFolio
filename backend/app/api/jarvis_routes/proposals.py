"""JARVIS proposals."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis, resolve_account_scope
from app.db.models.jarvis import (
    JarvisProposal,
)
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
    admin: SignedInAdmin,
    db: DatabaseSession,
    status: str | None = None,
) -> list[dict[str, Any]]:
    scope = resolve_account_scope(admin)
    query = (
        select(JarvisProposal)
        .where(
            JarvisProposal.tenantId == scope.tenant_id,
            JarvisProposal.ownerId == scope.owner_id,
        )
        .order_by(desc(JarvisProposal.createdAt))
    )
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
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    proposal = (
        await db.execute(
            select(JarvisProposal).where(
                JarvisProposal.id == proposal_id,
                JarvisProposal.tenantId == scope.tenant_id,
                JarvisProposal.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if not proposal:
        raise HTTPException(status_code=404, detail="Proposal not found")
    if proposal.status != "pending":
        raise HTTPException(status_code=409, detail=f"Proposal already {proposal.status}")
    if payload.action not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail="Invalid action. Use 'approve' or 'reject'")

    return await decide_proposal_with_side_effect(
        db,
        get_redis(request),
        proposal=proposal,
        action=payload.action,
    )


@router.post("/proposals/batch-decide")
async def batch_decide_proposals(
    payload: BatchProposalDecision,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Approve or reject multiple pending proposals belonging to this account."""
    scope = resolve_account_scope(admin)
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
                    JarvisProposal.tenantId == scope.tenant_id,
                    JarvisProposal.ownerId == scope.owner_id,
                    JarvisProposal.kind.in_(
                        ["browser_apply_submit", "gmail_send", "workspace_write"]
                    ),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
    ):
        raise HTTPException(409, "Review each external action individually.")
    for pid in payload.proposalIds[:20]:
        prop = (
            await db.execute(
                select(JarvisProposal).where(
                    JarvisProposal.id == pid,
                    JarvisProposal.tenantId == scope.tenant_id,
                    JarvisProposal.ownerId == scope.owner_id,
                )
            )
        ).scalar_one_or_none()
        if prop and prop.status == "pending":
            res = await decide_proposal_with_side_effect(
                db, get_redis(request), proposal=prop, action=payload.action
            )
            results.append(res)
    return {"success": True, "count": len(results), "results": results}
