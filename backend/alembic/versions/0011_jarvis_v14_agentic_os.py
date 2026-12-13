"""JARVIS v14 dual-plane owner ops tables, artifact sizeBytes, role isolation.

Revision ID: 0011_jarvis_v14_agentic_os
Revises: 0010_jarvis_v13_agentic_os
Create Date: 2026-12-14
"""

from __future__ import annotations

from alembic import op

revision = "0011_jarvis_v14_agentic_os"
down_revision = "0010_jarvis_v13_agentic_os"
branch_labels = None
depends_on = None

OWNER_ONLY_TABLES = (
    "OwnerDashboardConfig",
    "OwnerOpsSkill",
    "OwnerOpsArtifact",
)


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE "JarvisArtifact"
          ADD COLUMN IF NOT EXISTS "sizeBytes" INTEGER NOT NULL DEFAULT 0;

        CREATE TABLE IF NOT EXISTS "OwnerDashboardConfig" (
          "id" TEXT PRIMARY KEY DEFAULT 'singleton',
          "ownerHqLayoutJson" JSONB,
          "pinnedOpsAppsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "OwnerOpsSkill" (
          "id" TEXT PRIMARY KEY,
          "slug" TEXT NOT NULL UNIQUE,
          "name" TEXT NOT NULL,
          "description" TEXT NOT NULL,
          "vaultPath" TEXT NOT NULL,
          "defaultModel" TEXT NOT NULL DEFAULT 'auto',
          "defaultEffort" TEXT NOT NULL DEFAULT 'medium',
          "outputKind" TEXT NOT NULL DEFAULT 'markdown',
          "isPinnedToDeck" BOOLEAN NOT NULL DEFAULT true,
          "lastRunAt" TIMESTAMPTZ,
          "lastRunStatus" TEXT,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "OwnerOpsArtifact" (
          "id" TEXT PRIMARY KEY,
          "title" TEXT NOT NULL,
          "kind" TEXT NOT NULL,
          "sourceSlug" TEXT,
          "summary" TEXT,
          "contentText" TEXT,
          "b2ObjectKey" TEXT,
          "isPinnedApp" BOOLEAN NOT NULL DEFAULT false,
          "isArchived" BOOLEAN NOT NULL DEFAULT false,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "OwnerOpsArtifact_isArchived_createdAt_idx"
          ON "OwnerOpsArtifact" ("isArchived", "createdAt" DESC);

        INSERT INTO "OwnerDashboardConfig" ("id") VALUES ('singleton')
        ON CONFLICT ("id") DO NOTHING;
        """
    )

    for tbl in OWNER_ONLY_TABLES:
        op.execute(
            f"""
            REVOKE ALL ON TABLE "{tbl}" FROM jarvis_app;
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "{tbl}" TO jarvis_owner_ops;
            """
        )


def downgrade() -> None:
    for tbl in reversed(OWNER_ONLY_TABLES):
        op.execute(f'REVOKE ALL ON TABLE "{tbl}" FROM jarvis_owner_ops;')
    op.execute(
        """
        DROP TABLE IF EXISTS "OwnerOpsArtifact";
        DROP TABLE IF EXISTS "OwnerOpsSkill";
        DROP TABLE IF EXISTS "OwnerDashboardConfig";
        ALTER TABLE "JarvisArtifact" DROP COLUMN IF EXISTS "sizeBytes";
        """
    )
