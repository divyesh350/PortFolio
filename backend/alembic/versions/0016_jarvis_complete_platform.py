"""JARVIS intelligence context, job pipeline & proactive notification settings.

Revision ID: 0016_jarvis_complete_platform
Revises: 0015_jarvis_chat_sessions
Create Date: 2026-12-17
"""

from __future__ import annotations

from alembic import op

revision = "0016_jarvis_complete_platform"
down_revision = "0015_jarvis_chat_sessions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "AppSettings" (
          "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'singleton',
          "assistantName" TEXT NOT NULL DEFAULT 'JARVIS',
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS "ObsidianNoteIndex" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "relative_path" TEXT NOT NULL UNIQUE,
          "folder" TEXT NOT NULL,
          "title" TEXT NOT NULL,
          "content_hash" TEXT NOT NULL,
          "frontmatter_json" JSONB,
          "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          "wikilinks" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          "is_public" BOOLEAN NOT NULL DEFAULT false,
          "chunk_count" INTEGER NOT NULL DEFAULT 0,
          "last_indexed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS "ObsidianNoteIndex_folder_idx" ON "ObsidianNoteIndex" ("folder");

        ALTER TABLE "BrowserSession"
          ADD COLUMN IF NOT EXISTS "obsidian_note_path" TEXT,
          ADD COLUMN IF NOT EXISTS "provider_used" TEXT;

        ALTER TABLE "JarvisTask"
          ADD COLUMN IF NOT EXISTS "google_task_id" TEXT UNIQUE,
          ADD COLUMN IF NOT EXISTS "google_task_list_id" TEXT,
          ADD COLUMN IF NOT EXISTS "google_etag" TEXT,
          ADD COLUMN IF NOT EXISTS "google_updated_at" TIMESTAMP(3),
          ADD COLUMN IF NOT EXISTS "sync_status" TEXT NOT NULL DEFAULT 'synced';

        ALTER TABLE "JarvisChatSession"
          ADD COLUMN IF NOT EXISTS "contextJson" JSONB;

        ALTER TABLE "JarvisSettings"
          ADD COLUMN IF NOT EXISTS "behaviorStyleTone" TEXT NOT NULL DEFAULT 'efficient',
          ADD COLUMN IF NOT EXISTS "behaviorWarmth" TEXT NOT NULL DEFAULT 'default',
          ADD COLUMN IF NOT EXISTS "behaviorEnthusiasm" TEXT NOT NULL DEFAULT 'default',
          ADD COLUMN IF NOT EXISTS "behaviorEmoji" TEXT NOT NULL DEFAULT 'default',
          ADD COLUMN IF NOT EXISTS "behaviorVisualAnswers" TEXT NOT NULL DEFAULT 'default',
          ADD COLUMN IF NOT EXISTS "behaviorHeadersLists" TEXT NOT NULL DEFAULT 'default',
          ADD COLUMN IF NOT EXISTS "primaryTimezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
          ADD COLUMN IF NOT EXISTS "quietHoursEnabled" BOOLEAN NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS "quietHoursStart" TEXT NOT NULL DEFAULT '22:00',
          ADD COLUMN IF NOT EXISTS "quietHoursEnd" TEXT NOT NULL DEFAULT '08:00',
          ADD COLUMN IF NOT EXISTS "proactiveBriefingEnabled" BOOLEAN NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS "proactiveBriefingTime" TEXT NOT NULL DEFAULT '08:30',
          ADD COLUMN IF NOT EXISTS "proactiveOverdueNudgeEnabled" BOOLEAN NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS "proactiveJobFollowupEnabled" BOOLEAN NOT NULL DEFAULT true,
          ADD COLUMN IF NOT EXISTS "proactiveTelegramEnabled" BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE "CandidateApplyProfile"
          ADD COLUMN IF NOT EXISTS "targetRoles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          ADD COLUMN IF NOT EXISTS "preferredLocations" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          ADD COLUMN IF NOT EXISTS "workModes" TEXT[] NOT NULL DEFAULT ARRAY['remote', 'hybrid', 'onsite']::TEXT[],
          ADD COLUMN IF NOT EXISTS "skills" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          ADD COLUMN IF NOT EXISTS "targetSalaryMin" INTEGER,
          ADD COLUMN IF NOT EXISTS "targetSalaryCurrency" TEXT NOT NULL DEFAULT 'INR';

        CREATE TABLE IF NOT EXISTS "JobApplication" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "company" TEXT NOT NULL,
          "role" TEXT NOT NULL,
          "source" TEXT NOT NULL DEFAULT 'discovery',
          "jobUrl" TEXT,
          "canonicalUrl" TEXT,
          "dedupeHash" TEXT,
          "location" TEXT,
          "workMode" TEXT,
          "salaryRange" TEXT,
          "matchScore" INTEGER NOT NULL DEFAULT 0,
          "matchReasonsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
          "descriptionSnippet" TEXT,
          "draftAnswersJson" JSONB,
          "coverNote" TEXT,
          "resumeVersion" INTEGER,
          "status" TEXT NOT NULL DEFAULT 'discovered',
          "browserSessionId" TEXT,
          "proposalId" TEXT,
          "appliedAt" TIMESTAMPTZ,
          "followUpAt" TIMESTAMPTZ,
          "lastFollowUpNotifiedAt" TIMESTAMPTZ,
          "notes" TEXT,
          "historyJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE "JobApplication"
          ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'discovery',
          ADD COLUMN IF NOT EXISTS "jobUrl" TEXT,
          ADD COLUMN IF NOT EXISTS "canonicalUrl" TEXT,
          ADD COLUMN IF NOT EXISTS "dedupeHash" TEXT,
          ADD COLUMN IF NOT EXISTS "location" TEXT,
          ADD COLUMN IF NOT EXISTS "workMode" TEXT,
          ADD COLUMN IF NOT EXISTS "salaryRange" TEXT,
          ADD COLUMN IF NOT EXISTS "matchScore" INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "matchReasonsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS "descriptionSnippet" TEXT,
          ADD COLUMN IF NOT EXISTS "draftAnswersJson" JSONB,
          ADD COLUMN IF NOT EXISTS "coverNote" TEXT,
          ADD COLUMN IF NOT EXISTS "resumeVersion" INTEGER,
          ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'discovered',
          ADD COLUMN IF NOT EXISTS "browserSessionId" TEXT,
          ADD COLUMN IF NOT EXISTS "proposalId" TEXT,
          ADD COLUMN IF NOT EXISTS "appliedAt" TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS "followUpAt" TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS "lastFollowUpNotifiedAt" TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS "notes" TEXT,
          ADD COLUMN IF NOT EXISTS "historyJson" JSONB NOT NULL DEFAULT '[]'::jsonb;

        UPDATE "JobApplication"
        SET "dedupeHash" = COALESCE("dedupeHash", md5("id" || COALESCE("company", '') || COALESCE("role", '')))
        WHERE "dedupeHash" IS NULL;

        UPDATE "JobApplication"
        SET "matchScore" = 0
        WHERE "matchScore" IS NULL;

        ALTER TABLE "JobApplication"
          ALTER COLUMN "dedupeHash" SET NOT NULL,
          ALTER COLUMN "matchScore" SET DEFAULT 0,
          ALTER COLUMN "matchScore" SET NOT NULL;

        CREATE UNIQUE INDEX IF NOT EXISTS "JobApplication_dedupeHash_key"
          ON "JobApplication" ("dedupeHash");
        CREATE INDEX IF NOT EXISTS "JobApplication_status_updatedAt_idx"
          ON "JobApplication" ("status", "updatedAt" DESC);
        CREATE INDEX IF NOT EXISTS "JobApplication_matchScore_createdAt_idx"
          ON "JobApplication" ("matchScore" DESC, "createdAt" DESC);
        CREATE INDEX IF NOT EXISTS "JobApplication_followUpAt_idx"
          ON "JobApplication" ("followUpAt");
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP INDEX IF EXISTS "JobApplication_followUpAt_idx";
        DROP INDEX IF EXISTS "JobApplication_matchScore_createdAt_idx";
        DROP INDEX IF EXISTS "JobApplication_status_updatedAt_idx";
        DROP INDEX IF EXISTS "JobApplication_dedupeHash_key";

        ALTER TABLE "JobApplication"
          DROP COLUMN IF EXISTS "historyJson",
          DROP COLUMN IF EXISTS "lastFollowUpNotifiedAt",
          DROP COLUMN IF EXISTS "followUpAt",
          DROP COLUMN IF EXISTS "proposalId",
          DROP COLUMN IF EXISTS "browserSessionId",
          DROP COLUMN IF EXISTS "resumeVersion",
          DROP COLUMN IF EXISTS "coverNote",
          DROP COLUMN IF EXISTS "descriptionSnippet",
          DROP COLUMN IF EXISTS "matchReasonsJson",
          DROP COLUMN IF EXISTS "salaryRange",
          DROP COLUMN IF EXISTS "workMode",
          DROP COLUMN IF EXISTS "dedupeHash",
          DROP COLUMN IF EXISTS "canonicalUrl",
          DROP COLUMN IF EXISTS "jobUrl",
          DROP COLUMN IF EXISTS "source";

        ALTER TABLE "CandidateApplyProfile"
          DROP COLUMN IF EXISTS "targetSalaryCurrency",
          DROP COLUMN IF EXISTS "targetSalaryMin",
          DROP COLUMN IF EXISTS "skills",
          DROP COLUMN IF EXISTS "workModes",
          DROP COLUMN IF EXISTS "preferredLocations",
          DROP COLUMN IF EXISTS "targetRoles";

        ALTER TABLE "JarvisSettings"
          DROP COLUMN IF EXISTS "proactiveTelegramEnabled",
          DROP COLUMN IF EXISTS "proactiveJobFollowupEnabled",
          DROP COLUMN IF EXISTS "proactiveOverdueNudgeEnabled",
          DROP COLUMN IF EXISTS "proactiveBriefingTime",
          DROP COLUMN IF EXISTS "proactiveBriefingEnabled",
          DROP COLUMN IF EXISTS "quietHoursEnd",
          DROP COLUMN IF EXISTS "quietHoursStart",
          DROP COLUMN IF EXISTS "quietHoursEnabled",
          DROP COLUMN IF EXISTS "primaryTimezone";

        ALTER TABLE "JarvisChatSession"
          DROP COLUMN IF EXISTS "contextJson";
        """
    )
