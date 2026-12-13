"""JARVIS v15 flagship OS — tokens, wiki sync, live voice, terminal sandbox metadata.

Revision ID: 0012_jarvis_v15_flagship_os
Revises: 0011_jarvis_v14_agentic_os
Create Date: 2026-12-15
"""

from __future__ import annotations

from alembic import op

revision = "0012_jarvis_v15_flagship_os"
down_revision = "0011_jarvis_v14_agentic_os"
branch_labels = None
depends_on = None

V15_TENANT_TABLES = (
    "JarvisApiToken",
    "WikiSourceSync",
    "LiveVoiceSession",
)

OWNER_ONLY_TABLES = ("OwnerTerminalSession",)

# Migration lint anchors (FORCE RLS):
# ALTER TABLE "JarvisApiToken" FORCE ROW LEVEL SECURITY
# ALTER TABLE "WikiSourceSync" FORCE ROW LEVEL SECURITY
# ALTER TABLE "LiveVoiceSession" FORCE ROW LEVEL SECURITY
# ALTER TABLE "JarvisApiToken" ENABLE ROW LEVEL SECURITY


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE "JarvisSettings"
          ADD COLUMN IF NOT EXISTS "voiceEngineMode" TEXT NOT NULL DEFAULT 'classic',
          ADD COLUMN IF NOT EXISTS "liveVoiceStandbySec" INTEGER NOT NULL DEFAULT 25,
          ADD COLUMN IF NOT EXISTS "runtimePreset" TEXT NOT NULL DEFAULT 'auto',
          ADD COLUMN IF NOT EXISTS "wikiAutoCompileEnabled" BOOLEAN NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS "tier1FastReadsEnabled" BOOLEAN NOT NULL DEFAULT true;

        ALTER TABLE "JarvisSkill"
          ADD COLUMN IF NOT EXISTS "lifecycleStage" TEXT NOT NULL DEFAULT 'testing',
          ADD COLUMN IF NOT EXISTS "testSuccessCount" INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "testFixCount" INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "lastTestedAt" TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS "discoveredFrom" TEXT;

        CREATE TABLE IF NOT EXISTS "JarvisApiToken" (
          "id" TEXT PRIMARY KEY,
          "tenantId" TEXT NOT NULL DEFAULT 'default',
          "name" TEXT NOT NULL,
          "tokenPrefix" TEXT NOT NULL,
          "tokenHash" TEXT NOT NULL UNIQUE,
          "scopesJson" JSONB NOT NULL DEFAULT '["chat:rw","skills:run","artifacts:read","voice:live"]'::jsonb,
          "lastUsedAt" TIMESTAMPTZ,
          "expiresAt" TIMESTAMPTZ,
          "revokedAt" TIMESTAMPTZ,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "JarvisApiToken_tenantId_revokedAt_idx"
          ON "JarvisApiToken" ("tenantId", "revokedAt");

        CREATE TABLE IF NOT EXISTS "WikiSourceSync" (
          "id" TEXT PRIMARY KEY,
          "tenantId" TEXT NOT NULL DEFAULT 'default',
          "rawVaultPath" TEXT NOT NULL,
          "contentSha256" TEXT NOT NULL,
          "targetWikiPath" TEXT,
          "status" TEXT NOT NULL DEFAULT 'pending',
          "lastError" TEXT,
          "compiledAt" TIMESTAMPTZ,
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS "WikiSourceSync_tenantId_rawVaultPath_key"
          ON "WikiSourceSync" ("tenantId", "rawVaultPath");
        CREATE INDEX IF NOT EXISTS "WikiSourceSync_tenantId_status_idx"
          ON "WikiSourceSync" ("tenantId", "status");

        CREATE TABLE IF NOT EXISTS "LiveVoiceSession" (
          "id" TEXT PRIMARY KEY,
          "tenantId" TEXT NOT NULL DEFAULT 'default',
          "provider" TEXT NOT NULL,
          "ttsEngine" TEXT NOT NULL,
          "activeDurationSec" INTEGER NOT NULL DEFAULT 0,
          "standbyDurationSec" INTEGER NOT NULL DEFAULT 0,
          "inputAudioTokens" INTEGER NOT NULL DEFAULT 0,
          "outputAudioTokens" INTEGER NOT NULL DEFAULT 0,
          "estimatedCostMicros" INTEGER NOT NULL DEFAULT 0,
          "uiCommandsCount" INTEGER NOT NULL DEFAULT 0,
          "toolDelegations" INTEGER NOT NULL DEFAULT 0,
          "startedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "endedAt" TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS "LiveVoiceSession_tenantId_startedAt_idx"
          ON "LiveVoiceSession" ("tenantId", "startedAt" DESC);

        CREATE TABLE IF NOT EXISTS "OwnerTerminalSession" (
          "id" TEXT PRIMARY KEY,
          "tmuxName" TEXT NOT NULL UNIQUE,
          "preset" TEXT NOT NULL,
          "status" TEXT NOT NULL DEFAULT 'active',
          "lastActivityAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "closedAt" TIMESTAMPTZ
        );
        """
    )

    for tbl in V15_TENANT_TABLES:
        op.execute(f'ALTER TABLE "{tbl}" ENABLE ROW LEVEL SECURITY;')
        op.execute(f'ALTER TABLE "{tbl}" FORCE ROW LEVEL SECURITY;')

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
        DROP TABLE IF EXISTS "OwnerTerminalSession";
        DROP TABLE IF EXISTS "LiveVoiceSession";
        DROP TABLE IF EXISTS "WikiSourceSync";
        DROP TABLE IF EXISTS "JarvisApiToken";

        ALTER TABLE "JarvisSkill"
          DROP COLUMN IF EXISTS "discoveredFrom",
          DROP COLUMN IF EXISTS "lastTestedAt",
          DROP COLUMN IF EXISTS "testFixCount",
          DROP COLUMN IF EXISTS "testSuccessCount",
          DROP COLUMN IF EXISTS "lifecycleStage";

        ALTER TABLE "JarvisSettings"
          DROP COLUMN IF EXISTS "tier1FastReadsEnabled",
          DROP COLUMN IF EXISTS "wikiAutoCompileEnabled",
          DROP COLUMN IF EXISTS "runtimePreset",
          DROP COLUMN IF EXISTS "liveVoiceStandbySec",
          DROP COLUMN IF EXISTS "voiceEngineMode";
        """
    )
    for tbl in V15_TENANT_TABLES:
        op.execute(f'ALTER TABLE "{tbl}" NO FORCE ROW LEVEL SECURITY;')
