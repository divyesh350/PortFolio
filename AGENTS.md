<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Agent context: Divyesh Portfolio & JARVIS

Interactive 3D portfolio, portfolio CMS, and JARVIS OS (Neural Core, voice, Life OS, Obsidian, browser). Canonical current behavior: [docs/jarvis-system-design.md](./docs/jarvis-system-design.md) §22. Hosts: [docs/two-host-production-layout.md](./docs/two-host-production-layout.md). Index: [docs/DOCUMENTATION-INDEX.md](./docs/DOCUMENTATION-INDEX.md). v5–v15 PRDs are historical snapshots.

## What this repo is

| Area                     | Path                                                  | Notes                                                                                                                                                   |
| ------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public portfolio & `/u/` | `src/app/(portfolio)`, `src/app/u/[username]`         | Hero, work, skills, contact, `GET /api/resume`, public profile from published CMS. Iron Man scene, GSAP, Lenis on `/` only.                             |
| Portfolio CMS            | `src/app/admin`                                       | Projects, experience, skills, resume. No portfolio Three.js.                                                                                            |
| JARVIS OS                | `src/app/(jarvis)`                                    | `/today`, `/chat`, `/brain`, `/life-os`, `/obsidian`, `/skills`, `/browser`, `/artifacts`, `/settings`, `/recruiter`, `/login`.                         |
| Next → FastAPI           | `src/app/api/**`, `src/lib/fastapi-bridge.ts`         | `fetchFastApiJson()` to `api:8000`.                                                                                                                     |
| FastAPI                  | `backend/` ([backend/README.md](./backend/README.md)) | `app.main:app` on `:8000`. Neural Core in `app/services/orchestrator.py`. ARQ worker `app.browser.worker`. Alembic head **`0034_mcp_tool_embeddings`**. |
| Docker & ingress         | `docker-compose.yml`, `infra/caddy/Caddyfile`         | `PUBLIC_HOST` portfolio, `JARVIS_HOST` JARVIS app. Both send `/api/*` to `api:8000`. No `owner_api` service.                                            |
| Personal copy            | `src/config/personal-info.ts`                         | Name, tagline, contact, nav — not in the database.                                                                                                      |
| Schema                   | `prisma/schema.prisma`, `backend/alembic/`            | Keep Prisma, SQLAlchemy models, and Alembic aligned.                                                                                                    |
| Design tokens            | `src/app/globals.css`                                 | Tailwind v4 `@theme inline`.                                                                                                                            |
| 3D asset                 | `public/models/iron-man-mark-85.glb`                  | `pnpm extract:model`.                                                                                                                                   |
| Route protection         | `src/proxy.ts`                                        | On `jarvis`, `/` and `/admin` redirect into JARVIS. Protected prefixes require `portfolio_admin_session` or `__Host-jv_t`.                              |

## Commands

```bash
# Next.js / Frontend
pnpm dev                                 # local dev
pnpm build                               # production build (portably falls back to static seed if DB absent)
pnpm lint                                # ESLint (--max-warnings=0)
pnpm typecheck                           # root tsconfig check
pnpm format:check                        # Prettier check
pnpm test                                # Node test files listed in package.json
pnpm test:evals                          # tests/evals
pnpm test:e2e                            # tests/e2e

# Python FastAPI Backend & Unified CI/Pre-commit Verifier
bash scripts/verify-backend.sh --check   # Ruff format + Ruff lint + Pytest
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

- **Frontend / backend boundary:** Keep `src/app` and `src/components` free of Python runtime imports. Call FastAPI through `fetchFastApiJson()` in `src/lib/fastapi-bridge.ts`.
- **Backend helpers:** Reuse `app/core/utils.py` (`get_redis`, `redis_get_str`, `redis_set_str`, `redis_delete`, `redis_incr`, `get_jarvis_settings`, `enqueue_arq_job`) and `backend/tests/fakes.py`. Ruff (`E, F, I, UP, B, SIM, PIE, RUF, ASYNC`) runs in `scripts/verify-backend.sh`.
- **UI split:** Portfolio motion and Three.js stay on `/`. `/admin` stays strictly on the monochrome command deck (`.admin-command-deck`, no yellow/gold/amber utility classes, no `.jarvis-spatial` or `--jv-*` token leaks). `src/app/(jarvis)` and `src/components/jarvis` are migrating to the `.jarvis-spatial` design system (Light/Dark/System, D0–D4 depth, neutral foundation with selective teal `--jv-accent` and narrow semantic amber `--jv-review`; no raw `yellow-*`/`amber-*`/`gold-*` Tailwind classes or retired neon hexes; enforced by `tests/jarvis-v10-ui-monochrome.test.ts`). During migration (FE-02–FE-05), presentation switches via `?shell=spatial|legacy` / `jv_shell` cookie without duplicating stores, APIs, or SSE.
- **Network:** Do not publish ports `3000` or `8000` on `0.0.0.0`. Playwright stays in the `jarvis-worker` image (`INSTALL_PLAYWRIGHT=true`). Do not import Playwright into `src/app`.
- **Postgres cap:** Binaries (resumes, brain uploads, proof images, `pg_dump` snapshots) belong in Backblaze B2. `storage_guard.py` enforces `<= 1 GB`.
- **Writes and browser:** Model-originated CRUD, Gmail send, and browser submit go through `JarvisProposal` (`requireApprovalForCrud` defaults to true). Keep live browser URLs and vault cookies out of logs and Telegram. Job-board discovery stays assist-only.
- **Models:** `app/services/llm_router.py` is the live router (`llmRotationPolicy`, default `free_first_best`). Tool hops use fast non-reasoning models. Do not add a second router beside it.
- **Voice:** Provider chain and Hinglish STT live in `app/services/voice/`. Kokoro is excluded from the fallback config.
- **Schema:** Changes touch `prisma/schema.prisma`, `backend/app/db/models/`, Alembic, and a Prisma migration together. Current head: `0034_mcp_tool_embeddings`.
- Read `.cursor/rules/portfolio-project.mdc` and `neon-deploy.mdc` before infra or schema changes.

## Reference fidelity checklist

- Fonts: Big Shoulders Display + Manrope via `next/font/google`
- Dark palette: `--color-bg`, `--color-ink`, `--color-red`, `--color-gold`, `--color-arc`
- Scroll-linked 3D poses: `src/components/three/pose-config.ts`
- Horizontal pinned work track, marquee skill rows, boot preloader, custom cursor
