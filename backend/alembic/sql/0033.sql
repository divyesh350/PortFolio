-- JARVIS Agent-First Phase 6 additive migration (0033): McpConnection & McpToolSnapshot
-- Scoped dynamic plugin catalog with atomic generation switching and owner+tenant FORCE RLS.

CREATE TABLE IF NOT EXISTS "McpConnection" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "transport" TEXT NOT NULL CHECK ("transport" IN ('streamable_http', 'composio')),
  "endpointUrl" TEXT NOT NULL,
  "protocolRevision" TEXT NOT NULL DEFAULT '2025-11-25',
  "credentialSecretRef" TEXT,
  "status" TEXT NOT NULL DEFAULT 'connected'
    CHECK ("status" IN ('connected', 'auth_required', 'degraded', 'revoked')),
  "activeGeneration" INTEGER NOT NULL DEFAULT 0,
  "grantJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "lastRefreshedAt" TIMESTAMPTZ,
  "lastErrorCode" TEXT,
  "revokedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("tenantId", "ownerId", "slug")
);

CREATE INDEX IF NOT EXISTS "McpConnection_scope_status_idx"
  ON "McpConnection" ("tenantId", "ownerId", "status");

CREATE TABLE IF NOT EXISTS "McpToolSnapshot" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL REFERENCES "McpConnection"("id") ON DELETE CASCADE,
  "generation" INTEGER NOT NULL,
  "remoteName" TEXT NOT NULL,
  "modelAlias" TEXT NOT NULL,
  "capability" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "inputSchemaJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "outputSchemaJson" JSONB,
  "schemaDigest" TEXT NOT NULL,
  "risk" TEXT NOT NULL DEFAULT 'unclassified'
    CHECK ("risk" IN ('unclassified', 'read', 'local_write', 'external_write', 'high_impact')),
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "embeddingVersion" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("tenantId", "ownerId", "connectionId", "generation", "remoteName")
);

CREATE INDEX IF NOT EXISTS "McpToolSnapshot_scope_active_idx"
  ON "McpToolSnapshot" ("tenantId", "ownerId", "connectionId", "generation")
  WHERE "isActive" = TRUE;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['McpConnection', 'McpToolSnapshot'] LOOP
    IF to_regclass(format('%I.%I', current_schema(), tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_scope_policy', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON %I USING (' ||
        '  "tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '  AND "ownerId" = COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'')' ||
        ') WITH CHECK (' ||
        '  "tenantId" = COALESCE(NULLIF(current_setting(''app.current_tenant_id'', true), ''''), ''default'') ' ||
        '  AND "ownerId" = COALESCE(NULLIF(current_setting(''app.current_owner_id'', true), ''''), ''default'')' ||
        ')',
        tbl || '_scope_policy', tbl
      );
    END IF;
  END LOOP;
END $$;
