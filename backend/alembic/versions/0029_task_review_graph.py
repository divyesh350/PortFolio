"""Task-review workflow threads and LangGraph checkpoint tables.

Revision ID: 0029_task_review_graph
Revises: 0028_editable_approvals
Create Date: 2026-12-26
"""

from __future__ import annotations

from alembic import op

revision = "0029_task_review_graph"
down_revision = "0028_editable_approvals"
branch_labels = None
depends_on = None

UPGRADE_SQL = """
CREATE TABLE IF NOT EXISTS "JarvisWorkflowThread" (
  "id" TEXT PRIMARY KEY,
  "threadId" TEXT NOT NULL UNIQUE,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "ownerId" TEXT NOT NULL DEFAULT 'default',
  "sessionId" TEXT,
  "proposalId" TEXT NOT NULL,
  "workflowVersion" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'paused',
  "decisionId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "JarvisWorkflowThread_proposal_idx"
  ON "JarvisWorkflowThread" ("tenantId", "ownerId", "proposalId");
CREATE INDEX IF NOT EXISTS "JarvisWorkflowThread_session_idx"
  ON "JarvisWorkflowThread" ("tenantId", "ownerId", "sessionId");
CREATE INDEX IF NOT EXISTS "JarvisProposal_sessionId_idx"
  ON "JarvisProposal" ("tenantId", "ownerId", "sessionId");
CREATE TABLE IF NOT EXISTS checkpoint_migrations (v INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS checkpoints (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    parent_checkpoint_id TEXT,
    type TEXT,
    checkpoint JSONB NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}',
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);
CREATE TABLE IF NOT EXISTS checkpoint_blobs (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    channel TEXT NOT NULL,
    version TEXT NOT NULL,
    type TEXT NOT NULL,
    blob BYTEA,
    PRIMARY KEY (thread_id, checkpoint_ns, channel, version)
);
CREATE TABLE IF NOT EXISTS checkpoint_writes (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    channel TEXT NOT NULL,
    type TEXT,
    blob BYTEA NOT NULL,
    task_path TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);
CREATE INDEX IF NOT EXISTS checkpoints_thread_id_idx ON checkpoints(thread_id);
CREATE INDEX IF NOT EXISTS checkpoint_blobs_thread_id_idx ON checkpoint_blobs(thread_id);
CREATE INDEX IF NOT EXISTS checkpoint_writes_thread_id_idx ON checkpoint_writes(thread_id);
INSERT INTO checkpoint_migrations (v)
SELECT v FROM generate_series(0, 9) AS v
ON CONFLICT (v) DO NOTHING;
"""

DOWNGRADE_SQL = """
DROP TABLE IF EXISTS checkpoint_writes;
DROP TABLE IF EXISTS checkpoint_blobs;
DROP TABLE IF EXISTS checkpoints;
DROP TABLE IF EXISTS checkpoint_migrations;
DROP TABLE IF EXISTS "JarvisWorkflowThread";
"""


def upgrade() -> None:
    op.execute(UPGRADE_SQL)


def downgrade() -> None:
    op.execute(DOWNGRADE_SQL)
