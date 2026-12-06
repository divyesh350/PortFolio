# Divyesh Bakaraniya — 3D Portfolio + Admin + JARVIS

Interactive portfolio with scroll-linked Three.js (Iron Man Mark 85), GSAP/Lenis motion, a Neon-backed admin CMS with Multimodal Resume Auto-Sync, a public grounded Recruiter AI drawer, and **JARVIS (v10)** — a monochrome Command Deck and multi-provider AI operator (`/admin/chat`, with `/admin/jarvis` redirecting there) featuring proactive 85% TPM/RPM/RPD/TPD quota rotation + multi-provider load balancing across Gemini, Groq, Mistral, and OpenRouter (`WRITE_SAFE_MODELS` guard, `RoutedFallbackRunnable` streaming failover, per-provider schema normalization, `52_000ms` SSE deadline guard + clickable retry), single-source `StateSnapshot` parity, `/admin/usage` AI-vs-infra observability + Postgres quota hydration, Living Self-Training Vault + 8-rule Constitution + `TurnFailure` evals, fuzzy entity resolution, full-field Life OS patch tools, Web/Telegram ActionChips, Google Calendar CRUD + Read/Draft Gmail, dual-track live call & Commute Mock Interview, `d3-force` Brain with 4-tab ingestion, Backblaze B2 private S3 offload, 2-engine QStash + Inngest durable pipelines (`/api/inngest`), Scheduled Jobs Hub, Career-Page Job Scout, hybrid Kernel/Anchor/Browserless/local browser agent + 24h AES-256-GCM Session Vault (`/admin/settings/browser-logins`), and Telegram automation. Production database: **Neon PostgreSQL** with **pgvector**. Object Storage: **Backblaze B2** private S3 bucket (graceful Neon fallback). Hosting: **Vercel** (`sin1`) with **Neon Postgres** (`aws-ap-southeast-1`, Singapore) and **Upstash Redis** (Singapore) colocated in-region.

## What this repository contains

| Area                 | Path                                    | Purpose                                                                                                                                                                                                                                                             |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Public portfolio** | `src/app/(portfolio)`                   | Hero, pinned work, skills marquee, experience, contact, Download Resume CTA, Recruiter AI widget; Iron Man scene; boot preloader; cursor                                                                                                                            |
| **Admin CMS**        | `src/app/admin`                         | JWT auth; CRUD for projects, experience, skills, plus Multimodal Resume Auto-Sync (`/admin/resume`)                                                                                                                                                                 |
| **JARVIS operator**  | `src/server/jarvis`, `/admin/chat`      | Streaming monochrome Command Deck (`/admin/jarvis` redirects here), `/admin/usage` observability, Self-Training Vault & dossier, Murf/Edge live call & mock interview, tasks/habits/ledger, career scout, Brain, Schedules                                          |
| **Local Job Runner** | `scripts/job-runner/`                   | MacBook Stagehand applicator (`pnpm jarvis:apply`) for direct career pages, plus the always-on Browserless / Anchor / local Chromium worker (`pnpm jarvis:worker`). Neither is bundled into Vercel.                                                                 |
| **Keys & Settings**  | `/admin/settings`, `/admin/preferences` | Encrypted secrets (`ProviderSecret`, including Inngest, Backblaze B2, Kernel, Anchor, Browserless, Places, and `job_runner_token`) on Keys + `/admin/settings/browser-logins` 24h Session Vault; voice, quota, Places mode, and per-site browser policy on Settings |
| **Personal copy**    | `src/config/personal-info.ts`           | Name, tagline, contact, nav — **not** stored in the database                                                                                                                                                                                                        |
| **Design tokens**    | `src/app/globals.css`                   | Single source for colors, type scale, z-index                                                                                                                                                                                                                       |

Detailed JARVIS scope and specs: [docs/jarvis-v9.1-addendum-a.md](./docs/jarvis-v9.1-addendum-a.md), [docs/jarvis-v8-prd.md](./docs/jarvis-v8-prd.md), [docs/jarvis-v6-prd.md](./docs/jarvis-v6-prd.md), [docs/jarvis-v5-prd.md](./docs/jarvis-v5-prd.md), [docs/jarvis-system-design.md](./docs/jarvis-system-design.md), and [docs/jarvis-prd.md](./docs/jarvis-prd.md). Agent conventions: [AGENTS.md](./AGENTS.md).

## Tech stack

| Layer                | Technologies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App**              | Next.js 16 (`16.4.6` App Router), React 19 (`19.3.0`), TypeScript (strict), Tailwind CSS v4 (`@theme inline`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Motion / 3D**      | GSAP, ScrollTrigger, Lenis (portfolio only), Three.js, Iron Man GLB at `public/models/iron-man-mark-85.glb`, plus `d3-force` / `d3-zoom` / `d3-drag` / `d3-selection` for `/admin/brain`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Data & Vectors**   | Prisma 7 (`7.10.1`), Neon PostgreSQL (`aws-ap-southeast-1`), `pgvector` (768d HNSW cosine) + `pg_trgm`, `mammoth` (`.docx` extraction)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Object Storage**   | Backblaze B2 S3-compatible API (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) — private bucket (`resumes/`, `brain-docs/`, `job-proofs/`, `training/`), zero per-object ACLs, graceful Neon dual-read fallback                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Auth**             | HttpOnly JWT (`jose`), scrypt passwords, route guard in `src/proxy.ts` (Bearer pass-through for `/api/jarvis/jobs/runner/*` and `/api/jarvis/browser/worker/*`; `/api/inngest` excluded for native Inngest signing verification)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **JARVIS AI**        | **Auto:** LangGraph multi-agent (`langchain`, `@langchain/langgraph`) with `quota-rotator.ts` proactive 85% TPM/RPM/RPD/TPD rotation & `rankBalancedCandidates()` multi-provider load balancing across Gemini (`gemini-4-hydrogen`, `gemini-2.5-flash*`), Groq (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, `llama-3.1-8b-instant`), Mistral (`mistral-small-2603`), and OpenRouter, `RoutedFallbackRunnable` buffer-before-yield streaming failover + `EmptyCandidateOutputError` recovery, `WRITE_SAFE_MODELS` gating (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, `mistral-small-2603`), non-strict OpenAI-compat schema normalization, and **Manual** tier overrides in `llm-router.ts`. Fuzzy entity resolution, ActionChips, Google Calendar + read/draft Gmail, single-`MGET` Singapore Redis hot cache, `StateSnapshot` parity (`jarvis:state:v1`), Living Self-Training Vault (`jarvis:hot:dossier:v1`) + `TurnFailure` log, and 3-layer continual adaptation (`PersonaRule`, `0.80` supersede, `AgentFeedback`) |
| **Voice**            | Dual-track STT: Chrome Web Speech API (`en-IN`, confidence/clarity gate fast JSON path) + automatic Groq Whisper (`whisper-large-v3-turbo`, domain prompt) rescue; Murf Falcon 2.1 streaming TTS with paired Edge-TTS twins (80% warning, 95% auto-switch) + **Commute Audio Mock Interview Mode**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Search & Docs**    | Firecrawl remote MCP (`https://mcp.firecrawl.dev/v2/mcp`), 15-minute Redis cache, 6,000-character cap; Google Places API (New) Text Search (`api_key`, `oauth`, or `auto`); multimodal Gemini 4 Hydrogen PDF extraction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Pipelines & Cron** | Upstash QStash (`*/15` POST to `/api/cron/jarvis`, Hobby-safe) + single-deploy **Inngest** (`inngest` at `/api/inngest`, 50k free steps/mo, including `jarvis/browser.apply` & `jarvis/browser.login_health`) coordinated via `dispatchJarvisJob()` with `85%` (`42,500`-step) automatic inline failover (`jobs:usage:inngest:<IST YYYY-MM>`) and DB-first Inngest credentials                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Browser & Runner** | Hybrid Smart Provider Router (`Kernel` `remote_exec`, `Anchor`, `Browserless`, local Chromium `scripts/job-runner/`). Standalone `scripts/job-runner/` houses Stagehand local Chrome (`pnpm jarvis:apply`) and `playwright-core` `1.49.1` (`pnpm jarvis:worker`). Playwright is not a root dependency.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Quality**          | ESLint, Prettier, Husky pre-commit, GitHub Actions CI, `pnpm test` (38 JARVIS v1–v10 + security unit/integration suites), `pnpm test:evals` (golden v9/v10 eval suites), and `pnpm test:e2e` (headless Chromium E2E suite)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Public portfolio features

- Dark editorial layout aligned with the reference HTML in `docs/` (`Big Shoulders Display` + `Manrope`)
- Horizontal pinned **Selected Work** track, skill marquee rows, and experience timeline with scroll-linked progress
- Scroll-linked 3D Iron Man poses (`src/components/three/pose-config.ts`)
- **Download Resume PDF** CTA in Hero & Contact sections served by `GET /api/resume` (automatically hidden when no active `ResumeDocument` exists)
- **Public Recruiter AI Assistant (`RecruiterAiWidget`)** floating drawer backed by `POST /api/public/ask` — strictly isolated to published portfolio CMS rows, active resume summary, and `KnowledgeEmbedding` rows marked `isPublic = true` (15 req/hr IP limit, 300-char input cap, 250-token cap)
- Zero admin chrome or private JARVIS UI on `/`

## Admin CMS features

- **Overview & Usage Observability** (`/admin`, `/admin/usage`) — Overview metric cards for tasks, habits, loan progress, API health, keys, Murf quota, provider daily counts, and token-efficiency stats; `/admin/usage` (`g u`) separates AI calls (`chat`, `embedding`, `transcription`) from infra calls, hydrates Postgres quota fallback, shows AI Models Used & 85% rotation headroom/circuit breakers, and drills into provider/SSE/`TurnFailure` errors.
- **Projects**, **Experience**, **Skills** — database-backed content with admin validation (Zod)
- **Resume Auto-Sync** (`/admin/resume`) — drag-and-drop `<= 8 MB` PDF extraction via native `gemini-4-hydrogen` multimodal input, interactive non-destructive diff preview (`Project`, `Experience`, `SkillGroup`), Backblaze B2 archival (`resumes/v{N}/Divyesh-Bakaraniya-Resume.pdf`, falling back cleanly to Neon `fileBytes` when B2 is unconfigured), atomic transactional sync + `/` revalidation + Brain RAG indexing (`isPublic: true`) + automatic Self-Trainer dispatch, version history, and 1-click live PDF rollback
- Deploy-time seed (`scripts/vercel-build.mjs`) runs `prisma migrate deploy` and idempotent seed — adding missing reference rows without overwriting live CMS content

## JARVIS features

- **Command Deck Chat** (`/admin/chat`; `/admin/jarvis` redirects here) — `POST /api/jarvis/chat` (`52_000ms` route deadline guard + bounded `usagePromises` SSE flush) streams tokens via `RoutedFallbackRunnable` with automatic multi-provider failover/load-balancing, LangGraph route pills, tool pills, clickable `askUser` buttons, inline `Pending Approval` cards, inline error/fallback messages with clickable `retry_turn`, lightweight assistant Markdown rendering, a **Today Snapshot** rail (goals, habits, tasks), and `👍`/`👎` + `"Correct JARVIS"` Layer 3 `AgentFeedback` controls. Strictly monochrome across all `/admin/**` views. **`⌘K` / `Ctrl+K`** opens global Quick Capture from any admin route.
- **Life OS v7** (`/admin/goals`, `/admin/workspace`, `/admin/habits`, `/admin/finance`, `/admin/career`) — Neon-backed `LifeArea`, `LifeGoal`, `WorkspaceProject`, habits studio, Money OS, and Career split. Outbound copy flows through `outbound-formatter.ts` + `telegram-templates.ts` with zero visible ids. Milestone 4 adds **Goal Architect** (`goal_blueprint` proposals), **7-day drift nudges**, dossier `# Life OS Hierarchy` appendix, and OpsAgent title-based auto-link tools (`decomposeGoal`, `getLifeOsSnapshot`, `manageLifeArea`, `manageWorkspaceProject`, extended `saveLifeGoal` / `createTask`).
- **Live call & Commute Mock Interview** — drawer on desktop and bottom sheet on small screens running simultaneous Web Speech (`en-IN`) + Groq Whisper rescue and Murf Falcon 2.1 / paired Edge-TTS audio. Toggle between **Operator** and **Mock Interviewer** (optionally anchored to a queued `JobApplication` JD) for `< 55`-word spoken engineering interview drills ending in a Gemini 4 Hydrogen Scorecard (`/api/jarvis/interview/scorecard`).
- **Schedules Hub** (`/admin/schedules`) — Unified control center displaying `Active` / `Paused` / `Sends messages` telemetry, QStash + Inngest step execution meter (`X / 50,000`), engine badges (`QStash | Inngest | Manual`), 5 system automation jobs (`15m Tick`, `Proactive Nudges`, `02:30 IST Memory Compactor`, `03:00 IST Living Self-Training Compiler`, `08:30 IST Job Scout`), and all AI/user `ScheduleWindow` + `Reminder` entries with plain-English `rationale`, `Pause / Resume`, inline edit, `Run Now`, and `CronRunLog` status.
- **Brain, Living Self-Training Vault & 3-Layer Continual Adaptation** (`/admin/brain`) — Interactive `d3-force`/`d3-zoom`/`d3-drag` physics knowledge graph (search filter, drag-to-pin, double-click release, 1-hop neighbor illumination, slide-over inspector), **Living Self-Training Vault** (`TrainingVaultCard` with preview modal, **Recompile Now**, ChatML SFT / DPO JSONL / Dossier `.md` downloads w/ optional `?sanitized=1` rupee/salary stripping), 4-tab Knowledge Uploader (**Upload Files** [archived to B2 `brain-docs/` + PDF/DOCX via `mammoth`/TXT/MD <= 8 MB], **Add URL** [Firecrawl], **Sync GitHub Repo**, **Enter Text**) with `isPublic` privacy firewall toggles, plus Layer 1 automatic `PersonaRule` extraction in `after()`, Layer 2 `0.80` same-category deduplication + `02:30 IST` `(category, isPublic)` cluster compaction (`>= 0.82`), and Layer 3 `AgentFeedback` prompt injection.
- **Career Pipeline, Prep Kit & Browser Apply** (`/admin/career`, `/admin/jarvis/finance`, and `scripts/job-runner/`) — Career-Page Job Scout still discovers only direct career/ATS URLs (`domain-policy.ts` blocks LinkedIn, Naukri, Apna, Indeed, Glassdoor, and Internshala). An approved browser plan can then open a company career page, Naukri, or a LinkedIn assist session. Prep Kit, B2 proof JPEGs, the MacBook Stagehand runner (`pnpm jarvis:apply`), and the Ubuntu / Browserless worker (`pnpm jarvis:worker`) share `JOB_RUNNER_TOKEN`.
- **Browser Agent, Hybrid Providers, 24h Session Vault & Places (v9.1 Addendum A + v10)** — Two-stage proposals (`browser_apply_plan`, then `browser_apply_submit`) routed via the Smart Provider Router (`Kernel` `remote_exec`, `Anchor`, `Browserless`, local Chromium). Live session URLs stay in Redis and are shown only in the signed-in session panel; `/admin/settings/browser-logins` manages encrypted 24h logins (`BrowserSiteConfig`). Places Text Search (`api_key`, `oauth`, or `auto`) renders a results table in Chat. Spec: [docs/jarvis-v9.1-addendum-a.md](./docs/jarvis-v9.1-addendum-a.md).
- **Keys & Preferences** (`/admin/settings`, `/admin/preferences`) — AES-256-GCM secrets for Groq, Gemini, Mistral, OpenRouter, Murf, Firecrawl, Upstash Redis/QStash, Telegram, plus **Google Workspace** (Calendar + Read/Draft Gmail, optional Places scope), **Inngest**, **Backblaze B2**, **MacBook Job Runner**, and the **Browser** tab (Kernel, Anchor, Browserless token, optional proxy, Places key and auth mode). Preferences holds salutation, voice, quota, orchestration, and per-site browser policy (`/admin/settings/browser-logins` manages 24h Vault cookies).

### Intentionally not built

- Autonomous email sending (`gmail.send` / `/messages/send`). Gmail integration is strictly read + draft-only (`gmail_open_draft` ActionChip opens Gmail Drafts for manual review/send).
- Separate queue products such as Trigger.dev or BullMQ. Scheduling stays on Upstash QStash plus single-deploy Inngest. The browser worker is a long-lived process on your VM because a live browser session does not fit a Vercel function.
- Job-board discovery or bulk scraping (LinkedIn, Naukri, Apna, Indeed, Glassdoor, Internshala). An approved apply session is a separate, capped path. CAPTCHA and OTP solving stay off.

### Latency note

Production Neon Postgres, Vercel serverless functions (`sin1`), and Upstash Redis are colocated in **Singapore** (`aws-ap-southeast-1`), hydrating hot context via a single Redis `MGET` (`~5–15 ms`) and offloading non-critical writes into Next.js `after()`. Region migration reference: [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md).

## Routes

| URL                                                     | Description                                                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `/`                                                     | Public portfolio + Download Resume CTA + Recruiter AI                                                    |
| `/admin/login`                                          | Admin sign-in                                                                                            |
| `/admin`                                                | Executive overview                                                                                       |
| `/admin/chat`                                           | JARVIS Monochrome Command Deck (SSE chat, ActionChips, Live Call, tools); `/admin/jarvis` redirects here |
| `/admin/usage`                                          | System Observability: AI-vs-infra usage, quota rotation/breakers, errors & failures, 3rd-party APIs      |
| `/admin/projects`, `/admin/experience`, `/admin/skills` | CMS editors                                                                                              |
| `/admin/resume`                                         | Multimodal Resume Auto-Sync & PDF version history                                                        |
| `/admin/goals`, `/admin/workspace`, `/admin/habits`     | Life OS goals, projects, and habits                                                                      |
| `/admin/finance`, `/admin/career`                       | Money OS, Career studio, browser usage, and live sessions                                                |
| `/admin/jarvis/finance`                                 | Financial ledger, Career-Page Job Scout & Prep Kits                                                      |
| `/admin/brain`                                          | Force-directed Brain, 4-tab uploader, Training Vault, Persona & Rules                                    |
| `/admin/schedules`                                      | Scheduled Jobs Control Center & `CronRunLog` telemetry                                                   |
| `/admin/settings`                                       | AI, Telegram, Upstash, Google, B2, Inngest, Kernel, Anchor, Browserless, Places                          |
| `/admin/settings/browser-logins`                        | Encrypted 24h Session Vault (`BrowserSiteConfig`, re-auth gated, daily health check)                     |
| `/admin/preferences`                                    | Salutation, voice, quota, orchestration, browser site policy, selective reset                            |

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

Add `--dry-run` to fill approved career forms in local Chrome without clicking Submit.

### Using the Ubuntu / Browserless worker (`pnpm jarvis:worker`)

```bash
cd scripts/job-runner
export PORTFOLIO_APP_URL="https://your-site.vercel.app"
export JOB_RUNNER_TOKEN="jvr_..."
docker compose up -d --build
```

Save the Browserless token on **Keys → Browser** before a Browserless session. `BROWSER_PROVIDER=local` uses Chromium on the VM. Full notes: [scripts/job-runner/README.md](./scripts/job-runner/README.md) and [docs/jarvis-v9.1-addendum-a.md](./docs/jarvis-v9.1-addendum-a.md).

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

### AI, Storage, Google OAuth, Inngest, Telegram & Runner (Keys UI preferred)

Groq, Gemini, Mistral, OpenRouter, Murf (`MURF_API_KEY`), Firecrawl (`FIRECRAWL_API_KEY`), **Google Workspace OAuth2** (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`), **Backblaze B2** (`B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET`, `B2_KEY_ID`, `B2_APP_KEY`), **Inngest** (`INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, `INNGEST_SIGNING_KEY_FALLBACK`, `INNGEST_DEV`), **Cloud Browser Providers** (**Kernel** `KERNEL_API_KEY`, **Anchor** `ANCHOR_API_KEY`, **Browserless** `BROWSERLESS_TOKEN`, optional `BROWSERLESS_PROXY_URL`), and **Google Places** (`GOOGLE_PLACES_API_KEY`) fall back to `.env` before the first save on `/admin/settings`, after which encrypted DB rows win. Telegram credentials and `job_runner_token` are managed on `/admin/settings`. Cloud browser and Places secrets stay out of `AI_PROVIDERS` and `CachedProviderKeys`. Salutation, orchestration, voice quota, browser strategy/region, session minutes, monthly unit cap, Places auth mode, and per-site browser policy/Session Vault live in `JarvisSettings` and `BrowserSiteConfig`.

## Commands

```bash
pnpm dev                  # local dev server
pnpm build                # production build (needs DATABASE_URL for full admin; / falls back gracefully)
pnpm start                # start production server
pnpm lint                 # ESLint
pnpm typecheck            # tsc --noEmit
pnpm format               # Prettier write
pnpm format:check         # Prettier check
pnpm test                 # JARVIS v1-v10 + security unit/integration suites (no DB)
pnpm test:evals           # Deterministic JARVIS v9/v10 eval suites
pnpm test:e2e             # Headless Chromium E2E suite (Playwright)
pnpm jarvis:apply         # MacBook Chrome Stagehand runner for direct career pages (--dry-run supported)
pnpm jarvis:worker        # Always-on Browserless / VM Chromium worker (scripts/job-runner)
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
- [docs/jarvis-v9.1-addendum-a.md](./docs/jarvis-v9.1-addendum-a.md) — Browser Agent (Browserless + VM worker) and Google Places key modes
- [docs/jarvis-v8-prd.md](./docs/jarvis-v8-prd.md) — JARVIS v8 PRD (reliability, ActionChips, Google Workspace, selective reset)
- [docs/jarvis-v7-prd.md](./docs/jarvis-v7-prd.md) — JARVIS v7 Life OS PRD
- [docs/jarvis-v6-prd.md](./docs/jarvis-v6-prd.md) — JARVIS v6 milestones M1–M3 PRD (Backblaze B2, Inngest + QStash router, Self-Training Vault) & Inngest keys UI
- [docs/jarvis-v5-prd.md](./docs/jarvis-v5-prd.md) — JARVIS v5 milestones M1–M4 PRD & schema/file map
- [docs/jarvis-system-design.md](./docs/jarvis-system-design.md) — Complete JARVIS v1–v8 architecture & pipelines
- [docs/jarvis-prd.md](./docs/jarvis-prd.md) — Implementation score, routing, and key/credential boundaries
- [docs/neon-singapore-cutover.md](./docs/neon-singapore-cutover.md) — US → Singapore Neon cutover runbook
- [src/server/jarvis/README.md](./src/server/jarvis/README.md) — JARVIS server module map & design decisions
- [scripts/job-runner/README.md](./scripts/job-runner/README.md) — MacBook Stagehand runner and Ubuntu / Browserless worker
- [.cursor/rules/](./.cursor/rules/) — architecture and Neon/Vercel rules

---

## JARVIS v6 Architecture Upgrades (Backblaze B2 + Inngest + Living Self-Training Vault)

1. **Backblaze B2 S3 Storage (`src/server/jarvis/storage/`)**
   - Private bucket (`zero` per-object ACLs in `PutObjectCommand`), encrypted credentials managed via `b2-secret-service.ts` (`b2_endpoint`, `b2_region`, `b2_bucket`, `b2_key_id`, `b2_app_key`) isolated from `CachedProviderKeys`.
   - Dual-read fallback across Resumes (`GET /api/resume`, `POST /api/admin/resume/upload`), Runner proof screenshots (`POST /api/jarvis/jobs/runner/[id]/report`, `GET /api/admin/jobs/[id]/proof`), Brain uploaded files (`brain-ingest-service.ts`, orphan B2 cleanup on chunk delete), and 1-click Neon backfill (`POST /api/admin/settings/b2/migrate`).

2. **Inngest Single-Deploy Pipelines, DB Key UI & 2-Engine Router (`/api/inngest`, `src/server/jarvis/jobs/execution-router.ts`)**
   - `inngest` served at `POST/GET/PUT /api/inngest` (`maxDuration = 60`), explicitly outside `src/proxy.ts` auth matcher, with lazy DB-first hydration (`inngest-secret-service.ts`, 60s cache + immediate invalidation on save/clear) and fingerprint-cached `serve()` handlers.
   - Manage `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, `INNGEST_SIGNING_KEY_FALLBACK`, and `INNGEST_DEV` directly from `/admin/settings` → **Integrations** (`InngestKeysCard` + `/api/admin/settings/inngest`) with copyable Serve URL and live `jarvis/health.ping` test.
   - Single QStash `*/15` pulse triggers `/api/cron/jarvis`, which dispatches `02:30 IST` (`memory_compactor`), `03:00 IST` (`self_trainer`), and `08:30 IST` (`job_scout`) via `dispatchJarvisJob()`.
   - Redis monthly step counter (`jobs:usage:inngest:<IST YYYY-MM>`, `65d` TTL) triggers automatic inline failover at `>= 85%` (`42,500 / 50,000` steps) or when unconfigured.

3. **Living Self-Training Vault (`src/server/jarvis/rag/training-compiler.ts`, `dossier-cache.ts`, `/admin/brain`)**
   - Nightly at `03:00 IST`, post-resume sync, or manually via **Recompile Now**: synthesizes `jarvis-master-dossier.md` (`gemini-4-hydrogen` `XHIGH`), ChatML `jarvis-sft-dataset.jsonl` (including `2` synthetic pairs per active `PersonaRule`), and `jarvis-dpo-pairs.jsonl` — all scrubbed via `redactSecrets()`.
   - Caches latest dossier in Singapore Redis (`jarvis:hot:dossier:v1`, `1800s` TTL) with Postgres `TrainingArtifact` fallback and stable `[COMPILED MASTER DOSSIER]` prefix injection for `StrategyAgent`, `BrainAgent`, Commute Mock Interviewer, and Job Scout (while `readSelfDossier` serves `OpsAgent`, `FinanceAgent`, and `BrainAgent` on-demand).
   - Export with optional on-the-fly rupee/paise/salary/loan sanitization (`?sanitized=1`) via `/api/admin/brain/training/download`.

## JARVIS v7 + v8 (Life OS, reliability, ActionChips, Google Workspace)

1. **Life OS (`/admin/goals`, `/admin/workspace`, `/admin/habits`, `/admin/finance`, `/admin/career`)**
   - Neon models for areas, goals, workspace projects, tasks/subtasks, habits, and finance sit beside the public CMS. Outbound chat, Telegram, voice, and notifications pass through `outbound-formatter.ts` so internal IDs never render.

2. **v8 reliability (`src/server/jarvis/life-os/entity-resolver.ts`, `ops-patch-tools.ts`, `chat-service.ts`)**
   - `ops` primary model is `gemini-4-hydrogen` at temperature `0.1`. Partial titles update the existing task, project, goal, or habit. Ambiguous matches wait in Redis (`jarvis:pending-slot:<channel>`, 600s). `preferredAddress` on `/admin/preferences` overrides the default name in specialist prompts.

3. **ActionChips & templates (`formatters/smart-template-engine.ts`, `POST /api/jarvis/actions/quick`)**
   - Task and habit buttons render in Center and as Telegram inline keyboards. A second tap inside 60s is ignored via `jarvis:idempotency:<sha256>`.

4. **Google Calendar & read/draft Gmail (`src/server/jarvis/google/`)**
   - Connect from **Keys → Integrations**. JARVIS can read mail and create drafts. It cannot send mail. Calendar deletes wait for a proposal. Morning briefings include today's events when Google is connected.

5. **Selective reset**
   - `/admin/preferences` and `/admin/brain` open `SystemResetModal`. Typing `RESET` clears the checked categories. API keys, Google tokens, admin login, settings, site browser policy, and the public portfolio CMS stay. Browser sessions and their proof objects are removed with the career pipeline category.

## JARVIS v9.1 Addendum A (Browser Agent & Google Places)

Full spec: [docs/jarvis-v9.1-addendum-a.md](./docs/jarvis-v9.1-addendum-a.md). Migration: `20261203000000_jarvis_v9_1_addendum_a_browser_places`.

1. **Approved apply, not discovery.** Scout still blocks job boards. After `browser_apply_plan` is approved, the worker may open a company career page, Naukri, or a LinkedIn assist tab. `browser_apply_submit` is required before any Submit click. LinkedIn never clicks Apply or Submit.
2. **Browserless + VM worker.** Keys → Browser stores the token (regions `sfo` / `lon` / `ams`, default `lon`). The token test is a REST `/content` call against `about:blank`, so Vercel never imports Playwright. Live URLs stay in Redis (`jarvis:browser:live-url:{sessionId}`) and are omitted from Postgres, logs, and Telegram. Two blocked outcomes pause that site. The Career kill switch cancels open sessions.
3. **Places API (New).** Default auth is an API key. OAuth is opt-in via Google connect `?includePlaces=1` plus a Cloud project id. `auto` uses the key, then OAuth, and otherwise reports setup required. Chat labels a missing `websiteUri` as **No website on Google**.

## JARVIS v10 (Integrity, Token Rotation, Observability, Evals, Multi-Provider Browser & Monochrome UI)

Migration: `20261204000000_jarvis_v10_architecture`. See [docs/jarvis-system-design.md](./docs/jarvis-system-design.md).

1. **Tool-Schema Normalization, Multi-Provider Failover & Proactive Quota Rotation (`src/server/jarvis/router/`)**
   - Normalizes Zod JSON schemas per provider (`toGeminiSchema`, `toGroqSchema` with numeric bound relaxation, `toMistralSchema`, `toOpenRouterSchema` + non-strict `strict: false` OpenAI-compat binding), slices `OpsAgent` tools to `<= 2.2k` tokens per turn, restricts tool calls to `WRITE_SAFE_MODELS` (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, `mistral-small-2603`), rotates proactively at 85% TPM/RPM/RPD/TPD, load-balances & saves tokens across Gemini, Groq, Mistral (`mistral-small-2603`), and OpenRouter (`rankBalancedCandidates()`), buffers streaming output before yielding (`RoutedFallbackRunnable`) with `EmptyCandidateOutputError` 30s cooldown failover, enforces a `52_000ms` SSE deadline guard + bounded `usagePromises` flush + clickable `retry_turn` chip, honors `Retry-After` + deployment-scoped `schema_invalid` circuit breakers, maps internal errors through `UserFacingError`, and chunks Telegram replies at `3,800` chars.
2. **StateSnapshot Parity, Idempotency & `/admin/usage` (`src/server/jarvis/state-snapshot-service.ts`, `/admin/usage`)**
   - Single-source selectors (`state-selectors.ts`) + Redis `jarvis:state:v1` keep loan progress, Money UI `"Paid"` disabled state, and chat replies aligned (`WriteResult<T>` idempotency, assertion/daily-plan routing, `hasTypedStateHome` memory hygiene). `/admin/usage` (`g u`) cleanly separates `AI_USAGE_SURFACES` (`chat`, `embedding`, `transcription`) from infra telemetry (`qstash`, `redis`, `b2`, `google`, `browser`), hydrates Postgres quota fallback (`mergeModelQuotaSnapshotsFromDb()`), tracks AI models used in-window + live 85% rotation breakers, and surfaces provider/SSE/`TurnFailure` errors.
3. **Training Constitution, Golden Evals & Failures Inbox (`/admin/brain`, `pnpm test:evals`)**
   - 8-rule Operating Constitution + versioned playbooks + top-3 exemplar retriever, `>= 95%` golden JSONL eval suite (`tests/evals/jarvis-v10-eval-runner.test.ts`), and `TurnFailure` capture across web, Telegram, voice, and negative feedback.
4. **Hybrid Browser Agent (Kernel `remote_exec` + CDP Fallback) & 24h Session Vault (`/admin/settings/browser-logins`)**
   - Kernel `remote_exec` via Inngest (`jarvis/browser.apply`) + Anchor/Browserless/local CDP fallback orchestrated by the Smart Provider Router (`browserProviderStrategy`: `smart` default). Supports `ats`, `naukri`, `instahyre`, `hirist`, and assist-only `linkedin` with an AES-256-GCM 24h Session Vault (re-auth gated) and daily `06:30 IST` login-health sweeps (`jarvis/browser.login_health`).
5. **Monochrome Command Deck & E2E Suite (`pnpm test:e2e`)**
   - Platform-wide black-and-white `/admin/**` Command Deck consistency matching Today & Chat (public `/` Iron Man aesthetic preserved), guarded by unit, eval, monochrome CI checks, and headless Chromium Playwright E2E tests.
