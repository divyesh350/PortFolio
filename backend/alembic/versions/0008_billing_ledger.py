"""Add JARVIS v13 owner-managed Plan, PlanVersion, Subscription, CreditLedger, and BillingEvent.

Revision ID: 0008_billing_ledger
Revises: 0007_telegram_links
Create Date: 2026-12-10
"""

from __future__ import annotations

from alembic import op

revision = "0008_billing_ledger"
down_revision = "0007_telegram_links"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "Plan" (
            "id"        TEXT PRIMARY KEY,
            "key"       TEXT NOT NULL UNIQUE,
            "name"      TEXT NOT NULL,
            "status"    TEXT NOT NULL DEFAULT 'active',
            "sortOrder" INTEGER NOT NULL DEFAULT 0,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "PlanVersion" (
            "id"                 TEXT PRIMARY KEY,
            "planId"             TEXT NOT NULL REFERENCES "Plan"("id"),
            "version"            INTEGER NOT NULL,
            "priceInrPaise"      INTEGER NOT NULL DEFAULT 0,
            "priceUsdCents"      INTEGER NOT NULL DEFAULT 0,
            "limitsJson"         JSONB NOT NULL DEFAULT '{}'::jsonb,
            "gatewayPlanIdsJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "effectiveFrom"      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "createdAt"          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE ("planId", "version")
        );

        CREATE TABLE IF NOT EXISTS "Subscription" (
            "id"            TEXT PRIMARY KEY,
            "tenantId"      TEXT NOT NULL UNIQUE,
            "planVersionId" TEXT NOT NULL REFERENCES "PlanVersion"("id"),
            "gateway"       TEXT NOT NULL DEFAULT 'none',
            "gatewaySubId"  TEXT,
            "status"        TEXT NOT NULL DEFAULT 'trialing',
            "periodEnd"     TIMESTAMPTZ,
            "version"       INTEGER NOT NULL DEFAULT 1,
            "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "Subscription_tenantId_idx" ON "Subscription" ("tenantId");

        CREATE TABLE IF NOT EXISTS "CreditLedger" (
            "id"             TEXT PRIMARY KEY,
            "tenantId"       TEXT NOT NULL,
            "entryType"      TEXT NOT NULL,
            "amountCredits"  INTEGER NOT NULL,
            "idempotencyKey" TEXT NOT NULL UNIQUE,
            "referenceId"    TEXT NOT NULL DEFAULT '',
            "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "CreditLedger_tenantId_createdAt_idx"
            ON "CreditLedger" ("tenantId", "createdAt");

        CREATE TABLE IF NOT EXISTS "BillingEvent" (
            "id"              TEXT PRIMARY KEY,
            "provider"        TEXT NOT NULL,
            "providerEventId" TEXT NOT NULL,
            "payloadHash"     TEXT NOT NULL,
            "processedAt"     TIMESTAMPTZ,
            "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE ("provider", "providerEventId")
        );

        ALTER TABLE "Subscription" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "Subscription" FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "tenant_isolation_policy" ON "Subscription";
        CREATE POLICY "tenant_isolation_policy" ON "Subscription"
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

        ALTER TABLE "CreditLedger" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "CreditLedger" FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "tenant_isolation_policy" ON "CreditLedger";
        CREATE POLICY "tenant_isolation_policy" ON "CreditLedger"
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

        -- Seed initial Plan + immutable PlanVersion v1 catalog
        INSERT INTO "Plan" ("id", "key", "name", "status", "sortOrder") VALUES
            ('plan_starter', 'starter', 'Starter', 'active', 1),
            ('plan_pro', 'pro', 'Pro', 'active', 2),
            ('plan_ultra', 'ultra', 'Ultra', 'active', 3)
        ON CONFLICT ("key") DO NOTHING;

        INSERT INTO "PlanVersion" ("id", "planId", "version", "priceInrPaise", "priceUsdCents", "limitsJson") VALUES
            ('pv_starter_1', 'plan_starter', 1, 0, 0, jsonb_build_object(
                'docker_browser', false,
                'max_concurrent_browsers', 0,
                'browser_minutes_cap', 0,
                'vector_chunks', 2000,
                'managed_credits', 40,
                'telegram_voice_seconds', 0,
                'public_recruiter_ai_daily', 0
            )),
            ('pv_pro_1', 'plan_pro', 1, 99900, 1200, jsonb_build_object(
                'docker_browser', true,
                'max_concurrent_browsers', 1,
                'browser_minutes_cap', 900,
                'vector_chunks', 10000,
                'managed_credits', 200,
                'telegram_voice_seconds', 120,
                'public_recruiter_ai_daily', 50
            )),
            ('pv_ultra_1', 'plan_ultra', 1, 299900, 4900, jsonb_build_object(
                'docker_browser', true,
                'max_concurrent_browsers', 2,
                'browser_minutes_cap', 1800,
                'vector_chunks', 30000,
                'managed_credits', 2000,
                'telegram_voice_seconds', 600,
                'public_recruiter_ai_daily', 500
            ))
        ON CONFLICT ("planId", "version") DO NOTHING;

        GRANT SELECT, INSERT, UPDATE ON "Subscription" TO jarvis_app;
        GRANT SELECT, INSERT ON "CreditLedger" TO jarvis_app;
        GRANT SELECT, INSERT, UPDATE ON "Plan", "PlanVersion", "BillingEvent" TO jarvis_owner_ops;
        GRANT SELECT ON "Subscription", "CreditLedger" TO jarvis_owner_ops;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        REVOKE ALL ON "Subscription", "CreditLedger", "Plan", "PlanVersion", "BillingEvent"
            FROM jarvis_app, jarvis_owner_ops;
        DROP TABLE IF EXISTS "BillingEvent";
        DROP TABLE IF EXISTS "CreditLedger";
        DROP TABLE IF EXISTS "Subscription";
        DROP TABLE IF EXISTS "PlanVersion";
        DROP TABLE IF EXISTS "Plan";
        """
    )
