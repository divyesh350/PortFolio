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
        DROP TABLE IF EXISTS "ProviderSecret";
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
