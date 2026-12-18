"""Persist the outcome of each approval.

Revision ID: 0018_approval_receipts
Revises: 17
"""

from alembic import op

revision = "0018_approval_receipts"
down_revision = "17"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute('ALTER TABLE "JarvisProposal" ADD COLUMN IF NOT EXISTS "executionReceipt" JSONB')


def downgrade() -> None:
    op.drop_column("JarvisProposal", "executionReceipt")
