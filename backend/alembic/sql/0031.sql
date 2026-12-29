-- JARVIS Agent-First Phase 1 additive migration (0031): ConversationSummary
-- Source-linked rolling compaction cache with owner + tenant FORCE RLS.
-- Safe rollback: raw JarvisMessage rows remain authoritative; disable via JARVIS_CONTEXT_MANAGER_V2=false.

CREATE TABLE IF NOT EXISTS "ConversationSummary" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "projectTag" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "coveredStartSeq" INTEGER NOT NULL DEFAULT 0,
  "coveredEndSeq" INTEGER NOT NULL DEFAULT 0,
  "coveredStartMsgId" TEXT,
  "coveredEndMsgId" TEXT,
  "coveredMessageIdsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "summaryText" TEXT NOT NULL,
  "decisionsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "constraintsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "correctionsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "openQuestionsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "entitiesJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "taskIdsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "artifactIdsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "sourceHash" TEXT NOT NULL,
  "supersededById" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("tenantId", "ownerId", "sessionId", "version")
);

CREATE INDEX IF NOT EXISTS "ConversationSummary_scope_session_active_idx"
  ON "ConversationSummary" ("tenantId", "ownerId", "sessionId", "createdAt")
  WHERE "supersededById" IS NULL;

CREATE INDEX IF NOT EXISTS "ConversationSummary_scope_project_idx"
  ON "ConversationSummary" ("tenantId", "ownerId", "projectTag")
  WHERE "projectTag" IS NOT NULL;

DO $$
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), 'ConversationSummary')) IS NOT NULL THEN
    ALTER TABLE "ConversationSummary" ENABLE ROW LEVEL SECURITY;
    ALTER TABLE "ConversationSummary" FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "ConversationSummary_scope_policy" ON "ConversationSummary";
    CREATE POLICY "ConversationSummary_scope_policy" ON "ConversationSummary"
      USING (
        "tenantId" = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), 'default')
        AND "ownerId" = COALESCE(NULLIF(current_setting('app.current_owner_id', true), ''), 'default')
      )
      WITH CHECK (
        "tenantId" = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), 'default')
        AND "ownerId" = COALESCE(NULLIF(current_setting('app.current_owner_id', true), ''), 'default')
      );
  END IF;
END $$;
