# Two-host production layout (canonical)

**Status:** Current production ingress and `src/proxy.ts` behavior (Dec 2026). Supersedes the v13 PRD’s **three separate public hostnames** (`divyesh` + `jarvis` + `hq`) for day-to-day operations. Historical v13 “three-plane” terminology still applies to **trust boundaries** (`api:8000` vs `owner_api:8001` vs public portfolio data); only **DNS** is consolidated.

## Hostnames

| Env variable          | Default                       | Role                                                       |
| --------------------- | ----------------------------- | ---------------------------------------------------------- |
| `PUBLIC_HOST`         | `divyesh.mezudion.com`        | Public portfolio + **owner** personal JARVIS + Owner HQ    |
| `HQ_HOST`             | same as `PUBLIC_HOST`         | Must equal `PUBLIC_HOST` in production (no third origin)   |
| `APP_HOST`            | `jarvis.mezudion.com`         | **Paying SaaS tenants only**                               |
| `NEXT_PUBLIC_APP_URL` | `https://jarvis.mezudion.com` | Canonical tenant app URL (runner, marketing, tenant OAuth) |

**Retired:** `hq.mezudion.com` as a standalone app origin — redirect to `https://divyesh.mezudion.com/hq` (Caddy or Cloudflare).

## What each host serves

### `divyesh.mezudion.com` (owner + public)

| Path                                        | Consumer                              | Backend                       |
| ------------------------------------------- | ------------------------------------- | ----------------------------- |
| `/`                                         | Public portfolio                      | Next.js `web`                 |
| `/api/resume`, `/api/public/*`              | Public CMS firewall                   | `api:8000`                    |
| `/admin/*`                                  | Owner personal Command Deck & Life OS | `web` + `api:8000`            |
| `/api/jarvis/*`, `/ws/*`                    | Owner tenant (`default`)              | `api:8000`                    |
| `/hq`, `/overview`, `/tenants`, `/fleet`, … | Owner SaaS HQ UI                      | `web` + `owner_api:8001`      |
| `/api/owner/*`                              | Platform ops & personal bridge        | `owner_api:8001`              |
| `/obsidian/*`                               | Selkies Obsidian desktop              | `obsidian` (+ `forward_auth`) |

### `jarvis.mezudion.com` (tenants)

| Path                                 | Notes                            |
| ------------------------------------ | -------------------------------- |
| `/admin/*`, `/api/jarvis/*`, `/ws/*` | Normal tenant SaaS               |
| `/u/[username]`                      | Shareable Recruiter AI profiles  |
| `/api/owner/*`, `/hq`, `/obsidian`   | **404** (Caddy + `src/proxy.ts`) |

## Login URLs

| Who                     | URL                                                   |
| ----------------------- | ----------------------------------------------------- |
| **Owner** (you)         | `https://divyesh.mezudion.com/admin/login`            |
| Owner personal deck     | `https://divyesh.mezudion.com/admin` or `/admin/chat` |
| Owner SaaS ops          | `https://divyesh.mezudion.com/hq?mode=hq`             |
| Owner HQ personal shell | `https://divyesh.mezudion.com/hq?mode=personal`       |
| **Tenant**              | `https://jarvis.mezudion.com/admin/login`             |

Google OAuth post-login stays on **motion** for owner when `HQ_HOST === PUBLIC_HOST` (see `resolveTenantAdminOrigin` in `src/server/auth/plane-hosts.ts`).

## Implementation map

| Layer      | File                        | Behavior                                                              |
| ---------- | --------------------------- | --------------------------------------------------------------------- |
| Ingress    | `infra/caddy/Caddyfile`     | Merged owner block on `PUBLIC_HOST`; tenant-only `APP_HOST`           |
| Host guard | `src/proxy.ts`              | Plane `owner` when `PUBLIC_HOST === HQ_HOST`; plane `app` on `jarvis` |
| Tunnel     | `infra/cloudflare/setup.md` | Two tunnel hostnames + Access policies                                |
| Env        | `.env.example`              | `HQ_HOST=divyesh.mezudion.com`                                        |

## Cloudflare Access (summary)

- **`jarvis`:** protect `/admin*`, `/api/admin*`, `/api/jarvis*`, `/ws/browser*`
- **`divyesh`:** protect `/hq*`, `/api/owner*`, `/obsidian*`; optional `/admin*` (owner email); leave `/` and `/api/public/*` public

## Legacy three-host mode

For local tests only, set `HQ_HOST=hq.mezudion.com` **different** from `PUBLIC_HOST` to restore v13-style redirects (`/admin` on HQ → `jarvis`). Production should **not** use this.

## Related docs

- [infra/cloudflare/setup.md](../infra/cloudflare/setup.md) — tunnel + Access
- [jarvis-system-design.md](./jarvis-system-design.md) — §19–§21 architecture
- [JARVIS v13 — Three-Plane …](./JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md) — original three-origin spec (historical)
