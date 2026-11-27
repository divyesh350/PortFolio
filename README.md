# Divyesh Bakaraniya — 3D Portfolio + Admin + JARVIS

Interactive portfolio with scroll-linked Three.js (Iron Man Mark 85), GSAP/Lenis motion, a Neon-backed admin CMS with Multimodal Resume Auto-Sync, a public grounded Recruiter AI drawer, and **JARVIS (v5)** — a multi-provider AI operator in the Command Deck (streaming Center chat with feedback adaptation, dual-track live call & Commute Mock Interview Mode, `d3-force` Brain with 4-tab ingestion, Scheduled Jobs Control Center, Career-Page Job Scout + local MacBook Stagehand runner, finance/habits/tasks, Telegram, and QStash automation). Production database: **Neon PostgreSQL** with **pgvector**. Hosting: **Vercel** (`sin1`) with **Neon Postgres** (`aws-ap-southeast-1`, Singapore) and **Upstash Redis** (Singapore) colocated in-region.

## What this repository contains

| Area                 | Path                                    | Purpose                                                                                                                                  |
| -------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Public portfolio** | `src/app/(portfolio)`                   | Hero, pinned work, skills marquee, experience, contact, Download Resume CTA, Recruiter AI widget; Iron Man scene; boot preloader; cursor |
| **Admin CMS**        | `src/app/admin`                         | JWT auth; CRUD for projects, experience, skills, plus Multimodal Resume Auto-Sync (`/admin/resume`)                                      |
| **JARVIS operator**  | `src/server/jarvis`, `/admin/jarvis*`   | Streaming chat, Murf/Edge live call & mock interview, tasks, habits, paise ledger, career scout & prep kit, interactive Brain, Schedules |
| **Local Job Runner** | `scripts/job-runner/`                   | Workspace-isolated Stagehand 4.4+ local Chrome applicator (`pnpm jarvis:apply`) for direct ATS/career pages (never bundled into Vercel)  |
| **Keys & Settings**  | `/admin/settings`, `/admin/preferences` | Encrypted secrets (`ProviderSecret` including `job_runner_token`) on Keys; voice, quota, orchestration & model choices on Settings       |
| **Personal copy**    | `src/config/personal-info.ts`           | Name, tagline, contact, nav — **not** stored in the database                                                                             |
| **Design tokens**    | `src/app/globals.css`                   | Single source for colors, type scale, z-index                                                                                            |

Detailed JARVIS scope and specs: [docs/jarvis-v5-prd.md](./docs/jarvis-v5-prd.md), [docs/jarvis-system-design.md](./docs/jarvis-system-design.md), and [docs/jarvis-prd.md](./docs/jarvis-prd.md). Agent conventions: [AGENTS.md](./AGENTS.md).

## Tech stack

| Layer             | Technologies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App**           | Next.js 16 (`16.4.6` App Router), React 19 (`19.3.0`), TypeScript (strict), Tailwind CSS v4 (`@theme inline`)                                                                                                                                                                                                                                                                                                                                                                                            |
| **Motion / 3D**   | GSAP, ScrollTrigger, Lenis (portfolio only), Three.js, Iron Man GLB at `public/models/iron-man-mark-85.glb`, plus `d3-force` / `d3-zoom` / `d3-drag` / `d3-selection` for `/admin/brain`                                                                                                                                                                                                                                                                                                                 |
| **Data**          | Prisma 7 (`7.10.1`), Neon PostgreSQL (`aws-ap-southeast-1`), `pgvector` (768d HNSW cosine) + `pg_trgm`, `mammoth` (`.docx` extraction)                                                                                                                                                                                                                                                                                                                                                                   |
| **Auth**          | HttpOnly JWT (`jose`), scrypt passwords, route guard in `src/proxy.ts` (including Bearer pass-through for `/api/jarvis/jobs/runner/*`)                                                                                                                                                                                                                                                                                                                                                                   |
| **JARVIS AI**     | **Auto:** LangGraph multi-agent (`langchain`, `@langchain/langgraph`) with Groq LPU non-reasoning `voice` primary (`qwen/qwen3.8-27b`, fallback `llama-3.1-8b-instant`), clamped Groq `openai/gpt-oss-*` (`low`/`hidden`) for `ops`/`planner`, and Gemini 4 Hydrogen specialists; **Manual:** Groq, Gemini, Mistral, OpenRouter tiered failover via `llm-router.ts`. Single-`MGET` Singapore Redis hot cache & 3-layer continual adaptation (`PersonaRule`, `0.80` supersede/compactor, `AgentFeedback`) |
| **Voice**         | Dual-track STT: Chrome Web Speech API (`en-IN`, confidence/clarity gate fast JSON path) + automatic Groq Whisper (`whisper-large-v3-turbo`, domain prompt) rescue; Murf Falcon 2.1 streaming TTS with paired Edge-TTS twins (80% warning, 95% auto-switch) + **Commute Audio Mock Interview Mode**                                                                                                                                                                                                       |
| **Search & Docs** | Firecrawl remote MCP (`https://mcp.firecrawl.dev/v2/mcp`), 15-minute Redis cache, 6,000-character cap; multimodal Gemini 4 Hydrogen PDF extraction                                                                                                                                                                                                                                                                                                                                                       |
| **Scheduling**    | Upstash QStash — `*/15` POST to `/api/cron/jarvis` (Hobby-safe) driving IST `ScheduleWindow`s, `Reminder`s, `02:30 IST` Nightly Memory Compactor, `08:30 IST` Daily Job Scout & `CronRunLog` audit history                                                                                                                                                                                                                                                                                               |
| **Local Worker**  | Standalone `scripts/job-runner/` (`@browserbasehq/stagehand ^4.4.0`, `zod`, `tsx`) using local Chrome over residential IP (`pnpm jarvis:apply`)                                                                                                                                                                                                                                                                                                                                                          |
| **Quality**       | ESLint, Prettier, Husky pre-commit, GitHub Actions CI, `pnpm test` (JARVIS v1–v5 unit suites)                                                                                                                                                                                                                                                                                                                                                                                                            |

## Public portfolio features

- Dark editorial layout aligned with the reference HTML in `docs/` (`Big Shoulders Display` + `Manrope`)
- Horizontal pinned **Selected Work** track, skill marquee rows, and experience timeline with scroll-linked progress
- Scroll-linked 3D Iron Man poses (`src/components/three/pose-config.ts`)
- **Download Resume PDF** CTA in Hero & Contact sections served by `GET /api/resume` (automatically hidden when no active `ResumeDocument` exists)
- **Public Recruiter AI Assistant (`RecruiterAiWidget`)** floating drawer backed by `POST /api/public/ask` — strictly isolated to published portfolio CMS rows, active resume summary, and `KnowledgeEmbedding` rows marked `isPublic = true` (15 req/hr IP limit, 300-char input cap, 250-token cap)
- Zero admin chrome or private JARVIS UI on `/`

## Admin CMS features

- **Overview** (`/admin`) — metric cards for tasks, habits, loan progress, API health, keys, Murf quota, provider daily counts, and token-efficiency stats, plus the usage chart
- **Projects**, **Experience**, **Skills** — database-backed content with admin validation (Zod)
- **Resume Auto-Sync** (`/admin/resume`) — drag-and-drop `<= 8 MB` PDF extraction via native `gemini-4-hydrogen` multimodal input, interactive non-destructive diff preview (`Project`, `Experience`, `SkillGroup`), atomic transactional sync + `/` revalidation + Brain RAG indexing (`isPublic: true`), version history, and 1-click live PDF rollback
- Deploy-time seed (`scripts/vercel-build.mjs`) runs `prisma migrate deploy` and idempotent seed — adding missing reference rows without overwriting live CMS content

## JARVIS features

- **Center** (`/admin/jarvis`) — `POST /api/jarvis/chat` streams tokens, LangGraph route pills, tool pills, clickable `askUser` buttons, inline `Pending Approval` cards, and `👍`/`👎` + `"Correct JARVIS"` Layer 3 `AgentFeedback` controls.
- **Live call & Commute Mock Interview** — drawer on desktop and bottom sheet on small screens running simultaneous Web Speech (`en-IN`) + Groq Whisper rescue and Murf Falcon 2.1 / paired Edge-TTS audio. Toggle between **Operator** and **Mock Interviewer** (optionally anchored to a queued `JobApplication` JD) for `< 55`-word spoken engineering interview drills ending in a Gemini 4 Hydrogen Scorecard (`/api/jarvis/interview/scorecard`).
- **Schedules Hub** (`/admin/schedules`) — Unified control center displaying `Active` / `Paused` / `Sends messages` telemetry, 4 system automation jobs (`15m Tick`, `Proactive Nudges`, `02:30 IST Memory Compactor`, `08:30 IST Job Scout`), and all AI/user `ScheduleWindow` + `Reminder` entries with plain-English `rationale`, `Pause / Resume`, inline edit, `Run Now`, and `CronRunLog` status.
- **Brain & 3-Layer Continual Adaptation** (`/admin/brain`) — Interactive `d3-force`/`d3-zoom`/`d3-drag` physics knowledge graph (search filter, drag-to-pin, double-click release, 1-hop neighbor illumination, slide-over inspector), 4-tab Knowledge Uploader (**Upload Files** [PDF/DOCX via `mammoth`/TXT/MD <= 8 MB], **Add URL** [Firecrawl], **Sync GitHub Repo**, **Enter Text**) with `isPublic` privacy firewall toggles, plus Layer 1 automatic `PersonaRule` extraction in `after()`, Layer 2 `0.80` same-category deduplication + `02:30 IST` `(category, isPublic)` cluster compaction (`>= 0.82`), and Layer 3 `AgentFeedback` prompt injection.
- **Career Pipeline, Prep Kit & Local Auto-Apply** (`/admin/jarvis/finance` & `scripts/job-runner/`) — Paise financial ledger alongside Career-Page Job Scout controls (daily `08:30 IST` discovery restricted by `domain-policy.ts` strictly to direct career/ATS URLs — blocking LinkedIn, Naukri, Apna, Indeed, Glassdoor, Internshala), 1-click Gemini **Prep Kit** (`/api/jarvis/jobs/[id]/prep-kit`: keyword gaps, tailoring tips, cold DM, 3-line pitch, top 5 technical questions), Proof Screenshot inspection, and isolated MacBook Chrome execution via `pnpm jarvis:apply` authenticated with encrypted `JOB_RUNNER_TOKEN`.
- **Keys & Preferences** (`/admin/settings`, `/admin/preferences`) — AES-256-GCM secrets for Groq, Gemini, Mistral, OpenRouter, Murf, Firecrawl, Upstash Redis/QStash, Telegram, plus **MacBook Job Runner** token management (`job_runner_token`), paired Edge twins, monthly Murf quota controls, Orchestration Mode (`auto`/`manual`), `maxParallelAgents` (`1–4`), and `ragTopK`.

### Intentionally not built

- Gmail (OAuth, inbox, drafts). JARVIS must never send email autonomously.
- BullMQ or long-running server queues (QStash + Vercel `after()` handle scheduling & background persistence).
- Job-board aggregator scrapers (LinkedIn/Naukri/Apna/Indeed/Glassdoor/Internshala) or CAPTCHA bypasses.

### Latency note

Production Neon Postgres, Vercel serverless functions (`sin1`), and Upstash Redis are colocated in **Singapore** (`aws-ap-southeast-1`), hydrating hot context via a single Redis `MGET` (`~5–15 ms`) and offloading non-critical writes into Next.js `after()`. Region migration reference: [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md).

## Routes

| URL                                                     | Description                                                |
| ------------------------------------------------------- | ---------------------------------------------------------- |
| `/`                                                     | Public portfolio + Download Resume CTA + Recruiter AI      |
| `/admin/login`                                          | Admin sign-in                                              |
| `/admin`                                                | Executive overview                                         |
| `/admin/projects`, `/admin/experience`, `/admin/skills` | CMS editors                                                |
| `/admin/resume`                                         | Multimodal Resume Auto-Sync & PDF version history          |
| `/admin/jarvis`                                         | JARVIS Center (SSE chat, Live Call, Mock Interview, tools) |
| `/admin/jarvis/finance`                                 | Financial ledger, Career-Page Job Scout & Prep Kits        |
| `/admin/brain`                                          | Force-directed Brain, 4-tab uploader, Persona & Rules      |
| `/admin/schedules`                                      | Scheduled Jobs Control Center & `CronRunLog` telemetry     |
| `/admin/settings`                                       | AI, Telegram, Upstash, Integrations & Runner Token keys    |
| `/admin/preferences`                                    | Voice, quota, orchestration & model overrides              |

## Quick start

```bash
cp .env.example .env
# Set Neon DATABASE_URL (+ DATABASE_URL_UNPOOLED / DIRECT_DATABASE_URL for migrations)
pnpm install
pnpm db:generate
pnpm db:migrate   # Neon or docker compose
pnpm db:seed      # local only — full reference seed
pnpm dev
```

- Portfolio: [http://localhost:3000](http://localhost:3000)
- Admin: [http://localhost:3000/admin/login](http://localhost:3000/admin/login)

### Using the isolated MacBook Job Runner (`pnpm jarvis:apply`)

```bash
pnpm --dir scripts/job-runner install --ignore-workspace
# Generate a jvr_... token under /admin/settings -> MacBook Job Runner
PORTFOLIO_APP_URL="https://your-site.vercel.app" \
JOB_RUNNER_TOKEN="jvr_..." \
pnpm jarvis:apply
```

Add `--dry-run` to fill approved career forms cleanly in local Chrome without clicking Submit. Full setup notes: [scripts/job-runner/README.md](./scripts/job-runner/README.md).

## Environment variables

### Always in `.env` / Vercel (infrastructure)

| Variable                                              | Purpose                                                                 |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `DATABASE_URL`                                        | Neon **pooled** URL (runtime)                                           |
| `DATABASE_URL_UNPOOLED` or `DIRECT_DATABASE_URL`      | Neon **direct** URL (migrate / build seed)                              |
| `AUTH_SECRET`                                         | JWT signing, AES key derivation, and public IP rate-limit salt (>= 32c) |
| `NEXT_PUBLIC_APP_URL`                                 | Canonical site URL (Telegram webhook registration)                      |
| `CRON_SECRET`                                         | Authorizes manual `GET /api/cron/jarvis` (`Authorization: Bearer …`)    |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional fallback; prefer **Keys → Upstash**                            |
| `QSTASH_*`                                            | Optional fallback; prefer **Keys → Upstash** for production cron ticks  |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`         | First admin user on local/deploy seed only                              |
| `SKIP_DB_DEPLOY`                                      | Set `1` to skip migrate/seed on a Vercel build                          |

### AI, Telegram & Runner (Keys UI preferred)

Groq, Gemini, Mistral, OpenRouter, Murf (`MURF_API_KEY`), and Firecrawl (`FIRECRAWL_API_KEY`) can fall back to `.env` before the first save on **Keys**, after which DB rows win. Telegram credentials and `job_runner_token` are managed on `/admin/settings`. Orchestration, voice quota, Job Scout defaults, and Manual model overrides live in `JarvisSettings` (`/admin/preferences` / `/admin/jarvis/finance`).

## Commands

```bash
pnpm dev                  # local dev server
pnpm build                # production build (needs DATABASE_URL for full admin; / falls back gracefully)
pnpm start                # start production server
pnpm lint                 # ESLint
pnpm typecheck            # tsc --noEmit
pnpm format               # Prettier write
pnpm format:check         # Prettier check
pnpm test                 # JARVIS v1-v5 unit tests (no DB)
pnpm jarvis:apply         # Run isolated MacBook Chrome Stagehand runner (supports --dry-run)
pnpm db:generate          # prisma generate
pnpm db:migrate           # prisma migrate dev
pnpm db:push              # prisma db push
pnpm db:seed              # full local seed
pnpm db:seed:deploy       # idempotent deploy-style seed
pnpm db:deploy            # migrate deploy + deploy seed
pnpm db:studio            # Prisma Studio
pnpm db:neon:copy         # US -> Singapore data copy utility
pnpm db:neon:compare      # row-count parity check after copy
pnpm vercel:build         # migrate + seed + next build (same as Vercel)
pnpm extract:model        # regenerate GLB from docs HTML
pnpm telegram:set-webhook # optional CLI webhook helper
```

## Neon & Vercel deployment

1. Primary Neon project: **Singapore** (`aws-ap-southeast-1`) — pooled `DATABASE_URL`, direct `DATABASE_URL_UNPOOLED` (`?sslmode=require`).
2. `vercel.json` runs `node scripts/vercel-build.mjs` (`migrate deploy` + idempotent seed + `next build`) in **`sin1`**.
3. `scripts/job-runner/` stays excluded from `tsconfig.json` and serverless builds so `.next` stays lean.
4. Optional local Postgres for dev: `docker compose up -d` (see `docker-compose.yml`).

## Docs for AI agents

- [AGENTS.md](./AGENTS.md) — project map and conventions
- [docs/jarvis-v5-prd.md](./docs/jarvis-v5-prd.md) — JARVIS v5 milestones M1–M4 PRD & schema/file map
- [docs/jarvis-system-design.md](./docs/jarvis-system-design.md) — Complete JARVIS v1–v5 architecture & pipelines
- [docs/jarvis-prd.md](./docs/jarvis-prd.md) — Implementation score, routing, and key/credential boundaries
- [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md) — US → Singapore Neon cutover runbook
- [src/server/jarvis/README.md](./src/server/jarvis/README.md) — JARVIS server module map & design decisions
- [scripts/job-runner/README.md](./scripts/job-runner/README.md) — Isolated MacBook Stagehand runner guide
- [.cursor/rules/](./.cursor/rules/) — architecture and Neon/Vercel rules

---

## JARVIS v6 Architecture Upgrades (Backblaze B2 + Inngest + Living Self-Training Vault)

1. **Backblaze B2 S3 Storage (`src/server/jarvis/storage/`)**
   - Private bucket (`zero` per-object ACLs in `PutObjectCommand`), encrypted credentials managed via `b2-secret-service.ts` (`b2_endpoint`, `b2_region`, `b2_bucket`, `b2_key_id`, `b2_app_key`) isolated from `CachedProviderKeys`.
   - Dual-read fallback across Resumes (`GET /api/resume`, `POST /api/admin/resume/upload`), Runner proof screenshots (`POST /api/jarvis/jobs/runner/[id]/report`, `GET /api/admin/jobs/[id]/proof`), Brain uploaded files (`brain-ingest-service.ts`, orphan B2 cleanup on chunk delete), and 1-click Neon backfill (`POST /api/admin/settings/b2/migrate`).

2. **Inngest Single-Deploy Pipelines + 2-Engine Router (`/api/inngest`, `src/server/jarvis/jobs/execution-router.ts`)**
   - `inngest` served at `POST/GET/PUT /api/inngest` (`maxDuration = 60`), explicitly outside `src/proxy.ts` auth matcher.
   - Single QStash `*/15` pulse triggers `/api/cron/jarvis`, which dispatches `02:30 IST` (`memory_compactor`), `03:00 IST` (`self_trainer`), and `08:30 IST` (`job_scout`) via `dispatchJarvisJob()`.
   - Redis monthly step counter (`jobs:usage:inngest:<IST YYYY-MM>`, `65d` TTL) triggers automatic inline failover at `>= 85%` (`42,500 / 50,000` steps) or when unconfigured.

3. **Living Self-Training Vault (`src/server/jarvis/rag/training-compiler.ts`, `dossier-cache.ts`, `/admin/brain`)**
   - Nightly at `03:00 IST`, post-resume sync, or manually via **Recompile Now**: synthesizes `jarvis-master-dossier.md` (`gemini-4-hydrogen` `XHIGH`), ChatML `jarvis-sft-dataset.jsonl` (including `2` synthetic pairs per active `PersonaRule`), and `jarvis-dpo-pairs.jsonl` — all scrubbed via `redactSecrets()`.
   - Caches latest dossier in Singapore Redis (`jarvis:hot:dossier:v1`, `1800s` TTL) with Postgres `TrainingArtifact` fallback and stable `[COMPILED MASTER DOSSIER]` prefix injection for `StrategyAgent`, `BrainAgent`, Commute Mock Interviewer, and Job Scout (while `readSelfDossier` serves `OpsAgent`, `FinanceAgent`, and `BrainAgent` on-demand).
   - Export with optional on-the-fly rupee/paise/salary/loan sanitization (`?sanitized=1`) via `/api/admin/brain/training/download`.
