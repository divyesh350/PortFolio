"""Shared approval lock for regular and browser decisions."""

from sqlalchemy import DateTime, cast, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import with_expression

from app.db.models.jarvis import JarvisProposal


async def lock_proposal(db: AsyncSession, proposal_id: str) -> JarvisProposal | None:
    # Prisma uses TIMESTAMP(3), whereas ORM-created databases use TIMESTAMPTZ.
    # Invert PostgreSQL's session-timezone conversion on write before comparing to UTC.
    expiry = JarvisProposal.expiresAt
    stmt = (
        select(JarvisProposal)
        .options(with_expression(expiry, cast(expiry, DateTime(timezone=True))))
        .where(JarvisProposal.id == proposal_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return (await db.execute(stmt)).scalar_one_or_none()
