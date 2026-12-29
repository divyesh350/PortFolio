"""Add step-level checkpoint, Retry-After, and cross-chat recall columns to DurableTaskRun.

Revision ID: 0032_task_recall_checkpoints
Revises: 0031_conversation_summary
Create Date: 2026-12-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0032_task_recall_checkpoints"
down_revision = "0031_conversation_summary"
branch_labels = None
depends_on = None

_SQL_PATH = Path(__file__).resolve().parents[1] / "sql" / "0032.sql"


def upgrade() -> None:
    op.execute(_SQL_PATH.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.execute(
        """
        DROP INDEX IF EXISTS "DurableTaskRun_title_fts_idx";
        DROP INDEX IF EXISTS "DurableTaskRun_scope_retry_due_idx";
        ALTER TABLE "DurableTaskRun"
          DROP COLUMN IF EXISTS "cumulativeUsageJson",
          DROP COLUMN IF EXISTS "remainingBudgetJson",
          DROP COLUMN IF EXISTS "nextRetryAt",
          DROP COLUMN IF EXISTS "checkpointVersion",
          DROP COLUMN IF EXISTS "graphVersion",
          DROP COLUMN IF EXISTS "aliasesJson",
          DROP COLUMN IF EXISTS "tagsJson",
          DROP COLUMN IF EXISTS "originalRequestRef",
          DROP COLUMN IF EXISTS "planRevision",
          DROP COLUMN IF EXISTS "goalVersion";
        """
    )
