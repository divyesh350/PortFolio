# Neon Singapore region cutover

> **Runbook, not the live primary.** Production Postgres is the Docker `postgres` service. This note is the one-time US → Singapore Neon project move. Nightly dumps and the Neon CLI are in [jarvis-system-design.md §22.1](./jarvis-system-design.md#221-deployment).

Single-writer cutover from the US Neon project to a new project in `aws-ap-southeast-1`. The app keeps one `DATABASE_URL`; there is no dual-write or sync worker.

## Prerequisites

- `pg_dump` / `pg_restore` on your machine
- `neon` CLI authenticated
- Pause writes: disable QStash schedule in **Keys → Upstash**, avoid Center/Telegram/admin saves during copy

## 1. Create Singapore project (if needed)

```bash
neon project create \
  --name "Portfolio-Singapore" \
  --region-id aws-ap-southeast-1 \
  --pg-version 18
```

Use the **direct** host (no `-pooler`) for migration. Use the **pooler** host for `DATABASE_URL` in Vercel.

## 2. Schema on Singapore

```bash
DATABASE_URL="$NEON_SG_DIRECT_URL" DIRECT_DATABASE_URL="$NEON_SG_DIRECT_URL" pnpm exec prisma migrate deploy
```

## 3. Copy data

Default mode copies rows with Node (`pg`) so you do not need `pg_dump` 18 locally.

```bash
export NEON_US_DIRECT_URL="..."   # Ohio **direct** (no -pooler)
export NEON_SG_DIRECT_URL="..."   # Singapore **direct**

pnpm db:neon:copy
pnpm db:neon:compare
```

Optional `NEON_REGION_COPY_MODE=dump` uses `pg_dump | pg_restore` when your client major version matches the server (PG 18).

`db:neon:compare` must print `OK` and include the `vector` extension.

## 4. Point production at Singapore

In Vercel (Production + Preview):

| Variable                                        | Value                    |
| ----------------------------------------------- | ------------------------ |
| `DATABASE_URL`                                  | Singapore **pooled** URL |
| `DATABASE_URL_UNPOOLED` / `DIRECT_DATABASE_URL` | Singapore **direct** URL |

Redeploy. `vercel.json` already pins `sin1`. `prisma migrate deploy` should see existing `_prisma_migrations` and apply nothing new.

### Vercel

Production and Preview `DATABASE_URL` / `DATABASE_URL_UNPOOLED` were swapped via `vercel env update` and redeployed with `vercel --prod`. You can also edit **Settings → Environment Variables** manually:

- `DATABASE_URL` → Singapore **pooler** (`…-pooler.…ap-southeast-1…`)
- `DATABASE_URL_UNPOOLED` and `DIRECT_DATABASE_URL` → Singapore **direct**

Redeploy. `regions` in `vercel.json` is already `["sin1"]`.

## 5. Smoke-check

- Center: SSE chat, approve one proposal, Debt Liquidation updates
- Brain: semantic memory search
- Re-enable QStash schedule

## 6. Rollback

Keep the Ohio project for several days. To roll back, restore the previous Vercel `DATABASE_URL` pair to the US endpoints and redeploy.

## Local dev

After cutover, point local `.env` at Singapore pooled + direct URLs. Keep US URLs in a password manager only — do not commit them.
