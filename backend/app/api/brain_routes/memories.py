"""Brain memories."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import get_redis, resolve_account_scope
from app.db.models.jarvis import KnowledgeEmbedding
from app.rag.hybrid_retriever import hybrid_retrieve
from app.rag.memory_compactor import run_memory_compactor
from app.rag.memory_service import (
    VALID_FACT_TYPES,
    VALID_STATUSES,
    forget_memories,
    query_structured_facts,
    retry_fact_embedding,
    serialize_fact,
)
from app.services.resume_service import (
    LOCKED_EMBEDDING_DIMS,
    LOCKED_EMBEDDING_MODEL,
    generate_gemini_embedding,
)
from app.services.telemetry_bus import start_run

router = APIRouter()


class MemoryCreateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    content: str = Field(..., min_length=1, max_length=8000)
    category: str = Field(default="personal", max_length=80)
    kind: str = Field(default="fact")
    entityKey: str | None = Field(default=None, max_length=160)
    isPublic: bool = False


class MemoryUpdateRequest(BaseModel):
    title: str | None = None
    content: str | None = Field(default=None, min_length=1, max_length=8000)
    category: str | None = None
    entityKey: str | None = None
    factType: str | None = None
    status: str | None = None
    isPublic: bool | None = None
    isActive: bool | None = None


class MemoryForgetRequest(BaseModel):
    memoryId: str | None = None
    subjectKey: str | None = None
    sessionId: str | None = None
    topicQuery: str | None = Field(default=None, max_length=200)


class BrainRetrieveRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=1000)
    topK: int = Field(default=6, ge=1, le=20)
    publicOnly: bool = False


@router.get("/facts")
async def list_structured_facts(
    admin: SignedInAdmin,
    db: DatabaseSession,
    q: str | None = None,
    status: str | None = None,
    include_history: bool = False,
    limit: int = 50,
) -> dict[str, Any]:
    """List scoped structured private facts with provenance, status, and edit/forget metadata."""
    scope = resolve_account_scope(admin)
    statuses: tuple[str, ...] = (
        (status,)
        if status and status in VALID_STATUSES
        else ()
        if include_history
        else ("saved", "confirmed", "needs_review", "pending", "failed")
    )
    facts = await query_structured_facts(
        db,
        scope=scope,
        query=q,
        statuses=statuses,
        include_inactive=include_history,
        limit=max(1, min(limit, 250)),
    )
    return {
        "facts": facts,
        "counts": {
            "total": len(facts),
            "needsReview": sum(1 for f in facts if f["status"] == "needs_review"),
            "failedEmbedding": sum(1 for f in facts if f["ingestStatus"] == "embedding_failed"),
        },
    }


@router.post("/forget")
async def forget_brain_memories(
    payload: MemoryForgetRequest,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Forget facts/embeddings/summaries/caches and leave tombstones against delayed workers."""
    scope = resolve_account_scope(admin)
    if not any((payload.memoryId, payload.subjectKey, payload.sessionId, payload.topicQuery)):
        raise HTTPException(
            status_code=400, detail="Provide memoryId, subjectKey, sessionId, or topicQuery."
        )
    return await forget_memories(
        db,
        get_redis(request),
        scope=scope,
        memory_id=payload.memoryId,
        subject_key=payload.subjectKey,
        session_id=payload.sessionId,
        topic_query=payload.topicQuery,
    )


@router.post("/memories/{memory_id}/retry")
async def retry_memory_embedding(
    memory_id: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Retry embedding generation for a scoped memory fact."""
    scope = resolve_account_scope(admin)
    updated = await retry_fact_embedding(db, scope=scope, memory_id=memory_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="Memory not found")
    return updated


@router.post("/retrieve")
async def retrieve_brain_memories(
    payload: BrainRetrieveRequest,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Run scoped hybrid pgvector + FTS RRF retrieval and return matching Brain graph node IDs."""
    scope = resolve_account_scope(admin)
    chunks = await hybrid_retrieve(
        db,
        payload.query,
        top_k=payload.topK,
        public_only=payload.publicOnly,
        scope=scope,
    )
    matched_node_ids: list[str] = []
    results: list[dict[str, Any]] = []
    for chunk in chunks:
        mem_nid = f"mem:{chunk.id}"
        matched_node_ids.append(mem_nid)
        if chunk.source_type == "obsidian" and chunk.source_ref:
            matched_node_ids.append(f"note:{chunk.source_ref}")
        results.append(
            {
                "nodeId": mem_nid,
                "id": chunk.id,
                "title": chunk.title,
                "content": chunk.content,
                "category": chunk.category,
                "sourceType": chunk.source_type,
                "sourceRef": chunk.source_ref,
                "score": round(chunk.score, 4),
                "isPublic": chunk.is_public,
            }
        )
    return {
        "query": payload.query,
        "matchedNodeIds": list(dict.fromkeys(matched_node_ids)),
        "results": results,
    }


@router.post("/memories", status_code=201)
async def create_manual_memory(
    payload: MemoryCreateRequest,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Create and embed a scoped manual memory node in `KnowledgeEmbedding`."""
    scope = resolve_account_scope(admin)
    embedding = await generate_gemini_embedding(db, payload.content)
    mem = KnowledgeEmbedding(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        title=payload.title,
        autoTitle=payload.title or payload.content.strip()[:60],
        content=payload.content.strip(),
        category=payload.category.strip() or "personal",
        kind=payload.kind if payload.kind in ("fact", "preference", "goal", "state") else "fact",
        factType=payload.kind if payload.kind in VALID_FACT_TYPES else "fact",
        status="confirmed",
        subjectKey=payload.entityKey.strip() if payload.entityKey else None,
        entityKey=payload.entityKey.strip() if payload.entityKey else None,
        sourceType="manual",
        sourceRef="brain_ui",
        isPublic=payload.isPublic,
        ingestStatus="ready" if embedding is not None else "embedding_failed",
        embeddingModel=LOCKED_EMBEDDING_MODEL,
        dimensions=LOCKED_EMBEDDING_DIMS,
        isActive=True,
        embedding=embedding,
    )
    db.add(mem)
    await db.commit()
    await db.refresh(mem)
    return {
        "id": mem.id,
        "nodeId": f"mem:{mem.id}",
        "hasEmbedding": embedding is not None,
        "ingestStatus": mem.ingestStatus,
        "status": mem.status,
    }


@router.patch("/memories/{memory_id}")
async def update_memory_node(
    memory_id: str,
    payload: MemoryUpdateRequest,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    raw_id = memory_id.removeprefix("mem:")
    mem = (
        await db.execute(
            select(KnowledgeEmbedding).where(
                KnowledgeEmbedding.id == raw_id,
                KnowledgeEmbedding.tenantId == scope.tenant_id,
                KnowledgeEmbedding.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if not mem:
        raise HTTPException(status_code=404, detail="Memory not found")
    if mem.status == "forgotten":
        raise HTTPException(409, "Forgotten memories cannot be reactivated.")
    updates = payload.model_dump(exclude_unset=True)
    if "factType" in updates and updates["factType"] not in VALID_FACT_TYPES:
        updates.pop("factType")
    if "status" in updates and updates["status"] not in VALID_STATUSES:
        updates.pop("status")
    content_changed = any(
        key in updates and updates[key] != getattr(mem, key) for key in ("content", "title")
    )
    for field, val in updates.items():
        setattr(mem, field, val)
    if updates.get("status") == "confirmed":
        mem.isActive = True
    if content_changed and mem.content:
        vec = await generate_gemini_embedding(db, f"{mem.title or ''}\n{mem.content}")
        mem.embedding = vec
        mem.ingestStatus = "ready" if vec is not None else "embedding_failed"
    await db.commit()
    await db.refresh(mem)
    return serialize_fact(mem)


@router.delete("/memories/{memory_id}")
async def deactivate_memory_node(
    memory_id: str,
    request: Request,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    scope = resolve_account_scope(admin)
    raw_id = memory_id.removeprefix("mem:")
    mem = (
        await db.execute(
            select(KnowledgeEmbedding).where(
                KnowledgeEmbedding.id == raw_id,
                KnowledgeEmbedding.tenantId == scope.tenant_id,
                KnowledgeEmbedding.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if not mem:
        raise HTTPException(status_code=404, detail="Memory not found")
    res = await forget_memories(db, get_redis(request), scope=scope, memory_id=raw_id)
    return {"success": True, **res}


@router.post("/compact")
async def trigger_memory_compaction(
    request: Request,
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Run Layer 2 memory compactor manually with live Neural Core telemetry."""
    redis_client = get_redis(request)
    handle = await start_run(
        db,
        redis_client,
        trigger_type="manual",
        title="Brain · Memory Compactor",
        active_region="rag",
    )
    await handle.emit(
        "tool_start",
        "rag",
        "Clustering near-duplicate memories (>= 0.82 cosine)",
        tool_id="brain_rag",
        tool_name="memory_compactor",
        orbit_id="brain",
        status="running",
    )
    res = await run_memory_compactor(db)
    await handle.emit(
        "tool_done",
        "rag",
        f"Merged {res['merged_clusters']} clusters · superseded {res['superseded_chunks']} chunks",
        tool_id="brain_rag",
        tool_name="memory_compactor",
        orbit_id="brain",
        status="ok",
        payload=res,
    )
    await handle.finish("completed", "Compaction finished")
    return res


@router.get("/index")
async def index_health(admin: SignedInAdmin, db: DatabaseSession) -> dict[str, Any]:
    from sqlalchemy import func, or_

    k = KnowledgeEmbedding
    scope = resolve_account_scope(admin)
    filters = (k.tenantId == scope.tenant_id, k.ownerId == scope.owner_id, k.isActive.is_(True))
    pending = or_(k.embedding.is_(None), k.embeddingVersion < 2, k.embeddingError.is_not(None))
    total, embedded, waiting = (
        await db.execute(
            select(
                func.count(k.id), func.count(k.embedding), func.count(k.id).filter(pending)
            ).where(*filters)
        )
    ).one()
    rows = (
        await db.execute(
            select(
                k.id, k.sourceType, k.title, k.embeddingError, k.ingestStatus, k.embeddingRetryAt
            )
            .where(*filters, pending)
            .order_by(k.embeddingError.is_(None), k.id)
            .limit(100)
        )
    ).all()
    return {
        "total": total,
        "embedded": embedded,
        "pending": waiting,
        "rows": [
            {
                "id": r.id,
                "source": r.sourceType,
                "title": r.title,
                "error": r.embeddingError
                or ("Pending upgrade" if r.ingestStatus == "ready" else r.ingestStatus),
                "retry": r.embeddingRetryAt,
            }
            for r in rows
        ],
    }


@router.post("/index/rebuild")
async def rebuild_index(admin: SignedInAdmin, db: DatabaseSession) -> dict[str, int]:
    from sqlalchemy import update

    from app.rag.backfill import eligible

    scope = resolve_account_scope(admin)
    k = KnowledgeEmbedding
    result = await db.execute(
        update(k)
        .where(*eligible(), k.tenantId == scope.tenant_id, k.ownerId == scope.owner_id)
        .values(
            embeddingVersion=1,
            embeddingAttempts=0,
            embeddingError=None,
            embeddingRetryAt=None,
            ingestStatus="pending",
        )
    )
    await db.commit()
    return {"queued": result.rowcount}


class ClearSelection(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=100)
    confirm: str = ""


@router.post("/memories/clear")
async def clear_selection(
    payload: ClearSelection, request: Request, admin: SignedInAdmin, db: DatabaseSession
):
    scope = resolve_account_scope(admin)
    k = KnowledgeEmbedding
    ids = list(
        await db.scalars(
            select(k.id)
            .where(
                k.tenantId == scope.tenant_id,
                k.ownerId == scope.owner_id,
                k.isActive.is_(True),
                k.sourceType.in_(("private_fact", "private_import", "major_memory", "manual")),
                k.id.in_(payload.ids),
            )
            .with_for_update()
        )
    )
    if len(ids) != len(set(payload.ids)):
        raise HTTPException(409, "Selection changed. Refresh and review.")
    if not payload.confirm:
        return {"count": len(ids)}
    if payload.confirm != "DELETE":
        raise HTTPException(422, "Type DELETE to confirm")
    return await forget_memories(db, get_redis(request), scope=scope, memory_ids=ids)
