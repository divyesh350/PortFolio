# Two-host production layout

**Status:** Current ingress and `src/proxy.ts` behavior (16 Dec 2026).

Two public hostnames share one Next.js app and one FastAPI process (`api:8000`). `docker-compose.yml` does not start `owner_api`, an Obsidian desktop container, or a separate HQ origin.

## Hostnames

| Env variable          | Default                       | Role                                                                 |
| --------------------- | ----------------------------- | -------------------------------------------------------------------- |
| `PUBLIC_HOST`         | `divyesh.mezudion.com`        | Public portfolio and portfolio CMS (`/admin`)                        |
| `JARVIS_HOST`         | `jarvis.mezudion.com`         | JARVIS OS. `APP_HOST` is the fallback name if `JARVIS_HOST` is unset |
| `NEXT_PUBLIC_APP_URL` | `https://jarvis.mezudion.com` | Canonical JARVIS origin for links out of the portfolio admin         |

`HQ_HOST` and `hq.mezudion.com` are not part of the current Caddy file. Older docs that send `/api/owner/*` to `owner_api:8001` describe the v13–v15 layout. `backend/app/owner_main.py` only answers `GET /api/owner/health` and is not in Compose.

## What each host serves

Caddy (`infra/caddy/Caddyfile`) proxies `/api/*` and `/ws/*` to `api:8000` on both hosts, and every other path to `web:3000`.

### `divyesh.mezudion.com` (portfolio)

| Path                                                                                                                 | Who                | Notes                                                  |
| -------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------ |
| `/`                                                                                                                  | Public             | Iron Man portfolio. Resume CTA hits `GET /api/resume`. |
| `/u/[username]`                                                                                                      | Public             | Shareable profile from published CMS rows.             |
| `/admin`, `/admin/login`                                                                                             | Owner              | Portfolio CMS: projects, experience, skills, resume.   |
| `/today`, `/chat`, `/brain`, `/life-os`, `/obsidian`, `/skills`, `/browser`, `/artifacts`, `/settings`, `/recruiter` | Owner, after login | Same JARVIS app as the `jarvis` host.                  |

### `jarvis.mezudion.com` (JARVIS)

| Path                                 | Notes                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `/`                                  | Redirects to `/today` when the session cookie is valid, otherwise `/login`. |
| `/login`                             | Email/password (`ADMIN_EMAIL` / `ADMIN_PASSWORD`) and Google OAuth.         |
| `/admin`                             | Redirects to `/today` or `/login`. CMS stays on `divyesh`.                  |
| `/today` … `/settings`, `/recruiter` | Session required (`portfolio_admin_session` or `__Host-jv_t`).              |

`src/lib/host-urls.ts` builds the cross-host link from portfolio admin into `https://jarvis…/chat`.

## Login

| Who           | URL                                                                                  |
| ------------- | ------------------------------------------------------------------------------------ |
| Portfolio CMS | `https://divyesh.mezudion.com/admin/login`                                           |
| JARVIS OS     | `https://jarvis.mezudion.com/login` (or `/login` on the portfolio host in local dev) |

## Implementation map

| Layer      | File                            | Behavior                                                                                                     |
| ---------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Ingress    | `infra/caddy/Caddyfile`         | Both hosts: API to `api:8000`, UI to `web:3000`                                                              |
| Host guard | `src/proxy.ts`                  | `jarvis` host sends `/` and `/admin` into the JARVIS app. Protected prefixes require a session on every host |
| Tunnel     | `infra/cloudflare/setup.md`     | Two hostnames, no published `3000` or `8000`                                                                 |
| API        | `backend/app/main.py`           | Single FastAPI app                                                                                           |
| Worker     | `backend/app/browser/worker.py` | ARQ: browser sessions, skill suggestions, memory distill                                                     |

## Cloudflare Access (summary)

Keep `/` and the public portfolio JSON (`/api/resume`, `/api/portfolio`, `/api/projects`, `/api/experience`, `/api/skills`) public on `divyesh`. Gate `/admin` and the JARVIS prefixes. `POST /api/telegram/webhook` stays reachable with the Telegram secret header. Details: [infra/cloudflare/setup.md](../infra/cloudflare/setup.md).

## Canonical Agent-First Runtime Defaults & Rollback

Both `api` and `worker` default to the LangGraph V2 agent-first runtime in `docker-compose.yml`, `.env.example`, `app/core/config.py`, and `app/services/feature_flags.py`:

| Env variable                  | Default | Accepted values                                 | Rollback              |
| ----------------------------- | ------- | ----------------------------------------------- | --------------------- |
| `JARVIS_AGENT_RUNTIME`        | `v2`    | `v2` \| `v1`                                    | `v1`                  |
| `JARVIS_CONTEXT_MANAGER_V2`   | `true`  | `true` \| `false`                               | `false`               |
| `JARVIS_DYNAMIC_CATALOG_MODE` | `on`    | `on` \| `shadow` \| `off`                       | `shadow` or `off`     |
| `JARVIS_DYNAMIC_MCP_ENABLED`  | `true`  | `true` \| `false`                               | `false`               |
| `MCP_ALLOW_LOCALHOST`         | `false` | `false` \| `true` (CI/local only)               | Keep `false` in prod  |
| `JARVIS_COMPOSIO_ENABLED`     | `false` | `false` \| `true` (requires `COMPOSIO_API_KEY`) | Keep `false` if unset |

Enabling `JARVIS_DYNAMIC_MCP_ENABLED=true` never auto-authorizes servers or tools: `McpConnection` rows start empty, require explicit registration over HTTPS with DNS/SSRF blocking, isolate rows per `(tenantId, ownerId)` with `FORCE RLS`, and classify newly discovered tools as `unclassified` until explicitly granted.
