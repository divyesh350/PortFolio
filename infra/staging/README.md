# Isolated JARVIS staging

Run this stack from the same Git commit as the production release you want to test.
It exposes a separate password sign-in page. Production Google login stays unchanged.
A staging login can modify staging data. Never copy production data, passwords,
provider keys, session secrets or volumes into this stack.

Production runs Caddy in front of Next.js and FastAPI, with a Prisma migration
job, PostgreSQL with pgvector, Redis, and a separate ARQ worker. Staging uses the
same service boundaries with separate container names, volumes, network,
credentials, and a loopback port. It has no tunnel or public listener.

Only Caddy attaches to the ingress network. All application services, including
the browser worker, connect solely to an internal Docker network with no
external route or host bridge address. This requires Docker Engine 28 or later.
[Docker isolated gateway mode](https://docs.docker.com/engine/network/port-publishing/)

PostgreSQL and Redis publish no host ports. The Compose file
sets each app URL explicitly and uses no production environment file, volume,
bind-mounted vault, Docker socket, backup target, or shared network.
The edge also blocks selected external integration routes.

Use synthetic data. Obsidian notes have their own named vault volume. Database
records and rendered artifacts use the staging database. B2 uploads and backups
remain unconfigured. Google, provider inference, real email, job submissions,
Telegram, and public websites from browser automation are unavailable under the
network isolation. An internal approval can still create a staging-only queue
record, which is useful for checking state transitions.

## Start, verify, and stop

For a fresh install, run `python3 scripts/init-qa.py` from the repository root.
It creates a private `.env.staging` file without overwriting an existing file.
This is the dotenv file for the test stack. Keep it out of Git. Do not use
the production `.env` or reuse its signing key. To configure manually, copy
`.env.staging.example` instead, chmod it to 600, and use independent random values.
Use hex for the database password and at least 32 random characters for the signing key.
Use plain unquoted single-line values (letters, numbers, hyphens and underscores for passwords).

The login takes `JARVIS_TEST_EMAIL` and `JARVIS_TEST_PASSWORD` (16+ characters).
A partial pair disables sign-in. Existing staging setups can use the legacy
`STAGING_ADMIN_EMAIL` and `STAGING_ADMIN_PASSWORD` pair only when both new
values are empty. These credentials now issue a staging tester session, so
older admin-scoped staging records may no longer appear. No production user is created.
Sessions last one hour. The limit is ten attempts per minute across this single test stack.
To invalidate sessions, rotate STAGING_AUTH_SECRET and recreate the stack. Keep the
database password unchanged for existing volumes. Stop the stack when finished.
Keep the listener private. If using a remote server, forward the port over SSH.

```sh
docker compose --env-file .env.staging -f docker-compose.staging.yml up -d --build --wait
python3 scripts/verify-staging.py
docker compose --env-file .env.staging -f docker-compose.staging.yml exec -T postgres \
  psql -U staging -d jarvis_staging -c "SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';"
docker compose --env-file .env.staging -f docker-compose.staging.yml ps -a
docker compose --env-file .env.staging -f docker-compose.staging.yml down
```

The migration container applies the complete Prisma history before the API or
worker starts. Open [staging login](http://localhost:3330/login) and use the
test credentials from `.env.staging`. For testing on a remote server, run
`ssh -N -L 3330:127.0.0.1:3330 user@server` and open the same local URL.

Before an upgrade, take a staging-only backup while the schema is healthy.

```sh
docker compose --env-file .env.staging -f docker-compose.staging.yml exec -T postgres \
  pg_dump -Fc -U staging -d jarvis_staging > jarvis-staging-before-upgrade.dump
```

### Roll back to a pre-upgrade snapshot

Check out the previous staging release separately. Use these commands from the
current staging checkout to validate a restore before switching the database
name. They retain the post-upgrade database for inspection.

```sh
stage() { docker compose --env-file .env.staging -f docker-compose.staging.yml "$@"; }
stage stop edge web api worker
stage exec -T postgres createdb -U staging jarvis_staging_rollback
stage exec -T postgres pg_restore -U staging -d jarvis_staging_rollback --exit-on-error \
  < jarvis-staging-before-upgrade.dump
stage exec -T postgres psql -U staging -d jarvis_staging_rollback \
  -c 'SELECT count(*) FROM "_prisma_migrations";'
stage exec -T postgres psql -U staging -d postgres -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
ALTER DATABASE jarvis_staging RENAME TO jarvis_staging_after_upgrade;
ALTER DATABASE jarvis_staging_rollback RENAME TO jarvis_staging;
COMMIT;
SQL
```

Then run the startup and smoke commands from the previous staging checkout
using the same staging credentials and Compose project name. For a deliberately
disposable reset only, `down --volumes` removes this project's staging data.
See the [migration runbook](../../docs/JARVIS-DATABASE-MIGRATIONS.md).

## Capacity estimates for a second deployment

Budget an additional **2 vCPUs, 3–4 GiB RAM and 10 GiB disk** for a lightly used
runtime with one Chromium session. During first builds, allow **4 vCPUs,
6–8 GiB RAM and 20 GiB available disk**, including image layers and build cache.
Chromium, FFmpeg and Playwright image layers dominate the budget. These are
planning estimates. Verify spare capacity before running alongside production.

```sh
docker stats --no-stream
docker system df
df -h .
```

## Manual QA

- Login and session protection. Verify a signed-out request redirects or returns
  401, the staging credentials work, and logout restores protection.
- Today and chat. Open Today, create and reopen a conversation, and check live
  progress, execution traces, replay after reconnect, and independent cancellation.
  Provider-backed responses need a separate simulated provider.
- Life OS. Create an area, goal, project, and task. Check filters, dates, recurring
  schedules, budgets, reminders, and an IST habit toggle.
- Candidate profile. Enter zero years and minimum salary `5,00,000`. Save,
  reload, and submit conflicting changes from two tabs. The losing tab should
  preserve the draft and report a conflict.
- Approvals. Approve a local Life OS change twice and verify one mutation.
  Verify expired proposals are rejected. A Gmail approval can queue locally,
  with no real delivery. Inspect its receipt and failure or retry state.
- Artifacts and Obsidian. Create and edit a note, check search and backlinks,
  open an artifact from chat, and download it. The full research-to-email
  scenario still requires a fake research and Gmail adapter.
- Skills and schedules. Inspect the deck, run a local skill, and check the run
  mapping and cancellation. External skill actions and calendar sync are unavailable.
- Browser and job tracker. Check session UI, controls, candidate profile and
  job tracker. Public browsing, cloud browsers and real submissions are unavailable.
- Brain, settings, and voice. Inspect local memories, settings, and provider
  readiness. STT, TTS, model routing and embedding calls requiring external
  providers are limited by network isolation.
