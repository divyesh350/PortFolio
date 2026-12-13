"""
File: memory_compactor.py
Description: Layer 2 nightly `(category, isPublic)` cluster compaction (>= 0.82 cosine similarity).

Responsibilities:
    - Partition active `KnowledgeEmbedding` rows strictly by `(category, isPublic)`.
    - Cluster near-duplicate chunks (`cosine >= 0.82`) and merge them while preserving
      the newest fact and superseding older duplicates (`isActive = False`, `supersededById`).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import math
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.jarvis import CronRunLog, KnowledgeEmbedding
from app.services.resume_service import (
    LOCKED_EMBEDDING_DIMS,
    LOCKED_EMBEDDING_MODEL,
    generate_gemini_embedding,
)

COMPACT_SIMILARITY_THRESHOLD = 0.82


def cosine_similarity(a: list[float], b: list[float]) -> float:
    """Compute cosine similarity between two equal-length vectors."""
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


async def run_memory_compactor(db: AsyncSession) -> dict[str, Any]:
    """Merge near-duplicate active chat/manual embeddings within each `(category, isPublic)` partition."""
    rows = (
        (
            await db.execute(
                select(KnowledgeEmbedding)
                .where(
                    KnowledgeEmbedding.isActive.is_(True),
                    KnowledgeEmbedding.sourceType.in_(["chat", "manual"]),
                    KnowledgeEmbedding.embedding.is_not(None),
                )
                .order_by(KnowledgeEmbedding.createdAt.desc())
                .limit(600)
            )
        )
        .scalars()
        .all()
    )

    partitions: dict[tuple[str, bool], list[KnowledgeEmbedding]] = {}
    for row in rows:
        partitions.setdefault((row.category, bool(row.isPublic)), []).append(row)

    merged_clusters = 0
    superseded_count = 0

    for (category, is_public), items in partitions.items():
        consumed: set[str] = set()
        for idx, anchor in enumerate(items):
            if anchor.id in consumed or not anchor.embedding:
                continue
            cluster = [anchor]
            for cand in items[idx + 1 :]:
                if cand.id in consumed or not cand.embedding:
                    continue
                if (
                    cosine_similarity(anchor.embedding, cand.embedding)
                    >= COMPACT_SIMILARITY_THRESHOLD
                ):
                    cluster.append(cand)
            if len(cluster) < 2:
                continue

            for c in cluster:
                consumed.add(c.id)
            merged_text = "\n".join(dict.fromkeys(c.content.strip() for c in cluster))[:2400]
            new_vec = await generate_gemini_embedding(db, merged_text) or anchor.embedding
            merged_row = KnowledgeEmbedding(
                title=anchor.title,
                content=merged_text,
                category=category,
                kind=anchor.kind,
                sourceType=anchor.sourceType,
                sourceRef=anchor.sourceRef,
                isPublic=is_public,
                embeddingModel=LOCKED_EMBEDDING_MODEL,
                dimensions=LOCKED_EMBEDDING_DIMS,
                isActive=True,
                embedding=new_vec,
            )
            db.add(merged_row)
            await db.flush()
            for old in cluster:
                old.isActive = False
                old.supersededById = merged_row.id
                superseded_count += 1
            merged_clusters += 1

    try:
        from app.core.utils import get_current_tenant_id
        from app.obsidian.router_index import rebuild_vault_routers

        await rebuild_vault_routers(db, tenant_id=get_current_tenant_id())
    except (OSError, ValueError, RuntimeError):
        pass

    db.add(
        CronRunLog(
            jobKey="memory_compactor_nightly",
            jobKind="rag",
            engine="arq",
            status="ok",
            summary=f"Compacted {merged_clusters} clusters ({superseded_count} superseded)",
        )
    )
    await db.commit()
    return {"merged_clusters": merged_clusters, "superseded_chunks": superseded_count}
