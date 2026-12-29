-- JARVIS Agent-First additive migration (0034): pgvector embeddings on McpToolSnapshot
-- Stores public-safe 768d tool description embeddings for semantic discovery (AF-16, AF-23).

ALTER TABLE "McpToolSnapshot"
  ADD COLUMN IF NOT EXISTS "embedding" vector(768);
