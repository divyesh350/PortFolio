-- Migration: 20261202000000_jarvis_v9_phase0_reliability.sql
-- Description: Additive JARVIS v9 Phase 0-2 schema additions:
--              - MemoryKind enum and KnowledgeEmbedding hygiene/title/entityKey/expiry columns
--              - Project & Experience externalKey and content/highlights hashes for resume diff & dedupe
--              - VoiceTwin table for gender/locale-validated Murf -> Edge failover
--              - LlmUsageLog.errorKind for structured error breakdown
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-12-02

-- UP
DO $$
BEGIN
  CREATE TYPE "MemoryKind" AS ENUM ('fact', 'preference', 'goal', 'state');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Project"
  ADD COLUMN IF NOT EXISTS "externalKey" TEXT,
  ADD COLUMN IF NOT EXISTS "contentHash" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Project_externalKey_key"
  ON "Project"("externalKey");

ALTER TABLE "Experience"
  ADD COLUMN IF NOT EXISTS "externalKey" TEXT,
  ADD COLUMN IF NOT EXISTS "highlightsHash" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Experience_externalKey_key"
  ON "Experience"("externalKey");

ALTER TABLE "KnowledgeEmbedding"
  ADD COLUMN IF NOT EXISTS "autoTitle" TEXT,
  ADD COLUMN IF NOT EXISTS "kind" "MemoryKind" NOT NULL DEFAULT 'fact',
  ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "entityKey" TEXT;

CREATE INDEX IF NOT EXISTS "KnowledgeEmbedding_isActive_kind_expiresAt_idx"
  ON "KnowledgeEmbedding"("isActive", "kind", "expiresAt");

CREATE INDEX IF NOT EXISTS "KnowledgeEmbedding_entityKey_idx"
  ON "KnowledgeEmbedding"("entityKey");

ALTER TABLE "LlmUsageLog"
  ADD COLUMN IF NOT EXISTS "errorKind" TEXT;

CREATE INDEX IF NOT EXISTS "LlmUsageLog_provider_errorKind_createdAt_idx"
  ON "LlmUsageLog"("provider", "errorKind", "createdAt");

CREATE TABLE IF NOT EXISTS "VoiceTwin" (
  "murfVoiceId" TEXT NOT NULL,
  "edgeVoiceId" TEXT NOT NULL,
  "gender" TEXT NOT NULL,
  "locale" TEXT NOT NULL,

  CONSTRAINT "VoiceTwin_pkey" PRIMARY KEY ("murfVoiceId")
);

-- DOWN
-- DROP TABLE IF EXISTS "VoiceTwin";
-- DROP INDEX IF EXISTS "LlmUsageLog_provider_errorKind_createdAt_idx";
-- ALTER TABLE "LlmUsageLog" DROP COLUMN IF EXISTS "errorKind";
-- DROP INDEX IF EXISTS "KnowledgeEmbedding_entityKey_idx";
-- DROP INDEX IF EXISTS "KnowledgeEmbedding_isActive_kind_expiresAt_idx";
-- ALTER TABLE "KnowledgeEmbedding"
--   DROP COLUMN IF EXISTS "entityKey",
--   DROP COLUMN IF EXISTS "expiresAt",
--   DROP COLUMN IF EXISTS "kind",
--   DROP COLUMN IF EXISTS "autoTitle";
-- DROP INDEX IF EXISTS "Experience_externalKey_key";
-- ALTER TABLE "Experience"
--   DROP COLUMN IF EXISTS "highlightsHash",
--   DROP COLUMN IF EXISTS "externalKey";
-- DROP INDEX IF EXISTS "Project_externalKey_key";
-- ALTER TABLE "Project"
--   DROP COLUMN IF EXISTS "contentHash",
--   DROP COLUMN IF EXISTS "externalKey";
-- DROP TYPE IF EXISTS "MemoryKind";
