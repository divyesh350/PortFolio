#!/usr/bin/env bash
# Run from the Compose project directory. No credentials or profile values are printed.
set -euo pipefail
umask 077
target=$(docker compose exec -T api python -c '
import json, urllib.request
with urllib.request.urlopen("http://localhost:8000/api/health", timeout=8) as r:
    print(json.load(r)["target"])
')
if [[ "$target" != local ]]; then
  echo "Stopped. API database target is $target. Local repair skipped." >&2
  exit 1
fi
sql() {
  docker compose exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}
migration=$(git show "${1:-HEAD}:prisma/migrations/20261219000000_repair_candidate_profile/migration.sql")
exists=$(sql -Atc "SELECT to_regclass('public.\"CandidateApplyProfile\"') IS NOT NULL")
if [[ "$exists" == t ]]; then
  backup=$(mktemp "$HOME/career-profile.XXXXXXXX")
  docker compose exec -T postgres sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -t "public.\"CandidateApplyProfile\""' > "$backup"
  test -s "$backup"
  echo "Private profile backup saved to $backup"
elif [[ "$exists" != f ]]; then
  echo "Could not verify profile table. Stopped." >&2
  exit 1
fi
sql <<SQL
BEGIN;
SET LOCAL search_path TO public;
$migration
COMMIT;
SQL
docker compose exec -T api python - <<'PY'
import asyncio
from sqlalchemy import select
from app.db.models.jarvis import CandidateApplyProfile
from app.db.session import get_db_manager

async def verify():
    async with get_db_manager().get_active_session_maker()() as db:
        await db.execute(select(CandidateApplyProfile).limit(1))
    print("Profile query passed. Reload Career and open Job Applier Profile.")

asyncio.run(verify())
PY
