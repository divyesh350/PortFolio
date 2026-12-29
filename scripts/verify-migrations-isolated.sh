#!/usr/bin/env bash
# Rehearses migrations 0031-0033 on an isolated pgvector/pgvector:0.8.7-pg17 container
# (never touches production DB). Verifies upgrade, downgrade, re-upgrade, and non-superuser RLS.
set -euo pipefail

PROJECT="jarvis-phase8-test"
COMPOSE_FILE="docker-compose.test.yml"
ADMIN_URL="postgresql://jarvis_test_admin:jarvis_test_local_only_pw@127.0.0.1:5439/jarvis_phase8_rehearsal"

cleanup() {
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "Starting isolated Postgres 17 + pgvector and Redis test stack..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" up -d --wait

echo "Rehearsing fresh Alembic upgrade -> head (0033_mcp_plugin_catalog)..."
(cd backend && DATABASE_URL="$ADMIN_URL" DATABASE_URL_SYNC="$ADMIN_URL" uv run alembic upgrade head)

echo "Rehearsing downgrade -3 (0033 -> 0030) and re-upgrade -> head..."
(cd backend && DATABASE_URL="$ADMIN_URL" DATABASE_URL_SYNC="$ADMIN_URL" uv run alembic downgrade -3)
(cd backend && DATABASE_URL="$ADMIN_URL" DATABASE_URL_SYNC="$ADMIN_URL" uv run alembic upgrade head)

echo "Verifying FORCE RLS isolation using non-superuser app role..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" exec -T test-postgres psql -v ON_ERROR_STOP=1 -U jarvis_test_admin -d jarvis_phase8_rehearsal <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_rls_probe') THEN
    CREATE ROLE jarvis_rls_probe LOGIN PASSWORD 'probe_pw' NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO jarvis_rls_probe;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jarvis_rls_probe;

SELECT set_config('app.current_tenant_id', 'tenant_a', false);
SELECT set_config('app.current_owner_id', 'owner_a', false);
INSERT INTO "ConversationSummary" ("id", "tenantId", "ownerId", "sessionId", "version", "summaryText", "sourceHash")
VALUES ('sum-a', 'tenant_a', 'owner_a', 's-a', 1, 'Owner A secret summary', 'hash-a');
INSERT INTO "McpConnection" ("id", "tenantId", "ownerId", "slug", "displayName", "transport", "endpointUrl")
VALUES ('mcp-a', 'tenant_a', 'owner_a', 'srv-a', 'Server A', 'streamable_http', 'https://mcp.example/a');

SET ROLE jarvis_rls_probe;
SELECT set_config('app.current_tenant_id', 'tenant_b', false);
SELECT set_config('app.current_owner_id', 'owner_b', false);
DO $$
BEGIN
  IF (SELECT count(*) FROM "ConversationSummary" WHERE "id" = 'sum-a') <> 0 THEN
    RAISE EXCEPTION 'RLS LEAK on ConversationSummary';
  END IF;
  IF (SELECT count(*) FROM "McpConnection" WHERE "id" = 'mcp-a') <> 0 THEN
    RAISE EXCEPTION 'RLS LEAK on McpConnection';
  END IF;
END $$;
RESET ROLE;
SQL

echo "Isolated migration and FORCE RLS rehearsal PASSED."
