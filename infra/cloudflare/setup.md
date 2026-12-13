# Cloudflare Tunnel & Zero Trust Access Setup (Three-Plane v13+)

This guide configures **three public hostnames** (see `PUBLIC_HOST`, `APP_HOST`, `HQ_HOST` in `.env`) with zero open inbound ports on the Ubuntu server. Caddy (`infra/caddy/Caddyfile`) terminates plane routing on the internal bridge.

| Plane        | Default host           | Serves                                                               |
| ------------ | ---------------------- | -------------------------------------------------------------------- |
| 1 Public     | `divyesh.mezudion.com` | Portfolio, `/api/resume`, `/api/public/ask` — **no** `/api/owner/*`  |
| 2 Tenant app | `jarvis.mezudion.com`  | `/admin`, `/api/jarvis/*`, tenant onboarding — **no** `/api/owner/*` |
| 3 Owner HQ   | `hq.mezudion.com`      | `/hq`, `/api/owner/*` → `owner_api:8001`, `/obsidian/*`              |

v14+ Command Center: tenants at **`/admin`**; owner at **`/hq?mode=hq`** (SaaS HQ) and **`/hq?mode=personal`** (personal OS via owner personal bridge). v15 adds HQ-only sandbox terminal (`/api/owner/terminal/*`). Specs: [docs/jarvis-v15-flagship-os-prd.md](../docs/jarvis-v15-flagship-os-prd.md), [docs/jarvis-v14-agentic-os-prd.md](../docs/jarvis-v14-agentic-os-prd.md).

## 1. Ubuntu Host Preparation

```bash
# 1. Initialize Obsidian vault folder taxonomy
./scripts/init-vault.sh

# 2. Verify .env has CLOUDFLARE_TUNNEL_TOKEN, AUTH_SECRET (>=32 chars),
#    POSTGRES_PASSWORD, NEON_BACKUP_URL, and B2_* credentials.

# 3. Boot core M1 stack (Caddy, Cloudflared, Postgres, Redis, Obsidian, API, Worker)
docker compose up -d --build
```

## 2. Cloudflare Tunnel ingress (all planes → Caddy)

In **Cloudflare Zero Trust → Networks → Tunnels**, add **three** public hostnames (or one wildcard + Caddy `Host` routing — prefer explicit hostnames):

- `p` / `motion` / `divyesh` @ `mezudion.com` → `http://caddy:80` (portfolio)
- `jarvis` @ `mezudion.com` → `http://caddy:80` (tenant SaaS)
- `hq` @ `mezudion.com` → `http://caddy:80` (Owner HQ)

Do **not** publish `3000`/`8000`/`8001` on `0.0.0.0`.

## 3. Cloudflare Access (Zero Trust) application policies

1. **Tenant app (`APP_HOST`)** — `/admin*`, `/api/admin*`, `/api/jarvis*`, `/ws/browser*`
2. **Owner HQ (`HQ_HOST`)** — `/hq*`, `/api/owner*`, `/overview*`, `/tenants*`, `/fleet*`, platform ops paths in `src/proxy.ts` `HQ_ONLY_PREFIXES`
3. **Obsidian (HQ only)** — `HQ_HOST/obsidian*` (Selkies desktop; terminal inside container)
4. **Runner bypass (optional)** — Service Auth on `/api/jarvis/jobs/runner/*` and `/api/jarvis/browser/worker/*` for MacBook `pnpm jarvis:apply`

5. **Unauthenticated Public Routes (No Access Gate)**
   - `/` (Public Portfolio)
   - `/api/resume`, `/api/projects`, `/api/experience`, `/api/skills`
   - `/api/public/ask` (protected by `isPublic = true` firewall)
   - `/api/telegram/webhook` (protected by `X-Telegram-Bot-Api-Secret-Token`)
   - `/api/health`

## 4. Initial Neon → Local Postgres Data Import

Once `postgres` and `api` containers are healthy:

```bash
# Run one-time Neon Singapore -> Local PG17 import inside the api container
docker compose exec api python -m app.db.neon_sync import-neon

# Verify database size (< 100 MB expected initially) and storage watchdog status
docker compose exec api python -m app.core.storage_guard report

# Run an immediate core sync back to Neon DR or compressed B2 backup
docker compose exec api python -m app.db.neon_sync sync-neon
docker compose exec api python -m app.db.neon_sync backup-b2
```
