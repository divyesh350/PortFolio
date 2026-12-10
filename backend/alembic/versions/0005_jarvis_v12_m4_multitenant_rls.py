"""Add M4 Tenant table, tenantId columns, composite unique constraints, and PostgreSQL RLS.

Revision ID: 0005_jarvis_v12_m4_multitenant
Revises: 0004_jarvis_v12_m3_onboarding
Create Date: 2026-12-09
"""

from __future__ import annotations

from alembic import op

revision = "0005_jarvis_v12_m4_multitenant"
down_revision = "0004_jarvis_v12_m3_onboarding"
branch_labels = None
depends_on = None

TENANT_TABLES = (
    "AdminUser",
    "User",
    "PersonaConfig",
    "KnowledgeEmbedding",
    "JarvisMessage",
    "JarvisProposal",
    "LifeArea",
    "LifeGoal",
    "WorkspaceProject",
    "HabitDefinition",
    "ScheduleWindow",
    "JarvisTask",
    "TaskSubtask",
    "FinanceBudget",
    "RecurringCommitment",
    "HabitLog",
    "FinanceEntry",
    "JobApplication",
    "Reminder",
    "JarvisNotification",
    "BriefingDispatch",
    "ProviderSecret",
    "LlmUsageLog",
    "JarvisSettings",
    "BrowserSession",
    "BrowserSiteConfig",
    "BrowserProviderConfig",
    "SiteConnection",
    "SessionVaultEntry",
    "ResumeDocument",
    "CronRunLog",
    "PersonaRule",
    "AgentFeedback",
    "TrainingArtifact",
    "TurnFailure",
    "ObsidianNoteIndex",
    "LlmUsageDailySummary",
    "CandidateApplyProfile",
    "OnboardingDraft",
)


def upgrade() -> None:
    op.execute(
        """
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
            "createdAt"             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"             TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        INSERT INTO "Tenant" ("id", "slug", "planTier", "billingStatus", "aiKeyMode", "browserMinutesCap")
        VALUES ('default', 'default', 'ultra', 'active', 'byok', 9999)
        ON CONFLICT ("id") DO NOTHING;
        """
    )

    for tbl in TENANT_TABLES:
        op.execute(
            f"""
            ALTER TABLE "{tbl}"
                ADD COLUMN IF NOT EXISTS "tenantId" TEXT NOT NULL DEFAULT 'default';
            CREATE INDEX IF NOT EXISTS "{tbl}_tenantId_idx" ON "{tbl}" ("tenantId");
            """
        )

    # Convert single-column unique constraints to composite (tenantId, ...) indexes.
    # Prisma and earlier Alembic revisions create these as UNIQUE constraints, which
    # own the same-named index. DROP INDEX fails until that constraint is dropped.
    op.execute(
        """
        ALTER TABLE "PersonaConfig" DROP CONSTRAINT IF EXISTS "PersonaConfig_version_key";
        DROP INDEX IF EXISTS "PersonaConfig_version_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "PersonaConfig_tenantId_version_key"
            ON "PersonaConfig" ("tenantId", "version");

        ALTER TABLE "LifeArea" DROP CONSTRAINT IF EXISTS "LifeArea_slug_key";
        DROP INDEX IF EXISTS "LifeArea_slug_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "LifeArea_tenantId_slug_key"
            ON "LifeArea" ("tenantId", "slug");

        ALTER TABLE "HabitDefinition" DROP CONSTRAINT IF EXISTS "HabitDefinition_name_key";
        DROP INDEX IF EXISTS "HabitDefinition_name_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "HabitDefinition_tenantId_name_key"
            ON "HabitDefinition" ("tenantId", "name");

        ALTER TABLE "ScheduleWindow" DROP CONSTRAINT IF EXISTS "ScheduleWindow_name_key";
        DROP INDEX IF EXISTS "ScheduleWindow_name_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "ScheduleWindow_tenantId_name_key"
            ON "ScheduleWindow" ("tenantId", "name");

        ALTER TABLE "FinanceBudget" DROP CONSTRAINT IF EXISTS "FinanceBudget_category_key";
        DROP INDEX IF EXISTS "FinanceBudget_category_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "FinanceBudget_tenantId_category_key"
            ON "FinanceBudget" ("tenantId", "category");

        ALTER TABLE "HabitLog" DROP CONSTRAINT IF EXISTS "HabitLog_habitName_logDate_key";
        DROP INDEX IF EXISTS "HabitLog_habitName_logDate_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "HabitLog_tenantId_habitName_logDate_key"
            ON "HabitLog" ("tenantId", "habitName", "logDate");

        ALTER TABLE "JobApplication" DROP CONSTRAINT IF EXISTS "JobApplication_urlHash_key";
        DROP INDEX IF EXISTS "JobApplication_urlHash_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "JobApplication_tenantId_urlHash_key"
            ON "JobApplication" ("tenantId", "urlHash");

        ALTER TABLE "JarvisNotification" DROP CONSTRAINT IF EXISTS "JarvisNotification_dedupeKey_key";
        DROP INDEX IF EXISTS "JarvisNotification_dedupeKey_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "JarvisNotification_tenantId_dedupeKey_key"
            ON "JarvisNotification" ("tenantId", "dedupeKey");

        ALTER TABLE "BriefingDispatch" DROP CONSTRAINT IF EXISTS "BriefingDispatch_windowId_dispatchDate_key";
        DROP INDEX IF EXISTS "BriefingDispatch_windowId_dispatchDate_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "BriefingDispatch_tenantId_windowId_dispatchDate_key"
            ON "BriefingDispatch" ("tenantId", "windowId", "dispatchDate");

        ALTER TABLE "ProviderSecret" DROP CONSTRAINT IF EXISTS "ProviderSecret_provider_key";
        DROP INDEX IF EXISTS "ProviderSecret_provider_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_tenantId_provider_key"
            ON "ProviderSecret" ("tenantId", "provider");

        ALTER TABLE "BrowserProviderConfig" DROP CONSTRAINT IF EXISTS "BrowserProviderConfig_provider_key";
        DROP INDEX IF EXISTS "BrowserProviderConfig_provider_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "BrowserProviderConfig_tenantId_provider_key"
            ON "BrowserProviderConfig" ("tenantId", "provider");

        ALTER TABLE "SiteConnection" DROP CONSTRAINT IF EXISTS "SiteConnection_site_key";
        DROP INDEX IF EXISTS "SiteConnection_site_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "SiteConnection_tenantId_site_key"
            ON "SiteConnection" ("tenantId", "site");

        CREATE UNIQUE INDEX IF NOT EXISTS "BrowserSiteConfig_tenantId_site_key"
            ON "BrowserSiteConfig" ("tenantId", "site");

        ALTER TABLE "ResumeDocument" DROP CONSTRAINT IF EXISTS "ResumeDocument_version_key";
        DROP INDEX IF EXISTS "ResumeDocument_version_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "ResumeDocument_tenantId_version_key"
            ON "ResumeDocument" ("tenantId", "version");

        ALTER TABLE "TrainingArtifact" DROP CONSTRAINT IF EXISTS "TrainingArtifact_version_key";
        DROP INDEX IF EXISTS "TrainingArtifact_version_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "TrainingArtifact_tenantId_version_key"
            ON "TrainingArtifact" ("tenantId", "version");

        ALTER TABLE "ObsidianNoteIndex" DROP CONSTRAINT IF EXISTS "ObsidianNoteIndex_relative_path_key";
        DROP INDEX IF EXISTS "ObsidianNoteIndex_relative_path_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "ObsidianNoteIndex_tenantId_relative_path_key"
            ON "ObsidianNoteIndex" ("tenantId", "relative_path");

        ALTER TABLE "LlmUsageDailySummary" DROP CONSTRAINT IF EXISTS "LlmUsageDailySummary_date_provider_model_surface_key";
        DROP INDEX IF EXISTS "LlmUsageDailySummary_date_provider_model_surface_key";
        CREATE UNIQUE INDEX IF NOT EXISTS "LlmUsageDailySummary_tenant_date_provider_model_surface_key"
            ON "LlmUsageDailySummary" ("tenantId", "date_ist", "provider", "model", "surface");

        CREATE UNIQUE INDEX IF NOT EXISTS "JarvisSettings_tenantId_key"
            ON "JarvisSettings" ("tenantId");
        CREATE UNIQUE INDEX IF NOT EXISTS "CandidateApplyProfile_tenantId_key"
            ON "CandidateApplyProfile" ("tenantId");
        CREATE UNIQUE INDEX IF NOT EXISTS "OnboardingDraft_tenantId_key"
            ON "OnboardingDraft" ("tenantId");
        """
    )

    # Enable & force PostgreSQL Row-Level Security on every tenant-scoped table
    for tbl in TENANT_TABLES:
        op.execute(
            f"""
            ALTER TABLE "{tbl}" ENABLE ROW LEVEL SECURITY;
            ALTER TABLE "{tbl}" FORCE ROW LEVEL SECURITY;
            DROP POLICY IF EXISTS "tenant_isolation_policy" ON "{tbl}";
            CREATE POLICY "tenant_isolation_policy" ON "{tbl}"
                USING (
                    "tenantId" = COALESCE(
                        NULLIF(current_setting('app.current_tenant_id', true), ''),
                        'default'
                    )
                )
                WITH CHECK (
                    "tenantId" = COALESCE(
                        NULLIF(current_setting('app.current_tenant_id', true), ''),
                        'default'
                    )
                );
            """
        )


def downgrade() -> None:
    for tbl in TENANT_TABLES:
        op.execute(
            f"""
            DROP POLICY IF EXISTS "tenant_isolation_policy" ON "{tbl}";
            ALTER TABLE "{tbl}" NO FORCE ROW LEVEL SECURITY;
            ALTER TABLE "{tbl}" DISABLE ROW LEVEL SECURITY;
            DROP INDEX IF EXISTS "{tbl}_tenantId_idx";
            """
        )

    op.execute(
        """
        DROP INDEX IF EXISTS "OnboardingDraft_tenantId_key";
        DROP INDEX IF EXISTS "CandidateApplyProfile_tenantId_key";
        DROP INDEX IF EXISTS "JarvisSettings_tenantId_key";
        DROP INDEX IF EXISTS "LlmUsageDailySummary_tenant_date_provider_model_surface_key";
        DROP INDEX IF EXISTS "ObsidianNoteIndex_tenantId_relative_path_key";
        DROP INDEX IF EXISTS "TrainingArtifact_tenantId_version_key";
        DROP INDEX IF EXISTS "ResumeDocument_tenantId_version_key";
        DROP INDEX IF EXISTS "BrowserSiteConfig_tenantId_site_key";
        DROP INDEX IF EXISTS "SiteConnection_tenantId_site_key";
        DROP INDEX IF EXISTS "BrowserProviderConfig_tenantId_provider_key";
        DROP INDEX IF EXISTS "ProviderSecret_tenantId_provider_key";
        DROP INDEX IF EXISTS "BriefingDispatch_tenantId_windowId_dispatchDate_key";
        DROP INDEX IF EXISTS "JarvisNotification_tenantId_dedupeKey_key";
        DROP INDEX IF EXISTS "JobApplication_tenantId_urlHash_key";
        DROP INDEX IF EXISTS "HabitLog_tenantId_habitName_logDate_key";
        DROP INDEX IF EXISTS "FinanceBudget_tenantId_category_key";
        DROP INDEX IF EXISTS "ScheduleWindow_tenantId_name_key";
        DROP INDEX IF EXISTS "HabitDefinition_tenantId_name_key";
        DROP INDEX IF EXISTS "LifeArea_tenantId_slug_key";
        DROP INDEX IF EXISTS "PersonaConfig_tenantId_version_key";
        """
    )

    for tbl in TENANT_TABLES:
        op.execute(f'ALTER TABLE "{tbl}" DROP COLUMN IF EXISTS "tenantId";')

    op.execute('DROP TABLE IF EXISTS "Tenant";')
