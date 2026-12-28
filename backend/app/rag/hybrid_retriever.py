"""
File: hybrid_retriever.py
Description: Hybrid pgvector HNSW cosine + PostgreSQL weighted lexical/trigram RRF retriever
             with strict per-session context isolation and cross-session major-memory recall.

Responsibilities:
    - Embed query text once via locked `gemini-embedding-2` (768d).
    - Run concurrent vector cosine similarity (`<=>`) and weighted title+content lexical search.
    - Fuse via Reciprocal Rank Fusion (`K=60`, cosine floor `0.65`) with source-type weighting.
    - Isolate `chat_session` context per `session_id` while sharing `major_memory` & `obsidian_note`.
    - Enforce `isPublic = true` isolation whenever `public_only=True`.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope, resolve_account_scope
from app.services.resume_service import generate_gemini_embedding

logger = logging.getLogger(__name__)

RRF_K = 60
COSINE_SIMILARITY_FLOOR = 0.65

_SOURCE_PRIORITY: dict[str, float] = {
    "major_memory": 1.30,
    "obsidian": 1.22,
    "obsidian_note": 1.22,
    "chat_session": 1.18,
    "manual": 1.12,
    "resume": 1.08,
    "chat": 1.00,
}


@dataclass(frozen=True, slots=True)
class RetrievedChunk:
    """Single RAG memory chunk returned by hybrid retrieval."""

    id: str
    title: str | None
    content: str
    category: str
    source_type: str
    source_ref: str | None
    score: float
    is_public: bool


async def hybrid_retrieve(
    db: AsyncSession,
    query: str,
    *,
    top_k: int = 4,
    public_only: bool = False,
    source_type_filter: str | None = None,
    source_ref_filter: str | None = None,
    exclude_source_types: list[str] | None = None,
    tenant_id: str | None = None,
    owner_id: str | None = None,
    scope: AccountScope | None = None,
) -> list[RetrievedChunk]:
    """Execute hybrid vector + weighted lexical RRF retrieval scoped BEFORE ranking."""
    clean_query = query.strip()
    if not clean_query:
        return []

    where_clauses = ['"isActive" = true', "\"status\" IN ('saved', 'confirmed', 'ready')"]
    params: dict[str, object] = {"q": clean_query, "limit": max(1, top_k) * 3}
    params["terms"] = " OR ".join(re.findall(r"[^\W_]+", clean_query)[:32])
    where_clauses.append('("expiresAt" IS NULL OR "expiresAt" > CURRENT_TIMESTAMP)')
    if public_only:
        where_clauses.append('"isPublic" = true')
    else:
        current = resolve_account_scope()
        eff_tid = scope.tenant_id if scope else (tenant_id or current.tenant_id)
        eff_oid = scope.owner_id if scope else (owner_id or current.owner_id)
        where_clauses.append('"tenantId" = :tenant_id')
        where_clauses.append('"ownerId" = :owner_id')
        params["tenant_id"] = eff_tid
        params["owner_id"] = eff_oid
    if source_type_filter:
        where_clauses.append('"sourceType" = :source_type')
        params["source_type"] = source_type_filter
    if source_ref_filter:
        where_clauses.append('"sourceRef" = :source_ref')
        params["source_ref"] = source_ref_filter
    if exclude_source_types:
        placeholders = ", ".join(f":excl_{i}" for i in range(len(exclude_source_types)))
        where_clauses.append(f'"sourceType" NOT IN ({placeholders})')
        for i, st in enumerate(exclude_source_types):
            params[f"excl_{i}"] = st

    where_sql = " AND ".join(where_clauses)
    scores: dict[str, float] = {}
    records: dict[str, RetrievedChunk] = {}

    # 1. Vector search (if embedding key configured)
    vec = await generate_gemini_embedding(db, clean_query, query=True)
    if vec is not None:
        vec_lit = "[" + ",".join(f"{v:.8f}" for v in vec) + "]"
        try:
            async with db.begin_nested():
                vec_rows = (
                    await db.execute(
                        text(
                            f"""
                            SELECT id, title, content, category, "sourceType", "sourceRef", "isPublic",
                                   1 - (embedding <=> CAST(:vec AS vector)) AS sim
                            FROM "KnowledgeEmbedding"
                            WHERE {where_sql} AND embedding IS NOT NULL
                            ORDER BY embedding <=> CAST(:vec AS vector) ASC
                            LIMIT :limit
                            """
                        ),
                        {**params, "vec": vec_lit},
                    )
                ).fetchall()
            for rank, row in enumerate(vec_rows, start=1):
                sim = float(row.sim or 0.0)
                if sim < COSINE_SIMILARITY_FLOOR:
                    continue
                boost = _SOURCE_PRIORITY.get(str(row.sourceType), 1.0)
                scores[row.id] = scores.get(row.id, 0.0) + (boost / (RRF_K + rank))
                records[row.id] = RetrievedChunk(
                    id=row.id,
                    title=row.title,
                    content=row.content,
                    category=row.category,
                    source_type=row.sourceType,
                    source_ref=row.sourceRef,
                    score=sim,
                    is_public=bool(row.isPublic),
                )
        except (SQLAlchemyError, OSError) as exc:
            logger.warning("Vector query skipped: %s", type(exc).__name__)

    # 2. Weighted title + content full-text + trigram lexical search (nested savepoint so errors don't abort tx)
    import contextlib

    savepoint = db.begin_nested() if hasattr(db, "begin_nested") else contextlib.nullcontext()
    try:
        async with savepoint:
            lex_rows = (
                await db.execute(
                    text(
                        f"""
                        SELECT id, title, content, category, "sourceType", "sourceRef", "isPublic",
                               GREATEST(
                                   ts_rank_cd(
                                       setweight(to_tsvector('english', COALESCE(title, '')), 'A')
                                       || setweight(to_tsvector('english', content), 'B'),
                                       websearch_to_tsquery('english', :terms)
                                   ),
                                   COALESCE(similarity(COALESCE(title, '') || ' ' || content, :q), 0)
                               ) AS lex_score
                        FROM "KnowledgeEmbedding"
                        WHERE {where_sql}
                          AND (
                              (
                                  setweight(to_tsvector('english', COALESCE(title, '')), 'A')
                                  || setweight(to_tsvector('english', content), 'B')
                              ) @@ websearch_to_tsquery('english', :terms)
                              OR content ILIKE :like_q
                              OR COALESCE(title, '') ILIKE :like_q
                          )
                        ORDER BY lex_score DESC
                        LIMIT :limit
                        """
                    ),
                    {**params, "like_q": f"%{clean_query[:80]}%"},
                )
            ).fetchall()
        for rank, row in enumerate(lex_rows, start=1):
            boost = _SOURCE_PRIORITY.get(str(row.sourceType), 1.0)
            scores[row.id] = scores.get(row.id, 0.0) + (boost / (RRF_K + rank))
            if row.id not in records:
                records[row.id] = RetrievedChunk(
                    id=row.id,
                    title=row.title,
                    content=row.content,
                    category=row.category,
                    source_type=row.sourceType,
                    source_ref=row.sourceRef,
                    score=float(row.lex_score or 0.0),
                    is_public=bool(row.isPublic),
                )
    except (SQLAlchemyError, OSError) as exc:
        logger.warning("Lexical query skipped: %s", type(exc).__name__)

    ranked_ids = sorted(scores.keys(), key=lambda cid: scores[cid], reverse=True)
    return [records[cid] for cid in ranked_ids[:top_k]]


async def retrieve_context_for_turn(
    db: AsyncSession,
    query: str,
    *,
    session_id: str | None = None,
    scope: AccountScope | None = None,
    session_top_k: int = 2,
    global_top_k: int = 4,
) -> dict[str, list[RetrievedChunk]]:
    """Two-tier scoped RAG retrieval: isolated session memory + shared owner memory/Obsidian."""
    session_chunks: list[RetrievedChunk] = []
    if session_id:
        session_chunks = await hybrid_retrieve(
            db,
            query,
            top_k=session_top_k,
            source_type_filter="chat_session",
            source_ref_filter=session_id,
            scope=scope,
        )

    global_chunks = await hybrid_retrieve(
        db,
        query,
        top_k=global_top_k,
        exclude_source_types=["chat_session"],
        scope=scope,
    )
    return {"session": session_chunks, "global": global_chunks}
