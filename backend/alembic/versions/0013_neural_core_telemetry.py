"""JARVIS Neural Core telemetry tables (`JarvisExecutionRun`, `JarvisToolCallEvent`).

Revision ID: 0013_neural_core_telemetry
Revises: 0012_jarvis_v15_flagship_os
Create Date: 2026-12-15
"""

from __future__ import annotations

from alembic import op

revision = "0013_neural_core_telemetry"
down_revision = "0012_jarvis_v15_flagship_os"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS "JarvisExecutionRun" (
          "id" TEXT PRIMARY KEY,
          "triggerType" TEXT NOT NULL,
          "triggerRefId" TEXT,
          "title" TEXT NOT NULL,
          "status" TEXT NOT NULL DEFAULT 'running',
          "activeRegion" TEXT,
          "summary" TEXT,
          "latencyMs" INTEGER,
          "startedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "endedAt" TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS "JarvisExecutionRun_status_startedAt_idx"
          ON "JarvisExecutionRun" ("status", "startedAt" DESC);
        CREATE INDEX IF NOT EXISTS "JarvisExecutionRun_triggerType_startedAt_idx"
          ON "JarvisExecutionRun" ("triggerType", "startedAt" DESC);

        CREATE TABLE IF NOT EXISTS "JarvisToolCallEvent" (
          "id" TEXT PRIMARY KEY,
          "runId" TEXT NOT NULL REFERENCES "JarvisExecutionRun"("id") ON DELETE CASCADE,
          "sequence" INTEGER NOT NULL DEFAULT 0,
          "eventType" TEXT NOT NULL,
          "regionId" TEXT NOT NULL,
          "toolId" TEXT,
          "toolName" TEXT,
          "orbitId" TEXT,
          "status" TEXT NOT NULL DEFAULT 'ok',
          "summary" TEXT NOT NULL,
          "payloadJson" JSONB,
          "latencyMs" INTEGER,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "JarvisToolCallEvent_runId_sequence_idx"
          ON "JarvisToolCallEvent" ("runId", "sequence");
        CREATE INDEX IF NOT EXISTS "JarvisToolCallEvent_toolId_createdAt_idx"
          ON "JarvisToolCallEvent" ("toolId", "createdAt" DESC);
        CREATE INDEX IF NOT EXISTS "JarvisToolCallEvent_createdAt_idx"
          ON "JarvisToolCallEvent" ("createdAt" DESC);
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DROP TABLE IF EXISTS "JarvisToolCallEvent";
        DROP TABLE IF EXISTS "JarvisExecutionRun";
        """
    )
