# Divyesh Bakaraniya — 3D Portfolio + Admin CMS + JARVIS v15

Interactive portfolio with scroll-linked Three.js (Iron Man Mark 85), GSAP/Lenis motion, an admin CMS with Multimodal Resume Auto-Sync, a public grounded Recruiter AI drawer (plus shareable `/u/[username]` links), and **JARVIS v15 (Flagship Agentic OS on v14/v13: Tier-1 fast reads, full-duplex voice, skill mining, living wiki, Obsidian plugin & HQ sandbox terminal — Two-host SaaS + Dual-Plane ARMS Command Center)** — uniting a thin Next.js 16 frontend (`src/`) with persistent FastAPI (`api:8000`) + isolated Owner HQ (`owner_api:8001`) + ARQ workers (`backend/`), multi-tenant PostgreSQL 17 with Row-Level Security (`<= 1 GB` storage guard + Neon Singapore DR backup/failover), HKDF per-tenant envelope encryption, Stripe + Razorpay billing, Glass-Box SSE, Live Docker Browser inside `/admin/chat`, Universal Approvals, headless **Skills Deck** + unified **Artifacts** ring, router-first `JARVIS.md` vault indexes, and zero-exposure ingress via Cloudflare Tunnel + Zero Trust on **two public hostnames** (`divyesh` owner + portfolio, `jarvis` tenants). See [docs/two-host-production-layout.md](./docs/two-host-production-layout.md).

## What this repository contains

| Area                                   | Path                                                          | Purpose                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Public portfolio & `/u/[username]`** | `src/app/(portfolio)`, `src/app/u/[username]`                 | Hero, pinned work, skills marquee, experience, contact, Download Resume CTA, Recruiter AI widget, and shareable `/u/[username]` Recruiter AI profile with `"Powered by JARVIS OS"` badge; Iron Man scene; boot preloader; cursor                                                                                                  |
| **Thin Next.js UI & Admin**            | `src/app/admin`, `src/app/hq`, bridges in `src/lib/`          | **`divyesh`:** portfolio + owner `/admin` + `/hq?mode=hq\|personal` + `/obsidian`. **`jarvis`:** tenant `/admin`, onboarding, billing only. Bridges: `fetchFastApiJson()` → `api:8000`, `fetchOwnerApiJson()` → `owner_api:8001`.                                                                                                 |
| **Unified FastAPI Backend**            | [`backend/`](./backend/README.md)                             | `api:8000` tenant RLS runtime + `owner_api:8001` Owner HQ (`owner_main.py`). ARQ worker, Alembic head **`0012_jarvis_v15_flagship_os`**, LangGraph, Skills/Artifacts ARMS, v15 voice/wiki/tokens (`app/api/v15_flagship.py`), Obsidian router + wiki compiler, multi-tenant Telegram bot, Playwright CDP, Neon DR, storage guard. |
| **Infrastructure & Ingress**           | [`infra/`](./infra/cloudflare/setup.md), `docker-compose.yml` | Caddy **two-host** ingress (`PUBLIC_HOST` = owner + portfolio, `APP_HOST` = tenants; `HQ_HOST` = `PUBLIC_HOST`). Owner `/api/owner/*` → `owner_api:8001`; **404** on `jarvis` only. Cloudflare Tunnel, PG17, Redis, Obsidian, `docker-compose.dev.yml`.                                                                           |
| **Legacy / Fallback Server**           | [`src/server/jarvis/`](./src/server/jarvis/README.md)         | TypeScript Next.js server layer (Prisma, Inngest/QStash, v1–v10 eval/unit test baseline) used when `FASTAPI_INTERNAL_URL` is unset                                                                                                                                                                                                |
| **Local Job Runner**                   | [`scripts/job-runner/`](./scripts/job-runner/README.md)       | MacBook Stagehand applicator (`pnpm jarvis:apply`) for direct career pages, plus isolated Browserless / Anchor / VM Chromium worker (`pnpm jarvis:worker`). Never bundled into Next.js.                                                                                                                                           |
| **Personal copy**                      | `src/config/personal-info.ts`                                 | Name, tagline, contact, nav — **not** stored in the database                                                                                                                                                                                                                                                                      |
| **Design tokens**                      | `src/app/globals.css`                                         | Single source for colors, type scale, z-index (`--color-*`, `--text-*`, `--font-*`)                                                                                                                                                                                                                                               |

Canonical specs (newest first): [docs/two-host-production-layout.md](./docs/two-host-production-layout.md) (production URLs), [docs/jarvis-v15-flagship-os-prd.md](./docs/jarvis-v15-flagship-os-prd.md), [docs/jarvis-v14-agentic-os-prd.md](./docs/jarvis-v14-agentic-os-prd.md), [docs/jarvis-v13-agentic-os-prd.md](./docs/jarvis-v13-agentic-os-prd.md), [JARVIS v13 Three-Plane PRD](./docs/JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md), [docs/jarvis-v12-prd.md](./docs/jarvis-v12-prd.md), [docs/jarvis-system-design.md](./docs/jarvis-system-design.md), plus v11–v5 PRDs. Agent conventions: [AGENTS.md](./AGENTS.md).

## Tech stack

| Layer                       | Technologies                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Frontend & UI**           | Next.js 16 (`16.4.6` App Router, standalone output for Docker), React 19 (`19.3.0`), TypeScript (strict), Tailwind CSS v4 (`@theme inline`)                                                                                                                                                                                                                                                                  |
| **Motion / 3D**             | GSAP, ScrollTrigger, Lenis (portfolio only), Three.js, Iron Man GLB at `public/models/iron-man-mark-85.glb`, plus `d3-force` / `d3-zoom` / `d3-drag` / `d3-selection` for `/admin/brain`                                                                                                                                                                                                                     |
| **FastAPI Backend**         | Python 3.12+, FastAPI, LangGraph, official `mcp` Python SDK (Streamable HTTP + internal Obsidian `obsidian_mcp`), async SQLAlchemy 2.0 + Alembic + `psycopg`, APScheduler + ARQ + Redis 7 (`redis.asyncio`)                                                                                                                                                                                                  |
| **Data, Vectors & Storage** | Primary Local PG17 (`pgvector/pgvector:0.8.7-pg17`, 768d HNSW + `pg_trgm`, strict `<= 1 GB` storage guard) + **Neon PostgreSQL Singapore DR** mirror/failover + **Backblaze B2** private S3 (`resumes/`, `brain-docs/`, `job-proofs/`, `training/`, `db-backups/`)                                                                                                                                           |
| **Second Brain**            | Dockerized Obsidian (`lscr.io/linuxserver/obsidian`) sharing `./data/obsidian-vault:/vault` with FastAPI `watchdog` indexer (SHA-256 `ObsidianNoteIndex`, YAML frontmatter, `[[wikilinks]]`, `isPublic` firewall)                                                                                                                                                                                            |
| **Auth & Zero Trust**       | Cloudflare Access on **`jarvis`** (tenant `/admin*`, `/api/jarvis*`) and **`divyesh`** (owner `/hq*`, `/api/owner*`, `/obsidian*`, optional `/admin*`); **`jarvis` returns 404 on `/api/owner/*`**. Google OAuth SSO, waitlist, tenant `__Host-jv_t` + owner `__Host-jv_o` sessions, AES-256-GCM vault, runner Bearer tokens                                                                                 |
| **AI & Token Saver**        | Proactive 85% TPM/RPM/RPD/TPD quota rotation + load balancing across **Gemini**, **Groq**, **Mistral**, **OpenRouter**, **NVIDIA NIM**, **Cloudflare Workers AI**, **Kilo Code Gateway**, and optional `--profile local-llm` (`llama.cpp` CPU server); `WRITE_SAFE_MODELS` guard (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, `mistral-small-2603`); semantic & hot-dossier caches (`jarvis:hot:dossier:v1`) |
| **Google Workspace**        | Hosted Google MCP (`/mcp/v1self`) via Python `mcp` SDK (read/draft Gmail only — `gmail.send` hard-blocked; Calendar CRUD; Drive; Docs; Sheets; Slides; Contacts) + bidirectional LWW Google Tasks REST sync (`*/5` + instant ARQ push)                                                                                                                                                                       |
| **Voice**                   | **v15:** Classic (Web Speech + Groq Whisper + Murf/Edge) default; opt-in **Gemini 3.8 Live** ephemeral tokens; **Kokoro-82M** Web Worker TTS; `LiveCallStageV3` + commute mock interview mode                                                                                                                                                                                                                |
| **Browser & Runner**        | Primary `local_indian_ip` Playwright Chromium in `jarvis-worker` streaming interactive CDP `Page.startScreencast` frames over Redis pub/sub -> `/ws/browser/{session_id}` inside `/admin/chat` (`Pause`, `Take Over`, `Approve Submit`, `Save to Obsidian`, `Kill`), plus `kernel` / `anchor` / `browserless` cloud fallbacks, 24h AES-256-GCM Session Vault, and Google Places API (New)                    |
| **Quality & CI/CD**         | Ruff + `pytest` (~91 backend tests), ESLint (`--max-warnings=0`), Prettier, Husky + `scripts/verify-backend.sh`, `pnpm test` (~398 frontend/security tests), `pnpm test:evals` (S1–S12), `pnpm test:e2e`, `tests/jarvis-v15-flagship-os.test.ts`                                                                                                                                                             |

## JARVIS v15 — Flagship Agentic OS (shipped on v14 baseline)

- **Tier-1 fast reads:** 0-LLM Redis/StateSnapshot brief, calendar, tasks, habits, finance in [`backend/app/router/tier1_fast_read.py`](./backend/app/router/tier1_fast_read.py).
- **HUD:** `ui_command` SSE, orb-tethered jobs (`GET /api/jarvis/jobs/stream`), runtime mode pill, `CommandCenterUiBus`.
- **Voice:** `POST /api/jarvis/voice/{live-token,live-tool,live-sync}`, `LiveCallStageV3`, Kokoro worker.
- **Skills & wiki:** skill discovery miner, graduation columns on `JarvisSkill`, `10-Raw/` → `20-Wiki/` compiler + `AGENTS.md`.
- **Front doors:** `jvp_…` API tokens, [`packages/jarvis-obsidian-plugin/`](./packages/jarvis-obsidian-plugin/), HQ `OwnerTerminalDrawer` + `jarvis-agent-sandbox`.
- **Schema:** Alembic **`0012_jarvis_v15_flagship_os`** + Prisma `20261215000000_jarvis_v15_flagship_os`.
- **Spec:** [docs/jarvis-v15-flagship-os-prd.md](./docs/jarvis-v15-flagship-os-prd.md).

## JARVIS v14 — Dual-plane ARMS Command Center (shipped on v13 baseline)

- **Shared shell:** `src/components/admin/command-center/AgenticCommandCenter.tsx` with `plane: tenant | owner_personal | owner_hq`, `react-grid-layout` persistence, radial **Artifacts** ring, CSP-sandboxed HTML preview (no `allow-same-origin`).
- **Plane 2 (`jarvis.mezudion.com`):** `/admin` tenant Command Center; `GET /api/jarvis/command-center`; in-app **Vault & Skills Editor** drawer (SaaS parity without `/obsidian/`).
- **Owner host (`divyesh.mezudion.com`, `HQ_HOST` = `PUBLIC_HOST`):** `/hq?mode=hq` SaaS HQ widgets on `owner_api`; `/hq?mode=personal` via **`GET /api/owner/personal/command-center`**; owner personal `/admin` on the same host.
- **Schema:** Alembic **`0011_jarvis_v14_agentic_os`** + Prisma `20261214000000_jarvis_v14_agentic_os` (`OwnerDashboardConfig`, `OwnerOpsSkill`, `OwnerOpsArtifact`, `JarvisArtifact.sizeBytes`).
- **Spec:** [docs/jarvis-v14-agentic-os-prd.md](./docs/jarvis-v14-agentic-os-prd.md).

## JARVIS v13 — Host isolation & tenant ARMS (shipped)

- **Hosts:** `divyesh.mezudion.com` (portfolio + owner admin + HQ), `jarvis.mezudion.com` (tenant SaaS only). `/api/owner/*` returns **404** on `jarvis` only.
- **Sessions:** `__Host-jv_t` tenant vs `__Host-jv_o` owner; `owner_api:8001` + `PlatformSecret` vault.
- **ARMS tables (tenant RLS):** `JarvisSkill`, `JarvisSkillRun`, `JarvisArtifact`; `ScheduleWindow.skillSlug`; router-first `JARVIS.md` / `00-Routers/*.md`.
- **Telegram:** one official multi-tenant bot; `/skills`, `/skill <slug>`, owner `/hq skill`.
- **Migrations:** `0006`–`0010` platform plane + **`0010_jarvis_v13_agentic_os`**.
- **Specs:** [Three-Plane PRD](./docs/JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md), [jarvis-v13-agentic-os-prd.md](./docs/jarvis-v13-agentic-os-prd.md).

## JARVIS v12 SaaS & Autonomous OS capabilities (M1–M5)

- **M1 — Glass-Box Execution Trace & Smart Browser Dock (`/admin/chat`)**: Typed SSE events (`step_start`, `thinking_delta`, `step_complete`, `browser_session_event`, `approval_required`, `error_diagnostic`) rendered in `ExecutionTraceAccordion`; `BrowserIntentRouter` disambiguating external media/DRM apps (e.g., Spotify/Netflix) vs. isolated Docker Chromium; and an embedded collapsible `LiveBrowserDock` (`<canvas>` CDP WebSocket with `Pause`, `Take Over` mutex, `Kill`, SSRF `page.route()` blocklist, and 10-minute idle reaper).
- **M2 — Universal Approval Engine & Live Voice Transcript**: Idempotent `decide_approval()` (`POST /api/jarvis/approvals/{id}/decide`) with 60s Redis locks and cross-surface SSE sync (`GET /api/jarvis/approvals/stream`) across Chat, Live Call, Browser Dock, and Telegram; upgraded `LiveCallStageV2` with interim speech transcript, inline step pills, `via Voice` badges, and strict 1-pending-proposal voice guard.
- **M3 — Compulsory 5-Stage Onboarding & Behavior Preferences**: Persistent `OnboardingDraft`, Stage 1 live-verified BYOK AI/Browser key gate, 7-row `BehaviorPreferencesMatrix` (synced with `/admin/preferences`), Resume PDF/Drive extraction, Job Platform/CTC/Notice readiness, full Life/Schedule/Habits/Loans setup, and Live Voice Co-Pilot.
- **M4 — Multi-Tenant SaaS Isolation & Billing (`SAAS_MODE`)**: `Tenant` model, `tenantId` + composite unique constraints + PostgreSQL `FORCE ROW LEVEL SECURITY` (`0005_jarvis_v12_m4_multitenant_rls.py`), per-tenant HKDF-SHA256 envelope encryption, `t:{tenantId}:` Redis / `/vault/tenants/{tenantId}` / `tenants/{tenantId}/` B2 namespace isolation, Starter/Pro/Ultra entitlement & browser minute metering, and Stripe + Razorpay checkout/raw-body HMAC webhooks.
- **M5 — Founder Analytics, `/u/[username]` & Eval Gate**: Monochrome Founder SaaS Funnel & MRR dashboard (`/admin/saas-metrics`), shareable public `/u/[username]` Recruiter AI pages with `"Powered by JARVIS OS"` badge, and `S10` v12 golden evals (`>= 95%` release gate).

## JARVIS v11 foundation capabilities

- **Self-Hosted Zero-Exposure Stack (two public hostnames)**: `caddy`, `cloudflared`, `web`, `api`, `owner_api`, `worker`, `postgres`, `redis`, `obsidian`, and optional `local-llm` on `jarvis_internal` with zero host-bound ports. See [infra/cloudflare/setup.md](./infra/cloudflare/setup.md).
- **Command Deck & Live Browser Inside Chat (`/admin/chat`)**: Strictly monochrome `/admin/**` UI (`/admin/jarvis` redirects to `/admin/chat`), streaming LangGraph chat, `TodaySnapshot` rail, `👍`/`👎` Layer 3 feedback, Global `⌘K` Quick Capture, Commute Mock Interview voice drawer, and an inline interactive **Live Browser Viewport** (`<canvas>` CDP WebSocket viewer with `Pause`, `Take Over` mouse/keyboard relay, `Approve Submit`, `Save to Obsidian`, and `Kill`).
- **Candidate Apply Profile (`/admin/preferences#apply-profile`)**: Auto-hydrates fields from active `ResumeDocument.parsedJson`, tracks a `0–100%` Readiness Meter, interviews missing CTC/notice/location answers in chat/drawer batches (`POST /api/admin/preferences/apply-profile/interview`), and feeds deterministic answers + custom Q&A overrides into Job Scout and Browser Apply.
- **Obsidian Shared `/vault` Brain (`/admin/brain`)**: Strict split between PostgreSQL transactional state (`JarvisTask`, Finance, Goals, Habits, `CandidateApplyProfile`) and Obsidian Markdown narrative notes (`00-Inbox/`..`06-Projects/`, `99-JARVIS/Dossier/`). Real-time `watchdog` indexes changed notes via `ObsidianNoteIndex` (`sha256` dedupe); nightly `03:00 IST` compiler mirrors `jarvis-master-dossier.md` + SFT/DPO datasets to `/vault`, Redis, and Backblaze B2.
- **Complete Google Workspace MCP & Bidirectional Tasks (`/admin/settings`, `/admin/workspace`)**: Dynamic per-turn MCP tool slicing against Google `/mcp/v1self` endpoints plus LWW bidirectional sync between `JarvisTask` and Google Tasks every 5 minutes and on instant task mutations via ARQ.
- **<= 1 GB Postgres Storage Guard & Neon Singapore DR**: Automated `02:15 IST` storage enforcement (70% warn, 85% archive/prune + alert, 95% shed telemetry + Neon DR failover), nightly compressed `pg_dump` to B2 (`03:30 IST`), and 6-hour Neon mirror sync (`00:10`, `06:10`, `12:10`, `18:10 IST`).
- **Schedules, Observability & Keys (`/admin/schedules`, `/admin/usage`, `/admin/settings`)**: Full observability separating AI inference from infra calls, quota headroom/circuit breakers, `TurnFailure` drilldowns, v11 provider keys (`nvidia_api_key`, `cloudflare_account_id`, `cloudflare_api_token`, `kilo_gateway_enabled`, `local_llm_url`, `neon_backup_url`), and 24h AES-256-GCM browser Session Vault (`/admin/settings/browser-logins`).

### Intentionally not built

- Autonomous email sending (`gmail.send` / `/messages/send`) — Gmail remains strictly read + draft-only (`gmail_open_draft` ActionChip opens Gmail Drafts for manual review/send).
- Job-board discovery scraping (LinkedIn, Naukri, Apna, Indeed, Glassdoor, Internshala stay blocked in `Job Scout`). Approved browser apply sessions pause at human gates and never bypass CAPTCHAs or OTPs.

## Quick start

### Option A — Full Self-Hosted Docker Stack (v15 / two-host)

```bash
# 1. Initialize Obsidian vault folder taxonomy (./data/obsidian-vault/*)
./scripts/init-vault.sh

# 2. Configure environment variables
cp .env.example .env
# Set AUTH_SECRET (>= 32 chars), POSTGRES_PASSWORD, CLOUDFLARE_TUNNEL_TOKEN,
# and optional NEON_BACKUP_URL / B2_* / provider keys.

# 3. Boot stack (api + owner_api + worker; add `--profile local-llm` for CPU llama.cpp)
docker compose up -d --build

# 4. Run one-time Neon -> Local PG17 import & check storage budget (optional)
docker compose exec api python -m app.db.neon_sync import-neon
docker compose exec api python -m app.core.storage_guard report
```

### Option B — Local Development (Next.js + FastAPI + Optional Dev PG)

```bash
cp .env.example .env
docker compose -f docker-compose.dev.yml up -d   # optional local pgvector PG17

pnpm install
pnpm db:generate
pnpm db:migrate
pnpm db:seed
cd backend && uv sync --frozen --extra dev && uv run alembic upgrade head

# Next.js (:3000) + tenant API (:8000) + owner API (:8001). Ctrl+C stops all.
pnpm dev:local
```

- Portfolio: [http://localhost:3000](http://localhost:3000)
- Admin: [http://localhost:3000/admin/login](http://localhost:3000/admin/login)
- FastAPI health: [http://127.0.0.1:8000/api/health](http://127.0.0.1:8000/api/health)
- Owner API health: [http://127.0.0.1:8001/api/owner/health](http://127.0.0.1:8001/api/owner/health)

### Isolated MacBook / VM Job Runner (`scripts/job-runner/`)

```bash
pnpm --dir scripts/job-runner install --frozen-lockfile
PORTFOLIO_APP_URL="https://divyesh.mezudion.com" \
JOB_RUNNER_TOKEN="jvr_..." \
pnpm jarvis:apply -- --dry-run
```

Full runner and worker notes: [scripts/job-runner/README.md](./scripts/job-runner/README.md).

## Commands

```bash
# Frontend & Database
pnpm dev                       # Next.js dev server
pnpm dev:local                 # Next.js + FastAPI :8000 + owner API :8001
pnpm build                     # Production build
pnpm lint                      # ESLint (--max-warnings=0)
pnpm typecheck                 # TypeScript check (root)
pnpm format                    # Prettier write
pnpm format:check              # Prettier check
pnpm test                      # ~398 unit/integration tests (incl. v15 flagship guards)
pnpm test:evals                # Golden evals S1-S10 + S11 ARMS scenarios
pnpm test:e2e                  # Headless Chromium E2E suite
pnpm db:generate               # Prisma client
pnpm db:migrate                # Prisma migrate dev
pnpm db:seed                   # Seed admin + reference content
pnpm db:deploy                 # Prisma migrate deploy + deploy seed
pnpm extract:model             # Regenerate Iron Man GLB from reference HTML

# Backend & Unified Verification
bash scripts/verify-backend.sh --check   # Ruff format check + Ruff lint + Pytest (~91 tests)
bash scripts/verify-backend.sh --fast    # Ruff format check + Ruff lint only
bash scripts/verify-backend.sh --fix     # Ruff auto-fix & format backend/**/*.py
(cd backend && uv lock --check)          # Verify uv.lock matches pyproject.toml
CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q

# Job Runner
pnpm jarvis:apply              # MacBook Stagehand applicator (--dry-run supported)
pnpm jarvis:worker             # Always-on Browserless / Anchor / VM Chromium worker
```

## Key Environment Variables

- **Core / Zero Trust**: `AUTH_SECRET` (>= 32 chars), `PUBLIC_HOST`, `APP_HOST`, `HQ_HOST`, `NEXT_PUBLIC_APP_URL`, `FASTAPI_INTERNAL_URL` (`http://api:8000`), `OWNER_API_INTERNAL_URL` (`http://owner_api:8001` on HQ), `CLOUDFLARE_TUNNEL_TOKEN`.
- **Databases & Cache**: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DATABASE_URL`, `DATABASE_URL_UNPOOLED` / `DIRECT_DATABASE_URL`, `NEON_BACKUP_URL`, `DB_HARD_CAP_BYTES` (`1073741824`), `DB_FAILOVER_MODE`, `REDIS_URL`, `OBSIDIAN_VAULT_PATH`.
- **Encrypted DB Keys (`/admin/settings` overrides `.env`)**: Gemini, Groq, Mistral, OpenRouter, NVIDIA (`NVIDIA_API_KEY`), Cloudflare Workers AI (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`), `KILO_GATEWAY_ENABLED`, `LOCAL_LLM_URL`, `LOCAL_LLM_MODEL_FILE`, Murf, Firecrawl, Google Workspace OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`), Backblaze B2 (`B2_*`), Telegram, Kernel/Anchor/Browserless/Places, and `JOB_RUNNER_TOKEN`.

## Docs & Architecture References

- [AGENTS.md](./AGENTS.md) — Monorepo map, commands, and agent architectural invariants
- [backend/README.md](./backend/README.md) — FastAPI dual-process guide (`api` + `owner_api`), ARMS, schedules, ARQ, Ruff/uv
- [docs/jarvis-v15-flagship-os-prd.md](./docs/jarvis-v15-flagship-os-prd.md) — Flagship OS: voice, Tier-1 reads, wiki, Obsidian plugin, HQ terminal
- [docs/jarvis-v14-agentic-os-prd.md](./docs/jarvis-v14-agentic-os-prd.md) — Dual-plane ARMS Command Center (tenant + HQ personal/SaaS HQ)
- [docs/jarvis-v13-agentic-os-prd.md](./docs/jarvis-v13-agentic-os-prd.md) — Tenant `/admin` ARMS Command Center specification
- [docs/JARVIS v13 — Three-Plane SaaS, Owner HQ & Multi-Tenant Telegram (PRD + System De.md)](./docs/JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md) — Host isolation, `owner_api`, Telegram pairing
- [docs/jarvis-v12-prd.md](./docs/jarvis-v12-prd.md) — JARVIS v12 Commercial SaaS, Glass-Box Agent & Live Browser OS (M1–M5)
- [docs/jarvis-v11.1-google-sso-onboarding-prd.md](./docs/jarvis-v11.1-google-sso-onboarding-prd.md) — Google OAuth SSO Gate, waitlist capture & 3-step AI onboarding wizard (v11.1)
- [docs/jarvis-v11-prd.md](./docs/jarvis-v11-prd.md) — JARVIS v11 Sovereign Self-Hosted AI OS specification (M1–M6)
- [docs/two-host-production-layout.md](./docs/two-host-production-layout.md) — **Current** production URLs & login
- [infra/cloudflare/setup.md](./infra/cloudflare/setup.md) — Cloudflare Tunnel & Zero Trust (two hostnames)
- [docs/jarvis-v9.1-addendum-a.md](./docs/jarvis-v9.1-addendum-a.md) — Hybrid Browser Agent, Session Vault & Google Places modes
- [docs/jarvis-v8-prd.md](./docs/jarvis-v8-prd.md) — JARVIS v8 reliability, ActionChips, Google Workspace, selective reset
- [docs/jarvis-v7-prd.md](./docs/jarvis-v7-prd.md) — JARVIS v7 Life OS PRD
- [docs/jarvis-v6-prd.md](./docs/jarvis-v6-prd.md) — JARVIS v6 (Backblaze B2, Inngest + QStash, Self-Training Vault)
- [docs/jarvis-v5-prd.md](./docs/jarvis-v5-prd.md) — JARVIS v5 (Resume Auto-Sync, Brain graph, Job Scout, Public Recruiter AI)
- [docs/jarvis-system-design.md](./docs/jarvis-system-design.md) — End-to-end JARVIS system design (v1–v15)
- [docs/jarvis-prd.md](./docs/jarvis-prd.md) — Baseline score, routing order, and key isolation rules
- [docs/DOCUMENTATION-INDEX.md](./docs/DOCUMENTATION-INDEX.md) — Full doc map (v5–v15)
- [packages/jarvis-obsidian-plugin/README.md](./packages/jarvis-obsidian-plugin/README.md) — v15 Obsidian plugin bundle (not in Next bundles)
- [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md) — Neon Singapore migration runbook
- [src/server/jarvis/README.md](./src/server/jarvis/README.md) — TypeScript JARVIS server fallback module map
- [scripts/job-runner/README.md](./scripts/job-runner/README.md) — Isolated MacBook Stagehand & VM Playwright runner
- [.cursor/rules/](./.cursor/rules/) — Architecture and deployment rules
