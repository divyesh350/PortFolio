"""Add McpConnection and McpToolSnapshot tables for runtime MCP plugins (AF-21-24).

Revision ID: 0033_mcp_plugin_catalog
Revises: 0032_task_recall_checkpoints
Create Date: 2026-12-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0033_mcp_plugin_catalog"
down_revision = "0032_task_recall_checkpoints"
branch_labels = None
depends_on = None

_SQL_PATH = Path(__file__).resolve().parents[1] / "sql" / "0033.sql"


def upgrade() -> None:
    op.execute(_SQL_PATH.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.execute(
        """
        DROP TABLE IF EXISTS "McpToolSnapshot";
        DROP TABLE IF EXISTS "McpConnection";
        """
    )
