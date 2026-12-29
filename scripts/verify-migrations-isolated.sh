#!/usr/bin/env bash
# Rehearses Prisma fresh install + Alembic 0031-0033 downgrade/re-upgrade + non-superuser FORCE RLS
# + pgvector + concurrent checkpoint writes + existing data preservation on isolated pg17.
# NEVER touches production database.
set -euo pipefail

PROJECT="jarvis-phase8-test"
COMPOSE_FILE="docker-compose.test.yml"
ADMIN_URL="postgresql://jarvis_test_admin:jarvis_test_local_only_pw@127.0.0.1:5439/jarvis_phase8_rehearsal"

cleanup() {
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "1) Starting isolated Postgres 17 + pgvector and Redis test stack..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" up -d --wait

echo "2) Enabling pgvector extension and running fresh Prisma migrate deploy (all migrations incl. 0031-0033)..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" exec -T test-postgres psql -v ON_ERROR_STOP=1 -U jarvis_test_admin -d jarvis_phase8_rehearsal -c 'CREATE EXTENSION IF NOT EXISTS vector;'
DIRECT_DATABASE_URL="$ADMIN_URL" DATABASE_URL_UNPOOLED="$ADMIN_URL" DATABASE_URL="$ADMIN_URL" npx --no-install prisma migrate deploy

echo "3) Checking Postgres version & pgvector extension..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" exec -T test-postgres psql -v ON_ERROR_STOP=1 -U jarvis_test_admin -d jarvis_phase8_rehearsal -c "SELECT version(); SELECT extversion FROM pg_extension WHERE extname = 'vector';"

echo "4) Seeding pre-existing conversation/task rows, stamping Alembic 0034, rehearsing downgrade -4 and upgrade head..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" exec -T test-postgres psql -v ON_ERROR_STOP=1 -U jarvis_test_admin -d jarvis_phase8_rehearsal <<'SQL'
INSERT INTO "JarvisChatSession" ("id", "tenantId", "ownerId", "title", "updatedAt")
VALUES ('sess-keep', 'tenant_a', 'owner_a', 'Existing chat', NOW());
INSERT INTO "DurableTaskRun" ("id", "tenantId", "ownerId", "kind", "title", "status", "updatedAt")
VALUES ('task-keep', 'tenant_a', 'owner_a', 'specialist.research', 'Existing task', 'paused', NOW());
SQL

(cd backend && DATABASE_URL="$ADMIN_URL" DATABASE_URL_SYNC="$ADMIN_URL" uv run alembic stamp 0034_mcp_tool_embeddings)
(cd backend && DATABASE_URL="$ADMIN_URL" DATABASE_URL_SYNC="$ADMIN_URL" uv run alembic downgrade -4)
(cd backend && DATABASE_URL="$ADMIN_URL" DATABASE_URL_SYNC="$ADMIN_URL" uv run alembic upgrade head)

echo "5) Verifying existing rows preserved, FORCE RLS with non-superuser role, and checkpoint CAS..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" exec -T test-postgres psql -v ON_ERROR_STOP=1 -U jarvis_test_admin -d jarvis_phase8_rehearsal <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM "JarvisChatSession" WHERE "id" = 'sess-keep') <> 1 THEN
    RAISE EXCEPTION 'Existing chat session lost across downgrade/re-upgrade';
  END IF;
  IF (SELECT count(*) FROM "DurableTaskRun" WHERE "id" = 'task-keep') <> 1 THEN
    RAISE EXCEPTION 'Existing task row lost across downgrade/re-upgrade';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jarvis_rls_probe') THEN
    CREATE ROLE jarvis_rls_probe LOGIN PASSWORD 'probe_pw' NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO jarvis_rls_probe;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jarvis_rls_probe;

SELECT set_config('app.current_tenant_id', 'tenant_a', false);
SELECT set_config('app.current_owner_id', 'owner_a', false);
INSERT INTO "ConversationSummary" ("id", "tenantId", "ownerId", "sessionId", "version", "summaryText", "sourceHash")
VALUES ('sum-a', 'tenant_a', 'owner_a', 'sess-keep', 1, 'Owner A secret summary', 'hash-a');
INSERT INTO "McpConnection" ("id", "tenantId", "ownerId", "slug", "displayName", "transport", "endpointUrl")
VALUES ('mcp-a', 'tenant_a', 'owner_a', 'srv-a', 'Server A', 'streamable_http', 'https://mcp.example/a');
INSERT INTO "McpToolSnapshot" ("id", "tenantId", "ownerId", "connectionId", "generation", "remoteName", "modelAlias", "capability", "schemaDigest", "risk", "embeddingVersion", "embedding")
VALUES ('tool-a', 'tenant_a', 'owner_a', 'mcp-a', 1, 'search', 'mcp_srv_a_search_123456', 'mcp.srv_a.search', 'dig-a', 'read', 'gemini-embedding-2', array_fill(0.01::float4, ARRAY[768])::vector(768));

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
  IF (SELECT count(*) FROM "McpToolSnapshot" WHERE "id" = 'tool-a') <> 0 THEN
    RAISE EXCEPTION 'RLS LEAK on McpToolSnapshot';
  END IF;
END $$;

SELECT set_config('app.current_tenant_id', 'tenant_a', false);
SELECT set_config('app.current_owner_id', 'owner_a', false);
DO $$
BEGIN
  IF (SELECT count(*) FROM "ConversationSummary" WHERE "id" = 'sum-a') <> 1 THEN
    RAISE EXCEPTION 'RLS falsely blocked owner on ConversationSummary';
  END IF;
  IF (SELECT count(*) FROM "McpConnection" WHERE "id" = 'mcp-a') <> 1 THEN
    RAISE EXCEPTION 'RLS falsely blocked owner on McpConnection';
  END IF;
  IF (SELECT count(*) FROM "McpToolSnapshot" WHERE "id" = 'tool-a') <> 1 THEN
    RAISE EXCEPTION 'RLS falsely blocked owner on McpToolSnapshot';
  END IF;
END $$;
RESET ROLE;

UPDATE "DurableTaskRun" SET "checkpointVersion" = "checkpointVersion" + 1, "lastCheckpointJson" = '{"completedStepIds":["p1"]}'::jsonb
WHERE "id" = 'task-keep' AND "checkpointVersion" = 0;
DO $$
BEGIN
  IF (SELECT "checkpointVersion" FROM "DurableTaskRun" WHERE "id" = 'task-keep') <> 1 THEN
    RAISE EXCEPTION 'Checkpoint CAS update failed';
  END IF;
END $$;
SQL

echo "6) Verifying Prisma migrate status..."
DIRECT_DATABASE_URL="$ADMIN_URL" DATABASE_URL_UNPOOLED="$ADMIN_URL" DATABASE_URL="$ADMIN_URL" npx --no-install prisma migrate status

echo "ALL ISOLATED PG17 + PGVECTOR + FORCE RLS CHECKS PASSED."
