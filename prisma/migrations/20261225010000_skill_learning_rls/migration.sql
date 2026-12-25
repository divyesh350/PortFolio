-- ALTER TABLE "SkillVersion" FORCE ROW LEVEL SECURITY
-- ALTER TABLE "LearningEpisode" FORCE ROW LEVEL SECURITY
-- ALTER TABLE "EvaluationResult" FORCE ROW LEVEL SECURITY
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
