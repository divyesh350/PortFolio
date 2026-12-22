"""Jarvis decision intelligence telemetry table.

Revision ID: 0022_jarvis_decision
Revises: 0021_v16_w1_isolation_tasks
Create Date: 2026-12-22
"""

from __future__ import annotations

from alembic import op

revision = "0022_jarvis_decision"
down_revision = "0021_v16_w1_isolation_tasks"
branch_labels = None
depends_on = None

UPGRADE_SQL = """
CREATE TABLE IF NOT EXISTS "JarvisDecisionEvent" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "runId" TEXT,
  "purpose" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "latencyMs" INTEGER,
  "confidence" DOUBLE PRECISION,
  "selectedAgent" TEXT,
  "fallbackReason" TEXT,
  "cacheHit" BOOLEAN NOT NULL DEFAULT false,
  "shadowDisagreement" BOOLEAN NOT NULL DEFAULT false,
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'ok',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "JarvisDecisionEvent_tenant_owner_created_idx"
  ON "JarvisDecisionEvent" ("tenantId", "ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS "JarvisDecisionEvent_runId_idx"
  ON "JarvisDecisionEvent" ("runId");
"""


def upgrade() -> None:
    op.execute(UPGRADE_SQL)


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS "JarvisDecisionEvent";')
