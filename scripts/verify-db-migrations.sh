#!/usr/bin/env bash
# Exercise the deployment migration path on disposable PostgreSQL only.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch="$(mktemp -d)"
container="jarvis-migrate-check-$$-$RANDOM"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT

docker run --rm -d --name "$container" -e POSTGRES_PASSWORD=isolated_migration_test \
  -p 127.0.0.1::5432 pgvector/pgvector:0.8.7-pg17 >/dev/null
for attempt in {1..30}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
port="$(docker port "$container" 5432/tcp | cut -d: -f2)"
sql() { docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
deploy() {
  local db="$1"
  shift
  local url="postgresql://postgres:isolated_migration_test@127.0.0.1:$port/$db?sslmode=disable"
  DATABASE_URL="$url" DIRECT_DATABASE_URL="$url" DATABASE_URL_UNPOOLED="$url" \
    pnpm exec prisma migrate deploy "$@"
}

sql -c 'CREATE DATABASE fresh'
deploy fresh

baseline=20261217000000_jarvis_complete_platform
mkdir "$scratch/migrations"
cp prisma/schema.prisma "$scratch/schema.prisma"
cp prisma/migrations/migration_lock.toml "$scratch/migrations/"
for migration in prisma/migrations/*/; do
  version="$(basename "$migration")"
  cp -R "${migration%/}" "$scratch/migrations/$version"
  if [[ "$version" == "$baseline" ]]; then break; fi
done
test -d "$scratch/migrations/$baseline"
cat > "$scratch/prisma.config.mjs" <<'CONFIG'
export default {
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  datasource: { url: process.env.DIRECT_DATABASE_URL },
};
CONFIG
sql -c 'CREATE DATABASE upgrade'
deploy upgrade --config "$scratch/prisma.config.mjs"
sql -d upgrade -c "INSERT INTO \"CandidateApplyProfile\" (id, \"fullName\", \"updatedAt\") VALUES ('migration-probe', 'Existing candidate', now())"
docker exec "$container" pg_dump -U postgres -Fc upgrade > "$scratch/rollback.dump"
deploy upgrade
deploy upgrade
for db in fresh upgrade; do
  test "$(sql -d "$db" -Atc "SELECT count(*) FROM pg_extension WHERE extname = 'vector'")" = 1
  test "$(sql -d "$db" -Atc "SELECT '[1,2]'::vector <-> '[1,2]'::vector")" = 0
  test "$(sql -d "$db" -Atc "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND ((table_name='CandidateApplyProfile' AND column_name='version') OR (table_name='JarvisProposal' AND column_name='executionReceipt'))")" = 2
  test "$(sql -d "$db" -Atc 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL')" = 0
done
test "$(sql -d upgrade -Atc "SELECT \"fullName\" || ':' || version FROM \"CandidateApplyProfile\" WHERE id='migration-probe'")" = 'Existing candidate:1'

# Restore the pre-upgrade snapshot into a separate database, then rehearse redeploy.
sql -c 'CREATE DATABASE restored'
docker exec -i "$container" pg_restore -U postgres -d restored --exit-on-error < "$scratch/rollback.dump"
test "$(sql -d restored -Atc "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='CandidateApplyProfile' AND column_name='version'")" = 0
deploy restored
test "$(sql -d restored -Atc "SELECT \"fullName\" || ':' || version FROM \"CandidateApplyProfile\" WHERE id='migration-probe'")" = 'Existing candidate:1'
echo "Fresh install, seeded upgrade, pgvector, backup restore, and redeploy passed."
