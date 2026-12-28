-- JARVIS 2.0 Agent-First Runtime additive migration (0030)
-- Aligned with Alembic 0030_jarvis_v2_agent_runtime.py.
-- Strictly additive: safe for rollback to JARVIS_AGENT_RUNTIME=v1 without data loss.

-- 1. KnowledgeEmbedding canonical fact fields
ALTER TABLE "KnowledgeEmbedding"
  ADD COLUMN IF NOT EXISTS "domain" TEXT,
  ADD COLUMN IF NOT EXISTS "canonicalKey" TEXT,
  ADD COLUMN IF NOT EXISTS "normalizedValue" TEXT,
  ADD COLUMN IF NOT EXISTS "supersedesId" TEXT,
  ADD COLUMN IF NOT EXISTS "evidenceRef" TEXT,
  ADD COLUMN IF NOT EXISTS "sensitivity" TEXT NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS "visibility" TEXT NOT NULL DEFAULT 'private';

CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeEmbedding_canonical_active_key"
  ON "KnowledgeEmbedding" ("tenantId", "ownerId", "domain", "canonicalKey")
  WHERE "canonicalKey" IS NOT NULL
    AND "isActive" = TRUE
    AND "status" IN ('confirmed', 'saved', 'ready');

-- 2. Nullable additive scope columns (new writes populate; ambiguous legacy rows stay flagged)
ALTER TABLE "JarvisMessage"
  ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
  ADD COLUMN IF NOT EXISTS "ownerId" TEXT;

ALTER TABLE "JarvisSkillRun"
  ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
  ADD COLUMN IF NOT EXISTS "ownerId" TEXT;

ALTER TABLE "ResumeDocument"
  ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
  ADD COLUMN IF NOT EXISTS "ownerId" TEXT;

-- 3. DurableTaskRun extensions for v2 specialist tasks
ALTER TABLE "DurableTaskRun"
  ADD COLUMN IF NOT EXISTS "conversationId" TEXT,
  ADD COLUMN IF NOT EXISTS "agentId" TEXT,
  ADD COLUMN IF NOT EXISTS "retryOfId" TEXT,
  ADD COLUMN IF NOT EXISTS "objectiveJson" JSONB,
  ADD COLUMN IF NOT EXISTS "policyJson" JSONB,
  ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT,
  ADD COLUMN IF NOT EXISTS "attempt" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS "heartbeatAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "finishedAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "cancelRequestedAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "resultRef" TEXT,
  ADD COLUMN IF NOT EXISTS "errorSummary" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "DurableTaskRun_scope_idempotency_key"
  ON "DurableTaskRun" ("tenantId", "ownerId", "idempotencyKey")
  WHERE "idempotencyKey" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "DurableTaskRun_tenant_owner_status_created_idx"
  ON "DurableTaskRun" ("tenantId", "ownerId", "status", "createdAt");

-- 4. Monotonic scoped SSE event journal
CREATE TABLE IF NOT EXISTS "JarvisEventJournal" (
  "id" TEXT PRIMARY KEY,
  "seq" BIGSERIAL NOT NULL UNIQUE,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "runId" TEXT,
  "taskId" TEXT,
  "conversationId" TEXT,
  "eventType" TEXT NOT NULL,
  "payloadJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "occurredAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "JarvisEventJournal_scope_seq_idx"
  ON "JarvisEventJournal" ("tenantId", "ownerId", "seq");
CREATE INDEX IF NOT EXISTS "JarvisEventJournal_scope_run_seq_idx"
  ON "JarvisEventJournal" ("tenantId", "ownerId", "runId", "seq");
CREATE INDEX IF NOT EXISTS "JarvisEventJournal_occurredAt_idx"
  ON "JarvisEventJournal" ("occurredAt");

-- 5. Transactional ARQ outbox
CREATE TABLE IF NOT EXISTS "JarvisOutboxEvent" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "aggregateType" TEXT NOT NULL,
  "aggregateId" TEXT NOT NULL,
  "jobName" TEXT NOT NULL,
  "payloadJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimedBy" TEXT,
  "leaseExpiresAt" TIMESTAMPTZ,
  "lastError" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS "JarvisOutboxEvent_status_available_idx"
  ON "JarvisOutboxEvent" ("status", "availableAt");
CREATE INDEX IF NOT EXISTS "JarvisOutboxEvent_scope_agg_idx"
  ON "JarvisOutboxEvent" ("tenantId", "ownerId", "aggregateId");

-- 6. Server-owned evidence ledger
CREATE TABLE IF NOT EXISTS "JarvisEvidenceRecord" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "taskId" TEXT,
  "toolCallId" TEXT,
  "provider" TEXT,
  "sourceKind" TEXT NOT NULL,
  "sourceTitle" TEXT NOT NULL,
  "sourceUrl" TEXT,
  "observedAt" TIMESTAMPTZ NOT NULL,
  "excerpt" TEXT,
  "fieldIdsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "contentHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "JarvisEvidenceRecord_scope_run_idx"
  ON "JarvisEvidenceRecord" ("tenantId", "ownerId", "runId");
CREATE INDEX IF NOT EXISTS "JarvisEvidenceRecord_expiresAt_idx"
  ON "JarvisEvidenceRecord" ("expiresAt");

-- 7. Agent configuration table
CREATE TABLE IF NOT EXISTS "JarvisAgentConfig" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "instructions" TEXT NOT NULL DEFAULT '',
  "allowedCapabilitiesJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "memoryScope" TEXT NOT NULL DEFAULT 'owner_shared',
  "preferredModelMode" TEXT NOT NULL DEFAULT 'auto',
  "browserProfileId" TEXT,
  "scheduleRef" TEXT,
  "isEnabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "isBuiltin" BOOLEAN NOT NULL DEFAULT FALSE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("tenantId", "ownerId", "slug")
);
CREATE INDEX IF NOT EXISTS "JarvisAgentConfig_scope_enabled_idx"
  ON "JarvisAgentConfig" ("tenantId", "ownerId", "isEnabled");

-- 8. Durable routine occurrence dedupe
CREATE TABLE IF NOT EXISTS "RoutineOccurrence" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "scheduleId" TEXT NOT NULL,
  "occurrenceKey" TEXT NOT NULL UNIQUE,
  "scheduledForUtc" TIMESTAMPTZ NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "runId" TEXT,
  "errorCode" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS "RoutineOccurrence_scope_sched_idx"
  ON "RoutineOccurrence" ("tenantId", "ownerId", "scheduleId", "scheduledForUtc");

-- 9. Owner + Tenant FORCE RLS on new and previously unprotected tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'MemoryTombstone',
    'TelegramUpdateReceipt',
    'JarvisDecisionEvent',
    'TaskDependency',
    'JarvisWorkflowThread',
    'JarvisEventJournal',
    'JarvisOutboxEvent',
    'JarvisEvidenceRecord',
    'JarvisAgentConfig',
    'RoutineOccurrence'
  ] LOOP
    IF to_regclass(format('%I.%I', current_schema(), tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_scope_policy', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON %I USING (' ||
        '  "tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '  AND "ownerId" = COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'')' ||
        ') WITH CHECK (' ||
        '  "tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '  AND "ownerId" = COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'')' ||
        ')',
        tbl || '_scope_policy', tbl
      );
    END IF;
  END LOOP;

  -- LangGraph checkpoint tables scope via thread_id prefix t:{tenantId}:u:{ownerId}:...
  FOREACH tbl IN ARRAY ARRAY['checkpoints', 'checkpoint_blobs', 'checkpoint_writes'] LOOP
    IF to_regclass(format('%I.%I', current_schema(), tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_scope_policy', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON %I USING (' ||
        '  starts_with(thread_id, ''t:'' || COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '    || '':u:'' || COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'') || '':'')' ||
        '  OR starts_with(thread_id, ''task_review:'' || COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '    || '':'' || COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'') || '':'')' ||
        ') WITH CHECK (' ||
        '  starts_with(thread_id, ''t:'' || COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '    || '':u:'' || COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'') || '':'')' ||
        '  OR starts_with(thread_id, ''task_review:'' || COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '    || '':'' || COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'') || '':'')' ||
        ')',
        tbl || '_scope_policy', tbl
      );
    END IF;
  END LOOP;
END $$;
