"""Editable approval drafts, chat binding, and editor flag.

Revision ID: 0028_editable_approvals
Revises: 0027_skill_learning_rls
Create Date: 2026-12-26
"""

from __future__ import annotations

from alembic import op

revision = "0028_editable_approvals"
down_revision = "0027_skill_learning_rls"
branch_labels = None
depends_on = None

UPGRADE_SQL = """
ALTER TABLE "JarvisProposal" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;
ALTER TABLE "JarvisProposal" ADD COLUMN IF NOT EXISTS "originalPayload" JSONB;
ALTER TABLE "JarvisProposal" ADD COLUMN IF NOT EXISTS "draftJson" JSONB;
CREATE INDEX IF NOT EXISTS "JarvisProposal_sessionId_idx"
  ON "JarvisProposal" ("tenantId", "ownerId", "sessionId");
ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "editableApprovalsEnabled" BOOLEAN NOT NULL DEFAULT true;
"""

DOWNGRADE_SQL = """
ALTER TABLE "JarvisSettings" DROP COLUMN IF EXISTS "editableApprovalsEnabled";
DROP INDEX IF EXISTS "JarvisProposal_sessionId_idx";
ALTER TABLE "JarvisProposal" DROP COLUMN IF EXISTS "draftJson";
ALTER TABLE "JarvisProposal" DROP COLUMN IF EXISTS "originalPayload";
ALTER TABLE "JarvisProposal" DROP COLUMN IF EXISTS "sessionId";
"""


def upgrade() -> None:
    op.execute(UPGRADE_SQL)


def downgrade() -> None:
    op.execute(DOWNGRADE_SQL)
