"""JARVIS 2.0 Agent-First Runtime additive schema and owner+tenant RLS hardening.

Revision ID: 0030_jarvis_v2_agent_runtime
Revises: 0029_task_review_graph
Create Date: 2026-12-28
"""

from __future__ import annotations

from pathlib import Path

from alembic import op

revision = "0030_jarvis_v2_agent_runtime"
down_revision = "0029_task_review_graph"
branch_labels = None
depends_on = None

_PRISMA_SQL = (
    Path(__file__).resolve().parents[3]
    / "prisma"
    / "migrations"
    / "20261228000000_jarvis_v2_agent_runtime"
    / "migration.sql"
)


def upgrade() -> None:
    op.execute(_PRISMA_SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    # Reversible at application layer via JARVIS_AGENT_RUNTIME=v1.
    # Only drops additive v2 tables/indexes when explicitly requested on disposable DBs.
    op.execute(
        """
        DROP TABLE IF EXISTS "RoutineOccurrence";
        DROP TABLE IF EXISTS "JarvisAgentConfig";
        DROP TABLE IF EXISTS "JarvisEvidenceRecord";
        DROP TABLE IF EXISTS "JarvisOutboxEvent";
        DROP TABLE IF EXISTS "JarvisEventJournal";
        DROP INDEX IF EXISTS "DurableTaskRun_scope_idempotency_key";
        DROP INDEX IF EXISTS "DurableTaskRun_tenant_owner_status_created_idx";
        DROP INDEX IF EXISTS "KnowledgeEmbedding_canonical_active_key";
        """
    )
