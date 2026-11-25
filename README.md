# Divyesh Bakaraniya — 3D Portfolio + Admin + JARVIS

Interactive portfolio with scroll-linked Three.js (Iron Man Mark 85), GSAP/Lenis motion, a Neon-backed admin CMS, and **JARVIS** — a multi-provider AI operator in the Command Deck (Center chat, finance, habits, Telegram, scheduled briefings). Production database: **Neon PostgreSQL** with **pgvector**. Hosting: **Vercel**.

## What this repository contains

| Area                 | Path                                  | Purpose                                                                                               |
| -------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Public portfolio** | `src/app/(portfolio)`                 | Hero, pinned work, skills marquee, experience, contact; Iron Man scene; boot preloader; custom cursor |
| **Admin CMS**        | `src/app/admin`                       | JWT auth; CRUD for projects, experience, skills                                                       |
| **JARVIS operator**  | `src/server/jarvis`, `/admin/jarvis*` | LLM router, tasks, habits, finance (paise), job pipeline, memory, persona, proposals, Telegram        |
| **Personal copy**    | `src/config/personal-info.ts`         | Name, tagline, contact, nav — **not** stored in the database                                          |
| **Design tokens**    | `src/app/globals.css`                 | Single source for colors, type scale, z-index                                                         |

Detailed JARVIS scope and credentials: [docs/jarvis-prd.md](./docs/jarvis-prd.md). Agent conventions: [AGENTS.md](./AGENTS.md).

## Tech stack

| Layer           | Technologies                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------- |
| **App**         | Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind CSS v4 (`@theme inline`)                   |
| **Motion / 3D** | GSAP, ScrollTrigger, Lenis (portfolio only), Three.js, Iron Man GLB at `public/models/iron-man-mark-85.glb` |
| **Data**        | Prisma 7, Neon PostgreSQL, pgvector for JARVIS knowledge embeddings                                         |
| **Auth**        | HttpOnly JWT (`jose`), scrypt passwords, route guard in `src/proxy.ts`                                      |
| **JARVIS AI**   | Groq, Gemini, Mistral, OpenRouter (tiered failover), Upstash Redis REST cooldowns, OpenAI-compatible SDK    |
| **Voice**       | Groq Whisper (Telegram voice notes in), Microsoft Edge-TTS (`en-US-ChristopherNeural`) out                  |
| **Scheduling**  | Upstash QStash — `*/15` POST to `/api/cron/jarvis` (Hobby-safe) + user-defined `ScheduleWindow` rows (IST)  |
| **Quality**     | ESLint, Prettier, Husky pre-commit, GitHub Actions CI, `pnpm test` (JARVIS unit tests)                      |

## Public portfolio features

- Dark editorial layout aligned with the reference HTML in `docs/`
- Fonts: Big Shoulders Display + Manrope
- Horizontal pinned **Selected Work** track (desktop and mobile scroll behavior)
- Skill marquee rows and experience timeline with scroll-linked progress
- Scroll-linked 3D poses: `src/components/three/pose-config.ts`
- No admin chrome or JARVIS UI on `/`

## Admin CMS features

- **Overview** — deployment and content counts; links into JARVIS
- **Projects**, **Experience**, **Skills** — database-backed content with admin validation (Zod)
- Deploy-time seed (`scripts/vercel-build.mjs`) runs **migrate deploy** and **idempotent** seed — it adds missing reference rows and does **not** overwrite live CMS content
- Local `pnpm db:seed` can reset skills, marquee, and experience; use `pnpm db:deploy` / deploy seed for production-safe sync

## JARVIS features

- **Center** (`/admin/jarvis`) — chat with tool loop; `askUser` questions show clickable options in Center and on Telegram
- **Proposals** — chat-initiated expenses, loan payments, and changes to existing goals/schedules queue as `JarvisProposal` (Approve / Skip in Center and Telegram, 24h expiry)
- **Goals, habits, schedules** — stored only from your answers (`LifeGoal`, `HabitDefinition`, `ScheduleWindow`); no seeded personal rupee amounts or habit names
- **Finance** (`/admin/jarvis/finance`) — loan and expense ledger in paise, job application funnel
- **Brain** (`/admin/brain`) — persona versions, pgvector memory, prompt rollbacks
- **Keys** (`/admin/settings`) — AES-256-GCM encrypted API keys (Groq, Gemini, Mistral, OpenRouter), **Upstash** Redis + QStash credentials, and **Telegram** bot token, chat id, webhook secret (DB values override env after first save)
- **Telegram** — outbound text and voice notes, inline proposal/choice buttons, webhook secret verification, chat-id allowlist
- **Cron** — every 15 minutes, active schedule windows whose start time fell in the last tick (Asia/Kolkata), once per window per calendar day; due reminders dispatched to Telegram
- **Tasks & habits** — direct writes from admin UI forms; chat can create tasks and log habits when you ask

### Intentionally not built

- Gmail (OAuth, inbox, drafts) — JARVIS must never send email on its own
- Browser push-to-talk microphone UI
- BullMQ / long-running worker queues

## Routes

| URL                                                     | Description               |
| ------------------------------------------------------- | ------------------------- |
| `/`                                                     | Public portfolio          |
| `/admin/login`                                          | Admin sign-in             |
| `/admin`                                                | Executive overview        |
| `/admin/projects`, `/admin/experience`, `/admin/skills` | CMS                       |
| `/admin/jarvis`                                         | JARVIS Center (chat)      |
| `/admin/jarvis/finance`                                 | Finance & career pipeline |
| `/admin/brain`                                          | Persona & knowledge       |
| `/admin/settings`                                       | API & Telegram keys       |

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

1. Sign in to admin and open **Keys** — save Groq and/or Gemini (minimum for chat); optional Mistral and OpenRouter for failover.
2. Optional: save Telegram bot token, allowed chat id, and webhook secret on Keys (`NEXT_PUBLIC_APP_URL` must be public HTTPS for webhook registration; skipped on `localhost`).
3. Open **Center** — answer onboarding questions via buttons when prompted; describe schedules in chat (e.g. gym days and time) so `ScheduleWindow` rows exist for cron.
4. Approve or skip **proposals** for money and for overwrites of existing goals/schedules.
5. For production briefings on Vercel Hobby, open **Keys → Upstash** and save QStash token + signing keys (registers the 15-minute schedule). Optional: Redis REST for cooldowns. Keep `CRON_SECRET` in Vercel for manual `GET` triggers only.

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

Groq, Gemini, Mistral, and OpenRouter keys may live in `.env` as fallback until saved on **Keys**. Upstash Redis and QStash credentials are managed on **Keys → Upstash** (env fallback when no DB row). Telegram credentials are configured **only on Keys** (legacy env names in `.env.example` apply only when no DB row exists). See [docs/jarvis-prd.md](./docs/jarvis-prd.md) for provider links and routing order.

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
pnpm vercel:build        # migrate + seed + next build (same as Vercel)
pnpm extract:model       # regenerate GLB from docs HTML
pnpm telegram:set-webhook # optional CLI webhook helper
```

## Neon setup

1. Create a project at [neon.tech](https://neon.tech).
2. Use the **pooled** connection string for `DATABASE_URL`.
3. Use the **direct** connection string for `DATABASE_URL_UNPOOLED` / `DIRECT_DATABASE_URL`.
4. Include `?sslmode=require` (or `verify-full` as in `.env.example`).

## Vercel deployment

`vercel.json` runs **migrate deploy + idempotent seed** via `scripts/vercel-build.mjs`, then `next build` (no Vercel Cron — Hobby uses QStash). Set direct and pooled Neon URLs, `AUTH_SECRET`, and `NEXT_PUBLIC_APP_URL` on Production; configure QStash on **Keys** after deploy.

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
- [src/server/jarvis/README.md](./src/server/jarvis/README.md) — JARVIS server module map
- [.cursor/rules/](./.cursor/rules/) — architecture and Neon/Vercel rules
