"""Add M3 OnboardingDraft table and JarvisSettings behavior preference columns.

Revision ID: 0004_jarvis_v12_m3_onboarding
Revises: 0003_jarvis_v12_m1_browser
Create Date: 2026-12-09
"""

from __future__ import annotations

from alembic import op

revision = "0004_jarvis_v12_m3_onboarding"
down_revision = "0003_jarvis_v12_m1_browser"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. Additive columns on JarvisSettings (all safe with IF NOT EXISTS)
    op.execute(
        """
        ALTER TABLE "JarvisSettings"
            ADD COLUMN IF NOT EXISTS "aiKeyMode"             TEXT NOT NULL DEFAULT 'byok',
            ADD COLUMN IF NOT EXISTS "behaviorStyleTone"     TEXT NOT NULL DEFAULT 'efficient',
            ADD COLUMN IF NOT EXISTS "behaviorWarmth"        TEXT NOT NULL DEFAULT 'default',
            ADD COLUMN IF NOT EXISTS "behaviorEnthusiasm"    TEXT NOT NULL DEFAULT 'default',
            ADD COLUMN IF NOT EXISTS "behaviorEmoji"         TEXT NOT NULL DEFAULT 'default',
            ADD COLUMN IF NOT EXISTS "behaviorVisualAnswers" TEXT NOT NULL DEFAULT 'default',
            ADD COLUMN IF NOT EXISTS "behaviorHeadersLists"  TEXT NOT NULL DEFAULT 'default';
        """
    )

    # 2. New OnboardingDraft table — persistent 5-stage wizard draft
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "OnboardingDraft" (
            "id"                TEXT        NOT NULL,
            "userId"            TEXT        NOT NULL,
            "currentStage"      INTEGER     NOT NULL DEFAULT 1,
            "keysVerifiedJson"  JSONB       NOT NULL DEFAULT '{}',
            "behaviorPrefsJson" JSONB       NOT NULL DEFAULT '{}',
            "jobPrefsJson"      JSONB       NOT NULL DEFAULT '{}',
            "lifeSetupJson"     JSONB       NOT NULL DEFAULT '{}',
            "updatedAt"         TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT "OnboardingDraft_pkey" PRIMARY KEY ("id")
        );
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS "OnboardingDraft_userId_key"
            ON "OnboardingDraft" ("userId");
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS "OnboardingDraft_userId_idx"
            ON "OnboardingDraft" ("userId");
        """
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS "OnboardingDraft";')
    op.execute(
        """
        ALTER TABLE "JarvisSettings"
            DROP COLUMN IF EXISTS "behaviorHeadersLists",
            DROP COLUMN IF EXISTS "behaviorVisualAnswers",
            DROP COLUMN IF EXISTS "behaviorEmoji",
            DROP COLUMN IF EXISTS "behaviorEnthusiasm",
            DROP COLUMN IF EXISTS "behaviorWarmth",
            DROP COLUMN IF EXISTS "behaviorStyleTone",
            DROP COLUMN IF EXISTS "aiKeyMode";
        """
    )
