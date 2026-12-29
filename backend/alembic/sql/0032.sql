-- JARVIS Agent-First Phase 5 additive migration (0032): DurableTaskRun checkpoint & recall columns
-- Strictly additive; preserves DurableTaskRun_status_check compatibility using (status, phase).

ALTER TABLE "DurableTaskRun"
  ADD COLUMN IF NOT EXISTS "goalVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "planRevision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "originalRequestRef" TEXT,
  ADD COLUMN IF NOT EXISTS "tagsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "aliasesJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "graphVersion" TEXT,
  ADD COLUMN IF NOT EXISTS "checkpointVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextRetryAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "remainingBudgetJson" JSONB,
  ADD COLUMN IF NOT EXISTS "cumulativeUsageJson" JSONB;

CREATE INDEX IF NOT EXISTS "DurableTaskRun_scope_retry_due_idx"
  ON "DurableTaskRun" ("tenantId", "ownerId", "status", "nextRetryAt")
  WHERE "nextRetryAt" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "DurableTaskRun_title_fts_idx"
  ON "DurableTaskRun"
  USING gin (to_tsvector('english', coalesce("title", '')));
