"""Add JarvisSettings.assistantName column.

Revision ID: 0002_jarvis_assistant_name
Revises: 0001_jarvis_v11
Create Date: 2026-12-08
"""

from __future__ import annotations

from alembic import op

revision = "0002_jarvis_assistant_name"
down_revision = "0001_jarvis_v11"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE "JarvisSettings"
            ADD COLUMN IF NOT EXISTS "assistantName" TEXT NOT NULL DEFAULT 'JARVIS';
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE "JarvisSettings"
            DROP COLUMN IF EXISTS "assistantName";
        """
    )
