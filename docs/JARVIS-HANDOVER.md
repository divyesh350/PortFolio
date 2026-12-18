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
