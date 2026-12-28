"""Retry active documents without holding row locks across Gemini requests."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import or_, select, update

from app.core.utils import account_context
from app.db.models.jarvis import KnowledgeEmbedding as K
from app.db.session import apply_rls_scope, get_db_manager
from app.services.resume_service import EmbeddingError, embed


def eligible():
    return (
        K.isActive.is_(True),
        K.status.in_(("confirmed", "saved", "ready")),
        K.ingestStatus != "forgotten",
        or_(K.expiresAt.is_(None), K.expiresAt > datetime.now(UTC)),
    )


async def backfill_embeddings() -> None:
    maker = get_db_manager().get_active_session_maker()
    async with maker() as db:
        rows = (
            (
                await db.execute(
                    select(K)
                    .where(
                        *eligible(),
                        or_(K.embedding.is_(None), K.embeddingVersion < 2),
                        or_(K.embeddingRetryAt.is_(None), K.embeddingRetryAt <= datetime.now(UTC)),
                    )
                    .order_by(K.embeddingRetryAt.asc().nullsfirst(), K.id)
                    .limit(24)
                )
            )
            .scalars()
            .all()
        )
        db.expunge_all()
    for row in rows:
        with account_context(row.tenantId, row.ownerId):
            async with maker() as db:
                await apply_rls_scope(db, tenant_id=row.tenantId, owner_id=row.ownerId)
                try:
                    vec = await embed(db, row.content, title=row.title)
                    patch = dict(
                        embedding=vec,
                        embeddingVersion=2,
                        embeddingError=None,
                        embeddingRetryAt=None,
                        embeddingAttempts=0,
                        ingestStatus="ready",
                    )
                except EmbeddingError as exc:
                    minutes = min(60, 5 * 2 ** min(row.embeddingAttempts, 4))
                    patch = dict(
                        embeddingError=str(exc),
                        embeddingAttempts=row.embeddingAttempts + 1,
                        embeddingRetryAt=datetime.now(UTC) + timedelta(minutes=minutes),
                        ingestStatus="embedding_failed",
                    )
                await db.execute(
                    update(K)
                    .where(
                        *eligible(),
                        K.id == row.id,
                        K.ownerId == row.ownerId,
                        K.tenantId == row.tenantId,
                        K.updatedAt == row.updatedAt,
                    )
                    .values(**patch)
                )
                await db.commit()
