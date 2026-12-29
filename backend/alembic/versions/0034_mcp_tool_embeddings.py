"""Add nullable pgvector(768) embedding column to McpToolSnapshot (AF-16, AF-23).

Revision ID: 0034_mcp_tool_embeddings
Revises: 0033_mcp_plugin_catalog
Create Date: 2026-12-29
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0034_mcp_tool_embeddings"
down_revision = "0033_mcp_plugin_catalog"
branch_labels = None
depends_on = None

_SQL_PATH = Path(__file__).resolve().parents[1] / "sql" / "0034.sql"


def upgrade() -> None:
    op.execute(_SQL_PATH.read_text(encoding="utf-8"))


def downgrade() -> None:
    op.execute('ALTER TABLE "McpToolSnapshot" DROP COLUMN IF EXISTS "embedding";')
