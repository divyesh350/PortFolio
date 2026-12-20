"""Brain memories."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import KnowledgeEmbedding
from app.db.session import get_db_session
from app.rag.hybrid_retriever import hybrid_retrieve
from app.rag.memory_compactor import run_memory_compactor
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
    category: str | None = None
    entityKey: str | None = None
    isPublic: bool | None = None
    isActive: bool | None = None


class BrainRetrieveRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=1000)
    topK: int = Field(default=6, ge=1, le=20)
    publicOnly: bool = False


@router.post("/retrieve")
async def retrieve_brain_memories(
    payload: BrainRetrieveRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Run hybrid pgvector + FTS RRF retrieval and return matching Brain graph node IDs."""
    chunks = await hybrid_retrieve(
        db,
        payload.query,
        top_k=payload.topK,
        public_only=payload.publicOnly,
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
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Create and embed a manual memory node in `KnowledgeEmbedding`."""
    embedding = await generate_gemini_embedding(db, payload.content)
    mem = KnowledgeEmbedding(
        title=payload.title,
        autoTitle=payload.title or payload.content.strip()[:60],
        content=payload.content.strip(),
        category=payload.category.strip() or "personal",
        kind=payload.kind if payload.kind in ("fact", "preference", "goal", "state") else "fact",
        entityKey=payload.entityKey.strip() if payload.entityKey else None,
        sourceType="manual",
        sourceRef="brain_ui",
        isPublic=payload.isPublic,
        embeddingModel=LOCKED_EMBEDDING_MODEL,
        dimensions=LOCKED_EMBEDDING_DIMS,
        isActive=True,
        embedding=embedding,
    )
    db.add(mem)
    await db.commit()
    await db.refresh(mem)
    return {"id": mem.id, "nodeId": f"mem:{mem.id}", "hasEmbedding": embedding is not None}


@router.patch("/memories/{memory_id}")
async def update_memory_node(
    memory_id: str,
    payload: MemoryUpdateRequest,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    raw_id = memory_id.removeprefix("mem:")
    mem = (
        await db.execute(select(KnowledgeEmbedding).where(KnowledgeEmbedding.id == raw_id))
    ).scalar_one_or_none()
    if not mem:
        raise HTTPException(status_code=404, detail="Memory not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(mem, field, val)
    await db.commit()
    await db.refresh(mem)
    return {"id": mem.id, "isPublic": mem.isPublic, "isActive": mem.isActive}


@router.delete("/memories/{memory_id}")
async def deactivate_memory_node(
    memory_id: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, bool]:
    raw_id = memory_id.removeprefix("mem:")
    mem = (
        await db.execute(select(KnowledgeEmbedding).where(KnowledgeEmbedding.id == raw_id))
    ).scalar_one_or_none()
    if not mem:
        raise HTTPException(status_code=404, detail="Memory not found")
    mem.isActive = False
    await db.commit()
    return {"success": True}


@router.post("/compact")
async def trigger_memory_compaction(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Run Layer 2 memory compactor manually with live Neural Core telemetry."""
    redis_client = getattr(request.app.state, "redis", None)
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
