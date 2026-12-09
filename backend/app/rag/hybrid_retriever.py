"""
File: hybrid_retriever.py
Description: Hybrid pgvector HNSW cosine + PostgreSQL lexical/trigram RRF retriever.

Responsibilities:
    - Embed query text once via locked `gemini-embedding-2` (768d).
    - Run concurrent vector cosine similarity (`<=>`) and lexical `ts_rank`/`similarity()` search.
    - Fuse via Reciprocal Rank Fusion (`K=60`, cosine floor `0.68`).
    - Enforce `isPublic = true` isolation whenever `public_only=True`.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_current_tenant_id
from app.services.resume_service import generate_gemini_embedding

logger = logging.getLogger(__name__)

RRF_K = 60
COSINE_SIMILARITY_FLOOR = 0.68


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
    tenant_id: str | None = None,
) -> list[RetrievedChunk]:
    """Execute hybrid vector + lexical RRF retrieval over `KnowledgeEmbedding`."""
    clean_query = query.strip()
    if not clean_query:
        return []

    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    where_clauses = ['"isActive" = true', '"tenantId" = :tenant_id']
    params: dict[str, object] = {"q": clean_query, "limit": max(1, top_k) * 3, "tenant_id": tid}
    if public_only:
        where_clauses.append('"isPublic" = true')
    if source_type_filter:
        where_clauses.append('"sourceType" = :source_type')
        params["source_type"] = source_type_filter

    where_sql = " AND ".join(where_clauses)
    scores: dict[str, float] = {}
    records: dict[str, RetrievedChunk] = {}

    # 1. Vector search (if embedding key configured)
    vec = await generate_gemini_embedding(db, clean_query)
    if vec is not None:
        vec_lit = "[" + ",".join(f"{v:.8f}" for v in vec) + "]"
        try:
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
                scores[row.id] = scores.get(row.id, 0.0) + 1.0 / (RRF_K + rank)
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
            logger.debug("Vector query skipped: %s", exc)

    # 2. Lexical full-text + trigram search
    try:
        lex_rows = (
            await db.execute(
                text(
                    f"""
                    SELECT id, title, content, category, "sourceType", "sourceRef", "isPublic",
                           GREATEST(
                               ts_rank(to_tsvector('english', content), plainto_tsquery('english', :q)),
                               COALESCE(similarity(content, :q), 0)
                           ) AS lex_score
                    FROM "KnowledgeEmbedding"
                    WHERE {where_sql}
                      AND (
                          to_tsvector('english', content) @@ plainto_tsquery('english', :q)
                          OR content ILIKE :like_q
                      )
                    ORDER BY lex_score DESC
                    LIMIT :limit
                    """
                ),
                {**params, "like_q": f"%{clean_query[:80]}%"},
            )
        ).fetchall()
        for rank, row in enumerate(lex_rows, start=1):
            scores[row.id] = scores.get(row.id, 0.0) + 1.0 / (RRF_K + rank)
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
        logger.debug("Lexical query skipped: %s", exc)

    ranked_ids = sorted(scores.keys(), key=lambda cid: scores[cid], reverse=True)
    return [records[cid] for cid in ranked_ids[:top_k]]
