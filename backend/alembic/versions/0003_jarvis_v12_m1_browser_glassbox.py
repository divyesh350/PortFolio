"""Add M1 BrowserSession.sessionKind/targetUrl and JarvisSettings.browserLaunchDefault.

Revision ID: 0003_jarvis_v12_m1_browser
Revises: 0002_jarvis_assistant_name
Create Date: 2026-12-09
"""

from __future__ import annotations

from alembic import op

revision = "0003_jarvis_v12_m1_browser"
down_revision = "0002_jarvis_assistant_name"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE "JarvisSettings"
            ADD COLUMN IF NOT EXISTS "browserLaunchDefault" TEXT NOT NULL DEFAULT 'ask';
        """
    )
    op.execute(
        """
        ALTER TABLE "BrowserSession"
            ADD COLUMN IF NOT EXISTS "sessionKind" TEXT NOT NULL DEFAULT 'general',
            ADD COLUMN IF NOT EXISTS "targetUrl" TEXT;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE "BrowserSession"
            DROP COLUMN IF EXISTS "targetUrl",
            DROP COLUMN IF EXISTS "sessionKind";
        """
    )
    op.execute(
        """
        ALTER TABLE "JarvisSettings"
            DROP COLUMN IF EXISTS "browserLaunchDefault";
        """
    )
