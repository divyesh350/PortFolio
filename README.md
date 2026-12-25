# Divyesh Bakaraniya — Portfolio + JARVIS

Public 3D portfolio and a signed-in JARVIS OS: chat, voice, Life OS, Obsidian vault, skills, a live browser, and a portfolio CMS.

**How features work:** [docs/jarvis-system-design.md §22](./docs/jarvis-system-design.md#22-current-product-how-every-feature-works).  
**Hosts:** [docs/two-host-production-layout.md](./docs/two-host-production-layout.md).  
**Index:** [docs/DOCUMENTATION-INDEX.md](./docs/DOCUMENTATION-INDEX.md).

Older PRDs (v5–v15) are historical snapshots. The running schema head is Alembic **`0025_drop_persona_single_active`**.

## What this repository contains

| Area             | Path                                          | Purpose                                                                                                                         |
| ---------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Public portfolio | `src/app/(portfolio)`, `src/app/u/[username]` | Hero, work, skills, contact, resume download, public profile. Three.js, GSAP, Lenis on `/` only.                                |
| Portfolio CMS    | `src/app/admin`                               | Projects, experience, skills, resume. Monochrome command deck.                                                                  |
| JARVIS OS        | `src/app/(jarvis)`                            | `/today`, `/chat`, `/brain`, `/life-os`, `/obsidian`, `/skills`, `/browser`, `/artifacts`, `/settings`, `/recruiter`, `/login`. |
| API proxies      | `src/app/api/**`                              | Next.js forwards `/api/*` to FastAPI via `src/lib/fastapi-bridge.ts`.                                                           |
| FastAPI          | [`backend/`](./backend/README.md)             | `app.main:app` on `:8000`. Neural Core orchestrator, voice providers, browser worker, vault, Life OS.                           |
| Ingress          | `docker-compose.yml`, `infra/caddy/Caddyfile` | `caddy`, `web`, `api`, `worker`, `migrate`, `postgres`, `redis`. Both public hosts proxy API traffic to `api:8000`.             |
| Personal copy    | `src/config/personal-info.ts`                 | Name, tagline, contact, nav. Not stored in the database.                                                                        |
| Design tokens    | `src/app/globals.css`                         | Colors, type, z-index.                                                                                                          |

`src/server/jarvis/`, `scripts/job-runner/`, and `packages/jarvis-obsidian-plugin/` are not in this tree. `pnpm jarvis:apply` and `pnpm jarvis:worker` exit immediately.

## How the product is split

| Surface   | URL                                  | What the user does                                                          |
| --------- | ------------------------------------ | --------------------------------------------------------------------------- |
| Portfolio | `https://divyesh.mezudion.com/`      | Reads the public site and downloads the resume.                             |
| CMS       | `https://divyesh.mezudion.com/admin` | Edits projects, experience, skills, and the active resume.                  |
| JARVIS    | `https://jarvis.mezudion.com/today`  | Operates the assistant. `/` on this host redirects to `/today` or `/login`. |

One turn in `/chat` or on the voice stage calls `run_neural_turn()`: route to a specialist, optional fast tool, otherwise recall plus a free-first model, approval cards for writes, then an off-path skill suggestion and memory distill. Voice speaks through Fish Audio, Murf, ElevenLabs, OpenAI, Azure, Google, or Edge TTS, with Hinglish-aware speech-to-text. Details are in system design §22.

## Tech stack

| Layer            | Technologies                                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| UI               | Next.js 16.4.6, React 19.3, TypeScript, Tailwind CSS v4                                                                            |
| Portfolio motion | GSAP, ScrollTrigger, Lenis, Three.js. Iron Man GLB at `public/models/iron-man-mark-85.glb`                                         |
| API              | Python 3.12, FastAPI, SQLAlchemy 2 async, Alembic, ARQ, APScheduler                                                                |
| Data             | Local Postgres 17 + pgvector (`<= 1 GB` guard), Redis 7, Backblaze B2 for dumps and binaries, Neon Singapore as a CLI mirror       |
| Models           | Free-first router across Gemini, Groq, OpenRouter, Mistral, NVIDIA NIM, plus OpenAI, Anthropic, and DeepSeek when those keys exist |
| Voice            | Fish Audio, ElevenLabs, Murf, OpenAI, Azure, Google, Edge TTS; Groq Whisper and Gemini STT                                         |

## Quick start

### Docker

```bash
./scripts/init-vault.sh
cp .env.example .env
# AUTH_SECRET (>= 32 chars), POSTGRES_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD,
# CLOUDFLARE_TUNNEL_TOKEN, optional B2_* and provider keys.

docker compose up -d --build
docker compose exec api python -m app.core.storage_guard report
```

- Portfolio: `https://divyesh.mezudion.com` (or the Caddy host you set)
- JARVIS: `https://jarvis.mezudion.com/login`
- API health: `http://127.0.0.1:8000/api/health` from inside the Docker network

### Local

```bash
cp .env.example .env
pnpm install
pnpm db:generate
pnpm db:migrate
pnpm db:seed
cd backend && uv sync --frozen --extra dev && uv run alembic upgrade head
pnpm dev:local
```

- Portfolio: http://localhost:3000
- CMS login: http://localhost:3000/admin/login
- JARVIS login: http://localhost:3000/login
- API: http://127.0.0.1:8000/api/health

## Commands

```bash
pnpm dev
pnpm dev:local
pnpm build
pnpm lint
pnpm typecheck
pnpm format:check
pnpm test
pnpm test:evals
pnpm test:e2e
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm db:deploy
pnpm extract:model

bash scripts/verify-backend.sh --check
bash scripts/verify-backend.sh --fast
bash scripts/verify-backend.sh --fix
(cd backend && uv lock --check)
docker compose config -q
```

## Environment

- **Hosts:** `PUBLIC_HOST`, `JARVIS_HOST` (fallback `APP_HOST`), `NEXT_PUBLIC_APP_URL`, `FASTAPI_INTERNAL_URL` (`http://api:8000`).
- **Auth:** `AUTH_SECRET` (>= 32 chars), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, optional `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
- **Data:** `DATABASE_URL`, `POSTGRES_*`, `REDIS_URL`, `OBSIDIAN_VAULT_PATH`, `DB_HARD_CAP_BYTES` (`1073741824`), optional `NEON_BACKUP_URL`, `B2_*`.
- **Channels:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`.
- **Provider keys** can also be saved encrypted in Settings (`/settings`) and override the environment for that key name.

## Intentionally gated

- Gmail send and other model-originated writes wait for a `JarvisProposal` when `requireApprovalForCrud` is on (the default).
- Browser submit and job-board discovery stay assist-only. The dock can take over for login; it does not solve CAPTCHAs.

## Docs

- [docs/jarvis-system-design.md](./docs/jarvis-system-design.md) — current behavior (§22) and v1–v15 lineage
- [docs/DOCUMENTATION-INDEX.md](./docs/DOCUMENTATION-INDEX.md) — full map
- [docs/two-host-production-layout.md](./docs/two-host-production-layout.md) — hosts and login
- [backend/README.md](./backend/README.md) — API, worker, scheduler
- [infra/cloudflare/setup.md](./infra/cloudflare/setup.md) — tunnel and Access
- [AGENTS.md](./AGENTS.md) — conventions for agents working in this repo
