<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Agent context: Divyesh Portfolio

Interactive portfolio + admin CMS rebuilt from `docs/Divyesh Bakaraniya – Full-Stack & AI Engineer.html`.

## What this repo is

| Area             | Path                                  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public portfolio | `src/app/(portfolio)`                 | Hero, work, skills, about, contact, active Resume PDF link (`/api/resume`), Recruiter AI widget (`/api/public/ask`, `isPublic: true` only); Iron Man Three.js scene; GSAP + Lenis                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Admin CMS        | `src/app/admin`                       | JWT auth; CRUD for projects, experience, skills, plus Multimodal Resume Auto-Sync (`/admin/resume`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| JARVIS operator  | `src/server/jarvis`, `/admin/jarvis*` | LangGraph multi-agent (Auto: non-reasoning Groq LPU `voice` primary + Gemini 4 specialists) & manual tier fallback; dual-track Web Speech + Whisper STT & Commute Mock Interview; adaptive hybrid RAG (`isPublic` firewall) + 3-layer continual adaptation + Living Self-Training Vault (`TrainingArtifact`, `jarvis:hot:dossier:v1`); Backblaze B2 private S3 offload (`src/server/jarvis/storage/`) w/ Neon fallback; 2-engine QStash + Inngest (`/api/inngest`) router w/ 85% step-quota failover; single-MGET Singapore Redis hot cache (`jarvis:hot:*`); Murf/Edge twins; `d3-force` Brain + 4-tab uploader; Scheduled Jobs Hub (`/admin/schedules`); Career Job Scout + Prep Kit; Keys (`/admin/settings`, incl. Inngest, B2, Upstash, Telegram & Runner token) |
| Local job runner | `scripts/job-runner/`                 | Isolated Stagehand 4.4+ local Chrome CLI (`pnpm jarvis:apply`); excluded from root `tsconfig.json` and Vercel bundle; authenticates via Bearer `job_runner_token`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Personal copy    | `src/config/personal-info.ts`         | Name, tagline, contact, nav — **not** in DB                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Dynamic content  | Neon Postgres + Prisma 7              | `Project`, `SkillGroup`, `Experience`, `SkillMarqueeRow`, `AdminUser`, `ResumeDocument` (B2 or `fileBytes`), JARVIS tables (`CronRunLog` w/ `engine`, `PersonaRule`, `AgentFeedback`, `TrainingArtifact`, etc.)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Design tokens    | `src/app/globals.css`                 | Single source of truth; Tailwind v4 `@theme inline`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 3D asset         | `public/models/iron-man-mark-85.glb`  | Extract via `pnpm extract:model` from reference HTML                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Route protection | `src/proxy.ts`                        | Next.js 16 proxy guard for `/admin`, `/api/admin`, and `/api/jarvis` (Bearer pass-through for `/api/jarvis/jobs/runner/*` checked with `timingSafeEqual`; `/api/inngest` excluded for native Inngest signing verification)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Commands

```bash
pnpm dev              # local dev
pnpm build            # production build (needs DATABASE_URL for full admin; portfolio falls back to static seed)
pnpm db:generate      # prisma client
pnpm db:migrate       # migrations (use Neon DIRECT_DATABASE_URL)
pnpm db:seed          # seed admin + reference content
pnpm test             # JARVIS v1-v6 + Inngest keys unit tests (no database)
pnpm jarvis:apply     # local MacBook Chrome Stagehand applicator (--dry-run supported)
pnpm extract:model    # regenerate GLB from docs HTML
```

## Deployment (Vercel + Neon)

Optional local Postgres: `docker compose up -d` (dev only).

## Architecture rules for agents

- Do **not** mount portfolio motion/Three.js on admin routes.
- Reuse components under `src/components/ui`, `motion`, `three`, `sections`, `admin`.
- Read `.cursor/rules/portfolio-project.mdc` and `neon-vercel-deploy.mdc` before infra or schema changes.
- Preserve 1:1 public UX from the reference HTML when editing portfolio UI.

## Reference fidelity checklist

- Fonts: Big Shoulders Display + Manrope via `next/font/google`
- Dark palette: `--color-bg`, `--color-ink`, `--color-red`, `--color-gold`, `--color-arc`
- Scroll-linked 3D poses: `src/components/three/pose-config.ts`
- Horizontal pinned work track, marquee skill rows, boot preloader, custom cursor
