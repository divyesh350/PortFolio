"""add version to candidate apply profile

Revision ID: 17
Revises: 0016_jarvis_complete_platform
Create Date: 2026-12-18 10:00:00.000000

"""

from alembic import op

# revision identifiers, used by Alembic.
revision = "17"
down_revision = "0016_jarvis_complete_platform"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        'ALTER TABLE "CandidateApplyProfile" '
        'ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1'
    )


def downgrade() -> None:
    op.drop_column("CandidateApplyProfile", "version")
