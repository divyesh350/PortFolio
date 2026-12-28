# JARVIS 2.0 — Verification & Test Report

**Date:** 28 Dec 2026 (IST)  
**Branch:** `feat/jarvis-v2-agent-runtime` (base `6726da520e9ffff71aa1e5c26bb174dc9f344335`)  
**Feature flag:** `JARVIS_AGENT_RUNTIME=v1` (default off; `0030` migration is additive and reversible at app layer)  
**Unrelated file left untouched:** `ml/training/train_qlora.py`

## PRD v6 Completion Pass Results (28 Dec 2026)

| Command                                                                                   | Result                                                                                                           |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `bash scripts/verify-backend.sh --check`                                                  | Ruff format (370 files) & lint passed; pytest **563 passed, 0 failed, 25 skipped** (Docker/PG17 offline locally) |
| `pnpm format:check`                                                                       | Passed (`All matched files use Prettier code style!`)                                                            |
| `pnpm lint`                                                                               | Passed (`eslint --max-warnings=0`, 0 errors, 0 warnings)                                                         |
| `pnpm typecheck`                                                                          | Passed (`tsc --noEmit`)                                                                                          |
| `pnpm test:evals`                                                                         | Passed                                                                                                           |
| `pnpm test`                                                                               | **83 passed, 0 failed, 0 skipped** (18 suites)                                                                   |
| `node --test tests/personal-chrome.test.mjs`                                              | **3 passed, 0 failed**                                                                                           |
| `CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e` | **19 passed, 0 failed** (18 host-routing prefix checks + headless Chrome `ResearchWork` at 3 viewports)          |
| `pnpm exec prisma validate`                                                               | Passed (`schema.prisma` valid)                                                                                   |
| `(cd backend && uv lock --check && uv run alembic heads)`                                 | 114 packages resolved; `0030_jarvis_v2_agent_runtime (head)`                                                     |
| `CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q`                                   | Passed                                                                                                           |
| `NEXT_STANDALONE=1 pnpm build`                                                            | Passed (Next.js 16.4.6 Turbopack, **49/49 static pages**)                                                        |

_(Pre-existing `DeprecationWarning` from Alembic `path_separator` emitted during pytest. Push to `feat/jarvis-v2-agent-runtime` triggers CI with live PostgreSQL 17, Redis 7, ARQ, Composio SDK compatibility, and disposable migration/restore rehearsal.)_

## Why `main` merge is held (explicit stop conditions per PRD v6 §14.1)

- Local Docker daemon offline; `@playwright/test` not installed (ADR-006). Full authenticated multi-page Playwright suite (`Today`, `Chat`, `Tasks`, `Agents`, `Career`, SSE reconnect, logout cache reset) has not been executed.
- Live external sandbox credentials / audio hardware unavailable (Places, Tavily, Firecrawl, Gmail/Calendar sandbox, Composio OAuth, microphone/TTS audible barge-in, Docker 720p media read).
- Architectural items tracked honestly in `JARVIS-2.0-IMPLEMENTATION-TRACKER.md` (`0031` owner-level RLS on pre-`0030` tables, `gmailHistoryId` + per-tenant DEK, scheduled `RoutineOccurrence`, dedicated `src/components/jarvis/career/` extraction, full `Today` 3-col wireframe + `SummarySection`, unified SSE replacing dual stream, `orchestrator.py` remaining legacy routes).
- Unrelated `ml/training/train_qlora.py` left untouched and unstaged; **no production deployment performed**.

## A01–A32 Acceptance Traceability Matrix

| ID  | Scenario                              | Automated coverage / live status                                                                                                        |
| --- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A01 | Memory recall + provenance            | `test_graph.py`, `test_direct.py`, `test_today_metrics.py`; live owner recall pilot pending                                             |
| A02 | Cross-account isolation               | `test_dependable_assistant.py`, `test_wave3_runtime_devices.py`, `test_research_postgres.py`; `0031` pre-`0030` `"ownerId"` RLS pending |
| A03 | Temporary chat / no-save              | `test_policy.py::test_A03*`, `test_native_turn.py`, `worker.py` DB flag re-check                                                        |
| A04 | Hoodi cafés grounding                 | `test_policy.py`, `test_f01_f12_regressions.py::test_A04_A05_*`; live Places key pending                                                |
| A05 | Places failure / evidence persistence | `test_f01_f12_regressions.py::test_A05_*` (`persist_evidence_records`, per-clause check)                                                |
| A06 | Personalized strategy                 | `test_langchain_draft_edits.py` (unit); live eval pending                                                                               |
| A07 | Background task + responsive lead     | `test_graph.py`, `test_research_postgres.py` (PG17 + ARQ CI)                                                                            |
| A08 | Two concurrent tasks                  | `test_research_postgres.py` (controlled barrier race, PG17 CI)                                                                          |
| A09 | Scoped cancel / delete-only denial    | `test_research_postgres.py`, `test_f01_f12_regressions.py::test_A09_*`                                                                  |
| A10 | Worker crash / lease recovery         | `test_research_postgres.py` (simulated expiry), `test_f01_f12_regressions.py::test_A10_subprocess_sigterm_*`                            |
| A11 | SSE replay & gap snapshot             | `tests/jarvis-v2-event-client.test.ts`, `tests/jarvis-event-cursor.test.ts`, `providers.tsx` backoff                                    |
| A12 | Approval edit/version/cc-bcc          | `test_approval_postgres.py`, `test_v4_postgres.py`, `test_f01_f12_regressions.py::test_A12_*`                                           |
| A13 | Deny / expire resume                  | `decision.py`, `task_review_graph.py` paused-thread sweep                                                                               |
| A14 | Read Calendar / Gmail scoped          | `test_workspace_changes.py`, `gmail_monitor.py` incremental `gmailHistoryId`; live sandbox pending                                      |
| A15 | Browser SSRF / navigation             | `test_connectors_and_security.py`, `test_f01_f12_regressions.py::test_A15_A16_*`; live Docker 720p pending                              |
| A16 | Takeover / Chrome bridge revoke       | `tests/personal-chrome.test.mjs`, `test_f01_f12_regressions.py::test_A15_A16_*`                                                         |
| A17 | Résumé consent & profile 409          | `test_f01_f12_regressions.py::test_A17_*`, `profile.py` `consentExternalProcessing`                                                     |
| A18 | Job Scout readiness & freshness       | `test_career_evidence.py`, `ats_sources.py` salary norm, `applications-panel.tsx`                                                       |
| A19 | Gmail triage classes                  | `test_v17.py`, `test_f01_f12_regressions.py::test_A19_*`                                                                                |
| A20 | Skill opt-in / decline / dedupe       | `skill_architect.py`, `test_wave2_learning.py`                                                                                          |
| A21 | Routines dedupe & quiet hours         | `main.py::_scheduled_routines_tick` (`RoutineOccurrence` + leader lock + quiet hours)                                                   |
| A22 | Canonical memory stats / FTS fallback | `agent_v2.py::compute_canonical_memory_stats`, `hybrid_retriever.py` savepoint `ts_rank_cd`                                             |
| A23 | Logout / account switch reset         | `client-reset.ts`, `logout-button.tsx`, `providers.tsx` teardown                                                                        |
| A24 | Strict-free outage                    | `llm_router.py`, `test_wave5_gateway.py`                                                                                                |
| A25 | Voice interruption / audio bleed      | `unified_voice.py` `turnId` frames + `cancel` decoupling, `voice-client.ts`; live audio fixture pending                                 |
| A26 | Today/Chat responsive viewports       | `tests/e2e/research-panel.test.ts` (headless Chrome 390/1366/1440); full authenticated Playwright pending                               |
| A27 | Backup / retention dedupe             | `main.py` leader locks, `event_journal_retention_daily`                                                                                 |
| A28 | Fresh DB / upgrade / restore          | CI `PostgreSQL fresh install, upgrade and restore` (`verify-db-migrations.sh`) passed                                                   |
| A29 | Portfolio / CMS / host routing        | `tests/e2e/host-routing.test.ts` (18/18 prefixes)                                                                                       |
| A30 | Prompt injection / untrusted output   | `test_policy.py`, `test_native_turn.py`                                                                                                 |
| A31 | Long notes / pagination               | `obsidian_tools.py` chunking, `obsidian.py` `offset`/`max_chars`/`truncated`                                                            |
| A32 | No read-side writes                   | `today.py`, `test_today_metrics.py`                                                                                                     |

## Earlier Baseline (pre-completion pass, `b50f90d`)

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
