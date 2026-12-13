# Cloudflare Tunnel & Zero Trust Access Setup (two-host production)

This guide configures **two public hostnames** (`PUBLIC_HOST`, `APP_HOST`) with zero open inbound ports on the Ubuntu server. Set `HQ_HOST` to the **same value** as `PUBLIC_HOST`. Caddy (`infra/caddy/Caddyfile`) terminates routing on the internal bridge.

| Host                  | Default                | Serves                                                                                                                                                          |
| --------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Owner + portfolio** | `divyesh.mezudion.com` | `/` portfolio, `/api/resume`, `/api/public/*`; **owner** `/admin/*`, `/api/jarvis/*`, `/ws/*`; Owner HQ `/hq`, `/api/owner/*` → `owner_api:8001`, `/obsidian/*` |
| **Tenant SaaS**       | `jarvis.mezudion.com`  | `/admin`, `/api/jarvis/*`, onboarding — **404** on `/api/owner/*`, `/hq`, `/obsidian`                                                                           |

**Retired third origin:** `hq.mezudion.com` — Caddy redirects to `https://divyesh.mezudion.com/hq{uri}` (or use a Cloudflare redirect rule).

v14+ Command Center: **tenants** at `jarvis` **`/admin`**; **owner** personal deck at `divyesh` **`/admin`**, SaaS ops at **`/hq?mode=hq`**, personal HQ shell at **`/hq?mode=personal`**.

## 1. Ubuntu Host Preparation

```bash
# 1. Initialize Obsidian vault folder taxonomy
./scripts/init-vault.sh

# 2. Verify .env has CLOUDFLARE_TUNNEL_TOKEN, AUTH_SECRET (>=32 chars),
#    POSTGRES_PASSWORD, NEON_BACKUP_URL, and B2_* credentials.
#    HQ_HOST must equal PUBLIC_HOST (see .env.example).

# 3. Boot core stack (Caddy, Cloudflared, Postgres, Redis, Obsidian, API, Worker)
docker compose up -d --build
```

## 2. Cloudflare Tunnel ingress (two hostnames → Caddy)

In **Cloudflare Zero Trust → Networks → Tunnels**, add:

- `divyesh` @ `mezudion.com` → `http://caddy:80` (owner + portfolio)
- `jarvis` @ `mezudion.com` → `http://caddy:80` (tenant SaaS)

Do **not** publish `3000`/`8000`/`8001` on `0.0.0.0`.

Optional: keep `hq.mezudion.com` as a **redirect** to `https://divyesh.mezudion.com/hq` only.

## 3. Cloudflare Access (Zero Trust) application policies

1. **Tenant app (`APP_HOST`)** — `/admin*`, `/api/admin*`, `/api/jarvis*`, `/ws/browser*`
2. **Owner host (`PUBLIC_HOST`)** — narrow gates on `/hq*`, `/api/owner*`, `/obsidian*`, and optionally `/admin*` (email allowlist = `ADMIN_EMAIL`); leave `/` and `/api/public/*` **public**
3. **Runner bypass (optional)** — Service Auth on `/api/jarvis/jobs/runner/*` and `/api/jarvis/browser/worker/*` for MacBook `pnpm jarvis:apply`

**Unauthenticated public routes (no Access gate on `divyesh`):**

- `/` (portfolio)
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
