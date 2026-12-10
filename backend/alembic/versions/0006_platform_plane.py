"""Add JARVIS v13 platform plane tables, DB roles, Tenant extensions, Session, and Portfolio CMS split.

Revision ID: 0006_platform_plane
Revises: 0005_jarvis_v12_m4_multitenant
Create Date: 2026-12-10
"""

from __future__ import annotations

from alembic import op

revision = "0006_platform_plane"
down_revision = "0005_jarvis_v12_m4_multitenant"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 1. Create least-privilege database roles (idempotent)
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_app') THEN
                CREATE ROLE jarvis_app NOLOGIN NOBYPASSRLS;
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_owner_ops') THEN
                CREATE ROLE jarvis_owner_ops NOLOGIN NOBYPASSRLS;
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_migrator') THEN
                CREATE ROLE jarvis_migrator NOLOGIN;
            END IF;
        END
        $$;
        """
    )

    # 2. Extend Tenant with v13 lifecycle & crypto-shredding columns
    op.execute(
        """
        ALTER TABLE "Tenant"
            ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active',
            ADD COLUMN IF NOT EXISTS "dekSalt" TEXT,
            ADD COLUMN IF NOT EXISTS "planOverride" TEXT,
            ADD COLUMN IF NOT EXISTS "limitsJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
            ADD COLUMN IF NOT EXISTS "signupSource" TEXT NOT NULL DEFAULT 'invite',
            ADD COLUMN IF NOT EXISTS "region" TEXT NOT NULL DEFAULT 'in';

        UPDATE "Tenant"
        SET "planOverride" = 'ultra', "status" = 'active'
        WHERE "id" = 'default' AND "planOverride" IS NULL;
        """
    )

    # 3. Tenant-scoped Session table (FORCE RLS)
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "Session" (
            "id"        TEXT PRIMARY KEY,
            "userId"    TEXT NOT NULL,
            "tenantId"  TEXT NOT NULL,
            "role"      TEXT NOT NULL DEFAULT 'user',
            "uaHash"    TEXT,
            "ipPrefix"  TEXT,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "expiresAt" TIMESTAMPTZ NOT NULL,
            "revokedAt" TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS "Session_tenantId_idx" ON "Session" ("tenantId");
        CREATE INDEX IF NOT EXISTS "Session_userId_idx" ON "Session" ("userId");

        ALTER TABLE "Session" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "Session" FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "tenant_isolation_policy" ON "Session";
        CREATE POLICY "tenant_isolation_policy" ON "Session"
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

    # 4. Platform-scoped tables (NO tenantId, zero grants to jarvis_app)
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "PlatformAdmin" (
            "id"                      TEXT PRIMARY KEY,
            "email"                   TEXT NOT NULL UNIQUE,
            "status"                  TEXT NOT NULL DEFAULT 'active',
            "webauthnCredentialsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
            "telegramChatId"          TEXT UNIQUE,
            "lastLoginAt"             TIMESTAMPTZ,
            "createdAt"               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"               TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "PlatformSecret" (
            "id"         TEXT PRIMARY KEY,
            "name"       TEXT NOT NULL UNIQUE,
            "ciphertext" TEXT NOT NULL,
            "iv"         TEXT NOT NULL,
            "authTag"    TEXT NOT NULL,
            "wrappedDek" TEXT NOT NULL,
            "keyVersion" INTEGER NOT NULL DEFAULT 1,
            "lastFour"   TEXT NOT NULL,
            "updatedBy"  TEXT NOT NULL,
            "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "PlatformSetting" (
            "key"       TEXT PRIMARY KEY,
            "valueJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "FeatureFlag" (
            "key"                TEXT PRIMARY KEY,
            "enabled"            BOOLEAN NOT NULL DEFAULT TRUE,
            "tenantOverrideJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "updatedAt"          TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "OwnerAuditLog" (
            "id"          TEXT PRIMARY KEY,
            "actor"       TEXT NOT NULL,
            "action"      TEXT NOT NULL,
            "target"      TEXT NOT NULL DEFAULT '',
            "ip"          TEXT NOT NULL DEFAULT '',
            "ua"          TEXT NOT NULL DEFAULT '',
            "detailsJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "prevHash"    TEXT NOT NULL,
            "rowHash"     TEXT NOT NULL,
            "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "OwnerAuditLog_createdAt_idx" ON "OwnerAuditLog" ("createdAt");

        CREATE TABLE IF NOT EXISTS "Invite" (
            "id"         TEXT PRIMARY KEY,
            "email"      TEXT NOT NULL,
            "tokenHash"  TEXT NOT NULL UNIQUE,
            "status"     TEXT NOT NULL DEFAULT 'pending',
            "expiresAt"  TIMESTAMPTZ NOT NULL,
            "approvedBy" TEXT NOT NULL DEFAULT '',
            "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "WaitlistEntry" (
            "id"        TEXT PRIMARY KEY,
            "email"     TEXT NOT NULL UNIQUE,
            "note"      TEXT NOT NULL DEFAULT '',
            "status"    TEXT NOT NULL DEFAULT 'pending',
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "Broadcast" (
            "id"                TEXT PRIMARY KEY,
            "body"              TEXT NOT NULL,
            "audienceQueryJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "status"            TEXT NOT NULL DEFAULT 'draft',
            "approvedBy"        TEXT NOT NULL DEFAULT '',
            "sentCount"         INTEGER NOT NULL DEFAULT 0,
            "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        -- Portfolio CMS split from tenant tables
        CREATE TABLE IF NOT EXISTS "PortfolioProject" (
            "id"          TEXT PRIMARY KEY,
            "slug"        TEXT NOT NULL UNIQUE,
            "title"       TEXT NOT NULL,
            "summary"     TEXT NOT NULL,
            "stackJson"   JSONB NOT NULL DEFAULT '[]'::jsonb,
            "liveUrl"     TEXT,
            "repoUrl"     TEXT,
            "featured"    BOOLEAN NOT NULL DEFAULT FALSE,
            "sortOrder"   INTEGER NOT NULL DEFAULT 0,
            "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "PortfolioExperience" (
            "id"             TEXT PRIMARY KEY,
            "company"        TEXT NOT NULL,
            "role"           TEXT NOT NULL,
            "period"         TEXT NOT NULL,
            "highlightsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
            "sortOrder"      INTEGER NOT NULL DEFAULT 0,
            "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "PortfolioSkillGroup" (
            "id"        TEXT PRIMARY KEY,
            "name"      TEXT NOT NULL UNIQUE,
            "itemsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
            "sortOrder" INTEGER NOT NULL DEFAULT 0,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "PortfolioResume" (
            "id"        TEXT PRIMARY KEY,
            "version"   INTEGER NOT NULL UNIQUE,
            "b2Key"     TEXT,
            "fileName"  TEXT NOT NULL,
            "isActive"  BOOLEAN NOT NULL DEFAULT FALSE,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        -- Content-free telemetry rollups readable by jarvis_owner_ops
        CREATE TABLE IF NOT EXISTS "TenantUsageDaily" (
            "tenantId"          TEXT NOT NULL,
            "day"               DATE NOT NULL,
            "byokCalls"         INTEGER NOT NULL DEFAULT 0,
            "managedCalls"      INTEGER NOT NULL DEFAULT 0,
            "tokensIn"          INTEGER NOT NULL DEFAULT 0,
            "tokensOut"         INTEGER NOT NULL DEFAULT 0,
            "browserMinutes"    INTEGER NOT NULL DEFAULT 0,
            "errorCount"        INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY ("tenantId", "day")
        );

        CREATE TABLE IF NOT EXISTS "TenantHealth" (
            "tenantId"        TEXT PRIMARY KEY,
            "lastActiveAt"    TIMESTAMPTZ,
            "googleLinked"    BOOLEAN NOT NULL DEFAULT FALSE,
            "telegramLinked"  BOOLEAN NOT NULL DEFAULT FALSE,
            "pgRowsCount"     INTEGER NOT NULL DEFAULT 0,
            "vectorChunks"    INTEGER NOT NULL DEFAULT 0,
            "b2Bytes"         BIGINT NOT NULL DEFAULT 0,
            "lastErrorCode"   TEXT,
            "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "TenantCost" (
            "tenantId"        TEXT NOT NULL,
            "day"             DATE NOT NULL,
            "managedUsdCents" INTEGER NOT NULL DEFAULT 0,
            "browserUsdCents" INTEGER NOT NULL DEFAULT 0,
            "storageUsdCents" INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY ("tenantId", "day")
        );
        """
    )

    # 5. Seed default FeatureFlags & PlatformSettings
    op.execute(
        """
        INSERT INTO "PlatformSetting" ("key", "valueJson") VALUES
            ('signups_mode', '{"mode": "invite"}'::jsonb),
            ('capacity_caps', '{"max_active_tenants": 10, "pg_warn_pct": 60, "pg_close_pct": 75}'::jsonb),
            ('spend_breakers', '{"daily_managed_usd_cents": 500}'::jsonb)
        ON CONFLICT ("key") DO NOTHING;

        INSERT INTO "FeatureFlag" ("key", "enabled") VALUES
            ('browser_enabled', TRUE),
            ('managed_ai_enabled', TRUE),
            ('telegram_enabled', TRUE),
            ('public_recruiter_ai_enabled', TRUE),
            ('billing_checkout_enabled', FALSE),
            ('read_only_mode', FALSE)
        ON CONFLICT ("key") DO NOTHING;
        """
    )

    # 6. Role grants: jarvis_owner_ops gets telemetry + platform tables ONLY (no content tables)
    op.execute(
        """
        GRANT USAGE ON SCHEMA public TO jarvis_app, jarvis_owner_ops;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "Session" TO jarvis_app;
        GRANT SELECT ON "Tenant", "TenantUsageDaily", "TenantHealth", "TenantCost",
            "PlatformAdmin", "PlatformSetting", "FeatureFlag", "Invite",
            "WaitlistEntry", "Broadcast", "PortfolioProject", "PortfolioExperience",
            "PortfolioSkillGroup", "PortfolioResume" TO jarvis_owner_ops;
        GRANT UPDATE ("status", "planTier", "billingStatus", "planOverride", "limitsJson", "browserMinutesCap")
            ON "Tenant" TO jarvis_owner_ops;
        GRANT SELECT, INSERT ON "OwnerAuditLog" TO jarvis_owner_ops;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        REVOKE ALL ON "OwnerAuditLog" FROM jarvis_owner_ops;
        REVOKE ALL ON "Tenant" FROM jarvis_owner_ops;
        REVOKE ALL ON "Session" FROM jarvis_app;
        DROP TABLE IF EXISTS "TenantCost";
        DROP TABLE IF EXISTS "TenantHealth";
        DROP TABLE IF EXISTS "TenantUsageDaily";
        DROP TABLE IF EXISTS "PortfolioResume";
        DROP TABLE IF EXISTS "PortfolioSkillGroup";
        DROP TABLE IF EXISTS "PortfolioExperience";
        DROP TABLE IF EXISTS "PortfolioProject";
        DROP TABLE IF EXISTS "Broadcast";
        DROP TABLE IF EXISTS "WaitlistEntry";
        DROP TABLE IF EXISTS "Invite";
        DROP TABLE IF EXISTS "OwnerAuditLog";
        DROP TABLE IF EXISTS "FeatureFlag";
        DROP TABLE IF EXISTS "PlatformSetting";
        DROP TABLE IF EXISTS "PlatformSecret";
        DROP TABLE IF EXISTS "PlatformAdmin";
        DROP TABLE IF EXISTS "Session";
        ALTER TABLE "Tenant"
            DROP COLUMN IF EXISTS "region",
            DROP COLUMN IF EXISTS "signupSource",
            DROP COLUMN IF EXISTS "limitsJson",
            DROP COLUMN IF EXISTS "planOverride",
            DROP COLUMN IF EXISTS "dekSalt",
            DROP COLUMN IF EXISTS "status";
        """
    )
