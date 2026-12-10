"""Add SupportGrant, TenantAccessLog, and UserConsent tables with FORCE RLS.

Revision ID: 0009_support_telemetry
Revises: 0008_billing_ledger
Create Date: 2026-12-10
"""

from __future__ import annotations

from alembic import op

revision = "0009_support_telemetry"
down_revision = "0008_billing_ledger"
branch_labels = None
depends_on = None

TRUST_TABLES = ("SupportGrant", "TenantAccessLog", "UserConsent")

# Migration lint anchors (FORCE RLS table names for CI):
# ALTER TABLE "SupportGrant" FORCE ROW LEVEL SECURITY
# ALTER TABLE "TenantAccessLog" FORCE ROW LEVEL SECURITY
# ALTER TABLE "UserConsent" FORCE ROW LEVEL SECURITY


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "SupportGrant" (
            "id"        TEXT PRIMARY KEY,
            "tenantId"  TEXT NOT NULL,
            "scope"     TEXT NOT NULL DEFAULT 'diagnostics',
            "expiresAt" TIMESTAMPTZ NOT NULL,
            "revokedAt" TIMESTAMPTZ,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "SupportGrant_tenantId_idx" ON "SupportGrant" ("tenantId");

        CREATE TABLE IF NOT EXISTS "TenantAccessLog" (
            "id"        TEXT PRIMARY KEY,
            "tenantId"  TEXT NOT NULL,
            "actor"     TEXT NOT NULL,
            "action"    TEXT NOT NULL,
            "grantId"   TEXT NOT NULL DEFAULT '',
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "TenantAccessLog_tenantId_createdAt_idx"
            ON "TenantAccessLog" ("tenantId", "createdAt");

        CREATE TABLE IF NOT EXISTS "UserConsent" (
            "id"             TEXT PRIMARY KEY,
            "tenantId"       TEXT NOT NULL UNIQUE,
            "productUpdates" BOOLEAN NOT NULL DEFAULT FALSE,
            "marketing"      BOOLEAN NOT NULL DEFAULT FALSE,
            "tosVersion"     TEXT NOT NULL DEFAULT '1.0',
            "privacyVersion" TEXT NOT NULL DEFAULT '1.0',
            "acceptedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "UserConsent_tenantId_idx" ON "UserConsent" ("tenantId");
        """
    )

    for tbl in TRUST_TABLES:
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

    op.execute(
        """
        GRANT SELECT, INSERT, UPDATE ON "SupportGrant", "UserConsent" TO jarvis_app;
        GRANT SELECT ON "TenantAccessLog" TO jarvis_app;
        GRANT SELECT ON "SupportGrant" TO jarvis_owner_ops;
        GRANT SELECT, INSERT ON "TenantAccessLog" TO jarvis_owner_ops;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        REVOKE ALL ON "SupportGrant", "TenantAccessLog", "UserConsent"
            FROM jarvis_app, jarvis_owner_ops;
        DROP TABLE IF EXISTS "UserConsent";
        DROP TABLE IF EXISTS "TenantAccessLog";
        DROP TABLE IF EXISTS "SupportGrant";
        """
    )
