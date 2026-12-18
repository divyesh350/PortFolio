# JARVIS database migrations

Prisma owns deployment DDL for the shared PostgreSQL schema. The Compose migration
job and Vercel build both run `prisma migrate deploy`. The FastAPI SQLAlchemy
models describe the same tables for Python. Alembic records the historical Python
upgrade lineage and counterparts for shared schema changes. Keep those
counterparts aligned for review.

## Why the historical replay fails

Alembic `0005_jarvis_v12_m4_multitenant` creates the unique index
`ProviderSecret_tenantId_provider_key` on `("tenantId", "provider")`.
Prisma `20261215150000_jarvis_v16_multiagent_vault` has already migrated
the secret identifiers to `keyName`, added the key-name index, and removed
`provider`. Alembic `0014_jarvis_v16_multiagent_vault` makes that same
transition later in its own history. Replaying `0005` on the final Prisma
schema therefore fails with PostgreSQL SQLSTATE `42703`. The historical
migrations describe different points in the schema lifecycle.

## Provision and upgrade

Use PostgreSQL 17 with pgvector installed on the server. The first JARVIS Prisma
migration initializes the extension with `CREATE EXTENSION IF NOT EXISTS vector`.
Use the repository's pgvector image for isolated development. For a managed
database, provision the extension with a role that has the required privileges.

Run `pnpm exec prisma migrate deploy` with the intended direct connection and
inspect `pnpm exec prisma migrate status` before starting the application.
For an existing Prisma-managed database, preserve its migration ledger and
take a tested backup before deploying pending migrations. For an
Alembic-only or untracked database, first inventory its revision, schema, data
and vector extension. Restore a copy and compare it against a fresh
Prisma-provisioned database. That adoption path needs a reviewed data migration
or baseline reconciliation specific to the copy. A revision stamp by itself
cannot establish schema compatibility.

## Rollback and recovery

Keep the old application release and take a consistent pre-upgrade snapshot.
Rehearse restoring that snapshot to a separate database. Restore and verify
the old schema and representative data together, then point the old
application release at the restored database if rollback is required.
Account for writes made after the snapshot before switching traffic. In a
failed Prisma migration, inspect the ledger and actual database state before
using `prisma migrate resolve`. Apply a forward repair when live changes must
be retained. Alembic downgrades that drop shared columns can destroy application
data.

Run `bash scripts/verify-db-migrations.sh` with Docker and the repo dependencies
installed. The check owns a disposable loopback database, exercises a clean
Prisma deployment, upgrades a populated application baseline, queries a vector
operator, and restores and upgrades the pre-change snapshot. It leaves existing
databases untouched.
