"""JARVIS v13 Agentic OS — JarvisSkill, JarvisSkillRun, JarvisArtifact, settings columns.

Revision ID: 0010_jarvis_v13_agentic_os
Revises: 0009_support_telemetry
Create Date: 2026-12-13
"""

from __future__ import annotations

from alembic import op

revision = "0010_jarvis_v13_agentic_os"
down_revision = "0009_support_telemetry"
branch_labels = None
depends_on = None

V13_TENANT_TABLES = ("JarvisSkill", "JarvisSkillRun", "JarvisArtifact")

# Migration lint anchors (FORCE RLS table names for CI):
# ALTER TABLE "JarvisSkill" FORCE ROW LEVEL SECURITY
# ALTER TABLE "JarvisSkillRun" FORCE ROW LEVEL SECURITY
# ALTER TABLE "JarvisArtifact" FORCE ROW LEVEL SECURITY


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE "ScheduleWindow"
          ADD COLUMN IF NOT EXISTS "skillSlug" TEXT,
          ADD COLUMN IF NOT EXISTS "skillEffort" TEXT;

        ALTER TABLE "JarvisSettings"
          ADD COLUMN IF NOT EXISTS "commandCenterLayoutJson" JSONB,
          ADD COLUMN IF NOT EXISTS "dashboardTimezonesJson" JSONB NOT NULL
            DEFAULT '["Asia/Kolkata","UTC","America/Los_Angeles"]'::jsonb,
          ADD COLUMN IF NOT EXISTS "pinnedMicroAppsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS "vaultRouterEnabled" BOOLEAN NOT NULL DEFAULT true;

        CREATE TABLE IF NOT EXISTS "JarvisSkill" (
          "id" TEXT PRIMARY KEY,
          "tenantId" TEXT NOT NULL DEFAULT 'default',
          "slug" TEXT NOT NULL,
          "name" TEXT NOT NULL,
          "description" TEXT NOT NULL,
          "category" TEXT NOT NULL DEFAULT 'ops',
          "vaultPath" TEXT NOT NULL,
          "referenceFilesJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
          "defaultModel" TEXT NOT NULL DEFAULT 'auto',
          "defaultEffort" TEXT NOT NULL DEFAULT 'medium',
          "outputKind" TEXT NOT NULL DEFAULT 'markdown',
          "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
          "isPinnedToDeck" BOOLEAN NOT NULL DEFAULT true,
          "isSystemTemplate" BOOLEAN NOT NULL DEFAULT false,
          "lastRunAt" TIMESTAMPTZ,
          "lastRunStatus" TEXT,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS "JarvisSkill_tenantId_slug_key"
          ON "JarvisSkill" ("tenantId", "slug");
        CREATE INDEX IF NOT EXISTS "JarvisSkill_tenantId_isPinnedToDeck_idx"
          ON "JarvisSkill" ("tenantId", "isPinnedToDeck");

        CREATE TABLE IF NOT EXISTS "JarvisSkillRun" (
          "id" TEXT PRIMARY KEY,
          "tenantId" TEXT NOT NULL DEFAULT 'default',
          "skillId" TEXT NOT NULL REFERENCES "JarvisSkill"("id") ON DELETE CASCADE,
          "triggerSource" TEXT NOT NULL,
          "modelRequested" TEXT NOT NULL,
          "modelUsed" TEXT,
          "providerUsed" TEXT,
          "effortLevel" TEXT NOT NULL,
          "inputParamsJson" JSONB,
          "status" TEXT NOT NULL DEFAULT 'running',
          "summaryText" TEXT,
          "executionTrace" JSONB,
          "artifactId" TEXT,
          "errorDiagnostic" JSONB,
          "latencyMs" INTEGER,
          "totalTokens" INTEGER,
          "startedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "completedAt" TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS "JarvisSkillRun_tenantId_skillId_startedAt_idx"
          ON "JarvisSkillRun" ("tenantId", "skillId", "startedAt" DESC);

        CREATE TABLE IF NOT EXISTS "JarvisArtifact" (
          "id" TEXT PRIMARY KEY,
          "tenantId" TEXT NOT NULL DEFAULT 'default',
          "title" TEXT NOT NULL,
          "kind" TEXT NOT NULL,
          "sourceType" TEXT NOT NULL,
          "sourceRefId" TEXT,
          "tagsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
          "summary" TEXT,
          "contentText" TEXT,
          "b2ObjectKey" TEXT,
          "obsidianPath" TEXT,
          "isPinnedApp" BOOLEAN NOT NULL DEFAULT false,
          "isArchived" BOOLEAN NOT NULL DEFAULT false,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "JarvisArtifact_tenantId_isArchived_createdAt_idx"
          ON "JarvisArtifact" ("tenantId", "isArchived", "createdAt" DESC);
        CREATE INDEX IF NOT EXISTS "JarvisArtifact_tenantId_isPinnedApp_idx"
          ON "JarvisArtifact" ("tenantId", "isPinnedApp");
        """
    )

    for tbl in V13_TENANT_TABLES:
        op.execute(
            f"""
            ALTER TABLE "{tbl}" ENABLE ROW LEVEL SECURITY;
            ALTER TABLE "{tbl}" FORCE ROW LEVEL SECURITY;
            DROP POLICY IF EXISTS "tenant_isolation_policy" ON "{tbl}";
            CREATE POLICY "tenant_isolation_policy" ON "{tbl}"
                USING (
                    "tenantId" = COALESCE(
                        NULLIF(current_setting('app.current_tenant_id', true), ''),
                        'default'
                    )
                )
                WITH CHECK (
                    "tenantId" = COALESCE(
                        NULLIF(current_setting('app.current_tenant_id', true), ''),
                        'default'
                    )
                );
            """
        )


def downgrade() -> None:
    for tbl in reversed(V13_TENANT_TABLES):
        op.execute(
            f"""
            DROP POLICY IF EXISTS "tenant_isolation_policy" ON "{tbl}";
            ALTER TABLE "{tbl}" NO FORCE ROW LEVEL SECURITY;
            ALTER TABLE "{tbl}" DISABLE ROW LEVEL SECURITY;
            DROP TABLE IF EXISTS "{tbl}";
            """
        )

    op.execute(
        """
        ALTER TABLE "ScheduleWindow"
          DROP COLUMN IF EXISTS "skillSlug",
          DROP COLUMN IF EXISTS "skillEffort";
        ALTER TABLE "JarvisSettings"
          DROP COLUMN IF EXISTS "commandCenterLayoutJson",
          DROP COLUMN IF EXISTS "dashboardTimezonesJson",
          DROP COLUMN IF EXISTS "pinnedMicroAppsJson",
          DROP COLUMN IF EXISTS "vaultRouterEnabled";
        """
    )
