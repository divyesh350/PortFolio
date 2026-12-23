"""Drop the legacy global unique index that allowed only one active persona.

Revision ID: 0025_drop_persona_single_active
Revises: 0024_task_dependencies
Create Date: 2026-12-23
"""

from __future__ import annotations

from alembic import op

revision = "0025_drop_persona_single_active"
down_revision = "0024_task_dependencies"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute('DROP INDEX IF EXISTS "idx_persona_single_active";')


def downgrade() -> None:
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS "idx_persona_single_active"
        ON "PersonaConfig" ("isActive")
        WHERE "isActive" = true;
        """
    )
