"""v16 Wave 1 schema: account isolation, quarantine backfill, approvals, listening, durable tasks.

Revision ID: 0021_v16_w1_isolation_tasks
Revises: 0020_jarvis_dependable_assistant
Create Date: 2026-12-21
"""

from __future__ import annotations

from alembic import op

revision = "0021_v16_w1_isolation_tasks"
down_revision = "0020_jarvis_dependable_assistant"
branch_labels = None
depends_on = None

# Migration lint anchors (FORCE RLS on new NOT NULL tenantId tables):
# ALTER TABLE "ActionOperation" FORCE ROW LEVEL SECURITY
# ALTER TABLE "DurableTaskRun" FORCE ROW LEVEL SECURITY
# ALTER TABLE "DurableTaskStep" FORCE ROW LEVEL SECURITY
# ALTER TABLE "LlmUsageEvent" FORCE ROW LEVEL SECURITY

UPGRADE_SQL = """
DO $upgrade$
DECLARE
  v_non_default_owners INT := 0;
  v_admin_user_count INT := 0;
  v_user_count INT := 0;
  v_single_default_lineage BOOLEAN := false;
  v_google_cred_count INT := 0;
  v_proven_cred_id TEXT;
  v_proven_tenant_id TEXT;
  v_proven_owner_id TEXT;
  v_tbl TEXT;
  v_con RECORD;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  -- 1. Ensure previously Alembic-only platform tables exist in Prisma-only databases.
  CREATE TABLE IF NOT EXISTS "Tenant" (
    "id"                    TEXT PRIMARY KEY,
    "slug"                  TEXT NOT NULL UNIQUE,
    "planTier"              TEXT NOT NULL DEFAULT 'starter',
    "billingStatus"         TEXT NOT NULL DEFAULT 'trialing',
    "stripeCustomerId"      TEXT UNIQUE,
    "razorpayCustomerId"    TEXT UNIQUE,
    "aiKeyMode"             TEXT NOT NULL DEFAULT 'byok',
    "browserMinutesUsed"    INTEGER NOT NULL DEFAULT 0,
    "browserMinutesCap"     INTEGER NOT NULL DEFAULT 0,
    "onboardingStage"       INTEGER NOT NULL DEFAULT 1,
    "onboardingCompletedAt" TIMESTAMPTZ,
    "status"                TEXT NOT NULL DEFAULT 'active',
    "dekSalt"               TEXT,
    "planOverride"          TEXT,
    "limitsJson"            JSONB NOT NULL DEFAULT '{}'::jsonb,
    "signupSource"          TEXT NOT NULL DEFAULT 'invite',
    "region"                TEXT NOT NULL DEFAULT 'in',
    "createdAt"             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt"             TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  INSERT INTO "Tenant" ("id", "slug", "planTier", "billingStatus", "aiKeyMode", "browserMinutesCap")
  VALUES ('default', 'default', 'ultra', 'active', 'byok', 9999)
  ON CONFLICT ("id") DO NOTHING;

  CREATE TABLE IF NOT EXISTS "TelegramLink" (
    "id"             TEXT PRIMARY KEY,
    "tenantId"       TEXT NOT NULL,
    "chatId"         TEXT NOT NULL,
    "telegramUserId" TEXT NOT NULL,
    "username"       TEXT NOT NULL DEFAULT '',
    "status"         TEXT NOT NULL DEFAULT 'active',
    "muted"          BOOLEAN NOT NULL DEFAULT FALSE,
    "linkedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS "TelegramLinkCode" (
    "id"                 TEXT PRIMARY KEY,
    "codeHash"           TEXT NOT NULL UNIQUE,
    "tenantId"           TEXT NOT NULL,
    "userId"             TEXT NOT NULL,
    "sessionId"          TEXT NOT NULL,
    "expiresAt"          TIMESTAMPTZ NOT NULL,
    "claimedChatId"      TEXT,
    "claimedUserId"      TEXT,
    "claimedUsername"    TEXT,
    "claimedDisplayName" TEXT,
    "consumedAt"         TIMESTAMPTZ,
    "createdAt"          TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS "LlmUsageDailySummary" (
    "id"            TEXT PRIMARY KEY,
    "date_ist"      TEXT NOT NULL,
    "provider"      TEXT NOT NULL,
    "model"         TEXT NOT NULL,
    "surface"       TEXT NOT NULL,
    "request_count" INTEGER NOT NULL DEFAULT 0,
    "input_tokens"  INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "error_count"   INTEGER NOT NULL DEFAULT 0,
    "avg_latency_ms" INTEGER NOT NULL DEFAULT 0,
    "created_at"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- 2. New v16 Wave 1 tables (created before FKs referencing them).
  CREATE TABLE IF NOT EXISTS "ActionOperation" (
    "id"                  TEXT PRIMARY KEY,
    "tenantId"            TEXT NOT NULL,
    "ownerId"             TEXT NOT NULL,
    "operationKey"        TEXT NOT NULL,
    "proposalId"          TEXT,
    "actorId"             TEXT NOT NULL,
    "channel"             TEXT NOT NULL,
    "kind"                TEXT NOT NULL,
    "destinationKey"      TEXT NOT NULL,
    "payloadHash"         TEXT NOT NULL,
    "resourceVersion"     TEXT,
    "status"              TEXT NOT NULL DEFAULT 'reserved',
    "attempts"            INTEGER NOT NULL DEFAULT 0,
    "providerReceiptId"   TEXT,
    "providerReceiptJson" JSONB,
    "reconcileCursor"     TEXT,
    "errorCode"           TEXT,
    "expiresAt"           TIMESTAMPTZ,
    "createdAt"           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt"           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "completedAt"         TIMESTAMPTZ,
    CONSTRAINT "ActionOperation_tenant_owner_operationKey_key"
      UNIQUE ("tenantId", "ownerId", "operationKey"),
    CONSTRAINT "ActionOperation_status_check"
      CHECK ("status" IN ('reserved','dispatching','succeeded','failed','unknown','cancelled'))
  );
  CREATE INDEX IF NOT EXISTS "ActionOperation_status_updatedAt_idx"
    ON "ActionOperation" ("status", "updatedAt");
  CREATE INDEX IF NOT EXISTS "ActionOperation_proposalId_idx"
    ON "ActionOperation" ("proposalId");

  CREATE TABLE IF NOT EXISTS "DurableTaskRun" (
    "id"                     TEXT PRIMARY KEY,
    "tenantId"               TEXT NOT NULL,
    "ownerId"                TEXT NOT NULL,
    "sessionId"              TEXT,
    "parentRunId"            TEXT,
    "originRevision"         INTEGER,
    "kind"                   TEXT NOT NULL,
    "title"                  TEXT NOT NULL,
    "status"                 TEXT NOT NULL DEFAULT 'queued',
    "phase"                  TEXT,
    "revision"               INTEGER NOT NULL DEFAULT 1,
    "fenceToken"             BIGINT NOT NULL DEFAULT 0,
    "leaseOwner"             TEXT,
    "leaseExpiresAt"         TIMESTAMPTZ,
    "filtersJson"            JSONB,
    "prohibitionsJson"       JSONB,
    "countersJson"           JSONB,
    "lastVerifiedArtifactId" TEXT,
    "lastVerifiedAt"         TIMESTAMPTZ,
    "lastCheckpointJson"     JSONB,
    "errorCode"              TEXT,
    "errorMessage"           TEXT,
    "enqueueConfirmedAt"     TIMESTAMPTZ,
    "createdAt"              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt"              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "DurableTaskRun_status_check"
      CHECK ("status" IN ('queued','running','paused','completed','failed','cancelled','partial','superseded'))
  );
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'DurableTaskRun_parentRunId_fkey'
  ) THEN
    ALTER TABLE "DurableTaskRun"
      ADD CONSTRAINT "DurableTaskRun_parentRunId_fkey"
      FOREIGN KEY ("parentRunId") REFERENCES "DurableTaskRun"("id") ON DELETE SET NULL;
  END IF;
  CREATE INDEX IF NOT EXISTS "DurableTaskRun_tenant_owner_session_created_idx"
    ON "DurableTaskRun" ("tenantId", "ownerId", "sessionId", "createdAt" DESC);
  CREATE INDEX IF NOT EXISTS "DurableTaskRun_status_enqueue_lease_idx"
    ON "DurableTaskRun" ("status", "enqueueConfirmedAt", "leaseExpiresAt");
  CREATE INDEX IF NOT EXISTS "DurableTaskRun_parentRunId_idx"
    ON "DurableTaskRun" ("parentRunId");

  CREATE TABLE IF NOT EXISTS "DurableTaskStep" (
    "id"             TEXT PRIMARY KEY,
    "runId"          TEXT NOT NULL REFERENCES "DurableTaskRun"("id") ON DELETE CASCADE,
    "stepKey"        TEXT NOT NULL,
    "kind"           TEXT NOT NULL,
    "dependsOnJson"  JSONB NOT NULL DEFAULT '[]'::jsonb,
    "status"         TEXT NOT NULL DEFAULT 'pending',
    "attempt"        INTEGER NOT NULL DEFAULT 0,
    "maxAttempts"    INTEGER NOT NULL DEFAULT 3,
    "fenceToken"     BIGINT NOT NULL DEFAULT 0,
    "leaseOwner"     TEXT,
    "leaseExpiresAt" TIMESTAMPTZ,
    "idempotencyKey" TEXT,
    "isSideEffect"   BOOLEAN NOT NULL DEFAULT FALSE,
    "inputJson"      JSONB,
    "outputJson"     JSONB,
    "checkpointJson" JSONB,
    "errorCode"      TEXT,
    "startedAt"      TIMESTAMPTZ,
    "completedAt"    TIMESTAMPTZ,
    "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "DurableTaskStep_runId_stepKey_key" UNIQUE ("runId", "stepKey"),
    CONSTRAINT "DurableTaskStep_status_check"
      CHECK ("status" IN ('pending','queued','running','completed','failed','skipped','cancelled','unknown'))
  );
  CREATE INDEX IF NOT EXISTS "DurableTaskStep_runId_status_idx"
    ON "DurableTaskStep" ("runId", "status");

  CREATE TABLE IF NOT EXISTS "TelegramUpdateReceipt" (
    "id"          TEXT PRIMARY KEY,
    "botId"       TEXT NOT NULL,
    "updateId"    BIGINT NOT NULL,
    "chatId"      TEXT,
    "tenantId"    TEXT,
    "ownerId"     TEXT,
    "processedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT "TelegramUpdateReceipt_botId_updateId_key" UNIQUE ("botId", "updateId")
  );
  CREATE INDEX IF NOT EXISTS "TelegramUpdateReceipt_tenant_owner_processed_idx"
    ON "TelegramUpdateReceipt" ("tenantId", "ownerId", "processedAt" DESC);

  -- Prompt-free per-call telemetry (zero prompt, message, or completion text columns).
  CREATE TABLE IF NOT EXISTS "LlmUsageEvent" (
    "id"                     TEXT PRIMARY KEY,
    "tenantId"               TEXT NOT NULL,
    "ownerId"                TEXT NOT NULL,
    "taskRunId"              TEXT,
    "runId"                  TEXT,
    "surface"                TEXT NOT NULL DEFAULT 'chat',
    "provider"               TEXT NOT NULL,
    "model"                  TEXT NOT NULL,
    "promptTokensEst"        INTEGER,
    "promptTokensActual"     INTEGER,
    "completionTokensActual" INTEGER,
    "costMicrosEst"          INTEGER,
    "costMicrosActual"       INTEGER,
    "costUsdEstimate"        DOUBLE PRECISION,
    "droppedHistoryCount"    INTEGER NOT NULL DEFAULT 0,
    "droppedToolCount"       INTEGER NOT NULL DEFAULT 0,
    "latencyMs"              INTEGER,
    "rateLimitReason"        TEXT,
    "status"                 TEXT NOT NULL DEFAULT 'ok',
    "createdAt"              TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS "LlmUsageEvent_tenant_owner_created_idx"
    ON "LlmUsageEvent" ("tenantId", "ownerId", "createdAt" DESC);
  CREATE INDEX IF NOT EXISTS "LlmUsageEvent_taskRunId_idx"
    ON "LlmUsageEvent" ("taskRunId");
  CREATE INDEX IF NOT EXISTS "LlmUsageEvent_runId_idx"
    ON "LlmUsageEvent" ("runId");

  -- 3. Add nullable-first ownership, quarantine, and domain columns on legacy tables.
  ALTER TABLE "GoogleOAuthCredential"
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "providerAccountId" TEXT,
    ADD COLUMN IF NOT EXISTS "accountStatus" TEXT NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS "lastCapabilityCheckAt" TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "capabilitySnapshotJson" JSONB,
    ADD COLUMN IF NOT EXISTS "reconnectReason" TEXT,
    ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT;

  ALTER TABLE "GmailTriageItem"
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "googleCredentialId" TEXT,
    ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'GmailTriageItem_googleCredentialId_fkey'
  ) THEN
    ALTER TABLE "GmailTriageItem"
      ADD CONSTRAINT "GmailTriageItem_googleCredentialId_fkey"
      FOREIGN KEY ("googleCredentialId") REFERENCES "GoogleOAuthCredential"("id") ON DELETE SET NULL;
  END IF;

  ALTER TABLE "CandidateApplyProfile"
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT;
  ALTER TABLE "CandidateApplyProfile" ALTER COLUMN "id" DROP DEFAULT;

  ALTER TABLE "JobApplication"
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT,
    ADD COLUMN IF NOT EXISTS "postingDate" TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "lastCheckedAt" TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "salaryStatus" TEXT,
    ADD COLUMN IF NOT EXISTS "monthlyMinInr" INTEGER,
    ADD COLUMN IF NOT EXISTS "annualMinInr" INTEGER;

  -- BrowserSiteConfig: introduce surrogate id PK so multiple owners can configure the same site.
  ALTER TABLE "BrowserSiteConfig"
    ADD COLUMN IF NOT EXISTS "id" TEXT,
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT;
  UPDATE "BrowserSiteConfig"
  SET "id" = 'bsc_' || md5("site")
  WHERE "id" IS NULL;
  ALTER TABLE "BrowserSiteConfig" ALTER COLUMN "id" SET NOT NULL;
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
    WHERE t.relname = 'BrowserSiteConfig' AND c.contype = 'p' AND a.attname <> 'id'
  ) THEN
    ALTER TABLE "BrowserSiteConfig" DROP CONSTRAINT "BrowserSiteConfig_pkey";
    ALTER TABLE "BrowserSiteConfig" ADD CONSTRAINT "BrowserSiteConfig_pkey" PRIMARY KEY ("id");
  ELSIF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'BrowserSiteConfig' AND c.contype = 'p'
  ) THEN
    ALTER TABLE "BrowserSiteConfig" ADD CONSTRAINT "BrowserSiteConfig_pkey" PRIMARY KEY ("id");
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY[
    'BrowserSession',
    'BrowserProviderConfig',
    'SiteConnection',
    'SessionVaultEntry',
    'JarvisTask',
    'LifeArea',
    'LifeGoal',
    'WorkspaceProject',
    'HabitDefinition',
    'HabitLog',
    'ScheduleWindow',
    'FinanceBudget',
    'RecurringCommitment',
    'FinanceEntry',
    'Reminder',
    'JarvisNotification',
    'JarvisSettings',
    'JarvisSkill',
    'ObsidianNoteIndex',
    'PersonaConfig',
    'LlmUsageDailySummary'
  ] LOOP
    EXECUTE format(
      'ALTER TABLE %I ADD COLUMN IF NOT EXISTS "tenantId" TEXT, '
      'ADD COLUMN IF NOT EXISTS "ownerId" TEXT, '
      'ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT',
      v_tbl
    );
  END LOOP;

  ALTER TABLE "ProviderSecret"
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT,
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "isGlobalFallback" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT;

  -- Extend JarvisProposal (already has tenantId/ownerId from 0020).
  ALTER TABLE "JarvisProposal"
    ADD COLUMN IF NOT EXISTS "actorId" TEXT,
    ADD COLUMN IF NOT EXISTS "destinationKey" TEXT,
    ADD COLUMN IF NOT EXISTS "operationKey" TEXT,
    ADD COLUMN IF NOT EXISTS "resourceVersion" TEXT,
    ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS "invalidatedReason" TEXT,
    ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "decidedBy" TEXT;

  -- Extend JarvisChatSession (already has tenantId/ownerId from 0020).
  ALTER TABLE "JarvisChatSession"
    ADD COLUMN IF NOT EXISTS "listeningStateJson" JSONB,
    ADD COLUMN IF NOT EXISTS "activeTaskRunId" TEXT;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'JarvisChatSession_activeTaskRunId_fkey'
  ) THEN
    ALTER TABLE "JarvisChatSession"
      ADD CONSTRAINT "JarvisChatSession_activeTaskRunId_fkey"
      FOREIGN KEY ("activeTaskRunId") REFERENCES "DurableTaskRun"("id") ON DELETE SET NULL;
  END IF;

  -- Extend TelegramLink & TelegramLinkCode (existing 0007 tables).
  ALTER TABLE "TelegramLink"
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "botId" TEXT,
    ADD COLUMN IF NOT EXISTS "botUsername" TEXT,
    ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "lastTestPromptId" TEXT,
    ADD COLUMN IF NOT EXISTS "lastFailureCode" TEXT,
    ADD COLUMN IF NOT EXISTS "lastFailureAt" TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "quarantineReason" TEXT;

  ALTER TABLE "TelegramLinkCode"
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT,
    ADD COLUMN IF NOT EXISTS "botId" TEXT,
    ADD COLUMN IF NOT EXISTS "purpose" TEXT NOT NULL DEFAULT 'link';

  -- 4. Proven-lineage ownership backfill (never guess or merge ambiguous owners).
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'JarvisChatSession'
  ) THEN
    SELECT COUNT(*) INTO v_non_default_owners
    FROM "JarvisChatSession"
    WHERE COALESCE("tenantId", 'default') <> 'default'
       OR COALESCE("ownerId", 'default') <> 'default';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'AdminUser'
  ) THEN
    SELECT COUNT(*) INTO v_admin_user_count FROM "AdminUser";
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'User'
  ) THEN
    SELECT COUNT(*) INTO v_user_count FROM "User";
  END IF;

  v_single_default_lineage := (
    v_non_default_owners = 0
    AND v_admin_user_count <= 1
    AND v_user_count <= 1
  );

  SELECT COUNT(*) INTO v_google_cred_count FROM "GoogleOAuthCredential";
  IF v_single_default_lineage AND v_google_cred_count = 1 THEN
    UPDATE "GoogleOAuthCredential"
    SET "tenantId" = 'default', "ownerId" = 'default'
    WHERE "ownerId" IS NULL
      AND "quarantineReason" IS NULL
      AND COALESCE("tenantId", 'default') = 'default';
  END IF;

  UPDATE "GoogleOAuthCredential"
  SET
    "quarantineReason" = 'ambiguous_legacy_owner',
    "accountStatus" = 'quarantined',
    "reconnectReason" = COALESCE("reconnectReason", 'ambiguous_legacy_owner')
  WHERE "ownerId" IS NULL AND "quarantineReason" IS NULL;

  SELECT COUNT(*) INTO v_google_cred_count
  FROM "GoogleOAuthCredential"
  WHERE "ownerId" IS NOT NULL AND "tenantId" IS NOT NULL AND "quarantineReason" IS NULL;

  IF v_google_cred_count = 1 THEN
    SELECT "id", "tenantId", "ownerId"
    INTO v_proven_cred_id, v_proven_tenant_id, v_proven_owner_id
    FROM "GoogleOAuthCredential"
    WHERE "ownerId" IS NOT NULL AND "tenantId" IS NOT NULL AND "quarantineReason" IS NULL
    LIMIT 1;

    UPDATE "GmailTriageItem"
    SET
      "tenantId" = v_proven_tenant_id,
      "ownerId" = v_proven_owner_id,
      "googleCredentialId" = COALESCE("googleCredentialId", v_proven_cred_id)
    WHERE "ownerId" IS NULL
      AND "quarantineReason" IS NULL
      AND COALESCE("tenantId", v_proven_tenant_id) = v_proven_tenant_id;
  END IF;

  UPDATE "GmailTriageItem"
  SET "quarantineReason" = 'ambiguous_legacy_owner'
  WHERE "ownerId" IS NULL AND "quarantineReason" IS NULL;

  FOREACH v_tbl IN ARRAY ARRAY[
    'CandidateApplyProfile',
    'JobApplication',
    'BrowserSession',
    'BrowserSiteConfig',
    'BrowserProviderConfig',
    'SiteConnection',
    'SessionVaultEntry',
    'JarvisTask',
    'LifeArea',
    'LifeGoal',
    'WorkspaceProject',
    'HabitDefinition',
    'HabitLog',
    'ScheduleWindow',
    'FinanceBudget',
    'RecurringCommitment',
    'FinanceEntry',
    'Reminder',
    'JarvisNotification',
    'JarvisSettings',
    'JarvisSkill',
    'ObsidianNoteIndex',
    'PersonaConfig',
    'LlmUsageDailySummary',
    'TelegramLink'
  ] LOOP
    IF v_single_default_lineage THEN
      EXECUTE format(
        'UPDATE %I SET "tenantId" = ''default'', "ownerId" = ''default'' '
        'WHERE "ownerId" IS NULL AND "quarantineReason" IS NULL '
        'AND COALESCE("tenantId", ''default'') = ''default''',
        v_tbl
      );
    END IF;
    EXECUTE format(
      'UPDATE %I SET "quarantineReason" = ''ambiguous_legacy_owner'' '
      'WHERE "ownerId" IS NULL AND "quarantineReason" IS NULL',
      v_tbl
    );
  END LOOP;

  -- ProviderSecret preserves explicit global fallbacks (ownerId IS NULL AND isGlobalFallback = true).
  IF v_single_default_lineage THEN
    UPDATE "ProviderSecret"
    SET "tenantId" = 'default', "ownerId" = 'default'
    WHERE "ownerId" IS NULL
      AND "isGlobalFallback" = false
      AND "quarantineReason" IS NULL
      AND COALESCE("tenantId", 'default') = 'default';
  END IF;
  UPDATE "ProviderSecret"
  SET "quarantineReason" = 'ambiguous_legacy_owner'
  WHERE "ownerId" IS NULL
    AND "isGlobalFallback" = false
    AND "quarantineReason" IS NULL;

  IF v_single_default_lineage THEN
    UPDATE "TelegramLinkCode"
    SET "ownerId" = 'default'
    WHERE "ownerId" IS NULL AND "tenantId" = 'default';
  END IF;

  -- 5. Drop legacy global and tenant-only UNIQUE constraints/indexes before creating scoped partial uniques.
  FOR v_con IN
    SELECT c.conname, t.relname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND c.contype = 'u'
      AND t.relname IN (
        'GoogleOAuthCredential',
        'GmailTriageItem',
        'CandidateApplyProfile',
        'JobApplication',
        'BrowserSiteConfig',
        'BrowserProviderConfig',
        'SiteConnection',
        'JarvisTask',
        'LifeArea',
        'HabitDefinition',
        'HabitLog',
        'ScheduleWindow',
        'FinanceBudget',
        'JarvisNotification',
        'JarvisSettings',
        'JarvisSkill',
        'ObsidianNoteIndex',
        'ProviderSecret',
        'PersonaConfig',
        'TelegramLink',
        'LlmUsageDailySummary'
      )
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', v_con.relname, v_con.conname);
  END LOOP;

  DROP INDEX IF EXISTS "GoogleOAuthCredential_email_key";
  DROP INDEX IF EXISTS "GmailTriageItem_gmailMessageId_key";
  DROP INDEX IF EXISTS "CandidateApplyProfile_tenantId_key";
  DROP INDEX IF EXISTS "JobApplication_dedupeHash_key";
  DROP INDEX IF EXISTS "JobApplication_tenantId_urlHash_key";
  DROP INDEX IF EXISTS "BrowserSiteConfig_site_key";
  DROP INDEX IF EXISTS "BrowserSiteConfig_tenantId_site_key";
  DROP INDEX IF EXISTS "BrowserProviderConfig_provider_key";
  DROP INDEX IF EXISTS "BrowserProviderConfig_tenantId_provider_key";
  DROP INDEX IF EXISTS "SiteConnection_site_key";
  DROP INDEX IF EXISTS "SiteConnection_tenantId_site_key";
  DROP INDEX IF EXISTS "JarvisTask_google_task_id_key";
  DROP INDEX IF EXISTS "LifeArea_slug_key";
  DROP INDEX IF EXISTS "LifeArea_tenantId_slug_key";
  DROP INDEX IF EXISTS "HabitDefinition_name_key";
  DROP INDEX IF EXISTS "HabitDefinition_tenantId_name_key";
  DROP INDEX IF EXISTS "HabitLog_habitName_logDate_key";
  DROP INDEX IF EXISTS "HabitLog_tenantId_habitName_logDate_key";
  DROP INDEX IF EXISTS "ScheduleWindow_name_key";
  DROP INDEX IF EXISTS "ScheduleWindow_tenantId_name_key";
  DROP INDEX IF EXISTS "FinanceBudget_category_key";
  DROP INDEX IF EXISTS "FinanceBudget_tenantId_category_key";
  DROP INDEX IF EXISTS "JarvisNotification_dedupeKey_key";
  DROP INDEX IF EXISTS "JarvisNotification_tenantId_dedupeKey_key";
  DROP INDEX IF EXISTS "JarvisSettings_tenantId_key";
  DROP INDEX IF EXISTS "JarvisSkill_slug_key";
  DROP INDEX IF EXISTS "JarvisSkill_tenantId_slug_key";
  DROP INDEX IF EXISTS "ObsidianNoteIndex_relative_path_key";
  DROP INDEX IF EXISTS "ObsidianNoteIndex_tenantId_relative_path_key";
  DROP INDEX IF EXISTS "ProviderSecret_keyName_key";
  DROP INDEX IF EXISTS "ProviderSecret_provider_key";
  DROP INDEX IF EXISTS "ProviderSecret_tenantId_provider_key";
  DROP INDEX IF EXISTS "PersonaConfig_version_key";
  DROP INDEX IF EXISTS "PersonaConfig_tenantId_version_key";
  DROP INDEX IF EXISTS "TelegramLink_tenantId_key";
  DROP INDEX IF EXISTS "TelegramLink_chatId_key";
  DROP INDEX IF EXISTS "LlmUsageDailySummary_date_provider_model_surface_key";
  DROP INDEX IF EXISTS "LlmUsageDailySummary_tenant_date_provider_model_surface_key";

  -- 6. Create scoped partial unique and lookup indexes.
  CREATE UNIQUE INDEX IF NOT EXISTS "GoogleOAuthCredential_tenant_owner_provider_key"
    ON "GoogleOAuthCredential" ("tenantId", "ownerId", "providerAccountId")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL
      AND "providerAccountId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "GoogleOAuthCredential_tenant_owner_email_key"
    ON "GoogleOAuthCredential" ("tenantId", "ownerId", lower("email"))
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE INDEX IF NOT EXISTS "GoogleOAuthCredential_tenant_owner_status_idx"
    ON "GoogleOAuthCredential" ("tenantId", "ownerId", "accountStatus");

  CREATE UNIQUE INDEX IF NOT EXISTS "GmailTriageItem_scope_cred_msg_key"
    ON "GmailTriageItem" ("tenantId", "ownerId", "googleCredentialId", "gmailMessageId")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL
      AND "googleCredentialId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "GmailTriageItem_scope_msg_nocred_key"
    ON "GmailTriageItem" ("tenantId", "ownerId", "gmailMessageId")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL
      AND "googleCredentialId" IS NULL AND "quarantineReason" IS NULL;
  CREATE INDEX IF NOT EXISTS "GmailTriageItem_tenant_owner_cred_idx"
    ON "GmailTriageItem" ("tenantId", "ownerId", "googleCredentialId", "receivedAt" DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS "CandidateApplyProfile_tenant_owner_key"
    ON "CandidateApplyProfile" ("tenantId", "ownerId")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS "JobApplication_tenant_owner_dedupeHash_key"
    ON "JobApplication" ("tenantId", "ownerId", "dedupeHash")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE INDEX IF NOT EXISTS "JobApplication_tenant_owner_status_idx"
    ON "JobApplication" ("tenantId", "ownerId", "status", "updatedAt" DESC);

  CREATE INDEX IF NOT EXISTS "BrowserSession_tenant_owner_status_idx"
    ON "BrowserSession" ("tenantId", "ownerId", "status", "startedAt" DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS "BrowserSiteConfig_tenant_owner_site_key"
    ON "BrowserSiteConfig" ("tenantId", "ownerId", "site")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "BrowserProviderConfig_tenant_owner_provider_key"
    ON "BrowserProviderConfig" ("tenantId", "ownerId", "provider")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "SiteConnection_tenant_owner_site_key"
    ON "SiteConnection" ("tenantId", "ownerId", "site")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE INDEX IF NOT EXISTS "SessionVaultEntry_tenant_owner_site_idx"
    ON "SessionVaultEntry" ("tenantId", "ownerId", "site", "revokedAt", "expiresAt");

  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisTask_tenant_owner_google_task_id_key"
    ON "JarvisTask" ("tenantId", "ownerId", "google_task_id")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL
      AND "google_task_id" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE INDEX IF NOT EXISTS "JarvisTask_tenant_owner_status_idx"
    ON "JarvisTask" ("tenantId", "ownerId", "status", "priority");
  CREATE UNIQUE INDEX IF NOT EXISTS "LifeArea_tenant_owner_slug_key"
    ON "LifeArea" ("tenantId", "ownerId", "slug")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE INDEX IF NOT EXISTS "LifeGoal_tenant_owner_status_idx"
    ON "LifeGoal" ("tenantId", "ownerId", "status");
  CREATE INDEX IF NOT EXISTS "WorkspaceProject_tenant_owner_status_idx"
    ON "WorkspaceProject" ("tenantId", "ownerId", "status");
  CREATE UNIQUE INDEX IF NOT EXISTS "HabitDefinition_tenant_owner_name_key"
    ON "HabitDefinition" ("tenantId", "ownerId", "name")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "HabitLog_tenant_owner_habitName_logDate_key"
    ON "HabitLog" ("tenantId", "ownerId", "habitName", "logDate")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "ScheduleWindow_tenant_owner_name_key"
    ON "ScheduleWindow" ("tenantId", "ownerId", "name")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "FinanceBudget_tenant_owner_category_key"
    ON "FinanceBudget" ("tenantId", "ownerId", "category")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE INDEX IF NOT EXISTS "RecurringCommitment_tenant_owner_active_idx"
    ON "RecurringCommitment" ("tenantId", "ownerId", "isActive", "dayOfMonth");
  CREATE INDEX IF NOT EXISTS "FinanceEntry_tenant_owner_type_date_idx"
    ON "FinanceEntry" ("tenantId", "ownerId", "type", "date");
  CREATE INDEX IF NOT EXISTS "Reminder_tenant_owner_dueAt_idx"
    ON "Reminder" ("tenantId", "ownerId", "dueAt", "isCompleted");
  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisNotification_tenant_owner_dedupeKey_key"
    ON "JarvisNotification" ("tenantId", "ownerId", "dedupeKey")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisSettings_tenant_owner_key"
    ON "JarvisSettings" ("tenantId", "ownerId")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisSkill_tenant_owner_slug_key"
    ON "JarvisSkill" ("tenantId", "ownerId", "slug")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "ObsidianNoteIndex_tenant_owner_relative_path_key"
    ON "ObsidianNoteIndex" ("tenantId", "ownerId", "relative_path")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_tenant_owner_keyName_key"
    ON "ProviderSecret" ("tenantId", "ownerId", "keyName")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_global_fallback_keyName_key"
    ON "ProviderSecret" ("keyName")
    WHERE "ownerId" IS NULL AND "isGlobalFallback" = true AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "PersonaConfig_tenant_owner_version_key"
    ON "PersonaConfig" ("tenantId", "ownerId", "version")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisProposal_tenant_owner_operationKey_key"
    ON "JarvisProposal" ("tenantId", "ownerId", "operationKey")
    WHERE "operationKey" IS NOT NULL;
  CREATE INDEX IF NOT EXISTS "JarvisProposal_destinationKey_idx"
    ON "JarvisProposal" ("tenantId", "ownerId", "destinationKey");

  CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLink_tenant_owner_active_key"
    ON "TelegramLink" ("tenantId", "ownerId")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL
      AND "revokedAt" IS NULL AND "quarantineReason" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLink_botId_chatId_active_key"
    ON "TelegramLink" ("botId", "chatId")
    WHERE "botId" IS NOT NULL AND "revokedAt" IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLink_chatId_nobot_active_key"
    ON "TelegramLink" ("chatId")
    WHERE "botId" IS NULL AND "revokedAt" IS NULL;
  CREATE INDEX IF NOT EXISTS "TelegramLink_tenantId_idx" ON "TelegramLink" ("tenantId");
  CREATE INDEX IF NOT EXISTS "TelegramLink_chatId_idx" ON "TelegramLink" ("chatId");
  CREATE INDEX IF NOT EXISTS "TelegramLinkCode_tenantId_idx" ON "TelegramLinkCode" ("tenantId");
  CREATE INDEX IF NOT EXISTS "TelegramLinkCode_tenant_owner_purpose_idx"
    ON "TelegramLinkCode" ("tenantId", "ownerId", "purpose", "expiresAt");

  CREATE UNIQUE INDEX IF NOT EXISTS "LlmUsageDailySummary_scope_date_provider_model_surface_key"
    ON "LlmUsageDailySummary" ("tenantId", "ownerId", "date_ist", "provider", "model", "surface")
    WHERE "tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL;

  -- 7. Enforce FORCE ROW LEVEL SECURITY on new tenant-scoped tables.
  FOREACH v_tbl IN ARRAY ARRAY['ActionOperation', 'DurableTaskRun', 'LlmUsageEvent'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_policy" ON %I', v_tbl);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation_policy" ON %I '
      'USING ("tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'')) '
      'WITH CHECK ("tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default''))',
      v_tbl
    );
  END LOOP;

  ALTER TABLE "DurableTaskStep" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "DurableTaskStep" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS "tenant_isolation_policy" ON "DurableTaskStep";
  CREATE POLICY "tenant_isolation_policy" ON "DurableTaskStep"
    USING (
      EXISTS (
        SELECT 1 FROM "DurableTaskRun" r
        WHERE r."id" = "runId"
          AND r."tenantId" = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), 'default')
      )
    )
    WITH CHECK (
      EXISTS (
        SELECT 1 FROM "DurableTaskRun" r
        WHERE r."id" = "runId"
          AND r."tenantId" = COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), 'default')
      )
    );

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      "ActionOperation",
      "DurableTaskRun",
      "DurableTaskStep",
      "TelegramUpdateReceipt",
      "LlmUsageEvent"
    TO jarvis_app;
  END IF;
END
$upgrade$;
"""

DOWNGRADE_SQL = """
DO $downgrade$
DECLARE
  v_tbl TEXT;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_app') THEN
    REVOKE ALL ON
      "ActionOperation",
      "DurableTaskRun",
      "DurableTaskStep",
      "TelegramUpdateReceipt",
      "LlmUsageEvent"
    FROM jarvis_app;
  END IF;

  -- Drop scoped partial unique & lookup indexes added by 0021.
  DROP INDEX IF EXISTS "LlmUsageDailySummary_scope_date_provider_model_surface_key";
  DROP INDEX IF EXISTS "TelegramLinkCode_tenant_owner_purpose_idx";
  DROP INDEX IF EXISTS "TelegramLink_chatId_nobot_active_key";
  DROP INDEX IF EXISTS "TelegramLink_botId_chatId_active_key";
  DROP INDEX IF EXISTS "TelegramLink_tenant_owner_active_key";
  DROP INDEX IF EXISTS "JarvisProposal_destinationKey_idx";
  DROP INDEX IF EXISTS "JarvisProposal_tenant_owner_operationKey_key";
  DROP INDEX IF EXISTS "PersonaConfig_tenant_owner_version_key";
  DROP INDEX IF EXISTS "ProviderSecret_global_fallback_keyName_key";
  DROP INDEX IF EXISTS "ProviderSecret_tenant_owner_keyName_key";
  DROP INDEX IF EXISTS "ObsidianNoteIndex_tenant_owner_relative_path_key";
  DROP INDEX IF EXISTS "JarvisSkill_tenant_owner_slug_key";
  DROP INDEX IF EXISTS "JarvisSettings_tenant_owner_key";
  DROP INDEX IF EXISTS "JarvisNotification_tenant_owner_dedupeKey_key";
  DROP INDEX IF EXISTS "Reminder_tenant_owner_dueAt_idx";
  DROP INDEX IF EXISTS "FinanceEntry_tenant_owner_type_date_idx";
  DROP INDEX IF EXISTS "RecurringCommitment_tenant_owner_active_idx";
  DROP INDEX IF EXISTS "FinanceBudget_tenant_owner_category_key";
  DROP INDEX IF EXISTS "ScheduleWindow_tenant_owner_name_key";
  DROP INDEX IF EXISTS "HabitLog_tenant_owner_habitName_logDate_key";
  DROP INDEX IF EXISTS "HabitDefinition_tenant_owner_name_key";
  DROP INDEX IF EXISTS "WorkspaceProject_tenant_owner_status_idx";
  DROP INDEX IF EXISTS "LifeGoal_tenant_owner_status_idx";
  DROP INDEX IF EXISTS "LifeArea_tenant_owner_slug_key";
  DROP INDEX IF EXISTS "JarvisTask_tenant_owner_status_idx";
  DROP INDEX IF EXISTS "JarvisTask_tenant_owner_google_task_id_key";
  DROP INDEX IF EXISTS "SessionVaultEntry_tenant_owner_site_idx";
  DROP INDEX IF EXISTS "SiteConnection_tenant_owner_site_key";
  DROP INDEX IF EXISTS "BrowserProviderConfig_tenant_owner_provider_key";
  DROP INDEX IF EXISTS "BrowserSiteConfig_tenant_owner_site_key";
  DROP INDEX IF EXISTS "BrowserSession_tenant_owner_status_idx";
  DROP INDEX IF EXISTS "JobApplication_tenant_owner_status_idx";
  DROP INDEX IF EXISTS "JobApplication_tenant_owner_dedupeHash_key";
  DROP INDEX IF EXISTS "CandidateApplyProfile_tenant_owner_key";
  DROP INDEX IF EXISTS "GmailTriageItem_tenant_owner_cred_idx";
  DROP INDEX IF EXISTS "GmailTriageItem_scope_msg_nocred_key";
  DROP INDEX IF EXISTS "GmailTriageItem_scope_cred_msg_key";
  DROP INDEX IF EXISTS "GoogleOAuthCredential_tenant_owner_status_idx";
  DROP INDEX IF EXISTS "GoogleOAuthCredential_tenant_owner_email_key";
  DROP INDEX IF EXISTS "GoogleOAuthCredential_tenant_owner_provider_key";

  -- Revert JarvisChatSession FK and columns before dropping DurableTaskRun.
  ALTER TABLE "JarvisChatSession" DROP CONSTRAINT IF EXISTS "JarvisChatSession_activeTaskRunId_fkey";
  ALTER TABLE "JarvisChatSession"
    DROP COLUMN IF EXISTS "activeTaskRunId",
    DROP COLUMN IF EXISTS "listeningStateJson";

  -- Drop new Wave 1 tables.
  DROP TABLE IF EXISTS "LlmUsageEvent";
  DROP TABLE IF EXISTS "TelegramUpdateReceipt";
  DROP TABLE IF EXISTS "DurableTaskStep";
  DROP TABLE IF EXISTS "DurableTaskRun";
  DROP TABLE IF EXISTS "ActionOperation";

  -- Revert TelegramLinkCode / TelegramLink columns & restore 0007 uniques.
  ALTER TABLE "TelegramLinkCode"
    DROP COLUMN IF EXISTS "purpose",
    DROP COLUMN IF EXISTS "botId",
    DROP COLUMN IF EXISTS "ownerId";
  ALTER TABLE "TelegramLink"
    DROP COLUMN IF EXISTS "quarantineReason",
    DROP COLUMN IF EXISTS "revokedAt",
    DROP COLUMN IF EXISTS "lastFailureAt",
    DROP COLUMN IF EXISTS "lastFailureCode",
    DROP COLUMN IF EXISTS "lastTestPromptId",
    DROP COLUMN IF EXISTS "verifiedAt",
    DROP COLUMN IF EXISTS "botUsername",
    DROP COLUMN IF EXISTS "botId",
    DROP COLUMN IF EXISTS "ownerId";
  CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLink_tenantId_key" ON "TelegramLink" ("tenantId");
  CREATE UNIQUE INDEX IF NOT EXISTS "TelegramLink_chatId_key" ON "TelegramLink" ("chatId");

  -- Revert JarvisProposal columns.
  ALTER TABLE "JarvisProposal"
    DROP COLUMN IF EXISTS "decidedBy",
    DROP COLUMN IF EXISTS "approvedAt",
    DROP COLUMN IF EXISTS "invalidatedReason",
    DROP COLUMN IF EXISTS "revision",
    DROP COLUMN IF EXISTS "resourceVersion",
    DROP COLUMN IF EXISTS "operationKey",
    DROP COLUMN IF EXISTS "destinationKey",
    DROP COLUMN IF EXISTS "actorId";

  -- Revert ProviderSecret additions.
  ALTER TABLE "ProviderSecret"
    DROP COLUMN IF EXISTS "quarantineReason",
    DROP COLUMN IF EXISTS "isGlobalFallback",
    DROP COLUMN IF EXISTS "ownerId";

  -- Revert BrowserSiteConfig PK back to site and drop surrogate id.
  ALTER TABLE "BrowserSiteConfig" DROP CONSTRAINT IF EXISTS "BrowserSiteConfig_pkey";
  ALTER TABLE "BrowserSiteConfig" ADD CONSTRAINT "BrowserSiteConfig_pkey" PRIMARY KEY ("site");
  ALTER TABLE "BrowserSiteConfig"
    DROP COLUMN IF EXISTS "quarantineReason",
    DROP COLUMN IF EXISTS "ownerId",
    DROP COLUMN IF EXISTS "id";

  -- Revert GmailTriageItem FK and columns.
  ALTER TABLE "GmailTriageItem" DROP CONSTRAINT IF EXISTS "GmailTriageItem_googleCredentialId_fkey";
  ALTER TABLE "GmailTriageItem"
    DROP COLUMN IF EXISTS "quarantineReason",
    DROP COLUMN IF EXISTS "googleCredentialId",
    DROP COLUMN IF EXISTS "ownerId",
    DROP COLUMN IF EXISTS "tenantId";

  -- Revert GoogleOAuthCredential columns.
  ALTER TABLE "GoogleOAuthCredential"
    DROP COLUMN IF EXISTS "quarantineReason",
    DROP COLUMN IF EXISTS "reconnectReason",
    DROP COLUMN IF EXISTS "capabilitySnapshotJson",
    DROP COLUMN IF EXISTS "lastCapabilityCheckAt",
    DROP COLUMN IF EXISTS "accountStatus",
    DROP COLUMN IF EXISTS "providerAccountId",
    DROP COLUMN IF EXISTS "ownerId",
    DROP COLUMN IF EXISTS "tenantId";

  -- Revert JobApplication additions.
  ALTER TABLE "JobApplication"
    DROP COLUMN IF EXISTS "annualMinInr",
    DROP COLUMN IF EXISTS "monthlyMinInr",
    DROP COLUMN IF EXISTS "salaryStatus",
    DROP COLUMN IF EXISTS "lastCheckedAt",
    DROP COLUMN IF EXISTS "postingDate",
    DROP COLUMN IF EXISTS "quarantineReason",
    DROP COLUMN IF EXISTS "ownerId";

  -- Restore CandidateApplyProfile default.
  ALTER TABLE "CandidateApplyProfile"
    DROP COLUMN IF EXISTS "quarantineReason",
    DROP COLUMN IF EXISTS "ownerId";
  ALTER TABLE "CandidateApplyProfile" ALTER COLUMN "id" SET DEFAULT 'singleton';

  -- Remove ownerId/quarantineReason from tables that already carried tenantId in 0005/0010.
  FOREACH v_tbl IN ARRAY ARRAY[
    'BrowserSession',
    'BrowserProviderConfig',
    'SiteConnection',
    'SessionVaultEntry',
    'JarvisTask',
    'LifeArea',
    'LifeGoal',
    'WorkspaceProject',
    'HabitDefinition',
    'HabitLog',
    'ScheduleWindow',
    'FinanceBudget',
    'RecurringCommitment',
    'FinanceEntry',
    'Reminder',
    'JarvisNotification',
    'JarvisSettings',
    'JarvisSkill',
    'ObsidianNoteIndex',
    'PersonaConfig',
    'LlmUsageDailySummary'
  ] LOOP
    EXECUTE format(
      'ALTER TABLE %I DROP COLUMN IF EXISTS "quarantineReason", DROP COLUMN IF EXISTS "ownerId"',
      v_tbl
    );
  END LOOP;

  -- Restore 0005/0010/0014/0016 unique indexes.
  CREATE UNIQUE INDEX IF NOT EXISTS "GoogleOAuthCredential_email_key" ON "GoogleOAuthCredential" ("email");
  CREATE UNIQUE INDEX IF NOT EXISTS "GmailTriageItem_gmailMessageId_key" ON "GmailTriageItem" ("gmailMessageId");
  CREATE UNIQUE INDEX IF NOT EXISTS "CandidateApplyProfile_tenantId_key" ON "CandidateApplyProfile" ("tenantId");
  CREATE UNIQUE INDEX IF NOT EXISTS "JobApplication_dedupeHash_key" ON "JobApplication" ("dedupeHash");
  CREATE UNIQUE INDEX IF NOT EXISTS "BrowserSiteConfig_tenantId_site_key" ON "BrowserSiteConfig" ("tenantId", "site");
  CREATE UNIQUE INDEX IF NOT EXISTS "BrowserProviderConfig_tenantId_provider_key" ON "BrowserProviderConfig" ("tenantId", "provider");
  CREATE UNIQUE INDEX IF NOT EXISTS "SiteConnection_tenantId_site_key" ON "SiteConnection" ("tenantId", "site");
  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisTask_google_task_id_key" ON "JarvisTask" ("google_task_id");
  CREATE UNIQUE INDEX IF NOT EXISTS "LifeArea_tenantId_slug_key" ON "LifeArea" ("tenantId", "slug");
  CREATE UNIQUE INDEX IF NOT EXISTS "HabitDefinition_tenantId_name_key" ON "HabitDefinition" ("tenantId", "name");
  CREATE UNIQUE INDEX IF NOT EXISTS "HabitLog_tenantId_habitName_logDate_key" ON "HabitLog" ("tenantId", "habitName", "logDate");
  CREATE UNIQUE INDEX IF NOT EXISTS "ScheduleWindow_tenantId_name_key" ON "ScheduleWindow" ("tenantId", "name");
  CREATE UNIQUE INDEX IF NOT EXISTS "FinanceBudget_tenantId_category_key" ON "FinanceBudget" ("tenantId", "category");
  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisNotification_tenantId_dedupeKey_key" ON "JarvisNotification" ("tenantId", "dedupeKey");
  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisSettings_tenantId_key" ON "JarvisSettings" ("tenantId");
  CREATE UNIQUE INDEX IF NOT EXISTS "JarvisSkill_tenantId_slug_key" ON "JarvisSkill" ("tenantId", "slug");
  CREATE UNIQUE INDEX IF NOT EXISTS "ObsidianNoteIndex_tenantId_relative_path_key" ON "ObsidianNoteIndex" ("tenantId", "relative_path");
  CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_keyName_key" ON "ProviderSecret" ("keyName");
  CREATE UNIQUE INDEX IF NOT EXISTS "PersonaConfig_tenantId_version_key" ON "PersonaConfig" ("tenantId", "version");
  CREATE UNIQUE INDEX IF NOT EXISTS "LlmUsageDailySummary_tenant_date_provider_model_surface_key"
    ON "LlmUsageDailySummary" ("tenantId", "date_ist", "provider", "model", "surface");
END
$downgrade$;
"""


def upgrade() -> None:
    op.execute(UPGRADE_SQL)


def downgrade() -> None:
    op.execute(DOWNGRADE_SQL)
