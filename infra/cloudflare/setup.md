# Cloudflare Tunnel and Access (two hostnames)

Current layout (16 Dec 2026). Feature behavior: [docs/jarvis-system-design.md](../../docs/jarvis-system-design.md) §22. Host map: [docs/two-host-production-layout.md](../../docs/two-host-production-layout.md).

Two public hostnames, no inbound ports on the Ubuntu host. Caddy listens on the Docker bridge and sends `/api/*` and `/ws/*` to `api:8000` and the UI to `web:3000`. There is no `owner_api` service and no `hq.*` origin in the current Caddy file.

| Host      | Default                                                    | Serves                                                                                     |
| --------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Portfolio | `divyesh.mezudion.com` (`PUBLIC_HOST`)                     | `/` portfolio, public resume and CMS JSON, `/admin` CMS, and the JARVIS routes after login |
| JARVIS    | `jarvis.mezudion.com` (`JARVIS_HOST`, fallback `APP_HOST`) | `/` → `/today` or `/login`. JARVIS pages. `/admin` redirects into JARVIS                   |

## 1. Ubuntu Host Preparation

```bash
# 1. Initialize Obsidian vault folder taxonomy
./scripts/init-vault.sh

# 2. Verify .env has CLOUDFLARE_TUNNEL_TOKEN, AUTH_SECRET (>=32 chars),
#    POSTGRES_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD,
#    and optional NEON_BACKUP_URL / B2_* credentials.

# 3. Boot the stack (Caddy, web, API, worker, Postgres, Redis)
docker compose up -d --build
```

## 2. Cloudflare Tunnel ingress (two hostnames → Caddy)

In **Cloudflare Zero Trust → Networks → Tunnels**, add:

- `divyesh` @ `mezudion.com` → `http://caddy:80` (portfolio + CMS)
- `jarvis` @ `mezudion.com` → `http://caddy:80` (JARVIS OS)

Do not publish `3000` or `8000` on `0.0.0.0`.

## 3. Cloudflare Access (Zero Trust) application policies

1. **JARVIS host (`JARVIS_HOST`)** — `/today`, `/chat`, `/brain`, `/life-os`, `/obsidian`, `/skills`, `/browser`, `/artifacts`, `/settings`, `/recruiter`, and `/api/jarvis*`
2. **Portfolio host (`PUBLIC_HOST`)** — gate `/admin*`. Leave `/` public.

**Unauthenticated public routes on `divyesh`:**

- `/` (portfolio) and `/u/[username]`
- `/api/resume`, `/api/portfolio`, `/api/projects`, `/api/experience`, `/api/skills`
- `/api/telegram/webhook` (header `X-Telegram-Bot-Api-Secret-Token`)
- `/api/health`

`POST /api/recruiter/ask` requires a session. It is not a public widget.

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
