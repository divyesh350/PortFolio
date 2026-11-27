-- Migration: 20261128000000_jarvis_v6_b2_inngest_training.sql
-- Description: Additive JARVIS v6 schema updates:
--              - New TrainingArtifact model for compiled Master Dossier, SFT JSONL & DPO pairs
--              - Nullable ResumeDocument.fileBytes + ResumeDocument.b2ObjectKey
--              - JobApplication.proofB2Key (retaining proofScreenshotBase64 for dual-read)
--              - KnowledgeEmbedding.b2ObjectKey + KnowledgeEmbedding.ingestStatus
--              - CronRunLog.engine ("qstash" | "inngest" | "manual")
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-11-28

-- UP
CREATE TABLE IF NOT EXISTS "TrainingArtifact" (
  "id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "dossierB2Key" TEXT,
  "sftB2Key" TEXT,
  "dpoB2Key" TEXT,
  "dossierTokenCount" INTEGER NOT NULL,
  "sftExampleCount" INTEGER NOT NULL,
  "dpoPairCount" INTEGER NOT NULL,
  "dossierText" TEXT NOT NULL,
  "isLatest" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TrainingArtifact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TrainingArtifact_version_key"
  ON "TrainingArtifact"("version");

CREATE INDEX IF NOT EXISTS "TrainingArtifact_isLatest_idx"
  ON "TrainingArtifact"("isLatest");

ALTER TABLE "ResumeDocument"
  ALTER COLUMN "fileBytes" DROP NOT NULL;

ALTER TABLE "ResumeDocument"
  ADD COLUMN IF NOT EXISTS "b2ObjectKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "ResumeDocument_b2ObjectKey_key"
  ON "ResumeDocument"("b2ObjectKey");

ALTER TABLE "JobApplication"
  ADD COLUMN IF NOT EXISTS "proofB2Key" TEXT;

ALTER TABLE "KnowledgeEmbedding"
  ADD COLUMN IF NOT EXISTS "b2ObjectKey" TEXT,
  ADD COLUMN IF NOT EXISTS "ingestStatus" TEXT NOT NULL DEFAULT 'ready';

ALTER TABLE "CronRunLog"
  ADD COLUMN IF NOT EXISTS "engine" TEXT NOT NULL DEFAULT 'qstash';

-- DOWN
-- ALTER TABLE "CronRunLog" DROP COLUMN IF EXISTS "engine";
-- ALTER TABLE "KnowledgeEmbedding"
--   DROP COLUMN IF EXISTS "ingestStatus",
--   DROP COLUMN IF EXISTS "b2ObjectKey";
-- ALTER TABLE "JobApplication" DROP COLUMN IF EXISTS "proofB2Key";
-- DROP INDEX IF EXISTS "ResumeDocument_b2ObjectKey_key";
-- ALTER TABLE "ResumeDocument" DROP COLUMN IF EXISTS "b2ObjectKey";
-- DROP INDEX IF EXISTS "TrainingArtifact_isLatest_idx";
-- DROP INDEX IF EXISTS "TrainingArtifact_version_key";
-- DROP TABLE IF EXISTS "TrainingArtifact";
