# JARVIS engineering handover

The active branch is `impl/jarvis-tickets-00-16`. The recovered upstream
tip was `92fd47b`, six commits ahead of the baseline and fetched `origin/main`
at `8eab39e`. The checkout was clean before this milestone.

## Current evidence

- Ticket 00: branch ancestry verified. Fresh database startup, migrations,
  seeding and the full release verification matrix remain open.
- Ticket 01: all five habit log regressions passed within the backend suite.
  Manual Life OS journeys and PostgreSQL runtime behavior remain open.
- Ticket 02: consolidated the browser profile loader, carried the saved version
  with edits, serialized concurrent writes using a row lock and added Prisma
  migration parity. Hidden answers are retained by partial updates.
- Backend verifier: Ruff passed, 104 tests passed and one skipped. Frontend
  unit suite: 23 passed. TypeScript check passed. Alembic reports revision
  `17` as the single head. No migrations were applied in this session.

The separately referenced original plan and candidate fixture were not supplied
with the handover attachment. The repository plan is the available reference.
The sandboxed Docker socket probe returned permission denied.

## Resume here

1. Run the baseline and both migration paths against isolated PostgreSQL. Use
   Alembic revision `17` and Prisma migration
   `20261218000000_candidate_profile_version`; both add the same column.
2. Exercise the profile endpoint with two independent authenticated sessions
   submitting the same version. Confirm exactly one succeeds and the other
   gets a 409. Verify hidden answers via independent GET and saved form fields
   after hard reload. Cover failed requests and expired authentication.
3. Audit existing orchestrator events, proposal handlers and delivery jobs
   against Ticket 03. Map each entry point to a durable execution ID, persisted
   events and independent cancellation before implementing gaps. Continue
   through Ticket 04 and the remaining tracker in order.

## Follow-up milestone from 42f89d1

Started a private PostgreSQL 17 cluster using a temporary Unix socket. Set
`JARVIS_TEST_POSTGRES_URL` to a disposable instance and run
`cd backend && .venv/bin/pytest -q tests/test_jarvis_postgres.py`.
Both tests passed. The test creates and removes a unique schema.

- Ticket 02: the API fixture verified the grouped salary normalization, zero
  years of experience, preference round-trip, hidden answer preservation,
  independent GETs, application and connection-pool recreation, one winning
  concurrent save with a 409 for the other, invalid salary 422 and signed-out
  GET/PUT 401. The test uses an ASGI transport and an authentication override
  for signed-in requests. It does not start a browser or restart PostgreSQL.
- Ticket 02: the form preserves the draft and reports an uncertain outcome
  after a 20-second save timeout. Browser hard reload, network fault, provider
  failure and delayed response tests remain open.
- Tickets 00–02: full migration chain remains blocked on this local Postgres
  installation because the Prisma chain requires the pgvector extension.
  The API tests create individual tables using SQLAlchemy metadata.
- Ticket 03: the authenticated per-run event replay endpoint pages by sequence
  from Postgres. Tests covered run isolation, pagination and a missing run.
  Live SSE now subscribes before taking its snapshot. Client reconnect replay
  and durable cancellation, approval, delivery and receipts remain open.

Resume by wiring client reconnect to the per-run replay API and using a
transactional approval transition. External transports need explicit
idempotency or reconciliation before retrying an ambiguous send. Complete
the browser profile acceptance cases and remaining tickets in plan order.

## Follow-up from 4ebb247

- Ticket 02: headless Chromium passed the profile fixture with intercepted API
  responses, including hard reload, two tabs, 409, 422, 401, timeout, failed
  providers, out-of-order GET and draft preservation. PostgreSQL API
  persistence and Chromium UI behavior were exercised in separate tests.
- Database: all 33 Prisma migrations applied on a fresh disposable pgvector
  container. Alembic advanced from a stamped 0016 baseline through 17 and 0018. Replaying historical Alembic on top of the latest Prisma schema fails
  at 0005 on its legacy provider index. Fresh combined-chain parity remains open.
- Ticket 03: reconnect uses per-run event recovery. PostgreSQL serializes
  cancellation and terminal publication. Approval receipts record expiry,
  invalidation and outcomes. Gmail approvals queue durably and a scheduler
  claims them; ambiguous sends need reconciliation before any retry.
- Ticket 04: notes use atomic replacement and distinct capture paths.
  Chat persists research artifacts and loads same-session research for follow-up.
  Artifact deep links, Markdown preview and downloads are implemented.

Resume with the dental clinic scenario across reopened chat, Gmail worker
receipt verification and browser reconnect coverage. Complete vault indexing
retry and artifact sync, then continue through the remaining tickets in plan order.

## Follow-up from d81a925

- Migration ownership is documented in [JARVIS database migrations](./JARVIS-DATABASE-MIGRATIONS.md).
  The historical failure is Alembic 0005 indexing a field that the Prisma v16
  migration drops. The disposable rehearsal passed fresh Prisma install, upgrade
  with a preexisting profile, pgvector queries, backup restore and redeploy.
  An Alembic-only database still needs a compatibility review before adoption.
- Ticket 02: signed-cookie Chromium test passed through Next, the real FastAPI
  application and a disposable PostgreSQL CandidateApplyProfile table, without
  intercepting profile requests. It covered 401, save, salary normalization,
  hard reload, and concurrent edits. The backend ran with lifespan disabled.
- Ticket 03: cursor tests passed for missing, out-of-order and duplicate events.
  PostgreSQL verified Gmail retry delay, attempt limit and abandoned claims.
  Real socket interruption, external receipt reconciliation and non-Gmail
  durable delivery remain open.
- Ticket 04: a scheduled worker archives research artifacts to a stable,
  timestamped Obsidian path. PostgreSQL integration exercised vault downtime,
  indexing failure, eventual linkage and preservation of manual edits.
  Resume with the complete dental follow-up and approved delivery scenario.

The PostgreSQL tests skip when `JARVIS_TEST_POSTGRES_URL` is unset. The live
media test is gated on its native tools. Six PostgreSQL integration tests were
run separately against an isolated test instance and passed.

## Isolated staging for e9e10a2

Staging uses the separate [Compose project](../docker-compose.staging.yml)
and [runbook](../infra/staging/README.md). The project does not load production
environment files. The database, Redis and vault are staging-only volumes.
The staging network was verified as an internal bridge with isolated gateway
mode. Caddy is the sole ingress and binds to loopback.

Verified on the local staging instance: PostgreSQL 17 initialized pgvector 0.8.7,
Prisma applied all 33 migrations, Redis and FastAPI became healthy, and the
authenticated API read checks returned HTTP 200 for Today, chat, skills,
artifacts, proposals, runs, Obsidian, tasks, schedules, candidate profile and jobs.
The backend verifier passed 111 tests with its six disposable PostgreSQL tests
enabled. One native-media test skipped because the host lacked FFmpeg. Frontend
unit, eval and host-routing suites passed.

The migrated staging API also passed an authenticated synthetic profile save,
normalization, hidden-answer round-trip, and stale-write conflict. The intercepted
Chromium suite passed after limiting its shortened timeout to the timeout case.
