# Divyesh Bakaraniya — 3D Portfolio + Admin + JARVIS

Interactive portfolio with scroll-linked Three.js (Iron Man Mark 85), GSAP/Lenis motion, a Neon-backed admin CMS, and **JARVIS** — a multi-provider AI operator in the Command Deck (streaming Center chat, dual-track live call, finance, habits, Firecrawl search, Telegram, scheduled briefings). Production database: **Neon PostgreSQL** with **pgvector**. Hosting: **Vercel** (`sin1`) with **Neon Postgres** (`aws-ap-southeast-1`, Singapore) and **Upstash Redis** (Singapore) colocated in-region.

## What this repository contains

| Area                 | Path                                    | Purpose                                                                                                    |
| -------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Public portfolio** | `src/app/(portfolio)`                   | Hero, pinned work, skills marquee, experience, contact; Iron Man scene; boot preloader; custom cursor      |
| **Admin CMS**        | `src/app/admin`                         | JWT auth; CRUD for projects, experience, skills                                                            |
| **JARVIS operator**  | `src/server/jarvis`, `/admin/jarvis*`   | Streaming chat, Murf live call, tasks, habits, paise ledger, Firecrawl search, memory, proposals, Telegram |
| **Keys & Settings**  | `/admin/settings`, `/admin/preferences` | Encrypted secrets on Keys; voice and model choices on Settings                                             |
| **Personal copy**    | `src/config/personal-info.ts`           | Name, tagline, contact, nav — **not** stored in the database                                               |
| **Design tokens**    | `src/app/globals.css`                   | Single source for colors, type scale, z-index                                                              |

Detailed JARVIS scope and credentials: [docs/jarvis-prd.md](./docs/jarvis-prd.md). Agent conventions: [AGENTS.md](./AGENTS.md).

## Tech stack

| Layer           | Technologies                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **App**         | Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind CSS v4 (`@theme inline`)                                                                                                                                                                                                                                                                                                                                |
| **Motion / 3D** | GSAP, ScrollTrigger, Lenis (portfolio only), Three.js, Iron Man GLB at `public/models/iron-man-mark-85.glb`                                                                                                                                                                                                                                                                                                              |
| **Data**        | Prisma 7, Neon PostgreSQL, pgvector for JARVIS knowledge embeddings                                                                                                                                                                                                                                                                                                                                                      |
| **Auth**        | HttpOnly JWT (`jose`), scrypt passwords, route guard in `src/proxy.ts`                                                                                                                                                                                                                                                                                                                                                   |
| **JARVIS AI**   | **Auto:** LangGraph multi-agent (`langchain`, `@langchain/langgraph`) with Groq LPU non-reasoning `voice` primary (`qwen/qwen3.8-27b`, fallback `llama-3.1-8b-instant`), clamped Groq `openai/gpt-oss-*` (`low`/`hidden`) for `ops`/`planner`, and Gemini 4 Hydrogen specialists; **Manual:** Groq, Gemini, Mistral, OpenRouter tiered failover via `llm-router.ts`. Single-`MGET` Singapore Redis hot cache & cooldowns |
| **Voice**       | Dual-track STT: Chrome Web Speech API (`en-IN`, confidence/clarity gate fast JSON path) + automatic parallel Groq Whisper (`whisper-large-v3-turbo`, domain prompt) rescue; Murf Falcon 2.1 streaming TTS with paired Edge-TTS twins and monthly character quota (80% warning, 95% auto-switch)                                                                                                                          |
| **Search**      | Firecrawl remote MCP (`https://mcp.firecrawl.dev/v2/mcp`), 15-minute Redis cache, 6,000-character cap                                                                                                                                                                                                                                                                                                                    |
| **Scheduling**  | Upstash QStash — `*/15` POST to `/api/cron/jarvis` (Hobby-safe) + user-defined `ScheduleWindow` rows (IST)                                                                                                                                                                                                                                                                                                               |
| **Quality**     | ESLint, Prettier, Husky pre-commit, GitHub Actions CI, `pnpm test` (JARVIS unit tests)                                                                                                                                                                                                                                                                                                                                   |

## Public portfolio features

- Dark editorial layout aligned with the reference HTML in `docs/`
- Fonts: Big Shoulders Display + Manrope
- Horizontal pinned **Selected Work** track (desktop and mobile scroll behavior)
- Skill marquee rows and experience timeline with scroll-linked progress
- Scroll-linked 3D poses: `src/components/three/pose-config.ts`
- No admin chrome or JARVIS UI on `/`

## Admin CMS features

- **Overview** — metric cards for tasks, habits, loan progress, API health, keys, Murf quota, provider daily counts, and token-efficiency stats, plus the usage chart
- **Projects**, **Experience**, **Skills** — database-backed content with admin validation (Zod)
- Deploy-time seed (`scripts/vercel-build.mjs`) runs **migrate deploy** and **idempotent** seed — it adds missing reference rows and does **not** overwrite live CMS content
- Local `pnpm db:seed` can reset skills, marquee, and experience; use `pnpm db:deploy` / deploy seed for production-safe sync

## JARVIS features

- **Center** (`/admin/jarvis`) — `POST /api/jarvis/chat` streams tokens, LangGraph route pills (`plan_created`, `agent_start`, `agent_done`, `rag_retrieved`), and tool pills (`tool_start`, `tool_done`, latency). **Auto** mode runs a 0ms pre-router (proposal approve, voice-only, simple ops regex), then a Groq planner that fans out up to **4** parallel specialist agents; a single agent streams directly (no synthesizer). **Manual** mode uses the legacy fast/reasoning tier loop. Hybrid RAG runs only when the planner sets `needsRag`. `askUser` options stay clickable in Center and on Telegram.
- **Live call** — drawer on desktop and bottom sheet on small screens. Runs simultaneous browser Web Speech API (`en-IN`, `maxAlternatives: 3`, live interim transcript below the Arc-Reactor orb) + background `MediaRecorder`: passing transcripts take a 0 ms JSON fast path, while uncertain/empty/unsupported turns automatically upload audio to Groq Whisper (`whisper-large-v3-turbo` with project/INR domain prompt). `VoiceAgent` & `OpsAgent` enforce the Transcript Integrity Rule, and `JarvisProposal` stays hard-gated for money/goal/schedule overwrites. Replies stream via Murf Falcon 2.1 (`falcon-2.1`, MP3, 24 kHz) with paired Edge-TTS twins, encoding up to 1,200 chars directly in `X-Jarvis-Assistant-Reply` (fetching `/api/jarvis/messages/[id]` only when truncated) and writing `JarvisMessage` rows in `after()`. Mute, interrupt, and end call leave the loan, habit, and task cards mounted. Below `lg`, those cards collapse into a swipe strip above the composer.
- **Proposals** — expenses, loan payments, loan resets, and goal or schedule overwrites queue as `JarvisProposal` (24h). Approve and Skip render as cards inside the transcript and as Telegram buttons. A bare "yes" or "approve" runs the pending proposal only when exactly one is waiting. The model cannot claim approval unless `executeProposal` commits.
- **Finance** (`/admin/jarvis/finance`) — paise ledger. Corrections set `voidedAt` and `voidReason`. Approving a loan reset voids prior `loan_payment` rows in one transaction and refreshes Debt Liquidation from `mutated_domains`.
- **Search** — `webSearch` and `scrapeUrl` call Firecrawl's hosted MCP. Results cache for 15 minutes. Scraped markdown is cut at 6,000 characters. An empty Firecrawl key uses the keyless tier.
- **Goals, habits, schedules** — stored only from your answers (`LifeGoal`, `HabitDefinition`, `ScheduleWindow`); no seeded personal rupee amounts or habit names.
- **Brain** (`/admin/brain`) — persona versions, pgvector memory, a radial knowledge graph, a docked particle voice orb, and the knowledge globe. The globe loads `public/models/particles-globe.gltf` (hover-hint mesh) and draws the particle sphere in code.
- **Keys** (`/admin/settings`) — AES-256-GCM secrets for Groq, Gemini, Mistral, OpenRouter, Murf, Firecrawl, Upstash Redis, QStash, and Telegram. Saved rows override `.env`. Persona, extended profile (including batched today habits overview + task counts + loan KPI), settings (`jarvis:hot:settings:v1`), and decrypted keys are cached in Redis for 10 minutes (loaded with rolling summary, Murf usage/cooldown, and model cooldown keys in one `MGET`) and dropped on write.
- **Preferences** (`/admin/preferences`) — **Orchestration:** Auto (LangGraph, default) or Manual (per-provider fast/reasoning dropdowns). Voice: Murf selection, paired Edge twin, monthly character cap, reserve Murf for Live Call only, preview. Token budget: max parallel agents (1–4) and RAG top-K. Secrets stay on **Keys**.
- **Overview** — API health, daily request counts per provider, Murf quota meter, and Auto-mode token efficiency card (sliced agents vs estimated monolith baseline).
- **Telegram** — text and voice in both directions, inline proposal and choice buttons, webhook secret check, chat-id allowlist. Voice replies use Murf unless quota reserve or failover sends the paired Edge twin.
- **Cron** — every 15 minutes, active schedule windows whose start time fell in the last tick (Asia/Kolkata), once per window per calendar day. Briefings stay text unless that window's voice flag is on.
- **Tasks and habits** — direct writes from the admin forms. Chat can create tasks and log habits when you ask.

Chat and voice turns return the reply before fact extraction and usage rows finish. Those writes run in Next.js `after()`.

### Intentionally not built

- Gmail (OAuth, inbox, drafts). JARVIS must never send email on its own.
- BullMQ or any long-running worker queue.

### Latency note

Production Neon Postgres, Vercel serverless functions (`sin1`), and **Upstash Redis** are all colocated in **Singapore** (`aws-ap-southeast-1`), eliminating cross-region cache hops. Pre-LLM context and pre-TTS state hydrate via one Redis `MGET` (~5–15 ms), and voice-turn `JarvisMessage` inserts + Murf Redis counter increments run off the critical path in Next.js `after()`.

The legacy US Neon project (`Portfolio`, `us-east-2`) is kept only as a rollback copy until you delete it. Region migration steps: [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md).

## Routes

| URL                                                     | Description                                 |
| ------------------------------------------------------- | ------------------------------------------- |
| `/`                                                     | Public portfolio                            |
| `/admin/login`                                          | Admin sign-in                               |
| `/admin`                                                | Executive overview                          |
| `/admin/projects`, `/admin/experience`, `/admin/skills` | CMS                                         |
| `/admin/jarvis`                                         | JARVIS Center (chat)                        |
| `/admin/jarvis/finance`                                 | Finance & career pipeline                   |
| `/admin/brain`                                          | Persona, memory, voice orb, knowledge globe |
| `/admin/settings`                                       | API, Upstash, and Telegram keys             |
| `/admin/preferences`                                    | Voice and model settings                    |

## Quick start

```bash
cp .env.example .env
# Set Neon DATABASE_URL (+ DATABASE_URL_UNPOOLED for migrations)
pnpm install
pnpm db:generate
pnpm db:migrate   # Neon or docker compose
pnpm db:seed      # local only — full reference seed
pnpm dev
```

- Portfolio: [http://localhost:3000](http://localhost:3000)
- Admin: [http://localhost:3000/admin/login](http://localhost:3000/admin/login)

### Using JARVIS locally

1. Sign in to admin and open **Keys**. Save Groq and/or Gemini (minimum for Auto chat). Optional: Mistral and OpenRouter for failover, Murf for live voice, Firecrawl for web search.
2. Open **Preferences** (`/admin/preferences`). Leave **Auto (LangGraph)** on, or switch to **Manual** and set per-provider fast/reasoning models. Pick Murf voice, twin, monthly cap, and whether Telegram briefings use Edge-TTS only.
3. Optional: save Telegram bot token, allowed chat id, and webhook secret on Keys (`NEXT_PUBLIC_APP_URL` must be public HTTPS for webhook registration; skipped on `localhost`).
4. Open **Center**. Answer onboarding questions with the buttons. Describe schedules in chat so `ScheduleWindow` rows exist for cron. Approve or skip proposal cards in the transcript. Multi-part requests show agent execution pills as specialists run.
5. **Live call** uses the browser microphone. Without a Murf key, over monthly quota, or while Murf is cooling down, speech uses the paired Edge-TTS twin.
6. For production briefings on Vercel Hobby, open **Keys → Upstash** and save the QStash token and signing keys (registers the 15-minute schedule). Redis REST backs hot cache, cooldowns, rolling chat summary, Murf usage, and daily provider counters. Keep `CRON_SECRET` in Vercel for manual `GET` triggers only.

## Environment variables

### Always in `.env` / Vercel (infrastructure)

| Variable                                              | Purpose                                                                 |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `DATABASE_URL`                                        | Neon **pooled** URL (runtime)                                           |
| `DATABASE_URL_UNPOOLED` or `DIRECT_DATABASE_URL`      | Neon **direct** URL (migrate / build seed)                              |
| `AUTH_SECRET`                                         | JWT signing and AES key derivation for encrypted secrets (min 32 chars) |
| `NEXT_PUBLIC_APP_URL`                                 | Canonical site URL (Telegram webhook registration)                      |
| `CRON_SECRET`                                         | Authorizes manual `GET /api/cron/jarvis` (`Authorization: Bearer …`)    |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional fallback; prefer **Keys → Upstash** for cooldowns              |
| `QSTASH_*`                                            | Optional fallback; prefer **Keys → Upstash** for production cron ticks  |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`         | First admin user on local/deploy seed only                              |
| `SKIP_DB_DEPLOY`                                      | Set `1` to skip migrate/seed on a Vercel build                          |

### AI & Telegram (Keys UI preferred)

Groq, Gemini, Mistral, OpenRouter, Murf (`MURF_API_KEY`), and Firecrawl (`FIRECRAWL_API_KEY`) may live in `.env` until saved on **Keys**. Database rows win after the first save. Upstash Redis and QStash credentials are managed on **Keys → Upstash**. Telegram credentials are configured on **Keys** (legacy env names apply only when no database row exists). Orchestration mode, voice quota, twins, and (in Manual mode) model picks are saved on **Preferences** (`/admin/preferences`) — not environment variables. See [docs/jarvis-prd.md](./docs/jarvis-prd.md) for provider links and Auto vs Manual routing.

## Commands

```bash
pnpm dev                 # local dev server
pnpm build               # production build (needs DATABASE_URL)
pnpm start               # start production server
pnpm lint                # ESLint
pnpm typecheck           # tsc --noEmit
pnpm format              # Prettier write
pnpm format:check        # Prettier check
pnpm test                # JARVIS unit tests (no DB)
pnpm db:generate         # prisma generate
pnpm db:migrate          # prisma migrate dev
pnpm db:push             # prisma db push
pnpm db:seed             # full local seed
pnpm db:seed:deploy      # idempotent deploy-style seed
pnpm db:deploy           # migrate deploy + deploy seed
pnpm db:studio           # Prisma Studio
pnpm db:neon:copy        # one-time US→Singapore data copy (see docs)
pnpm db:neon:compare     # row-count parity check after copy
pnpm vercel:build        # migrate + seed + next build (same as Vercel)
pnpm extract:model       # regenerate GLB from docs HTML
pnpm telegram:set-webhook # optional CLI webhook helper
```

## Neon setup

1. Primary project: **Singapore** (`aws-ap-southeast-1`) — pooled `DATABASE_URL`, direct `DATABASE_URL_UNPOOLED`.
2. Include `?sslmode=require` (see `.env.example`).
3. One-time migration from US Ohio: [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md).

## Vercel deployment

`vercel.json` runs **migrate deploy + idempotent seed** via `scripts/vercel-build.mjs`, then `next build`, with functions in **`sin1`**. Use Singapore **pooled** `DATABASE_URL` and **direct** `DATABASE_URL_UNPOOLED` on Vercel alongside Singapore Upstash Redis. Hobby scheduling stays on QStash, not Vercel Cron. Configure QStash on **Keys** after deploy.

Manual DB sync (same as deploy seed):

```bash
pnpm db:deploy
```

## Optional local Postgres

```bash
docker compose up -d
```

Production uses Neon; Docker is for local dev only (see `docker-compose.yml`).

## 3D model

GLB extracted from `docs/Divyesh Bakaraniya – Full-Stack & AI Engineer.html`:

```bash
pnpm extract:model
```

Sketchfab credit remains in the site footer (CC BY 4.0).

## Docs for AI agents

- [AGENTS.md](./AGENTS.md) — project map and conventions
- [docs/jarvis-prd.md](./docs/jarvis-prd.md) — JARVIS implementation status and keys boundary
- [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md) — US → Singapore Neon cutover runbook
- [src/server/jarvis/README.md](./src/server/jarvis/README.md) — JARVIS server module map
- [.cursor/rules/](./.cursor/rules/) — architecture and Neon/Vercel rules
