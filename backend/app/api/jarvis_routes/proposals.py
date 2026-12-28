"""JARVIS proposals."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis, resolve_account_scope
from app.db.models.jarvis import (
    JarvisProposal,
)
from app.services.approval_drafts import (
    patch_proposal_draft,
    serialize_proposal_detail,
)
from app.services.approvals.suggestions import suggest_proposal_fields
from app.services.orchestrator import (
    decide_proposal_with_side_effect,
)
from app.services.proposal_lock import lock_proposal

router = APIRouter()


class ProposalDecision(BaseModel):
    action: str  # "approve" | "reject"
    reason: str | None = None
    revision: int | None = None
    payloadHash: str | None = None
    idempotencyKey: str | None = None


class BatchProposalItem(BaseModel):
    proposalId: str
    revision: int | None = None
    payloadHash: str | None = None
    idempotencyKey: str | None = None


class BatchProposalDecision(BaseModel):
    proposalIds: list[str] = Field(default_factory=list)
    items: list[BatchProposalItem] | None = None
    action: str  # "approve" | "reject"


class ProposalPatch(BaseModel):
    baseRevision: int
    editId: str
    set: dict[str, Any] = Field(default_factory=dict)
    clear: list[str] = Field(default_factory=list)


class ProposalSuggest(BaseModel):
    baseRevision: int
    fields: list[str]
    instruction: str = ""


def _serialize_list_row(p: JarvisProposal) -> dict[str, Any]:
    return {
        "id": p.id,
        "source": p.source,
        "kind": p.kind,
        "summary": p.summary,
        "payload": p.payload,
        "payloadHash": p.payloadHash,
        "revision": p.revision,
        "executionReceipt": p.executionReceipt,
        "status": p.status,
        "sessionId": p.sessionId,
        "expiresAt": p.expiresAt.isoformat(),
        "resolvedAt": p.resolvedAt.isoformat() if p.resolvedAt else None,
        "createdAt": p.createdAt.isoformat(),
    }


async def _load_scoped(db: Any, admin: Any, proposal_id: str) -> JarvisProposal:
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
    return proposal


def _require_binding(payload: ProposalDecision, proposal: JarvisProposal) -> None:
    if payload.action != "approve":
        return
    if payload.revision is None or not payload.payloadHash or not payload.idempotencyKey:
        raise HTTPException(
            status_code=422,
            detail="Approval requires the current revision, payload binding, and idempotency key.",
        )
    if int(payload.revision) != int(proposal.revision or 1):
        raise HTTPException(
            status_code=409,
            detail="This approval is stale. Refresh and review the current revision.",
        )
    if payload.payloadHash not in {proposal.payloadHash, (proposal.payloadHash or "")[:24]}:
        raise HTTPException(
            status_code=409,
            detail="This approval is stale. Refresh and review the current revision.",
        )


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
    return [_serialize_list_row(p) for p in rows]


@router.get("/proposals/{proposal_id}")
async def get_proposal(
    proposal_id: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    proposal = await _load_scoped(db, admin, proposal_id)
    return serialize_proposal_detail(proposal)


@router.patch("/proposals/{proposal_id}")
async def patch_proposal(
    proposal_id: str,
    payload: ProposalPatch,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    proposal = await _load_scoped(db, admin, proposal_id)
    return await patch_proposal_draft(
        db,
        proposal,
        base_revision=payload.baseRevision,
        edit_id=payload.editId,
        set_fields=payload.set,
        clear_fields=payload.clear,
    )


@router.post("/proposals/{proposal_id}/suggest")
async def suggest_proposal(
    proposal_id: str,
    payload: ProposalSuggest,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    proposal = await _load_scoped(db, admin, proposal_id)
    return await suggest_proposal_fields(
        proposal,
        base_revision=payload.baseRevision,
        fields=payload.fields,
        instruction=payload.instruction,
        db=db,
        redis_client=get_redis(request),
    )


@router.post("/proposals/{proposal_id}/decide")
async def decide_proposal(
    proposal_id: str,
    payload: ProposalDecision,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    proposal = await _load_scoped(db, admin, proposal_id)
    if proposal.status == "draft":
        raise HTTPException(
            status_code=422, detail="This draft is incomplete and cannot be approved yet."
        )
    if proposal.status != "pending":
        raise HTTPException(status_code=409, detail=f"Proposal already {proposal.status}")
    if payload.action not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail="Invalid action. Use 'approve' or 'reject'")
    header_key = request.headers.get("X-Idempotency-Key")
    if payload.idempotencyKey and header_key and payload.idempotencyKey != header_key:
        raise HTTPException(
            status_code=409,
            detail="Conflicting idempotency key between request header and body.",
        )
    _require_binding(payload, proposal)
    decision_id = str(payload.idempotencyKey or header_key or proposal.id)
    try:
        result = await decide_proposal_with_side_effect(
            db,
            get_redis(request),
            proposal=proposal,
            action=payload.action,
            revision=payload.revision,
            payload_hash=payload.payloadHash,
            idempotency_key=payload.idempotencyKey or header_key,
        )
    except HTTPException as exc:
        if exc.status_code in (409, 410):
            from app.services.approvals.task_review_graph import resume_thread_after_decision

            refreshed = await db.get(JarvisProposal, proposal.id)
            if refreshed is not None and refreshed.status in {"expired", "invalidated"}:
                await resume_thread_after_decision(
                    db,
                    proposal=refreshed,
                    decision_id=f"invalid:{refreshed.id}:{refreshed.status}",
                    action="expire" if refreshed.status == "expired" else "cancel",
                    revision=int(refreshed.revision or 1),
                )
                await db.commit()
        raise
    from app.services.approvals.task_review_graph import resume_thread_after_decision

    review = await resume_thread_after_decision(
        db,
        proposal=proposal,
        decision_id=decision_id,
        action=payload.action,
        revision=int(payload.revision or proposal.revision or 1),
    )
    if review is not None:
        result["reviewOutcome"] = review.get("status")
        result["verified"] = bool(review.get("verified"))
        if review.get("diffs"):
            result["verificationDiffs"] = review["diffs"]
        await db.commit()
    return result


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
    items = payload.items or [BatchProposalItem(proposalId=pid) for pid in payload.proposalIds[:20]]
    ids = [item.proposalId for item in items][:20]
    if len(ids) != len(set(ids)):
        raise HTTPException(
            status_code=422,
            detail="Duplicate proposal IDs in batch selection. Remove duplicates and retry.",
        )
    if payload.action == "approve":
        keys = [item.idempotencyKey for item in items[:20] if item.idempotencyKey]
        if len(keys) != len(set(keys)):
            raise HTTPException(
                status_code=422,
                detail="Each item in a batch approval requires a unique idempotency key.",
            )
    results: list[dict[str, Any]] = []
    if (
        await db.execute(
            select(JarvisProposal.id)
            .where(
                JarvisProposal.id.in_(ids),
                JarvisProposal.tenantId == scope.tenant_id,
                JarvisProposal.ownerId == scope.owner_id,
                JarvisProposal.kind.in_(["browser_apply_submit", "gmail_send", "workspace_write"]),
            )
            .limit(1)
        )
    ).scalar_one_or_none():
        raise HTTPException(409, "Review each external action individually.")
    loaded: list[tuple[BatchProposalItem, JarvisProposal]] = []
    for item in items[:20]:
        prop = (
            await db.execute(
                select(JarvisProposal).where(
                    JarvisProposal.id == item.proposalId,
                    JarvisProposal.tenantId == scope.tenant_id,
                    JarvisProposal.ownerId == scope.owner_id,
                )
            )
        ).scalar_one_or_none()
        if not prop or prop.status != "pending":
            if payload.action == "approve":
                raise HTTPException(
                    409,
                    "A selected approval is no longer pending. Refresh before retrying.",
                )
            results.append(
                {
                    "proposalId": item.proposalId,
                    "success": False,
                    "status": getattr(prop, "status", "missing"),
                }
            )
            continue
        if payload.action == "approve":
            if item.revision is None or not item.payloadHash or not item.idempotencyKey:
                raise HTTPException(
                    422,
                    "Batch approval requires each item's reviewed revision, payload binding, and idempotency key.",
                )
            if (
                int(item.revision) != int(prop.revision or 1)
                or item.payloadHash != prop.payloadHash
            ):
                raise HTTPException(409, "A selected approval is stale. Refresh before retrying.")
        loaded.append((item, prop))
    if payload.action == "approve" and any(not row[0].revision for row in loaded):
        raise HTTPException(422, "Batch approval requires each item's reviewed revision.")
    loaded.sort(key=lambda row: row[0].proposalId)
    local_kinds = {"life_os_crud", "finance_crud", "finance_expense", "skill_create"}
    atomic = payload.action == "approve" and all(prop.kind in local_kinds for _, prop in loaded)
    try:
        for item, prop in loaded:
            locked = await lock_proposal(db, prop.id) if hasattr(db, "sync_session") else prop
            if locked is None:
                raise HTTPException(404, "Proposal not found")
            res = await decide_proposal_with_side_effect(
                db,
                get_redis(request),
                proposal=locked,
                action=payload.action,
                revision=item.revision,
                payload_hash=item.payloadHash,
                idempotency_key=item.idempotencyKey,
                commit=not atomic,
            )
            if atomic and (
                res.get("success") is False or (res.get("execution") or {}).get("ok") is False
            ):
                raise HTTPException(
                    409,
                    "A selected approval failed. No local writes were committed.",
                )
            results.append(res)
        if atomic:
            await db.commit()
            from app.db.session import apply_rls_scope
            from app.services.approvals.task_review_graph import resume_thread_after_decision

            await apply_rls_scope(db, tenant_id=scope.tenant_id, owner_id=scope.owner_id)
            for item, prop in loaded:
                await resume_thread_after_decision(
                    db,
                    proposal=prop,
                    decision_id=str(item.idempotencyKey or prop.id),
                    action=payload.action,
                    revision=int(item.revision or prop.revision or 1),
                    scope=scope,
                )
            await db.commit()
    except HTTPException:
        if atomic:
            await db.rollback()
        raise
    except Exception:
        if atomic:
            await db.rollback()
        raise
    return {"success": True, "count": len(results), "results": results}
