"""JARVIS multi-session chat threads.

Revision ID: 0015_jarvis_chat_sessions
Revises: 0014_jarvis_v16_multiagent_vault
Create Date: 2026-12-15
"""

from __future__ import annotations

from alembic import op

revision = "0015_jarvis_chat_sessions"
down_revision = "0014_jarvis_v16_multiagent_vault"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "JarvisChatSession" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "title" TEXT NOT NULL DEFAULT 'New Chat',
          "agentId" TEXT NOT NULL DEFAULT 'auto',
          "pinned" BOOLEAN NOT NULL DEFAULT FALSE,
          "archived" BOOLEAN NOT NULL DEFAULT FALSE,
          "lastMessageAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS "JarvisChatSession_archived_pinned_lastMessageAt_idx"
          ON "JarvisChatSession" ("archived", "pinned", "lastMessageAt");

        ALTER TABLE "JarvisMessage"
          ADD COLUMN IF NOT EXISTS "sessionId" TEXT REFERENCES "JarvisChatSession"("id") ON DELETE CASCADE;

        CREATE INDEX IF NOT EXISTS "JarvisMessage_sessionId_createdAt_idx"
          ON "JarvisMessage" ("sessionId", "createdAt");
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP INDEX IF EXISTS "JarvisMessage_sessionId_createdAt_idx";
        ALTER TABLE "JarvisMessage" DROP COLUMN IF EXISTS "sessionId";
        DROP INDEX IF EXISTS "JarvisChatSession_archived_pinned_lastMessageAt_idx";
        DROP TABLE IF EXISTS "JarvisChatSession";
        """
    )
