# JARVIS 2.0 — Verification & Test Report

**Date:** 28 Dec 2026 (IST)  
**Branch:** `feat/jarvis-v2-agent-runtime` (base `6726da520e9ffff71aa1e5c26bb174dc9f344335`)  
**Feature flag:** `JARVIS_AGENT_RUNTIME=v1` (default off; `0030` migration is additive and reversible at app layer)  
**Unrelated file left untouched:** `ml/training/train_qlora.py`

## Exact command results

| Command                                                 | Result                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `bash scripts/verify-backend.sh --check`                | Ruff format (357 files) & lint passed; pytest **541 passed, 0 failed, 24 skipped**   |
| `pnpm format:check`                                     | Passed (`All matched files use Prettier code style!`)                                |
| `pnpm lint`                                             | Passed (`eslint --max-warnings=0`, 0 errors, 0 warnings)                             |
| `pnpm typecheck`                                        | Passed (`tsc --noEmit`)                                                              |
| `pnpm test`                                             | **83 passed, 0 failed, 0 skipped** (18 suites; up from 81 baseline)                  |
| `node --test tests/personal-chrome.test.mjs`            | **3 passed, 0 failed**                                                               |
| `pnpm test:evals`                                       | **30 passed, 0 failed**                                                              |
| `pnpm test:e2e`                                         | **6 passed, 0 failed** (`proxy.ts` host-routing unit suite; no real browser E2E yet) |
| `pnpm exec prisma validate`                             | Passed (`schema.prisma` valid)                                                       |
| `(cd backend && uv lock --check)`                       | Passed (114 packages resolved)                                                       |
| `(cd backend && uv run alembic heads)`                  | `0030_jarvis_v2_agent_runtime (head)` (single linear head)                           |
| `CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q` | Passed                                                                               |
| `pnpm build`                                            | Passed (Next.js 16.4.6 Turbopack, **49/49 static pages**, incl. `/tasks`, `/agents`) |

_(Two pre-existing `DeprecationWarning`s from Alembic config `path_separator` were emitted during pytest.)_

## Why 24 pytest tests were skipped / what was NOT verified live

- **Docker daemon offline** (`unix:///Users/apple/.docker/run/docker.sock` missing): PostgreSQL 17 integration suites (`test_approval_postgres.py`, `test_jarvis_postgres.py`, `test_v4_postgres.py`, `test_research_archive_postgres.py`, `test_v16_schema_0021.py` PG cases), `scripts/verify-db-migrations.sh` upgrade/rollback rehearsal, live ARQ worker barrier/crash recovery, and live Docker 720p browser test (`example.com`) were **not executed**.
- **No external sandbox credentials or live audio fixture**: Google Places/Tavily/Firecrawl live queries, Gmail/Calendar live sandbox reads, strict-free live LLM streaming, and microphone/audible TTS playback were **not executed**.
- **Optional packages not installed (ADR-006)**: `composio` SDK (adapter contract tested with fake SDK only) and `@playwright/test` (no desktop/mobile browser screenshots captured yet).
- **No production changes**: zero production migrations, secrets, pushes, merges, or deployments performed.
