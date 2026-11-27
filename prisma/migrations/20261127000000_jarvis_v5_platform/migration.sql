-- Migration: 20261127000000_jarvis_v5_platform.sql
-- Description: Additive v5 schema additions for ResumeDocument, CronRunLog, PersonaRule,
--              AgentFeedback, ScheduleWindow/Reminder pause & rationale, KnowledgeEmbedding
--              public/source tagging, JobApplication ATS runner fields, and JarvisSettings configs.
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-11-27

-- UP
CREATE TABLE IF NOT EXISTS "ResumeDocument" (
  "id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL DEFAULT 'application/pdf',
  "fileSize" INTEGER NOT NULL,
  "fileBytes" BYTEA NOT NULL,
  "parsedJson" JSONB NOT NULL,
  "summaryText" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ResumeDocument_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ResumeDocument_version_key"
  ON "ResumeDocument"("version");

CREATE INDEX IF NOT EXISTS "ResumeDocument_isActive_idx"
  ON "ResumeDocument"("isActive");

CREATE TABLE IF NOT EXISTS "CronRunLog" (
  "id" TEXT NOT NULL,
  "jobKey" TEXT NOT NULL,
  "jobKind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "summary" TEXT,
  "latencyMs" INTEGER,
  "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "CronRunLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CronRunLog_jobKey_ranAt_idx"
  ON "CronRunLog"("jobKey", "ranAt" DESC);

CREATE TABLE IF NOT EXISTS "PersonaRule" (
  "id" TEXT NOT NULL,
  "ruleText" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'global',
  "sourceMessageId" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "supersededById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "PersonaRule_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PersonaRule_isActive_scope_idx"
  ON "PersonaRule"("isActive", "scope");

CREATE TABLE IF NOT EXISTS "AgentFeedback" (
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "agentName" TEXT NOT NULL,
  "rating" INTEGER NOT NULL,
  "correction" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AgentFeedback_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AgentFeedback_agentName_rating_createdAt_idx"
  ON "AgentFeedback"("agentName", "rating", "createdAt" DESC);

ALTER TABLE "ScheduleWindow"
  ADD COLUMN IF NOT EXISTS "isPaused" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "rationale" TEXT,
  ADD COLUMN IF NOT EXISTS "lastRunAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastRunStatus" TEXT;

ALTER TABLE "Reminder"
  ADD COLUMN IF NOT EXISTS "isPaused" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "rationale" TEXT;

ALTER TABLE "KnowledgeEmbedding"
  ADD COLUMN IF NOT EXISTS "title" TEXT,
  ADD COLUMN IF NOT EXISTS "sourceType" TEXT NOT NULL DEFAULT 'chat',
  ADD COLUMN IF NOT EXISTS "sourceRef" TEXT,
  ADD COLUMN IF NOT EXISTS "isPublic" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "KnowledgeEmbedding_isPublic_isActive_idx"
  ON "KnowledgeEmbedding"("isPublic", "isActive");

ALTER TABLE "JobApplication"
  ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "urlHash" TEXT,
  ADD COLUMN IF NOT EXISTS "atsPlatform" TEXT,
  ADD COLUMN IF NOT EXISTS "location" TEXT,
  ADD COLUMN IF NOT EXISTS "compensationText" TEXT,
  ADD COLUMN IF NOT EXISTS "matchScore" INTEGER,
  ADD COLUMN IF NOT EXISTS "jdSummary" TEXT,
  ADD COLUMN IF NOT EXISTS "draftAnswersJson" JSONB,
  ADD COLUMN IF NOT EXISTS "prepKitJson" JSONB,
  ADD COLUMN IF NOT EXISTS "applyStatus" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS "applyNotes" TEXT,
  ADD COLUMN IF NOT EXISTS "proofScreenshotBase64" TEXT,
  ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "JobApplication_urlHash_key"
  ON "JobApplication"("urlHash");

CREATE INDEX IF NOT EXISTS "JobApplication_applyStatus_matchScore_idx"
  ON "JobApplication"("applyStatus", "matchScore");

ALTER TABLE "JarvisSettings"
  ADD COLUMN IF NOT EXISTS "systemJobStates" JSONB,
  ADD COLUMN IF NOT EXISTS "jobScoutConfig" JSONB;

-- DOWN
-- ALTER TABLE "JarvisSettings" DROP COLUMN IF EXISTS "jobScoutConfig", DROP COLUMN IF EXISTS "systemJobStates";
-- DROP INDEX IF EXISTS "JobApplication_applyStatus_matchScore_idx";
-- DROP INDEX IF EXISTS "JobApplication_urlHash_key";
-- ALTER TABLE "JobApplication"
--   DROP COLUMN IF EXISTS "submittedAt",
--   DROP COLUMN IF EXISTS "proofScreenshotBase64",
--   DROP COLUMN IF EXISTS "applyNotes",
--   DROP COLUMN IF EXISTS "applyStatus",
--   DROP COLUMN IF EXISTS "prepKitJson",
--   DROP COLUMN IF EXISTS "draftAnswersJson",
--   DROP COLUMN IF EXISTS "jdSummary",
--   DROP COLUMN IF EXISTS "matchScore",
--   DROP COLUMN IF EXISTS "compensationText",
--   DROP COLUMN IF EXISTS "location",
--   DROP COLUMN IF EXISTS "atsPlatform",
--   DROP COLUMN IF EXISTS "urlHash",
--   DROP COLUMN IF EXISTS "sourceUrl";
-- DROP INDEX IF EXISTS "KnowledgeEmbedding_isPublic_isActive_idx";
-- ALTER TABLE "KnowledgeEmbedding"
--   DROP COLUMN IF EXISTS "isPublic",
--   DROP COLUMN IF EXISTS "sourceRef",
--   DROP COLUMN IF EXISTS "sourceType",
--   DROP COLUMN IF EXISTS "title";
-- ALTER TABLE "Reminder" DROP COLUMN IF EXISTS "rationale", DROP COLUMN IF EXISTS "isPaused";
-- ALTER TABLE "ScheduleWindow"
--   DROP COLUMN IF EXISTS "lastRunStatus",
--   DROP COLUMN IF EXISTS "lastRunAt",
--   DROP COLUMN IF EXISTS "rationale",
--   DROP COLUMN IF EXISTS "isPaused";
-- DROP TABLE IF EXISTS "AgentFeedback";
-- DROP TABLE IF EXISTS "PersonaRule";
-- DROP TABLE IF EXISTS "CronRunLog";
-- DROP TABLE IF EXISTS "ResumeDocument";
