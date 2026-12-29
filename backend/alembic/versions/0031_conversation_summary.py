"""Add ConversationSummary table for source-linked rolling compaction (AF-12).

Revision ID: 0031_conversation_summary
Revises: 0030_jarvis_v2_agent_runtime
Create Date: 2026-12-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0031_conversation_summary"
down_revision = "0030_jarvis_v2_agent_runtime"
branch_labels = None
depends_on = None

_SQL_PATH = Path(__file__).resolve().parents[1] / "sql" / "0031.sql"


def upgrade() -> None:
    op.execute(_SQL_PATH.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS "ConversationSummary";')
