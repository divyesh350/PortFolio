"""JARVIS v16 multi-agent OS, API key vault, Gmail triage, project obsidian links, candidate profile.

Revision ID: 0014_jarvis_v16_multiagent_vault
Revises: 0013_neural_core_telemetry
Create Date: 2026-12-15
"""

from __future__ import annotations

from alembic import op

revision = "0014_jarvis_v16_multiagent_vault"
down_revision = "0013_neural_core_telemetry"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE "WorkspaceProject"
          ADD COLUMN IF NOT EXISTS "obsidianPath" TEXT;

        ALTER TABLE "JarvisSettings"
          ADD COLUMN IF NOT EXISTS "llmRotationPolicy" TEXT NOT NULL DEFAULT 'free_first_best',
          ADD COLUMN IF NOT EXISTS "agentModelOverrides" JSONB,
          ADD COLUMN IF NOT EXISTS "gmailMonitorEnabled" BOOLEAN NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS "gmailPollMinutes" INTEGER NOT NULL DEFAULT 15,
          ADD COLUMN IF NOT EXISTS "requireApprovalForCrud" BOOLEAN NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS "defaultBrowserProvider" TEXT NOT NULL DEFAULT 'ask';

        CREATE TABLE IF NOT EXISTS "ProviderSecret" (
          "id" TEXT PRIMARY KEY,
          "keyName" TEXT NOT NULL UNIQUE,
          "category" TEXT NOT NULL,
          "label" TEXT NOT NULL,
          "encryptedValue" TEXT NOT NULL,
          "iv" TEXT NOT NULL,
          "authTag" TEXT NOT NULL,
          "lastFour" TEXT NOT NULL,
          "isActive" BOOLEAN NOT NULL DEFAULT true,
          "lastTestedAt" TIMESTAMPTZ,
          "lastTestStatus" TEXT,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "keyName" TEXT;
        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "category" TEXT;
        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "label" TEXT;
        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "encryptedValue" TEXT;
        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true;
        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "lastTestedAt" TIMESTAMPTZ;
        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "lastTestStatus" TEXT;

        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'ProviderSecret' AND column_name = 'provider'
          ) THEN
            EXECUTE $upd$
              UPDATE "ProviderSecret"
              SET
                "keyName" = COALESCE("keyName", "provider"),
                "label" = COALESCE("label", "provider"),
                "category" = COALESCE("category", 'legacy')
            $upd$;
          END IF;
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'ProviderSecret' AND column_name = 'ciphertext'
          ) THEN
            EXECUTE $upd$
              UPDATE "ProviderSecret"
              SET "encryptedValue" = COALESCE("encryptedValue", "ciphertext")
            $upd$;
          END IF;
        END $$;

        UPDATE "ProviderSecret" SET "keyName" = 'legacy-' || "id" WHERE "keyName" IS NULL;
        UPDATE "ProviderSecret"
        SET
          "category" = COALESCE("category", 'legacy'),
          "label" = COALESCE("label", "keyName"),
          "isActive" = COALESCE("isActive", true)
        WHERE "category" IS NULL OR "label" IS NULL OR "isActive" IS NULL;

        WITH ranked AS (
          SELECT "id", ROW_NUMBER() OVER (PARTITION BY "keyName" ORDER BY "createdAt", "id") AS rn
          FROM "ProviderSecret"
        )
        UPDATE "ProviderSecret" AS p
        SET "keyName" = p."keyName" || ':' || p."id"
        FROM ranked AS r
        WHERE p."id" = r."id" AND r.rn > 1;

        ALTER TABLE "ProviderSecret" ALTER COLUMN "keyName" SET NOT NULL;
        ALTER TABLE "ProviderSecret" ALTER COLUMN "category" SET NOT NULL;
        ALTER TABLE "ProviderSecret" ALTER COLUMN "label" SET NOT NULL;
        ALTER TABLE "ProviderSecret" ALTER COLUMN "encryptedValue" SET NOT NULL;
        ALTER TABLE "ProviderSecret" ALTER COLUMN "isActive" SET NOT NULL;
        ALTER TABLE "ProviderSecret" ALTER COLUMN "isActive" SET DEFAULT true;

        ALTER TABLE "ProviderSecret" DROP CONSTRAINT IF EXISTS "ProviderSecret_provider_key";
        ALTER TABLE "ProviderSecret" DROP CONSTRAINT IF EXISTS "ProviderSecret_tenantId_provider_key";
        DROP INDEX IF EXISTS "ProviderSecret_provider_key";
        DROP INDEX IF EXISTS "ProviderSecret_provider_idx";
        DROP INDEX IF EXISTS "ProviderSecret_tenantId_provider_key";
        ALTER TABLE "ProviderSecret" DROP COLUMN IF EXISTS "provider";
        ALTER TABLE "ProviderSecret" DROP COLUMN IF EXISTS "ciphertext";

        CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_keyName_key"
          ON "ProviderSecret" ("keyName");
        CREATE INDEX IF NOT EXISTS "ProviderSecret_category_idx"
          ON "ProviderSecret" ("category");

        CREATE TABLE IF NOT EXISTS "GoogleOAuthCredential" (
          "id" TEXT PRIMARY KEY,
          "email" TEXT NOT NULL UNIQUE,
          "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          "encryptedAccessToken" TEXT NOT NULL,
          "accessIv" TEXT NOT NULL,
          "accessTag" TEXT NOT NULL,
          "encryptedRefreshToken" TEXT,
          "refreshIv" TEXT,
          "refreshTag" TEXT,
          "expiresAt" TIMESTAMPTZ,
          "gmailHistoryId" TEXT,
          "lastGmailSyncAt" TIMESTAMPTZ,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "GmailTriageItem" (
          "id" TEXT PRIMARY KEY,
          "gmailMessageId" TEXT NOT NULL UNIQUE,
          "threadId" TEXT,
          "sender" TEXT NOT NULL,
          "subject" TEXT NOT NULL,
          "snippet" TEXT,
          "receivedAt" TIMESTAMPTZ NOT NULL,
          "urgency" TEXT NOT NULL DEFAULT 'fyi',
          "requiresAttention" BOOLEAN NOT NULL DEFAULT false,
          "aiSummary" TEXT,
          "suggestedAction" TEXT,
          "proposalId" TEXT,
          "status" TEXT NOT NULL DEFAULT 'unread',
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "GmailTriageItem_requiresAttention_status_receivedAt_idx"
          ON "GmailTriageItem" ("requiresAttention", "status", "receivedAt" DESC);

        CREATE TABLE IF NOT EXISTS "CandidateApplyProfile" (
          "id" TEXT PRIMARY KEY DEFAULT 'singleton',
          "fullName" TEXT NOT NULL DEFAULT '',
          "email" TEXT NOT NULL DEFAULT '',
          "phone" TEXT NOT NULL DEFAULT '',
          "location" TEXT NOT NULL DEFAULT '',
          "linkedinUrl" TEXT,
          "githubUrl" TEXT,
          "portfolioUrl" TEXT,
          "yearsExperience" INTEGER,
          "currentTitle" TEXT,
          "noticePeriod" TEXT,
          "expectedSalary" TEXT,
          "workAuthorization" TEXT,
          "customAnswersJson" JSONB,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP TABLE IF EXISTS "CandidateApplyProfile";
        DROP TABLE IF EXISTS "GmailTriageItem";
        DROP TABLE IF EXISTS "GoogleOAuthCredential";

        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "provider" TEXT;
        ALTER TABLE "ProviderSecret" ADD COLUMN IF NOT EXISTS "ciphertext" TEXT;
        UPDATE "ProviderSecret"
        SET
          "provider" = COALESCE("provider", "keyName"),
          "ciphertext" = COALESCE("ciphertext", "encryptedValue");
        ALTER TABLE "ProviderSecret" DROP CONSTRAINT IF EXISTS "ProviderSecret_keyName_key";
        DROP INDEX IF EXISTS "ProviderSecret_keyName_key";
        DROP INDEX IF EXISTS "ProviderSecret_category_idx";
        ALTER TABLE "ProviderSecret"
          DROP COLUMN IF EXISTS "keyName",
          DROP COLUMN IF EXISTS "category",
          DROP COLUMN IF EXISTS "label",
          DROP COLUMN IF EXISTS "encryptedValue",
          DROP COLUMN IF EXISTS "isActive",
          DROP COLUMN IF EXISTS "lastTestedAt",
          DROP COLUMN IF EXISTS "lastTestStatus";
        CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_provider_key"
          ON "ProviderSecret" ("provider");
        ALTER TABLE "JarvisSettings"
          DROP COLUMN IF EXISTS "defaultBrowserProvider",
          DROP COLUMN IF EXISTS "requireApprovalForCrud",
          DROP COLUMN IF EXISTS "gmailPollMinutes",
          DROP COLUMN IF EXISTS "gmailMonitorEnabled",
          DROP COLUMN IF EXISTS "agentModelOverrides",
          DROP COLUMN IF EXISTS "llmRotationPolicy";
        ALTER TABLE "WorkspaceProject"
          DROP COLUMN IF EXISTS "obsidianPath";
        """
    )
