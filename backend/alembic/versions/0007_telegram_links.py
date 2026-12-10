"""Add multi-tenant TelegramLink and TelegramLinkCode tables with FORCE RLS.

Revision ID: 0007_telegram_links
Revises: 0006_platform_plane
Create Date: 2026-12-10
"""

from __future__ import annotations

from alembic import op

revision = "0007_telegram_links"
down_revision = "0006_platform_plane"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "TelegramLink" (
            "id"             TEXT PRIMARY KEY,
            "tenantId"       TEXT NOT NULL UNIQUE,
            "chatId"         TEXT NOT NULL UNIQUE,
            "telegramUserId" TEXT NOT NULL,
            "username"       TEXT NOT NULL DEFAULT '',
            "status"         TEXT NOT NULL DEFAULT 'active',
            "muted"          BOOLEAN NOT NULL DEFAULT FALSE,
            "linkedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "TelegramLink_tenantId_idx" ON "TelegramLink" ("tenantId");
        CREATE INDEX IF NOT EXISTS "TelegramLink_chatId_idx" ON "TelegramLink" ("chatId");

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
        CREATE INDEX IF NOT EXISTS "TelegramLinkCode_tenantId_idx"
            ON "TelegramLinkCode" ("tenantId");

        ALTER TABLE "TelegramLink" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "TelegramLink" FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "tenant_isolation_policy" ON "TelegramLink";
        CREATE POLICY "tenant_isolation_policy" ON "TelegramLink"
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

        ALTER TABLE "TelegramLinkCode" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "TelegramLinkCode" FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "tenant_isolation_policy" ON "TelegramLinkCode";
        CREATE POLICY "tenant_isolation_policy" ON "TelegramLinkCode"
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

        GRANT SELECT, INSERT, UPDATE, DELETE ON "TelegramLink", "TelegramLinkCode" TO jarvis_app;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        REVOKE ALL ON "TelegramLink", "TelegramLinkCode" FROM jarvis_app;
        DROP TABLE IF EXISTS "TelegramLinkCode";
        DROP TABLE IF EXISTS "TelegramLink";
        """
    )
