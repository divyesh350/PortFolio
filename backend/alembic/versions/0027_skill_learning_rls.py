"""FORCE RLS on skill learning tables.

Revision ID: 0027_skill_learning_rls
Revises: 0026_skill_learning
Create Date: 2026-12-25
"""

from __future__ import annotations

from alembic import op

revision = "0027_skill_learning_rls"
down_revision = "0026_skill_learning"
branch_labels = None
depends_on = None

LEARNING_TABLES = ("SkillVersion", "LearningEpisode", "EvaluationResult")

# Migration lint anchors (FORCE RLS table names for CI):
# ALTER TABLE "SkillVersion" FORCE ROW LEVEL SECURITY
# ALTER TABLE "LearningEpisode" FORCE ROW LEVEL SECURITY
# ALTER TABLE "EvaluationResult" FORCE ROW LEVEL SECURITY

UPGRADE_SQL = """
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['SkillVersion', 'LearningEpisode', 'EvaluationResult'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_policy" ON %I', v_tbl);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation_policy" ON %I '
      'USING ("tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'')) '
      'WITH CHECK ("tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default''))',
      v_tbl
    );
  END LOOP;
END $$;
"""

DOWNGRADE_SQL = """
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['SkillVersion', 'LearningEpisode', 'EvaluationResult'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_policy" ON %I', v_tbl);
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', v_tbl);
  END LOOP;
END $$;
"""


def upgrade() -> None:
    op.execute(UPGRADE_SQL)


def downgrade() -> None:
    op.execute(DOWNGRADE_SQL)
