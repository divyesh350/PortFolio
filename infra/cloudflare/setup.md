# Cloudflare Tunnel & Zero Trust Access Setup (Milestone M1)

This guide configures `https://divyesh.mezudion.com` with zero open inbound ports on the Ubuntu server.

## 1. Ubuntu Host Preparation

```bash
# 1. Initialize Obsidian vault folder taxonomy
./scripts/init-vault.sh

# 2. Verify .env has CLOUDFLARE_TUNNEL_TOKEN, AUTH_SECRET (>=32 chars),
#    POSTGRES_PASSWORD, NEON_BACKUP_URL, and B2_* credentials.

# 3. Boot core M1 stack (Caddy, Cloudflared, Postgres, Redis, Obsidian, API, Worker)
docker compose up -d --build
```

## 2. Cloudflare Tunnel Ingress Rule (`divyesh.mezudion.com`)

In **Cloudflare Zero Trust → Networks → Tunnels → `<tunnel-name>` → Public Hostname**:

- **Subdomain:** `divyesh`
- **Domain:** `mezudion.com`
- **Service Type:** `HTTP`
- **URL:** `caddy:80` (do **not** bind ports on the Ubuntu host)

## 3. Cloudflare Access (Zero Trust) Application Policies

Create **Access Applications** on `divyesh.mezudion.com` **before** enabling public traffic to Obsidian or Admin:

1. **Application 1 — JARVIS Admin & Browser WS**
   - Paths:
     - `divyesh.mezudion.com/admin*`
     - `divyesh.mezudion.com/api/admin*`
     - `divyesh.mezudion.com/api/jarvis*`
     - `divyesh.mezudion.com/ws/browser*`
   - Policy: **Allow** → Include `Emails` = `<Divyesh personal/admin email>` (OTP or Google Workspace OAuth).
   - **Bypass Exception (optional):** If using the external MacBook `pnpm jarvis:apply` runner outside the tunnel, create a **Service Auth** token policy (`CF-Access-Client-Id` + `CF-Access-Client-Secret`) specifically for `/api/jarvis/jobs/runner/*` and `/api/jarvis/browser/worker/*`.

2. **Application 2 — Obsidian Second Brain Desktop (Mandatory Security Rule)**
   - Path: `divyesh.mezudion.com/obsidian*`
   - Policy: **Allow** → Include `Emails` = `<Divyesh email>` ONLY.
   - Rationale: `lscr.io/linuxserver/obsidian` runs Selkies with an internal terminal; Cloudflare Access must authenticate every request before it reaches Caddy.

3. **Unauthenticated Public Routes (No Access Gate)**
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
