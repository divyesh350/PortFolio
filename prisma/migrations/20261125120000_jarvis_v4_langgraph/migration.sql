-- Migration: 20261125120000_jarvis_v4_langgraph.sql
-- Description: Add pg_trgm extension, GIN FTS/trigram indexes, KnowledgeEmbedding.supersededById,
--              JarvisSettings v4 orchestration & Murf quota controls, and LlmUsageLog agent columns.
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-11-25

-- UP
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE "KnowledgeEmbedding"
  ADD COLUMN IF NOT EXISTS "supersededById" TEXT;

CREATE INDEX IF NOT EXISTS "KnowledgeEmbedding_supersededById_idx"
  ON "KnowledgeEmbedding"("supersededById");

CREATE INDEX IF NOT EXISTS "idx_knowledge_embedding_fts"
  ON "KnowledgeEmbedding" USING GIN (to_tsvector('simple', "content"));

CREATE INDEX IF NOT EXISTS "idx_knowledge_embedding_trgm"
  ON "KnowledgeEmbedding" USING GIN ("content" gin_trgm_ops);

ALTER TABLE "JarvisSettings"
  ADD COLUMN IF NOT EXISTS "orchestrationMode" TEXT NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS "maxParallelAgents" INTEGER NOT NULL DEFAULT 4,
  ADD COLUMN IF NOT EXISTS "ragTopK" INTEGER NOT NULL DEFAULT 4,
  ADD COLUMN IF NOT EXISTS "murfMonthlyCharCap" INTEGER NOT NULL DEFAULT 100000,
  ADD COLUMN IF NOT EXISTS "reserveMurfForLiveCall" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "pairedEdgeVoiceId" TEXT NOT NULL DEFAULT 'en-US-ChristopherNeural';

ALTER TABLE "LlmUsageLog"
  ADD COLUMN IF NOT EXISTS "agentName" TEXT,
  ADD COLUMN IF NOT EXISTS "thinkingLevel" TEXT,
  ADD COLUMN IF NOT EXISTS "inputTokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "outputTokens" INTEGER;

CREATE INDEX IF NOT EXISTS "LlmUsageLog_agentName_createdAt_idx"
  ON "LlmUsageLog"("agentName", "createdAt");

-- DOWN
-- DROP INDEX IF EXISTS "LlmUsageLog_agentName_createdAt_idx";
-- ALTER TABLE "LlmUsageLog"
--   DROP COLUMN IF EXISTS "outputTokens",
--   DROP COLUMN IF EXISTS "inputTokens",
--   DROP COLUMN IF EXISTS "thinkingLevel",
--   DROP COLUMN IF EXISTS "agentName";
-- ALTER TABLE "JarvisSettings"
--   DROP COLUMN IF EXISTS "pairedEdgeVoiceId",
--   DROP COLUMN IF EXISTS "reserveMurfForLiveCall",
--   DROP COLUMN IF EXISTS "murfMonthlyCharCap",
--   DROP COLUMN IF EXISTS "ragTopK",
--   DROP COLUMN IF EXISTS "maxParallelAgents",
--   DROP COLUMN IF EXISTS "orchestrationMode";
-- DROP INDEX IF EXISTS "idx_knowledge_embedding_trgm";
-- DROP INDEX IF EXISTS "idx_knowledge_embedding_fts";
-- DROP INDEX IF EXISTS "KnowledgeEmbedding_supersededById_idx";
-- ALTER TABLE "KnowledgeEmbedding" DROP COLUMN IF EXISTS "supersededById";
