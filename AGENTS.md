<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Agent context: Divyesh Portfolio & JARVIS v15

Interactive 3D portfolio, Admin CMS, and **three-plane** multi-tenant SaaS / sovereign self-hosted JARVIS operator (v12–v15) rebuilt from `docs/Divyesh Bakaraniya – Full-Stack & AI Engineer.html`. Canonical specs: [docs/jarvis-v15-flagship-os-prd.md](./docs/jarvis-v15-flagship-os-prd.md), [docs/jarvis-v14-agentic-os-prd.md](./docs/jarvis-v14-agentic-os-prd.md), [docs/jarvis-system-design.md](./docs/jarvis-system-design.md), full index [docs/DOCUMENTATION-INDEX.md](./docs/DOCUMENTATION-INDEX.md).

## What this repo is

| Area                       | Path                                                  | Notes                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public portfolio & `/u/`   | `src/app/(portfolio)`, `src/app/u/[username]`         | Hero, work, skills, about, contact, active Resume PDF link (`/api/resume`), Recruiter AI widget (`/api/public/ask`, `isPublic: true` only), and shareable `/u/[username]` Recruiter AI profile with `"Powered by JARVIS OS"` badge; Iron Man Three.js scene; GSAP + Lenis                                                                            |
| Thin Next.js UI & Bridge   | `src/app/admin`, `src/app/hq`, bridges                | **Plane 2:** `/admin` → `AgenticCommandCenter` (`plane=tenant`), `/admin/chat`, CMS, onboarding. **Plane 3:** `/hq?mode=hq                                                                                                                                                                                                                           | personal`→ same shell with`owner_hq`/`owner_personal`; Obsidian `/obsidian/`HQ-only. Use`fetchFastApiJson()`→`api:8000`; `fetchOwnerApiJson()`→`owner_api:8001`; personal OS on HQ uses `/api/owner/personal/*` only (see v14 PRD). |
| Unified FastAPI backend    | `backend/` ([backend/README.md](./backend/README.md)) | `api:8000` (tenant RLS) + `owner_main.py` `owner_api:8001` (Owner HQ). ARMS: `JarvisSkill`, `JarvisArtifact`, `arms_entitlements.py`, `app/skills/*`, `app/owner/*`. Alembic through **`0012_jarvis_v15_flagship_os`** (after `0011_jarvis_v14_agentic_os`). LangGraph, Approvals, Life OS, browser CDP, Telegram MT, Obsidian routers, B2, Neon DR. |
| Docker & Ingress           | `docker-compose.yml`, `infra/caddy/Caddyfile`         | Two-host Caddy (`PUBLIC_HOST` = owner + portfolio, `APP_HOST` = tenants); `HQ_HOST` must equal `PUBLIC_HOST`. Owner `/api/owner/*` → `owner_api:8001` on `PUBLIC_HOST` only; **404** on `APP_HOST`. `src/proxy.ts` `owner` plane when hosts merged.                                                                                                  |
| TypeScript fallback server | `src/server/jarvis/`                                  | v1–v10 TypeScript implementation + Prisma + QStash/Inngest fallback when `FASTAPI_INTERNAL_URL` is unset                                                                                                                                                                                                                                             |
| Local job runner           | `scripts/job-runner/`                                 | Isolated from root `tsconfig.json` and bundles. `pnpm jarvis:apply` (MacBook Stagehand CLI) & `pnpm jarvis:worker` (`playwright-core` 1.49.1); authenticates via Bearer `job_runner_token`. Never import Playwright/Stagehand from `src/app` or `src/server`.                                                                                        |
| Personal copy              | `src/config/personal-info.ts`                         | Name, tagline, contact, nav — **not** in DB                                                                                                                                                                                                                                                                                                          |
| Database schema            | `prisma/schema.prisma`, `backend/alembic/`            | Shared PostgreSQL relational schema (`Project`, `SkillGroup`, `Experience`, `AdminUser`, `ResumeDocument`, `Jarvis*`, `Life*`, `CandidateApplyProfile`, `ObsidianNoteIndex`, `LlmUsageDailySummary`, `BrowserSession`, `BrowserSiteConfig`, etc.)                                                                                                    |
| Design tokens              | `src/app/globals.css`                                 | Single source of truth; Tailwind v4 `@theme inline`                                                                                                                                                                                                                                                                                                  |
| 3D asset                   | `public/models/iron-man-mark-85.glb`                  | Extract via `pnpm extract:model` from reference HTML                                                                                                                                                                                                                                                                                                 |
| Route protection           | `src/proxy.ts`                                        | Host guard (`owner` \| `app` \| `hq` \| `public`); merged owner host allows portfolio + `/admin` + `/hq`; `/api/owner/*` blocked on `APP_HOST`. Tenant/owner session cookies (`__Host-jv_t`, `__Host-jv_o`).                                                                                                                                         |

## Commands

```bash
# Next.js / Frontend
pnpm dev                                 # local dev
pnpm build                               # production build (portably falls back to static seed if DB absent)
pnpm lint                                # ESLint (--max-warnings=0)
pnpm typecheck                           # root tsconfig check
pnpm --dir scripts/job-runner exec tsc --noEmit
pnpm format:check                        # Prettier check
pnpm test                                # ~398 JARVIS + security unit tests (incl. v15)
pnpm test:evals                          # Golden evals S1-S12 (incl. v15 flagship)
pnpm test:e2e                            # JARVIS Playwright E2E suite

# Python FastAPI Backend & Unified CI/Pre-commit Verifier
bash scripts/verify-backend.sh --check   # Ruff format + Ruff lint + Pytest (~91 tests)
bash scripts/verify-backend.sh --fast    # Ruff format + Ruff lint only
bash scripts/verify-backend.sh --fix     # Ruff auto-fix + format backend Python files
(cd backend && uv lock --check)          # Check backend/uv.lock parity
CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q

# Database & Assets
pnpm db:generate                         # Prisma client
pnpm db:migrate                          # Prisma migrations
pnpm db:seed                             # Seed admin + reference content
pnpm extract:model                       # Regenerate Iron Man GLB from docs HTML
```

## Architecture & CI rules for agents

- **Frontend / Backend Boundary:** Keep `src/app` and `src/components` decoupled from Python runtime concerns. Tenant routes use `fetchFastApiJson()` (`src/lib/fastapi-bridge.ts`) and `proxyLifeOsToFastApi()` (`src/server/jarvis/life-os/api-helpers.ts`). HQ routes use `fetchOwnerApiJson()` (`src/lib/owner-api-bridge.ts`); personal OS data on HQ only via `/api/owner/personal/*`.
- **Backend Cleanliness & Shared Utils:** In `backend/`, reuse helpers in `app/core/utils.py` (`get_redis`, `redis_get_str`, `redis_set_str`, `redis_delete`, `redis_incr`, `get_jarvis_settings`, `enqueue_arq_job`) and test doubles in `tests/fakes.py` instead of duplicating Redis/settings/test scaffolding. Strict Ruff rules (`E, F, I, UP, B, SIM, PIE, RUF, ASYNC`) run in Husky pre-commit + GitHub Actions CI (`scripts/verify-backend.sh`).
- **Admin UI Monochrome & No Portfolio Motion:** Do **not** mount portfolio motion/Three.js on `/admin/**`. Keep `/admin/**` strictly monochrome (no yellow/gold/amber utility classes; verified by `tests/jarvis-v10-ui-monochrome.test.ts`).
- **Obsidian Container Security:** Never publish ports `3000` or `3001` on `0.0.0.0`, never mount the Docker socket or `--privileged` on `obsidian`, and gate `/obsidian*` (HQ host only) plus tenant `/admin*` and `/api/jarvis*` behind Cloudflare Access (`infra/cloudflare/setup.md`).
- **Zero Binary Blobs in Postgres (`<= 1 GB` cap):** Binaries (`resumes/`, `brain-docs/`, `job-proofs/`, `db-backups/`) belong in Backblaze B2 (`fileBytes` / `proofScreenshotBase64` stay `null` in PG17).
- **AI, Google & Browser Guardrails:** Restrict tool-calling turns to `WRITE_SAFE_MODELS` (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, `mistral-small-2603`); separate `AI_USAGE_SURFACES` (`chat`, `embedding`, `transcription`) from infra calls; block `gmail.send` and autonomous final submits without `JarvisProposal` approval; keep live browser URLs/vault cookies out of logs, Postgres, and Telegram; keep Scout discovery blocked on job boards (`LinkedIn` stays assist-only); preserve 1:1 public UX from the reference HTML.
- **v14 dual-plane:** Never import `src/components/admin/command-center/widgets/owner/*` into tenant-only bundles. Owner HQ layout persists to `OwnerDashboardConfig.ownerHqLayoutJson`; tenant/personal layouts use `JarvisSettings.commandCenterLayoutJson`. Artifact HTML previews must omit iframe `allow-same-origin`.
- **v15 flagship:** Tier-1 fast reads and `ui_command` are allowlisted and read-only at the pre-router. `@xterm/xterm` and HQ terminal routes load only on `hq` plane. Obsidian plugin lives in `packages/jarvis-obsidian-plugin/` (excluded from Next bundles). Kokoro/`kokoro-js` only inside `src/workers/kokoro-tts.worker.ts`.
- Read `.cursor/rules/portfolio-project.mdc` and `neon-vercel-deploy.mdc` before infra or schema changes. Schema changes require aligned `prisma/schema.prisma`, `backend/app/db/models/`, Alembic, and Prisma migration SQL.

## Reference fidelity checklist

- Fonts: Big Shoulders Display + Manrope via `next/font/google`
- Dark palette: `--color-bg`, `--color-ink`, `--color-red`, `--color-gold`, `--color-arc`
- Scroll-linked 3D poses: `src/components/three/pose-config.ts`
- Horizontal pinned work track, marquee skill rows, boot preloader, custom cursor
