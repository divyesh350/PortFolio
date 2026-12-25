# JARVIS ASTRA — Wave 0 Audit & Baseline

**Pinned commit:** `c0bc1814eeeaf3b1c9cae7fc87ae0740f6965be2` (`Improve configuration, credential resolution, and local development setup`)
**Tree SHA:** `b9b479cc58723fbf0f12ddc65ef9e325ccb6b5b5`
**Branch:** `main` (`HEAD` == `origin/main`)
**Audit date:** 25 Dec 2026
**Working tree at pin:** clean. Wave 0 then added scoped config tests/hardening and documentation.

No secrets from `.env` were copied into this audit.

## Current status after Waves 1–5 (25 Dec 2026)

Wave 0 inventory below is historical. `HEAD` is still `8d7aab3`. Waves 2–5 remain uncommitted. Do not treat §2 heads as current.

| Item             | Current                                                                                                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Alembic / Prisma | `0027_skill_learning_rls` / `20261225010000_skill_learning_rls` (42 Prisma migrations). Local `jarvis` on `127.0.0.1:5433` has `SkillVersion`, `LearningEpisode`, `EvaluationResult` with FORCE RLS.                                                         |
| Wave 1           | Receipts, ledger, Gmail honesty closed on `8d7aab3`.                                                                                                                                                                                                         |
| Wave 2           | Skill queries scoped. Versions, rollback restores parent instructions, learning default off.                                                                                                                                                                 |
| Wave 3           | Swarm recovery/cancel kept. Device commands require hash, nonce, expiry. Cookie export fails closed.                                                                                                                                                         |
| Wave 4           | Today freshness/stale/empty, Skills history + accessible run dialog, Settings provider health empty vs error, Brain cap 250, Mail sender + full-format attachments.                                                                                          |
| Wave 5           | `LlmUsageEvent` writers, usage-backed ranking with unseen-model prior, write-safe fallback, local inference default off.                                                                                                                                     |
| Verification     | `verify-backend.sh --check` **437 passed, 19 skipped**; lint/typecheck/format/build pass; `pnpm test` 50; evals 30; e2e 6.                                                                                                                                   |
| Browser          | Public `/` and `/login` checked desktop. `/today` `/skills` `/settings` `/mail` `/brain` `/chat` `/career` `/life-os` redirect to `/login` without a session. Signed-in desktop/mobile acceptance still needs owner login. `.env` credentials were not used. |

---

## 1. Pin verification

| Check                       | Result                                     |
| --------------------------- | ------------------------------------------ |
| `git rev-parse HEAD`        | `c0bc1814eeeaf3b1c9cae7fc87ae0740f6965be2` |
| `git rev-parse origin/main` | `c0bc1814eeeaf3b1c9cae7fc87ae0740f6965be2` |
| `git rev-parse HEAD^{tree}` | `b9b479cc58723fbf0f12ddc65ef9e325ccb6b5b5` |
| Drift vs `origin/main`      | none at pin                                |
| Tracked files               | **789** (764 text, 25 binary)              |

Previous PRD tree SHA `756defd396ae74f8eabe9712e69e7622efddf749` is the parent snapshot.

---

## 2. Alembic / Prisma head

| System            | Head                                                | Evidence                                                                                                                 |
| ----------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Alembic           | `0025_drop_persona_single_active`                   | `backend/alembic/versions/0025_drop_persona_single_active.py`; `backend/tests/test_v16_schema_0021.py` asserts this head |
| Prisma            | `20261223000300_drop_persona_single_active`         | 40 Prisma migrations under `prisma/migrations/`                                                                          |
| Local `jarvis` DB | `alembic_version = 0025_drop_persona_single_active` | disposable query against Compose Postgres on `127.0.0.1:5433`                                                            |

Revision chain: `0025` → `0024_task_dependencies` → `0023_embedding_health` → `0022_jarvis_decision` → `0021_v16_w1_isolation_tasks`.

Prisma owns deploy DDL. Fresh-install path is `prisma migrate deploy`, not Alembic replay. See §11.

Stale head citations listed in the first draft of this file were updated after this verification. Historical rollback notes that name an older revision as a downgrade target were left unchanged.

---

## 3. File inventory

Every tracked path at pin `c0bc181` is listed in §14 with line count, kind, and disposition. Wave 0 then added untracked files `backend/tests/test_repo_dotenv.py`, `backend/tests/test_config_credentials.py`, `tests/dev-local-redis.test.ts`, `AUDIT.md`, and `HALLMARK-AUDIT.md`. Key modules:

| Path                                      |   Lines | Responsibility                                                                | Tests                                                      | Risk                                  | Disposition                   |
| ----------------------------------------- | ------: | ----------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------- | ----------------------------- |
| `backend/app/core/config.py`              |     206 | Settings; trusted dotenv loader; process env wins                             | `test_repo_dotenv.py`                                      | dotenv path trust                     | hardened (Wave 0)             |
| `backend/app/services/secrets.py`         |     851 | `SECRET_CATALOG`, vault-first `resolve_secret`                                | `test_secret_env_catalog.py`, `test_config_credentials.py` | credential mix-up                     | keep                          |
| `backend/app/api/auth.py`                 |     737 | Google OAuth bundle via `workspace_settings()`                                | `test_auth_sso.py`, `test_config_credentials.py`           | rotation between consent and callback | keep                          |
| `backend/app/core/storage_guard.py`       |     471 | 1 GB Postgres guard; Telegram vault then env                                  | `test_config_credentials.py`                               | alert credential fallback             | keep                          |
| `backend/app/services/orchestrator.py`    |    4038 | Neural Core; `_execute_tool_call`; unscoped skill lookup at line 3832         | honesty / neural tests                                     | receipts, isolation                   | extend (Wave 1 / 2)           |
| `backend/app/services/swarm/runner.py`    |       — | Swarm reads via `_collect_sources` (line 131), bypassing `_execute_tool_call` | `test_swarm.py`                                            | reads without receipts                | extend (Wave 1)               |
| `backend/app/services/skill_architect.py` |     231 | Unscoped `select(JarvisSkill)` at lines 71 and 194                            | skill tests                                                | tenant isolation                      | extend (Wave 2)               |
| `backend/app/obsidian/router_index.py`    |     165 | Line 74 selects pinned skills with **no** `owned()` filter                    | obsidian tests                                             | tenant isolation                      | extend (Wave 2)               |
| `backend/app/api/jarvis_routes/today.py`  |       — | Pinned skills at lines 164–170 **are** scoped with `owned()`                  | —                                                          | —                                     | keep                          |
| `backend/app/db/models/workflow.py`       |       — | `ActionOperation` schema; **no application writers**                          | schema tests                                               | proposal replay                       | wire existing schema (Wave 1) |
| `scripts/dev-local.mjs`                   |     172 | Local orchestrator; Redis fallback now `6380`                                 | `tests/dev-local-redis.test.ts`                            | port mismatch was 6379                | hardened (Wave 0)             |
| `src/proxy.ts`                            |       — | Next.js 16 proxy; JARVIS prefixes require session                             | e2e host routing                                           | —                                     | keep                          |
| `src/lib/fastapi-bridge.ts`               |       — | `fetchFastApiJson()` to FastAPI                                               | —                                                          | frontend/backend boundary             | keep                          |
| `extension/personal-chrome/`              | 7 files | Pairing bridge, worker, popup, review                                         | `test_personal_chrome.py`                                  | device tokens                         | extend (Wave 3)               |

Binaries (not copied): `public/models/iron-man-mark-85.glb`, `src/app/favicon.ico`, `docs/Divyesh_Resume-2.pdf`, `docs/jarvis-evidence/**/*.png`. `public/models/particles-globe.gltf` is tracked as text.

---

## 4. Next.js documentation review

Read installed docs under `node_modules/next/dist/docs/`, including `01-app/03-api-reference/03-file-conventions/proxy.md`. Next.js 16 renamed middleware to proxy. This tree implements route protection in `src/proxy.ts`. Unauthenticated `GET /today`, `/chat`, and `/brain` on `localhost:3000` redirected to `/login`.

---

## 5. Compose topology

**Production (`docker-compose.yml`):** Caddy `127.0.0.1:3300`; Postgres publishes `5432:5432`; Redis internal `6379` with `allkeys-lru` + AOF; ports `3000`/`8000` unpublished; no `owner_api`.

**Local (`docker-compose.local.yml`):** Postgres `127.0.0.1:5433`, Redis `127.0.0.1:6380`, Redis `maxmemory 64mb` + `allkeys-lru` + AOF. Both containers were healthy during this audit.

`scripts/dev-local.mjs` now falls back to `redis://127.0.0.1:6380/0`.

---

## 6. Threat model

| Threat                       | Surface                              | Current state                                                                                                                                                                                       | Wave         |
| ---------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Tenant isolation             | `JarvisSkill` queries                | HTTP skill routes use `owned()`. Unscoped reads remain in `skill_architect.py:71`, `skill_architect.py:194`, `orchestrator.py:3832`, `router_index.py:74`. `today.py` pinned-skill query is scoped. | 2            |
| Proposal replay              | `JarvisProposal`                     | Hash + expiry in `decide_proposal_with_side_effect`. `ActionOperation` / `operationKey` exist from `0021` with no application writers.                                                              | 1            |
| Swarm reads bypass receipts  | `swarm/runner.py` `_collect_sources` | Bypasses `_execute_tool_call`.                                                                                                                                                                      | 1            |
| Device tokens                | `personal_chrome.py`                 | 120s pairing, hashed token, origin lock, revoke. No `/devices` route.                                                                                                                               | 3            |
| Untrusted input              | Email, pages, `SKILL.md`             | Skill Architect writes vault markdown.                                                                                                                                                              | 2            |
| Public RAG vs private memory | embeddings / `isPublic`              | Public reads gated; private memory stays in Postgres.                                                                                                                                               | keep         |
| Log redaction                | Telegram / storage guard             | Message text redacted; vault lookup logs exception type only.                                                                                                                                       | keep         |
| Dotenv path trust            | `load_repo_dotenv()`                 | Loader now accepts only `.env` files inside the repo or backend tree. Process env wins.                                                                                                             | 0 done       |
| Vault/env mix-up             | Google OAuth bundle                  | `workspace_settings()` resolves client id, secret, and redirect URI together. Callback reloads the bundle.                                                                                          | 0 verified   |
| Local Redis eviction         | local Compose Redis                  | `allkeys-lru` evicted a lease key after one 20 KB fill on a throwaway 1 MB instance. Production topology unchanged.                                                                                 | measure only |

---

## 7. Stale documentation citations

Verified head: **`0025_drop_persona_single_active`**. Updated after verification:

- `AGENTS.md`
- `.cursor/rules/portfolio-project.mdc`
- `.cursor/rules/neon-deploy.mdc`
- `docs/jarvis-system-design.md` §22 and §22.16
- `README.md`
- `backend/README.md`
- `docs/DOCUMENTATION-INDEX.md` migration table
- `docs/jarvis-decision-intelligence.md`
- `docs/jarvis-intelligence-core-tracker.md`

`docs/jarvis-implementation-status.md` still names `0015` as a historical downgrade target. That is a rollback instruction, not a current-head claim.

---

## 8. §3.1 Configuration contract

Preserved from `c0bc181`, then verified and narrowly hardened.

### 8.1 Dotenv loader

- `load_repo_dotenv()` searches `cwd/.env`, `cwd.parent/.env`, backend `.env`, repo `.env`.
- `_is_trusted_dotenv()` rejects files outside the repo/backend trees.
- Skips in-process pytest.
- `load_dotenv(..., override=False)` so process env wins.
- `Settings.env_file` is the absolute repo and backend `.env` paths.
- `main.py` lifespan and `browser/worker.py` startup both call the loader before `get_settings()`.
- `python-dotenv>=1.2.4` is a direct `pyproject.toml` dependency.

### 8.2 Vault-first OAuth bundle

- `workspace_settings()` resolves `google_client_id`, `google_client_secret`, `google_redirect_uri` together.
- DB outage returns the original env settings.
- Login and callback both reload the bundle. A rotated bundle is what the token POST uses. A revoked token exchange fails closed with `oauth_failed`.

### 8.3 Telegram fallback

Owner-confirmed order: vault `telegram_bot` / `telegram_chat`, then `TELEGRAM_CHAT_ID`, then `MY_TELEGRAM_CHAT_ID`. Timeout 10s. Message text redacted.

### 8.4 Tests added

- `backend/tests/test_repo_dotenv.py`
- `backend/tests/test_config_credentials.py`
- `backend/tests/test_secret_env_catalog.py` (`test_missing_vault_row_and_env_returns_none`)
- `tests/dev-local-redis.test.ts`

---

## 9. Gap snapshot

| Area      | Status         | Detail                                                                                                                           |
| --------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Receipts  | Partial        | Runs/events exist. `ActionOperation` has no application writers. Swarm `_collect_sources` bypasses `_execute_tool_call`.         |
| Isolation | Partial        | Unscoped `JarvisSkill` reads listed in §6.                                                                                       |
| Learning  | Partial        | No `SkillVersion`, no rollback.                                                                                                  |
| Runtime   | Mostly present | Durable statuses remain the existing set.                                                                                        |
| Devices   | Partial        | Pairing exists; no `/devices` route.                                                                                             |
| Gateway   | Partial        | `llm_router.py` remains the only gateway. `LlmUsageEvent` has no writers.                                                        |
| UI        | Partial        | Today snapshot errors go to `console.error` with no owner-facing error. Memory bar uses `memCount/100`. See `HALLMARK-AUDIT.md`. |

---

## 10. Baseline results

Recorded on 25 Dec 2026 against pin `c0bc181` plus Wave 0 config/docs work. Tests never pointed at production.

| Command                                                 | Result                                                                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`                                             | pass                                                                                                                  |
| `pnpm typecheck`                                        | pass                                                                                                                  |
| `pnpm format:check`                                     | pass after rewriting `AUDIT.md`                                                                                       |
| `pnpm test`                                             | 45 passed                                                                                                             |
| `pnpm test:evals`                                       | 30 passed                                                                                                             |
| `pnpm test:e2e`                                         | 6 passed                                                                                                              |
| `pnpm build`                                            | pass; FastAPI `127.0.0.1:8002` refused, static fallback used                                                          |
| `bash scripts/verify-backend.sh --check`                | 380 passed, 4 skipped after Wave 0 tests; earlier pin baseline was 351 passed, 19 skipped when Postgres URL was unset |
| `(cd backend && uv lock --check)`                       | pass                                                                                                                  |
| `CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q` | pass                                                                                                                  |
| `docker compose -f docker-compose.local.yml config -q`  | pass                                                                                                                  |
| Local Postgres / Redis                                  | healthy on `5433` / `6380`                                                                                            |
| Postgres integration on disposable `jarvis_wave0`       | 23 passed                                                                                                             |
| Wave 0 config pytest                                    | 16 passed                                                                                                             |

---

## 11. Migration rehearsal

Disposable database `jarvis_wave0` on local Compose Postgres. Existing `jarvis` database was left at `0025`.

| Path                               | Result                                                    |
| ---------------------------------- | --------------------------------------------------------- |
| Alembic-only on empty DB           | fails at `0001`: `JarvisTask` does not exist              |
| `prisma migrate deploy`            | succeeds, 40 migrations                                   |
| Prisma then `alembic upgrade head` | fails at `0005`: `ProviderSecret.provider` does not exist |

This matches `docs/JARVIS-DATABASE-MIGRATIONS.md`. Fresh install is Prisma. Do not replay Alembic onto a Prisma-provisioned database.

---

## 12. Redis eviction probe

Throwaway Redis 7 with `--maxmemory 1mb --maxmemory-policy allkeys-lru`:

1. `SET jarvis:lease:wave0 held EX 120`
2. One `SET fill:0` of 20,000 bytes
3. `EXISTS jarvis:lease:wave0` returned `0`
4. `evicted_keys:1`

Local Compose still uses `allkeys-lru` at 64 MB. Wave 0 recorded the failure mode and did not change Redis policy.

---

## 13. Wave 0 gate

| Criterion                                     | Status                         |
| --------------------------------------------- | ------------------------------ |
| Pin SHAs confirmed                            | complete                       |
| File inventory written                        | complete (§14)                 |
| Threat model written                          | complete (§6)                  |
| Stale-doc list compiled and citations updated | complete                       |
| §3.1 contract recorded and tested             | complete                       |
| Baseline recorded                             | complete                       |
| Hallmark audit-only report                    | complete (`HALLMARK-AUDIT.md`) |

Wave 1 receipts work stays closed until this gate is accepted.

---

## 14. Tracked file inventory

| Path                                                                                           | Kind   | Lines |   Bytes | Disposition                 |
| ---------------------------------------------------------------------------------------------- | ------ | ----: | ------: | --------------------------- |
| `.cursor/rules/neon-deploy.mdc`                                                                | text   |    32 |    2410 | docs-only (Wave 0, updated) |
| `.cursor/rules/portfolio-project.mdc`                                                          | text   |    39 |    4232 | docs-only (Wave 0, updated) |
| `.dockerignore`                                                                                | text   |    16 |     154 | keep                        |
| `.env.staging.example`                                                                         | text   |     7 |     312 | keep                        |
| `.github/workflows/ci.yml`                                                                     | text   |    63 |    1710 | keep                        |
| `.gitignore`                                                                                   | text   |    53 |     665 | keep                        |
| `.husky/pre-commit`                                                                            | text   |     3 |      81 | keep                        |
| `.lintstagedrc.json`                                                                           | text   |     5 |     210 | keep                        |
| `.prettierignore`                                                                              | text   |    18 |     254 | keep                        |
| `.prettierrc`                                                                                  | text   |     9 |     219 | keep                        |
| `.vscode/settings.json`                                                                        | text   |    12 |     364 | keep                        |
| `AGENTS.md`                                                                                    | text   |    76 |    7711 | docs-only (Wave 0, updated) |
| `README.md`                                                                                    | text   |   127 |    7815 | docs-only (Wave 0, updated) |
| `backend/Dockerfile`                                                                           | text   |    39 |    1662 | keep                        |
| `backend/README.md`                                                                            | text   |   115 |    9754 | docs-only (Wave 0, updated) |
| `backend/alembic.ini`                                                                          | text   |    36 |     533 | keep                        |
| `backend/alembic/env.py`                                                                       | text   |    57 |    1561 | keep                        |
| `backend/alembic/versions/0001_jarvis_v11_additive.py`                                         | text   |   136 |    4586 | keep                        |
| `backend/alembic/versions/0002_jarvis_assistant_name.py`                                       | text   |    33 |     666 | keep                        |
| `backend/alembic/versions/0003_jarvis_v12_m1_browser_glassbox.py`                              | text   |    47 |    1144 | keep                        |
| `backend/alembic/versions/0004_jarvis_v12_m3_onboarding_preferences.py`                        | text   |    76 |    2835 | keep                        |
| `backend/alembic/versions/0005_jarvis_v12_m4_multitenant_rls.py`                               | text   |   254 |   11244 | keep                        |
| `backend/alembic/versions/0006_platform_plane.py`                                              | text   |   321 |   13224 | keep                        |
| `backend/alembic/versions/0007_telegram_links.py`                                              | text   |    98 |    3618 | keep                        |
| `backend/alembic/versions/0008_billing_ledger.py`                                              | text   |   170 |    6973 | keep                        |
| `backend/alembic/versions/0009_support_telemetry.py`                                           | text   |   104 |    3688 | keep                        |
| `backend/alembic/versions/0010_jarvis_v13_agentic_os.py`                                       | text   |   156 |    6065 | keep                        |
| `backend/alembic/versions/0011_jarvis_v14_agentic_os.py`                                       | text   |    92 |    2948 | keep                        |
| `backend/alembic/versions/0012_jarvis_v15_flagship_os.py`                                      | text   |   149 |    5864 | keep                        |
| `backend/alembic/versions/0013_neural_core_telemetry.py`                                       | text   |    69 |    2349 | keep                        |
| `backend/alembic/versions/0014_jarvis_v16_multiagent_vault.py`                                 | text   |   213 |    9052 | keep                        |
| `backend/alembic/versions/0015_jarvis_chat_sessions.py`                                        | text   |    52 |    1692 | keep                        |
| `backend/alembic/versions/0016_jarvis_complete_platform.py`                                    | text   |   207 |    9628 | keep                        |
| `backend/alembic/versions/0017_add_version_to_candidate_apply_profile.py`                      | text   |    26 |     560 | keep                        |
| `backend/alembic/versions/0018_approval_receipts.py`                                           | text   |    20 |     421 | keep                        |
| `backend/alembic/versions/0019_repair_candidate_profile.py`                                    | text   |    49 |    2097 | keep                        |
| `backend/alembic/versions/0020_jarvis_dependable_assistant.py`                                 | text   |   134 |    6030 | keep                        |
| `backend/alembic/versions/0021_v16_wave1_isolation_approvals_listening_tasks.py`               | text   |   990 |   44208 | keep                        |
| `backend/alembic/versions/0022_jarvis_decision.py`                                             | text   |    50 |    1318 | keep                        |
| `backend/alembic/versions/0023_embedding_health.py`                                            | text   |    29 |     948 | keep                        |
| `backend/alembic/versions/0024_task_dependencies.py`                                           | text   |    30 |    1061 | keep                        |
| `backend/alembic/versions/0025_drop_persona_single_active.py`                                  | text   |    29 |     678 | keep                        |
| `backend/app/__init__.py`                                                                      | text   |     1 |      50 | keep                        |
| `backend/app/api/__init__.py`                                                                  | text   |     1 |      33 | keep                        |
| `backend/app/api/audio_input.py`                                                               | text   |    35 |    1287 | keep                        |
| `backend/app/api/auth.py`                                                                      | text   |   737 |   26191 | keep                        |
| `backend/app/api/brain.py`                                                                     | text   |    12 |     411 | keep                        |
| `backend/app/api/brain_routes/__init__.py`                                                     | text   |     1 |      33 | keep                        |
| `backend/app/api/brain_routes/graph.py`                                                        | text   |   694 |   24827 | keep                        |
| `backend/app/api/brain_routes/memories.py`                                                     | text   |   427 |   14004 | keep                        |
| `backend/app/api/browser.py`                                                                   | text   |   177 |    6745 | keep                        |
| `backend/app/api/browser_routes/__init__.py`                                                   | text   |     1 |      35 | keep                        |
| `backend/app/api/browser_routes/chats.py`                                                      | text   |   316 |   10045 | keep                        |
| `backend/app/api/browser_routes/configuration.py`                                              | text   |   245 |    6956 | keep                        |
| `backend/app/api/browser_routes/connections.py`                                                | text   |   149 |    4272 | keep                        |
| `backend/app/api/browser_routes/controls.py`                                                   | text   |   129 |    3798 | keep                        |
| `backend/app/api/browser_routes/jobs.py`                                                       | text   |   153 |    4726 | keep                        |
| `backend/app/api/browser_routes/profile.py`                                                    | text   |   139 |    4822 | keep                        |
| `backend/app/api/browser_routes/sessions.py`                                                   | text   |   179 |    5208 | keep                        |
| `backend/app/api/browser_routes/shared.py`                                                     | text   |    13 |     242 | keep                        |
| `backend/app/api/browser_routes/stream.py`                                                     | text   |   185 |    6146 | keep                        |
| `backend/app/api/cms.py`                                                                       | text   |    20 |     727 | keep                        |
| `backend/app/api/cms_routes/__init__.py`                                                       | text   |     1 |      31 | keep                        |
| `backend/app/api/cms_routes/content.py`                                                        | text   |    67 |    2397 | keep                        |
| `backend/app/api/cms_routes/experience.py`                                                     | text   |   150 |    4576 | keep                        |
| `backend/app/api/cms_routes/projects.py`                                                       | text   |   169 |    5391 | keep                        |
| `backend/app/api/cms_routes/resume.py`                                                         | text   |   219 |    6926 | keep                        |
| `backend/app/api/cms_routes/shared.py`                                                         | text   |    13 |     230 | keep                        |
| `backend/app/api/cms_routes/skills.py`                                                         | text   |   198 |    5740 | keep                        |
| `backend/app/api/dependencies.py`                                                              | text   |    13 |     464 | keep                        |
| `backend/app/api/health.py`                                                                    | text   |    53 |    1466 | keep                        |
| `backend/app/api/jarvis.py`                                                                    | text   |    32 |    1460 | keep                        |
| `backend/app/api/jarvis_routes/__init__.py`                                                    | text   |     1 |      34 | keep                        |
| `backend/app/api/jarvis_routes/artifacts.py`                                                   | text   |   192 |    5805 | keep                        |
| `backend/app/api/jarvis_routes/briefing.py`                                                    | text   |    49 |    1492 | keep                        |
| `backend/app/api/jarvis_routes/chats.py`                                                       | text   |   351 |   12081 | keep                        |
| `backend/app/api/jarvis_routes/mail.py`                                                        | text   |   139 |    5313 | keep                        |
| `backend/app/api/jarvis_routes/media.py`                                                       | text   |    86 |    2589 | keep                        |
| `backend/app/api/jarvis_routes/preferences.py`                                                 | text   |   258 |    9620 | keep                        |
| `backend/app/api/jarvis_routes/proposals.py`                                                   | text   |   147 |    4749 | keep                        |
| `backend/app/api/jarvis_routes/runs.py`                                                        | text   |   665 |   24109 | keep                        |
| `backend/app/api/jarvis_routes/skills.py`                                                      | text   |   236 |    7390 | keep                        |
| `backend/app/api/jarvis_routes/swarms.py`                                                      | text   |   119 |    4214 | keep                        |
| `backend/app/api/jarvis_routes/today.py`                                                       | text   |   484 |   17363 | keep                        |
| `backend/app/api/jarvis_routes/workspace.py`                                                   | text   |   160 |    5660 | keep                        |
| `backend/app/api/life_os.py`                                                                   | text   |    20 |     882 | keep                        |
| `backend/app/api/life_os_routes/__init__.py`                                                   | text   |     1 |      35 | keep                        |
| `backend/app/api/life_os_routes/errors.py`                                                     | text   |    46 |    1735 | keep                        |
| `backend/app/api/life_os_routes/finance.py`                                                    | text   |   403 |   11991 | keep                        |
| `backend/app/api/life_os_routes/habits.py`                                                     | text   |   294 |    8730 | keep                        |
| `backend/app/api/life_os_routes/planning.py`                                                   | text   |   439 |   12965 | keep                        |
| `backend/app/api/life_os_routes/schedules.py`                                                  | text   |   453 |   14008 | keep                        |
| `backend/app/api/life_os_routes/tasks.py`                                                      | text   |   432 |   13763 | keep                        |
| `backend/app/api/obsidian.py`                                                                  | text   |   297 |    9426 | keep                        |
| `backend/app/api/personal_chrome.py`                                                           | text   |   178 |    7474 | extend (Wave 3)             |
| `backend/app/api/portfolio.py`                                                                 | text   |   229 |    6123 | keep                        |
| `backend/app/api/qa_workspace.py`                                                              | text   |   244 |    8803 | keep                        |
| `backend/app/api/recruiter.py`                                                                 | text   |   268 |    9713 | keep                        |
| `backend/app/api/resume.py`                                                                    | text   |    68 |    2000 | keep                        |
| `backend/app/api/settings.py`                                                                  | text   |   476 |   17946 | keep                        |
| `backend/app/api/telegram.py`                                                                  | text   |   325 |   12361 | keep                        |
| `backend/app/api/unified_voice.py`                                                             | text   |   841 |   31678 | keep                        |
| `backend/app/api/voice.py`                                                                     | text   |   392 |   13914 | keep                        |
| `backend/app/browser/__init__.py`                                                              | text   |     9 |     312 | keep                        |
| `backend/app/browser/application.py`                                                           | text   |   110 |    4158 | keep                        |
| `backend/app/browser/copilot.py`                                                               | text   |  1498 |   57043 | keep                        |
| `backend/app/browser/live_media.py`                                                            | text   |   267 |    8774 | keep                        |
| `backend/app/browser/local_runner.py`                                                          | text   |  1180 |   51096 | keep                        |
| `backend/app/browser/providers.py`                                                             | text   |   557 |   23874 | keep                        |
| `backend/app/browser/session_manager.py`                                                       | text   |   668 |   23251 | keep                        |
| `backend/app/browser/worker.py`                                                                | text   |   185 |    6530 | keep                        |
| `backend/app/core/__init__.py`                                                                 | text   |     1 |      76 | keep                        |
| `backend/app/core/auth.py`                                                                     | text   |   226 |    7709 | keep                        |
| `backend/app/core/config.py`                                                                   | text   |   206 |    8023 | hardened (Wave 0 §3.1)      |
| `backend/app/core/redaction.py`                                                                | text   |    63 |    2219 | keep                        |
| `backend/app/core/request_middleware.py`                                                       | text   |    45 |    1367 | keep                        |
| `backend/app/core/security.py`                                                                 | text   |   416 |   13166 | keep                        |
| `backend/app/core/storage_guard.py`                                                            | text   |   471 |   17392 | keep                        |
| `backend/app/core/test_window.py`                                                              | text   |    73 |    2395 | keep                        |
| `backend/app/core/utils.py`                                                                    | text   |   378 |   13475 | keep                        |
| `backend/app/db/__init__.py`                                                                   | text   |     1 |      82 | keep                        |
| `backend/app/db/models/__init__.py`                                                            | text   |   123 |    2645 | keep                        |
| `backend/app/db/models/base.py`                                                                | text   |    78 |    2246 | keep                        |
| `backend/app/db/models/cms.py`                                                                 | text   |   159 |    7199 | keep                        |
| `backend/app/db/models/jarvis.py`                                                              | text   |  1087 |   50664 | keep                        |
| `backend/app/db/models/life_os.py`                                                             | text   |   555 |   24809 | keep                        |
| `backend/app/db/models/obsidian.py`                                                            | text   |    65 |    2641 | keep                        |
| `backend/app/db/models/platform.py`                                                            | text   |   254 |   10901 | keep                        |
| `backend/app/db/models/settings.py`                                                            | text   |    33 |     845 | keep                        |
| `backend/app/db/models/skills_artifacts.py`                                                    | text   |   148 |    7050 | keep                        |
| `backend/app/db/models/workflow.py`                                                            | text   |   311 |   14274 | keep                        |
| `backend/app/db/neon_sync.py`                                                                  | text   |   483 |   16467 | keep                        |
| `backend/app/db/session.py`                                                                    | text   |   242 |    8461 | keep                        |
| `backend/app/main.py`                                                                          | text   |   393 |   14293 | keep                        |
| `backend/app/obsidian/__init__.py`                                                             | text   |     1 |      94 | keep                        |
| `backend/app/obsidian/mcp_server.py`                                                           | text   |    94 |    2920 | keep                        |
| `backend/app/obsidian/router_index.py`                                                         | text   |   165 |    4701 | extend (Wave 2)             |
| `backend/app/obsidian/vault_service.py`                                                        | text   |   391 |   13071 | keep                        |
| `backend/app/obsidian/vault_watcher.py`                                                        | text   |   415 |   14694 | keep                        |
| `backend/app/obsidian/wiki_compiler.py`                                                        | text   |    76 |    2603 | keep                        |
| `backend/app/owner_main.py`                                                                    | text   |    31 |     860 | keep                        |
| `backend/app/rag/__init__.py`                                                                  | text   |     1 |      81 | keep                        |
| `backend/app/rag/backfill.py`                                                                  | text   |    74 |    2718 | keep                        |
| `backend/app/rag/hybrid_retriever.py`                                                          | text   |   232 |    8849 | keep                        |
| `backend/app/rag/memory_compactor.py`                                                          | text   |   133 |    4479 | keep                        |
| `backend/app/rag/memory_service.py`                                                            | text   |  1602 |   59685 | keep                        |
| `backend/app/rag/session_memory.py`                                                            | text   |   269 |   10057 | keep                        |
| `backend/app/services/__init__.py`                                                             | text   |     1 |      60 | keep                        |
| `backend/app/services/agent_registry.py`                                                       | text   |   342 |   10248 | keep                        |
| `backend/app/services/assistant_requests.py`                                                   | text   |   253 |   10541 | keep                        |
| `backend/app/services/ats_sources.py`                                                          | text   |   111 |    4479 | keep                        |
| `backend/app/services/b2_storage.py`                                                           | text   |   145 |    4274 | keep                        |
| `backend/app/services/background_agents.py`                                                    | text   |   939 |   36136 | keep                        |
| `backend/app/services/calendar_mutations.py`                                                   | text   |   297 |   10419 | keep                        |
| `backend/app/services/candidate_profile.py`                                                    | text   |   136 |    5282 | keep                        |
| `backend/app/services/career_resume.py`                                                        | text   |   109 |    4717 | keep                        |
| `backend/app/services/data_delete.py`                                                          | text   |   465 |   17718 | keep                        |
| `backend/app/services/datetime_parser.py`                                                      | text   |   411 |   14150 | keep                        |
| `backend/app/services/decision/__init__.py`                                                    | text   |    16 |     456 | keep                        |
| `backend/app/services/decision/_serialize.py`                                                  | text   |    54 |    1808 | keep                        |
| `backend/app/services/decision/deterministic.py`                                               | text   |   137 |    5851 | keep                        |
| `backend/app/services/decision/engine.py`                                                      | text   |   427 |   16448 | keep                        |
| `backend/app/services/decision/gemini.py`                                                      | text   |   105 |    3833 | keep                        |
| `backend/app/services/decision/groq_structured.py`                                             | text   |   164 |    5893 | keep                        |
| `backend/app/services/decision/nvidia.py`                                                      | text   |    82 |    2734 | keep                        |
| `backend/app/services/decision/openrouter.py`                                                  | text   |    87 |    3021 | keep                        |
| `backend/app/services/decision/provider.py`                                                    | text   |    26 |     742 | keep                        |
| `backend/app/services/decision/questions.py`                                                   | text   |   175 |    6642 | keep                        |
| `backend/app/services/decision/redact.py`                                                      | text   |    46 |    1445 | keep                        |
| `backend/app/services/decision/telemetry.py`                                                   | text   |    81 |    3014 | keep                        |
| `backend/app/services/decision/types.py`                                                       | text   |   128 |    3999 | keep                        |
| `backend/app/services/entitlements.py`                                                         | text   |    58 |    1622 | keep                        |
| `backend/app/services/gmail_delivery.py`                                                       | text   |   137 |    4666 | keep                        |
| `backend/app/services/gmail_monitor.py`                                                        | text   |   638 |   24312 | keep                        |
| `backend/app/services/job_workflow.py`                                                         | text   |   694 |   25928 | keep                        |
| `backend/app/services/life_os_crud.py`                                                         | text   |  1249 |   46329 | keep                        |
| `backend/app/services/life_os_goals.py`                                                        | text   |   492 |   17469 | keep                        |
| `backend/app/services/llm_router.py`                                                           | text   |  1297 |   48789 | extend (Wave 5)             |
| `backend/app/services/mailbox.py`                                                              | text   |   166 |    5729 | keep                        |
| `backend/app/services/media_controller.py`                                                     | text   |   467 |   16903 | keep                        |
| `backend/app/services/neural/__init__.py`                                                      | text   |     1 |      40 | keep                        |
| `backend/app/services/neural/cancellation.py`                                                  | text   |    33 |    1083 | keep                        |
| `backend/app/services/neural/cashflow.py`                                                      | text   |   234 |    8464 | keep                        |
| `backend/app/services/neural/context_assembler.py`                                             | text   |   328 |   13456 | keep                        |
| `backend/app/services/neural/intent.py`                                                        | text   |   857 |   33822 | keep                        |
| `backend/app/services/neural/listening.py`                                                     | text   |   949 |   34323 | keep                        |
| `backend/app/services/neural/projection.py`                                                    | text   |   280 |   10764 | keep                        |
| `backend/app/services/neural/replies.py`                                                       | text   |   310 |   14496 | keep                        |
| `backend/app/services/neural/routing.py`                                                       | text   |   442 |   16325 | keep                        |
| `backend/app/services/neural/turn_decision.py`                                                 | text   |   400 |   15167 | keep                        |
| `backend/app/services/neural/verification.py`                                                  | text   |   349 |   13389 | keep                        |
| `backend/app/services/obsidian_tools.py`                                                       | text   |   313 |   10494 | keep                        |
| `backend/app/services/orchestrator.py`                                                         | text   |  4038 |  170023 | extend (Wave 1)             |
| `backend/app/services/proactive_assistant.py`                                                  | text   |   672 |   23439 | keep                        |
| `backend/app/services/proposal_lock.py`                                                        | text   |    21 |     857 | keep                        |
| `backend/app/services/qa_integrations.py`                                                      | text   |   263 |    9439 | keep                        |
| `backend/app/services/research_archive.py`                                                     | text   |    85 |    3043 | keep                        |
| `backend/app/services/research_router.py`                                                      | text   |   798 |   27210 | keep                        |
| `backend/app/services/research_tools.py`                                                       | text   |  1293 |   47468 | keep                        |
| `backend/app/services/resume_service.py`                                                       | text   |   391 |   15548 | keep                        |
| `backend/app/services/secrets.py`                                                              | text   |   851 |   29789 | keep                        |
| `backend/app/services/session_context.py`                                                      | text   |   355 |   11802 | keep                        |
| `backend/app/services/skill_architect.py`                                                      | text   |   231 |    8101 | extend (Wave 2)             |
| `backend/app/services/skill_run_guards.py`                                                     | text   |   344 |   12108 | extend (Wave 1)             |
| `backend/app/services/swarm/__init__.py`                                                       | text   |     6 |     211 | keep                        |
| `backend/app/services/swarm/assigner.py`                                                       | text   |    80 |    2947 | keep                        |
| `backend/app/services/swarm/gate.py`                                                           | text   |   148 |    4801 | keep                        |
| `backend/app/services/swarm/planner.py`                                                        | text   |   180 |    6187 | keep                        |
| `backend/app/services/swarm/runner.py`                                                         | text   |   638 |   26458 | extend (Wave 1)             |
| `backend/app/services/swarm/store.py`                                                          | text   |   182 |    6301 | keep                        |
| `backend/app/services/swarm/synthesizer.py`                                                    | text   |    60 |    2078 | keep                        |
| `backend/app/services/swarm/types.py`                                                          | text   |   145 |    3573 | keep                        |
| `backend/app/services/task_context.py`                                                         | text   |   318 |   12707 | keep                        |
| `backend/app/services/telemetry_bus.py`                                                        | text   |   451 |   14969 | extend (Wave 1)             |
| `backend/app/services/today_metrics.py`                                                        | text   |    51 |    2248 | keep                        |
| `backend/app/services/tool_registry.py`                                                        | text   |   540 |   19811 | keep                        |
| `backend/app/services/voice/__init__.py`                                                       | text   |    53 |    1340 | keep                        |
| `backend/app/services/voice/base.py`                                                           | text   |   326 |   10987 | keep                        |
| `backend/app/services/voice/providers/__init__.py`                                             | text   |    21 |     816 | keep                        |
| `backend/app/services/voice/providers/azure.py`                                                | text   |   162 |    5461 | keep                        |
| `backend/app/services/voice/providers/cartesia.py`                                             | text   |    64 |    2539 | keep                        |
| `backend/app/services/voice/providers/edge.py`                                                 | text   |   130 |    4666 | keep                        |
| `backend/app/services/voice/providers/elevenlabs.py`                                           | text   |   686 |   25635 | keep                        |
| `backend/app/services/voice/providers/fish_audio.py`                                           | text   |   518 |   19850 | keep                        |
| `backend/app/services/voice/providers/google_tts.py`                                           | text   |   161 |    5412 | keep                        |
| `backend/app/services/voice/providers/murf.py`                                                 | text   |   290 |   10732 | keep                        |
| `backend/app/services/voice/providers/openai_tts.py`                                           | text   |   187 |    6442 | keep                        |
| `backend/app/services/voice/registry.py`                                                       | text   |   356 |   14413 | keep                        |
| `backend/app/services/voice/service.py`                                                        | text   |  1114 |   45095 | keep                        |
| `backend/app/services/voice/speech_locale.py`                                                  | text   |   168 |    5152 | keep                        |
| `backend/app/services/voice/stt.py`                                                            | text   |   499 |   19558 | keep                        |
| `backend/app/services/voice/types.py`                                                          | text   |   547 |   17486 | keep                        |
| `backend/app/services/workspace_actions.py`                                                    | text   |   426 |   16824 | keep                        |
| `backend/pyproject.toml`                                                                       | text   |    62 |    1375 | hardened (Wave 0 §3.1)      |
| `backend/scripts/run_decision_benchmark.py`                                                    | text   |    51 |    1707 | keep                        |
| `backend/tests/__init__.py`                                                                    | text   |     1 |      45 | keep                        |
| `backend/tests/evals/decision_benchmark.json`                                                  | text   |    68 |    2071 | keep                        |
| `backend/tests/evals/test_recall.py`                                                           | text   |    46 |    1889 | extend (Wave 1)             |
| `backend/tests/evals/test_swarm_vs_single.py`                                                  | text   |    63 |    2230 | extend (Wave 1)             |
| `backend/tests/fakes.py`                                                                       | text   |   188 |    5983 | keep                        |
| `backend/tests/test_adaptive_routing.py`                                                       | text   |   412 |   14363 | keep                        |
| `backend/tests/test_approval_postgres.py`                                                      | text   |   158 |    6980 | keep                        |
| `backend/tests/test_assistant_requests.py`                                                     | text   |   138 |    5769 | keep                        |
| `backend/tests/test_auth_sso.py`                                                               | text   |   222 |    8204 | keep                        |
| `backend/tests/test_auth_workspace.py`                                                         | text   |   141 |    4876 | keep                        |
| `backend/tests/test_background_agents.py`                                                      | text   |   173 |    6414 | keep                        |
| `backend/tests/test_browser_copilot.py`                                                        | text   |   487 |   18221 | keep                        |
| `backend/tests/test_career_connectors.py`                                                      | text   |   134 |    5380 | keep                        |
| `backend/tests/test_crud_json_dump.py`                                                         | text   |   221 |    7476 | keep                        |
| `backend/tests/test_daily_brief_sources.py`                                                    | text   |   137 |    4524 | keep                        |
| `backend/tests/test_data_delete.py`                                                            | text   |   158 |    4892 | keep                        |
| `backend/tests/test_dec23_regressions.py`                                                      | text   |   148 |    5073 | keep                        |
| `backend/tests/test_decision_intelligence.py`                                                  | text   |   201 |    6382 | keep                        |
| `backend/tests/test_dependable_assistant.py`                                                   | text   |   812 |   32359 | keep                        |
| `backend/tests/test_fast_tool_calling.py`                                                      | text   |   704 |   25413 | keep                        |
| `backend/tests/test_file_window.py`                                                            | text   |   330 |   11725 | keep                        |
| `backend/tests/test_health.py`                                                                 | text   |    53 |    1638 | keep                        |
| `backend/tests/test_honesty_guard.py`                                                          | text   |    54 |    1901 | keep                        |
| `backend/tests/test_intelligence_core.py`                                                      | text   |   708 |   28519 | keep                        |
| `backend/tests/test_intelligence_workflows.py`                                                 | text   |   342 |   14204 | keep                        |
| `backend/tests/test_jarvis_complete_features.py`                                               | text   |   721 |   28061 | keep                        |
| `backend/tests/test_jarvis_postgres.py`                                                        | text   |   421 |   19338 | keep                        |
| `backend/tests/test_life_os_rls_writes.py`                                                     | text   |   269 |    9413 | keep                        |
| `backend/tests/test_listening_42a.py`                                                          | text   |  1966 |   67836 | keep                        |
| `backend/tests/test_live_media.py`                                                             | text   |   206 |    6085 | keep                        |
| `backend/tests/test_live_quality_eval.py`                                                      | text   |    68 |    2726 | keep                        |
| `backend/tests/test_memory_pause_vault_read.py`                                                | text   |    12 |     542 | keep                        |
| `backend/tests/test_neural_core_and_brain.py`                                                  | text   |   365 |   12497 | keep                        |
| `backend/tests/test_obsidian_save_and_firecrawl.py`                                            | text   |   315 |   12070 | keep                        |
| `backend/tests/test_personal_chrome.py`                                                        | text   |    71 |    2992 | keep                        |
| `backend/tests/test_places_lookup_intent.py`                                                   | text   |    16 |     637 | keep                        |
| `backend/tests/test_provider_secret_scope.py`                                                  | text   |    53 |    1844 | keep                        |
| `backend/tests/test_qa_login.py`                                                               | text   |    95 |    3506 | keep                        |
| `backend/tests/test_rag_session_memory.py`                                                     | text   |    47 |    1632 | keep                        |
| `backend/tests/test_read_only_prohibitions.py`                                                 | text   |    10 |     422 | keep                        |
| `backend/tests/test_reliability.py`                                                            | text   |   205 |    8370 | keep                        |
| `backend/tests/test_research_archive_postgres.py`                                              | text   |    67 |    2677 | keep                        |
| `backend/tests/test_run_cancellation.py`                                                       | text   |    96 |    3218 | keep                        |
| `backend/tests/test_secret_env_catalog.py`                                                     | text   |    37 |    1532 | hardened (Wave 0 §3.1)      |
| `backend/tests/test_skill_firecrawl_instruction.py`                                            | text   |    47 |    1883 | keep                        |
| `backend/tests/test_swarm.py`                                                                  | text   |   201 |    6903 | keep                        |
| `backend/tests/test_swarm_readonly_tools.py`                                                   | text   |   305 |    9274 | keep                        |
| `backend/tests/test_task_socket.py`                                                            | text   |    80 |    3620 | keep                        |
| `backend/tests/test_today_metrics.py`                                                          | text   |    47 |    2436 | keep                        |
| `backend/tests/test_tool_slice_reads.py`                                                       | text   |    37 |    1344 | keep                        |
| `backend/tests/test_v16_features.py`                                                           | text   |   371 |   14186 | keep                        |
| `backend/tests/test_v16_schema_0021.py`                                                        | text   |   696 |   29426 | keep                        |
| `backend/tests/test_v17.py`                                                                    | text   |   214 |    8090 | keep                        |
| `backend/tests/test_voice_providers.py`                                                        | text   |  1018 |   38904 | keep                        |
| `backend/tests/test_w1_delegation_42.py`                                                       | text   |   417 |   15665 | keep                        |
| `backend/tests/test_workspace_changes.py`                                                      | text   |   218 |    8106 | keep                        |
| `backend/uv.lock`                                                                              | text   |  3416 |  770324 | keep                        |
| `docker-compose.dev.yml`                                                                       | text   |    24 |     641 | keep                        |
| `docker-compose.local.yml`                                                                     | text   |    55 |    1457 | keep                        |
| `docker-compose.staging.yml`                                                                   | text   |   178 |    4954 | keep                        |
| `docker-compose.yml`                                                                           | text   |   252 |    7128 | keep                        |
| `docs/DOCUMENTATION-INDEX.md`                                                                  | text   |    52 |    5919 | docs-only (Wave 0, updated) |
| `docs/Divyesh Bakaraniya – Full-Stack & AI Engineer.html`                                      | text   |  1249 | 3700052 | keep                        |
| `docs/Divyesh_Resume-2.pdf`                                                                    | binary |     — |  124176 | keep                        |
| `docs/JARVIS v13 — Three-Plane SaaS, Owner HQ & Multi-Tenant Telegram (PRD + System De.md`     | text   |   744 |   87069 | keep                        |
| `docs/JARVIS-DATABASE-MIGRATIONS.md`                                                           | text   |    53 |    2931 | keep                        |
| `docs/JARVIS-HANDOVER.md`                                                                      | text   |   130 |    7887 | keep                        |
| `docs/JARVIS-IMPLEMENTATION-TRACKER.md`                                                        | text   |   596 |   19443 | keep                        |
| `docs/JARVIS-Implementation-Plan.md`                                                           | text   |   617 |   21611 | keep                        |
| `docs/browser-live-video.md`                                                                   | text   |    15 |    2901 | keep                        |
| `docs/jarvis-adaptive-routing.md`                                                              | text   |    40 |    4540 | keep                        |
| `docs/jarvis-decision-intelligence.md`                                                         | text   |    50 |    3366 | docs-only (Wave 0, updated) |
| `docs/jarvis-evidence/admin-after.png`                                                         | binary |     — |   59316 | keep                        |
| `docs/jarvis-evidence/admin-before.png`                                                        | binary |     — |   61802 | keep                        |
| `docs/jarvis-evidence/browser390.png`                                                          | binary |     — |   50270 | keep                        |
| `docs/jarvis-evidence/chat390.png`                                                             | binary |     — |   46309 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/README.md`                                            | text   |    23 |    2596 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/brain-facts-1440.png`                                 | binary |     — |   86657 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/chat-1440-agents.png`                                 | binary |     — |  239816 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/chat-1440-collapsed.png`                              | binary |     — |  117069 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/chat-1440-error-recovery.png`                         | binary |     — |  115905 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/chat-1440-expanded.png`                               | binary |     — |  227147 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/chat-360.png`                                         | binary |     — |   51608 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/chat-390.png`                                         | binary |     — |   59425 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/chat-768.png`                                         | binary |     — |  108592 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/metrics.json`                                         | text   |    53 |    1003 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/today-1440.png`                                       | binary |     — |  535078 | keep                        |
| `docs/jarvis-evidence/dependable-upgrade/today-390.png`                                        | binary |     — |  179209 | keep                        |
| `docs/jarvis-evidence/inventory.md`                                                            | text   |   167 |   13803 | keep                        |
| `docs/jarvis-evidence/life-os-after.png`                                                       | binary |     — |   46090 | keep                        |
| `docs/jarvis-evidence/life-os-before.png`                                                      | binary |     — |   45714 | keep                        |
| `docs/jarvis-evidence/obsidian-after.png`                                                      | binary |     — |   52015 | keep                        |
| `docs/jarvis-evidence/obsidian-before.png`                                                     | binary |     — |   49307 | keep                        |
| `docs/jarvis-evidence/settings-after.png`                                                      | binary |     — |   67358 | keep                        |
| `docs/jarvis-evidence/settings-before.png`                                                     | binary |     — |   67358 | keep                        |
| `docs/jarvis-evidence/smoke.txt`                                                               | text   |    19 |    1763 | keep                        |
| `docs/jarvis-evidence/today1440.png`                                                           | binary |     — |  250280 | keep                        |
| `docs/jarvis-evidence/today390.png`                                                            | binary |     — |   90597 | keep                        |
| `docs/jarvis-evidence/verify.txt`                                                              | text   |   119 |    3220 | keep                        |
| `docs/jarvis-implementation-status.md`                                                         | text   |    77 |   17336 | keep                        |
| `docs/jarvis-intelligence-core-tracker.md`                                                     | text   |    75 |   12083 | docs-only (Wave 0, updated) |
| `docs/jarvis-prd.md`                                                                           | text   |   188 |   41438 | keep                        |
| `docs/jarvis-system-design.md`                                                                 | text   |  1233 |  194040 | docs-only (Wave 0, updated) |
| `docs/jarvis-test-window.md`                                                                   | text   |    41 |    5886 | keep                        |
| `docs/jarvis-v11-prd.md`                                                                       | text   |   377 |   52514 | keep                        |
| `docs/jarvis-v11.1-google-sso-onboarding-prd.md`                                               | text   |   247 |   25585 | keep                        |
| `docs/jarvis-v12-prd.md`                                                                       | text   |   381 |   57752 | keep                        |
| `docs/jarvis-v13-agentic-os-prd.md`                                                            | text   |   379 |   43709 | keep                        |
| `docs/jarvis-v14-agentic-os-prd.md`                                                            | text   |    55 |    6801 | keep                        |
| `docs/jarvis-v15-flagship-os-prd.md`                                                           | text   |    83 |    7446 | keep                        |
| `docs/jarvis-v15.1-hud-and-browser-fix-prd.md`                                                 | text   |    55 |    8118 | keep                        |
| `docs/jarvis-v17-review.md`                                                                    | text   |    46 |   17749 | keep                        |
| `docs/jarvis-v5-prd.md`                                                                        | text   |   330 |   37988 | keep                        |
| `docs/jarvis-v6-prd.md`                                                                        | text   |   286 |   25630 | keep                        |
| `docs/jarvis-v7-prd.md`                                                                        | text   |   427 |   29227 | keep                        |
| `docs/jarvis-v8-prd.md`                                                                        | text   |   260 |   30472 | keep                        |
| `docs/jarvis-v9.1-addendum-a.md`                                                               | text   |   107 |   14742 | keep                        |
| `docs/neon-singapore-cutover.md`                                                               | text   |    78 |    2965 | keep                        |
| `docs/personal-chrome.md`                                                                      | text   |    38 |    3667 | keep                        |
| `docs/superpowers/plans/2026-12-09-jarvis-v12-m1-glassbox-browser-plan.md`                     | text   |   172 |   14310 | keep                        |
| `docs/superpowers/plans/2026-12-09-jarvis-v12-m2-approvals-voice-plan.md`                      | text   |    34 |    3171 | keep                        |
| `docs/superpowers/plans/2026-12-09-jarvis-v12-m4-multitenant-billing-plan.md`                  | text   |    25 |    3373 | keep                        |
| `docs/superpowers/specs/2026-12-09-jarvis-v12-m1-glassbox-browser-design.md`                   | text   |   216 |   28665 | keep                        |
| `docs/superpowers/specs/2026-12-09-jarvis-v12-m2-approvals-voice-design.md`                    | text   |    83 |    7734 | keep                        |
| `docs/superpowers/specs/2026-12-09-jarvis-v12-m4-multitenant-billing-design.md`                | text   |    77 |    6800 | keep                        |
| `docs/two-host-production-layout.md`                                                           | text   |    60 |    5378 | keep                        |
| `docs/workspace-architecture.md`                                                               | text   |    39 |    6238 | keep                        |
| `eslint.config.mjs`                                                                            | text   |    58 |    1711 | keep                        |
| `extension/personal-chrome/bridge.mjs`                                                         | text   |    94 |    3259 | extend (Wave 3)             |
| `extension/personal-chrome/manifest.json`                                                      | text   |    13 |     457 | extend (Wave 3)             |
| `extension/personal-chrome/popup.css`                                                          | text   |   101 |    1463 | extend (Wave 3)             |
| `extension/personal-chrome/popup.html`                                                         | text   |    46 |    1584 | extend (Wave 3)             |
| `extension/personal-chrome/popup.mjs`                                                          | text   |   146 |    4492 | extend (Wave 3)             |
| `extension/personal-chrome/review.mjs`                                                         | text   |   102 |    3212 | extend (Wave 3)             |
| `extension/personal-chrome/worker.mjs`                                                         | text   |   110 |    3504 | extend (Wave 3)             |
| `infra/caddy/Caddyfile`                                                                        | text   |    64 |    1313 | keep                        |
| `infra/cloudflare/setup.md`                                                                    | text   |    63 |    3103 | keep                        |
| `infra/staging/Backend.Dockerfile`                                                             | text   |    39 |    1580 | keep                        |
| `infra/staging/Backend.Dockerfile.dockerignore`                                                | text   |     4 |      50 | keep                        |
| `infra/staging/Caddyfile`                                                                      | text   |    23 |     438 | keep                        |
| `infra/staging/Prisma.Dockerfile`                                                              | text   |     6 |     182 | keep                        |
| `infra/staging/Prisma.Dockerfile.dockerignore`                                                 | text   |    12 |     118 | keep                        |
| `infra/staging/README.md`                                                                      | text   |   136 |    7502 | keep                        |
| `infra/staging/Web.Dockerfile`                                                                 | text   |    35 |    1023 | keep                        |
| `infra/staging/Web.Dockerfile.dockerignore`                                                    | text   |    12 |     118 | keep                        |
| `infra/systemd/jarvis.slice`                                                                   | text   |     9 |     178 | keep                        |
| `infra/web/Dockerfile`                                                                         | text   |    36 |    1087 | keep                        |
| `neon.ts`                                                                                      | text   |    20 |     550 | keep                        |
| `next.config.ts`                                                                               | text   |    53 |    1168 | keep                        |
| `package.json`                                                                                 | text   |   115 |    3859 | keep                        |
| `pnpm-lock.yaml`                                                                               | text   | 11514 |  409571 | keep                        |
| `pnpm-workspace.yaml`                                                                          | text   |     3 |      54 | keep                        |
| `prisma.config.ts`                                                                             | text   |    17 |     456 | keep                        |
| `prisma/migrations/20260323220000_init/migration.sql`                                          | text   |    74 |    2184 | keep                        |
| `prisma/migrations/20260323230000_add_experience/migration.sql`                                | text   |    23 |     712 | keep                        |
| `prisma/migrations/20261124000000_jarvis_phase1/migration.sql`                                 | text   |   162 |    5182 | keep                        |
| `prisma/migrations/20261124010000_jarvis_phase2/migration.sql`                                 | text   |    42 |    1751 | keep                        |
| `prisma/migrations/20261124020000_jarvis_phase3/migration.sql`                                 | text   |    30 |    1157 | keep                        |
| `prisma/migrations/20261124030000_provider_secrets/migration.sql`                              | text   |    23 |     787 | keep                        |
| `prisma/migrations/20261125000000_jarvis_operator/migration.sql`                               | text   |    89 |    3366 | keep                        |
| `prisma/migrations/20261125010000_schedule_window_dispatch/migration.sql`                      | text   |    33 |    1477 | keep                        |
| `prisma/migrations/20261125020000_llm_usage_log_surfaces/migration.sql`                        | text   |     7 |     363 | keep                        |
| `prisma/migrations/20261125030000_jarvis_v2/migration.sql`                                     | text   |    34 |    1281 | keep                        |
| `prisma/migrations/20261125040000_jarvis_murf_voice/migration.sql`                             | text   |    18 |     560 | keep                        |
| `prisma/migrations/20261125100000_jarvis_model_preferences/migration.sql`                      | text   |     2 |      79 | keep                        |
| `prisma/migrations/20261125120000_jarvis_v4_langgraph/migration.sql`                           | text   |    57 |    2487 | keep                        |
| `prisma/migrations/20261125180000_jarvis_notifications_reminders/migration.sql`                | text   |    57 |    2195 | keep                        |
| `prisma/migrations/20261127000000_jarvis_v5_platform/migration.sql`                            | text   |   153 |    5758 | keep                        |
| `prisma/migrations/20261128000000_jarvis_v6_b2_inngest_training/migration.sql`                 | text   |    64 |    2394 | keep                        |
| `prisma/migrations/20261129000000_jarvis_v7_life_os/migration.sql`                             | text   |   273 |    9221 | keep                        |
| `prisma/migrations/20261201000000_jarvis_v8_reliability_workspace_comms/migration.sql`         | text   |    18 |     680 | keep                        |
| `prisma/migrations/20261202000000_jarvis_v9_phase0_reliability/migration.sql`                  | text   |    79 |    2903 | keep                        |
| `prisma/migrations/20261203000000_jarvis_v9_1_addendum_a_browser_places/migration.sql`         | text   |    59 |    2390 | keep                        |
| `prisma/migrations/20261204000000_jarvis_v10_architecture/migration.sql`                       | text   |    92 |    3591 | keep                        |
| `prisma/migrations/20261208000000_google_sso_user_onboarding/migration.sql`                    | text   |    76 |    2528 | keep                        |
| `prisma/migrations/20261208010000_jarvis_assistant_name/migration.sql`                         | text   |    13 |     431 | keep                        |
| `prisma/migrations/20261209000000_jarvis_v12_m1_browser_glassbox/migration.sql`                | text   |     7 |     329 | keep                        |
| `prisma/migrations/20261213000000_jarvis_v13_agentic_os/migration.sql`                         | text   |   123 |    4832 | keep                        |
| `prisma/migrations/20261214000000_jarvis_v14_agentic_os/migration.sql`                         | text   |    43 |    1427 | keep                        |
| `prisma/migrations/20261215000000_jarvis_v15_flagship_os/migration.sql`                        | text   |    78 |    3390 | keep                        |
| `prisma/migrations/20261215120000_jarvis_neural_core_telemetry/migration.sql`                  | text   |    48 |    1859 | keep                        |
| `prisma/migrations/20261215150000_jarvis_v16_multiagent_vault/migration.sql`                   | text   |   180 |    6749 | keep                        |
| `prisma/migrations/20261215180000_jarvis_chat_sessions/migration.sql`                          | text   |    19 |     807 | keep                        |
| `prisma/migrations/20261217000000_jarvis_complete_platform/migration.sql`                      | text   |   136 |    6217 | keep                        |
| `prisma/migrations/20261218000000_candidate_profile_version/migration.sql`                     | text   |     2 |      99 | keep                        |
| `prisma/migrations/20261218010000_approval_receipts/migration.sql`                             | text   |     2 |      80 | keep                        |
| `prisma/migrations/20261219000000_repair_candidate_profile/migration.sql`                      | text   |    31 |    1697 | keep                        |
| `prisma/migrations/20261221000000_jarvis_dependable_assistant/migration.sql`                   | text   |    74 |    3825 | keep                        |
| `prisma/migrations/20261221120000_v16_wave1_isolation_approvals_listening_tasks/migration.sql` | text   |   754 |   33615 | keep                        |
| `prisma/migrations/20261222120000_jarvis_decision_intelligence/migration.sql`                  | text   |    28 |     915 | keep                        |
| `prisma/migrations/20261223000100_embedding_health/migration.sql`                              | text   |     6 |     327 | keep                        |
| `prisma/migrations/20261223000200_task_dependencies/migration.sql`                             | text   |     8 |     552 | keep                        |
| `prisma/migrations/20261223000300_drop_persona_single_active/migration.sql`                    | text   |     1 |      50 | keep                        |
| `prisma/migrations/migration_lock.toml`                                                        | text   |     2 |      64 | keep                        |
| `prisma/schema.prisma`                                                                         | text   |  1312 |   44330 | keep                        |
| `prisma/seed-data.ts`                                                                          | text   |   172 |    5861 | keep                        |
| `prisma/seed.ts`                                                                               | text   |   347 |    9334 | keep                        |
| `public/file.svg`                                                                              | text   |     1 |     391 | keep                        |
| `public/globe.svg`                                                                             | text   |     1 |    1035 | keep                        |
| `public/models/iron-man-mark-85.glb`                                                           | binary |     — | 2746380 | keep                        |
| `public/models/particles-globe.gltf`                                                           | text   |   322 |  867888 | keep                        |
| `public/next.svg`                                                                              | text   |     1 |    1375 | keep                        |
| `public/vercel.svg`                                                                            | text   |     1 |     128 | keep                        |
| `public/window.svg`                                                                            | text   |     1 |     385 | keep                        |
| `scripts/dev-local.mjs`                                                                        | text   |   172 |    3936 | hardened (Wave 0 §3.1)      |
| `scripts/extract-model.mjs`                                                                    | text   |    36 |    1044 | keep                        |
| `scripts/init-qa.py`                                                                           | text   |    28 |     908 | keep                        |
| `scripts/init-vault.sh`                                                                        | text   |    17 |     464 | keep                        |
| `scripts/neon-region-compare.mjs`                                                              | text   |   114 |    2995 | keep                        |
| `scripts/neon-region-copy.mjs`                                                                 | text   |   213 |    6050 | keep                        |
| `scripts/neon-region-tables.mjs`                                                               | text   |    25 |     481 | keep                        |
| `scripts/repair-career-profile.sh`                                                             | text   |    46 |    1694 | keep                        |
| `scripts/verify-backend.sh`                                                                    | text   |    84 |    2212 | keep                        |
| `scripts/verify-db-migrations.sh`                                                              | text   |    69 |    3398 | keep                        |
| `scripts/verify-staging.py`                                                                    | text   |    92 |    3271 | keep                        |
| `src/app/(jarvis)/artifacts/page.tsx`                                                          | text   |    72 |    2289 | keep                        |
| `src/app/(jarvis)/brain/page.tsx`                                                              | text   |    10 |     255 | keep                        |
| `src/app/(jarvis)/browser/page.tsx`                                                            | text   |   219 |    6158 | keep                        |
| `src/app/(jarvis)/browser/test/page.tsx`                                                       | text   |    72 |    2262 | keep                        |
| `src/app/(jarvis)/career/page.tsx`                                                             | text   |     1 |      43 | keep                        |
| `src/app/(jarvis)/chat/page.tsx`                                                               | text   |   151 |    5744 | keep                        |
| `src/app/(jarvis)/layout.tsx`                                                                  | text   |    30 |     786 | keep                        |
| `src/app/(jarvis)/life-os/page.tsx`                                                            | text   |   190 |    5252 | keep                        |
| `src/app/(jarvis)/login/page.tsx`                                                              | text   |    12 |     337 | keep                        |
| `src/app/(jarvis)/mail/page.tsx`                                                               | text   |   404 |   13696 | keep                        |
| `src/app/(jarvis)/obsidian/page.tsx`                                                           | text   |    89 |    3051 | keep                        |
| `src/app/(jarvis)/recruiter/page.tsx`                                                          | text   |    34 |    1202 | keep                        |
| `src/app/(jarvis)/settings/page.tsx`                                                           | text   |    67 |    2649 | keep                        |
| `src/app/(jarvis)/skills/page.tsx`                                                             | text   |    58 |    1841 | keep                        |
| `src/app/(jarvis)/today/page.tsx`                                                              | text   |    10 |     260 | keep                        |
| `src/app/(portfolio)/layout.tsx`                                                               | text   |    20 |     574 | keep                        |
| `src/app/(portfolio)/page.tsx`                                                                 | text   |    30 |    1310 | keep                        |
| `src/app/admin/experience/page.tsx`                                                            | text   |   471 |   15006 | keep                        |
| `src/app/admin/layout.tsx`                                                                     | text   |    77 |    2122 | keep                        |
| `src/app/admin/login/page.tsx`                                                                 | text   |    12 |     351 | keep                        |
| `src/app/admin/page.tsx`                                                                       | text   |   303 |   10514 | keep                        |
| `src/app/admin/projects/page.tsx`                                                              | text   |   417 |   13151 | keep                        |
| `src/app/admin/resume/page.tsx`                                                                | text   |   447 |   15543 | keep                        |
| `src/app/admin/skills/page.tsx`                                                                | text   |   546 |   18664 | keep                        |
| `src/app/api/admin/[...path]/route.ts`                                                         | text   |    49 |    1125 | keep                        |
| `src/app/api/admin/cms/content/merge/route.ts`                                                 | text   |    22 |     628 | keep                        |
| `src/app/api/admin/cms/experience/[id]/route.ts`                                               | text   |    45 |    1208 | keep                        |
| `src/app/api/admin/cms/experience/reorder/route.ts`                                            | text   |    22 |     638 | keep                        |
| `src/app/api/admin/cms/experience/route.ts`                                                    | text   |    36 |    1005 | keep                        |
| `src/app/api/admin/cms/projects/[id]/route.ts`                                                 | text   |    45 |    1198 | keep                        |
| `src/app/api/admin/cms/projects/reorder/route.ts`                                              | text   |    22 |     634 | keep                        |
| `src/app/api/admin/cms/projects/route.ts`                                                      | text   |    36 |    1005 | keep                        |
| `src/app/api/admin/cms/resume/[id]/activate/route.ts`                                          | text   |    21 |     595 | keep                        |
| `src/app/api/admin/cms/resume/[id]/sync/route.ts`                                              | text   |    26 |     737 | keep                        |
| `src/app/api/admin/cms/resume/route.ts`                                                        | text   |    16 |     466 | keep                        |
| `src/app/api/admin/cms/resume/upload/route.ts`                                                 | text   |    19 |     565 | keep                        |
| `src/app/api/admin/cms/skills/groups/[id]/route.ts`                                            | text   |    45 |    1216 | keep                        |
| `src/app/api/admin/cms/skills/groups/route.ts`                                                 | text   |    36 |    1014 | keep                        |
| `src/app/api/admin/cms/skills/marquee/[id]/route.ts`                                           | text   |    45 |    1218 | keep                        |
| `src/app/api/admin/cms/skills/marquee/route.ts`                                                | text   |    36 |    1016 | keep                        |
| `src/app/api/auth/google/callback/route.ts`                                                    | text   |     9 |     266 | keep                        |
| `src/app/api/auth/google/connect-workspace/route.ts`                                           | text   |     9 |     275 | keep                        |
| `src/app/api/auth/google/login/route.ts`                                                       | text   |    20 |     766 | keep                        |
| `src/app/api/auth/login/route.ts`                                                              | text   |    95 |    2649 | keep                        |
| `src/app/api/auth/logout/route.ts`                                                             | text   |    75 |    2383 | keep                        |
| `src/app/api/auth/me/route.ts`                                                                 | text   |     6 |     215 | keep                        |
| `src/app/api/auth/route.ts`                                                                    | text   |    21 |     634 | keep                        |
| `src/app/api/brain/[...path]/route.ts`                                                         | text   |     4 |     162 | keep                        |
| `src/app/api/browser/[...path]/route.ts`                                                       | text   |     4 |     164 | keep                        |
| `src/app/api/health/route.ts`                                                                  | text   |    11 |     321 | keep                        |
| `src/app/api/jarvis/[...path]/route.ts`                                                        | text   |     4 |     163 | keep                        |
| `src/app/api/jarvis/messages/route.ts`                                                         | text   |    46 |    1381 | keep                        |
| `src/app/api/jarvis/skills/route.ts`                                                           | text   |    30 |     920 | keep                        |
| `src/app/api/life-os/[...path]/route.ts`                                                       | text   |     4 |     164 | keep                        |
| `src/app/api/obsidian/[...path]/route.ts`                                                      | text   |     4 |     165 | keep                        |
| `src/app/api/portfolio/route.ts`                                                               | text   |    14 |     359 | keep                        |
| `src/app/api/recruiter/[...path]/route.ts`                                                     | text   |     4 |     166 | keep                        |
| `src/app/api/resume/route.ts`                                                                  | text   |    13 |     441 | keep                        |
| `src/app/api/settings/[...path]/route.ts`                                                      | text   |     4 |     165 | keep                        |
| `src/app/api/settings/route.ts`                                                                | text   |    16 |     405 | keep                        |
| `src/app/api/telegram/[...path]/route.ts`                                                      | text   |     4 |     165 | keep                        |
| `src/app/api/voice/[...path]/route.ts`                                                         | text   |     9 |     271 | keep                        |
| `src/app/favicon.ico`                                                                          | binary |     — |   15086 | keep                        |
| `src/app/globals.css`                                                                          | text   |    73 |    2503 | keep                        |
| `src/app/layout.tsx`                                                                           | text   |    48 |    1324 | keep                        |
| `src/app/u/[username]/page.tsx`                                                                | text   |   184 |    5963 | keep                        |
| `src/components/admin/BehaviorPreferencesMatrix.tsx`                                           | text   |   352 |   11195 | keep                        |
| `src/components/admin/SaasComingSoonDialog.tsx`                                                | text   |   231 |    8075 | keep                        |
| `src/components/admin/admin-listbox-select.tsx`                                                | text   |   286 |    8775 | keep                        |
| `src/components/admin/admin-nav.ts`                                                            | text   |   200 |    4873 | keep                        |
| `src/components/admin/admin-shell.tsx`                                                         | text   |   274 |    9344 | keep                        |
| `src/components/admin/design-specimen-view.tsx`                                                | text   |   181 |    6007 | keep                        |
| `src/components/admin/login-form.tsx`                                                          | text   |   113 |    2891 | keep                        |
| `src/components/admin/logout-button.tsx`                                                       | text   |    56 |    1341 | keep                        |
| `src/components/admin/marquee-preview.tsx`                                                     | text   |    25 |     815 | keep                        |
| `src/components/admin/metric-sparkline.tsx`                                                    | text   |    82 |    2282 | keep                        |
| `src/components/admin/page-header.tsx`                                                         | text   |    60 |    1550 | keep                        |
| `src/components/admin/privacy/PrivacySupportPanel.tsx`                                         | text   |   217 |    6948 | keep                        |
| `src/components/admin/schedules/cron-runs-panel.tsx`                                           | text   |    83 |    3424 | keep                        |
| `src/components/admin/schedules/reminder-dialog-panel.tsx`                                     | text   |   130 |    4851 | keep                        |
| `src/components/admin/schedules/scheduled-jobs-panel.tsx`                                      | text   |   275 |   13309 | keep                        |
| `src/components/admin/schedules/schedules-dashboard.tsx`                                       | text   |   214 |    8346 | keep                        |
| `src/components/admin/schedules/schedules-model.tsx`                                           | text   |   122 |    3007 | keep                        |
| `src/components/admin/schedules/system-jobs-panel.tsx`                                         | text   |   137 |    5913 | keep                        |
| `src/components/admin/schedules/use-schedules-workspace.tsx`                                   | text   |   252 |    7141 | keep                        |
| `src/components/admin/schedules/window-dialog-panel.tsx`                                       | text   |   158 |    5818 | keep                        |
| `src/components/auth/owner-login-page.tsx`                                                     | text   |    49 |    1429 | keep                        |
| `src/components/auth/owner-login.tsx`                                                          | text   |   196 |    6989 | keep                        |
| `src/components/auth/test-window.tsx`                                                          | text   |    39 |    1160 | keep                        |
| `src/components/jarvis/agent-inbox.tsx`                                                        | text   |   286 |    9156 | keep                        |
| `src/components/jarvis/agent-model-bar.tsx`                                                    | text   |   146 |    4515 | keep                        |
| `src/components/jarvis/artifacts/artifact-editor-panel.tsx`                                    | text   |   125 |    4938 | keep                        |
| `src/components/jarvis/artifacts/artifacts-model.tsx`                                          | text   |    29 |     801 | keep                        |
| `src/components/jarvis/artifacts/drive-panel.tsx`                                              | text   |   190 |    6749 | keep                        |
| `src/components/jarvis/artifacts/library-panel.tsx`                                            | text   |    71 |    2714 | keep                        |
| `src/components/jarvis/artifacts/preview-panel.tsx`                                            | text   |   110 |    4049 | keep                        |
| `src/components/jarvis/artifacts/use-artifacts-workspace.tsx`                                  | text   |   216 |    5973 | keep                        |
| `src/components/jarvis/brain/brain-graph-canvas.tsx`                                           | text   |  1204 |   36722 | keep                        |
| `src/components/jarvis/brain/brain-hud-client.tsx`                                             | text   |   169 |    5890 | keep                        |
| `src/components/jarvis/brain/brain-model.tsx`                                                  | text   |    37 |    1341 | keep                        |
| `src/components/jarvis/brain/details-panel.tsx`                                                | text   |   278 |   12391 | keep                        |
| `src/components/jarvis/brain/facts-privacy-panel.tsx`                                          | text   |   547 |   20655 | keep                        |
| `src/components/jarvis/brain/filters-panel.tsx`                                                | text   |   204 |    7954 | keep                        |
| `src/components/jarvis/brain/header-panel.tsx`                                                 | text   |   120 |    4366 | keep                        |
| `src/components/jarvis/brain/history-panel.tsx`                                                | text   |    55 |    2224 | keep                        |
| `src/components/jarvis/brain/index-panel.tsx`                                                  | text   |   112 |    3390 | keep                        |
| `src/components/jarvis/brain/memory-panel.tsx`                                                 | text   |   159 |    7000 | keep                        |
| `src/components/jarvis/brain/recall-panel.tsx`                                                 | text   |   203 |    8637 | keep                        |
| `src/components/jarvis/brain/use-brain-workspace.tsx`                                          | text   |   515 |   14709 | keep                        |
| `src/components/jarvis/browser/applications-panel.tsx`                                         | text   |   238 |   10273 | keep                        |
| `src/components/jarvis/browser/browser-model.tsx`                                              | text   |   145 |    3330 | keep                        |
| `src/components/jarvis/browser/connections-panel.tsx`                                          | text   |   131 |    4200 | keep                        |
| `src/components/jarvis/browser/copilot-panel.tsx`                                              | text   |   194 |    7811 | keep                        |
| `src/components/jarvis/browser/frame-store.ts`                                                 | text   |    14 |     392 | keep                        |
| `src/components/jarvis/browser/pair-chrome.tsx`                                                | text   |    67 |    1779 | keep                        |
| `src/components/jarvis/browser/profile-panel.tsx`                                              | text   |   240 |    9101 | keep                        |
| `src/components/jarvis/browser/providers-panel.tsx`                                            | text   |    57 |    2051 | keep                        |
| `src/components/jarvis/browser/rules-panel.tsx`                                                | text   |    55 |    2002 | keep                        |
| `src/components/jarvis/browser/search-panel.tsx`                                               | text   |   212 |    7804 | keep                        |
| `src/components/jarvis/browser/sessions-panel.tsx`                                             | text   |   105 |    4365 | keep                        |
| `src/components/jarvis/browser/threads-panel.tsx`                                              | text   |   216 |    9037 | keep                        |
| `src/components/jarvis/browser/use-applications.ts`                                            | text   |   274 |    7466 | keep                        |
| `src/components/jarvis/browser/use-browser-data.ts`                                            | text   |   237 |    7011 | keep                        |
| `src/components/jarvis/browser/use-browser-state.ts`                                           | text   |   105 |    3218 | keep                        |
| `src/components/jarvis/browser/use-browser-workspace.tsx`                                      | text   |   131 |    3573 | keep                        |
| `src/components/jarvis/browser/use-candidate-profile.ts`                                       | text   |   315 |   10838 | keep                        |
| `src/components/jarvis/browser/use-copilot.ts`                                                 | text   |   202 |    5799 | keep                        |
| `src/components/jarvis/browser/use-job-scout.ts`                                               | text   |    42 |    1172 | keep                        |
| `src/components/jarvis/browser/use-live-session.ts`                                            | text   |   182 |    5465 | keep                        |
| `src/components/jarvis/browser/use-session-controls.ts`                                        | text   |   115 |    3235 | keep                        |
| `src/components/jarvis/browser/use-site-access.ts`                                             | text   |   238 |    6564 | keep                        |
| `src/components/jarvis/browser/use-threads.ts`                                                 | text   |   176 |    4826 | keep                        |
| `src/components/jarvis/browser/use-tracked-jobs.ts`                                            | text   |    71 |    2296 | keep                        |
| `src/components/jarvis/browser/viewport-panel.tsx`                                             | text   |   261 |    8436 | keep                        |
| `src/components/jarvis/chat/chat-limits.ts`                                                    | text   |   275 |    8337 | keep                        |
| `src/components/jarvis/chat/chat-model.tsx`                                                    | text   |   118 |    3041 | keep                        |
| `src/components/jarvis/chat/chat-ui-store.ts`                                                  | text   |    66 |    2387 | keep                        |
| `src/components/jarvis/chat/composer-panel.tsx`                                                | text   |   331 |   13400 | keep                        |
| `src/components/jarvis/chat/context-drawer-panel.tsx`                                          | text   |   367 |   14455 | keep                        |
| `src/components/jarvis/chat/conversations-panel.tsx`                                           | text   |   206 |    8494 | keep                        |
| `src/components/jarvis/chat/execution-trace-panel.tsx`                                         | text   |   174 |    6996 | keep                        |
| `src/components/jarvis/chat/import-dialog.tsx`                                                 | text   |   333 |   11732 | keep                        |
| `src/components/jarvis/chat/toolbar-panel.tsx`                                                 | text   |   165 |    6437 | keep                        |
| `src/components/jarvis/chat/transcript-panel.tsx`                                              | text   |   615 |   21940 | keep                        |
| `src/components/jarvis/chat/use-chat-workspace.tsx`                                            | text   |  1087 |   34473 | keep                        |
| `src/components/jarvis/jarvis-brand-mark.tsx`                                                  | text   |   106 |    3132 | keep                        |
| `src/components/jarvis/jarvis-hud-nav.tsx`                                                     | text   |   287 |    8974 | keep                        |
| `src/components/jarvis/life-os/areas-panel.tsx`                                                | text   |   141 |    5239 | keep                        |
| `src/components/jarvis/life-os/finance-panel.tsx`                                              | text   |   209 |    8394 | keep                        |
| `src/components/jarvis/life-os/goals-panel.tsx`                                                | text   |   221 |    8055 | keep                        |
| `src/components/jarvis/life-os/habits-panel.tsx`                                               | text   |   171 |    6515 | keep                        |
| `src/components/jarvis/life-os/life-os-model.tsx`                                              | text   |   205 |    4298 | keep                        |
| `src/components/jarvis/life-os/notifications-panel.tsx`                                        | text   |    89 |    3333 | keep                        |
| `src/components/jarvis/life-os/projects-panel.tsx`                                             | text   |   183 |    6870 | keep                        |
| `src/components/jarvis/life-os/records.ts`                                                     | text   |    55 |    1645 | keep                        |
| `src/components/jarvis/life-os/reminders-panel.tsx`                                            | text   |   154 |    6036 | keep                        |
| `src/components/jarvis/life-os/schedules-panel.tsx`                                            | text   |   186 |    7290 | keep                        |
| `src/components/jarvis/life-os/task-views.tsx`                                                 | text   |   317 |   10334 | keep                        |
| `src/components/jarvis/life-os/tasks-panel.tsx`                                                | text   |   290 |   11394 | keep                        |
| `src/components/jarvis/life-os/use-finance.ts`                                                 | text   |   105 |    3026 | keep                        |
| `src/components/jarvis/life-os/use-habits.ts`                                                  | text   |   104 |    3130 | keep                        |
| `src/components/jarvis/life-os/use-life-data.ts`                                               | text   |   161 |    4494 | keep                        |
| `src/components/jarvis/life-os/use-life-os-workspace.tsx`                                      | text   |    74 |    2348 | keep                        |
| `src/components/jarvis/life-os/use-planning.ts`                                                | text   |   233 |    7037 | keep                        |
| `src/components/jarvis/life-os/use-reminders.ts`                                               | text   |   180 |    5401 | keep                        |
| `src/components/jarvis/life-os/use-tasks.ts`                                                   | text   |    87 |    2643 | keep                        |
| `src/components/jarvis/live-browser.tsx`                                                       | text   |   556 |   17891 | keep                        |
| `src/components/jarvis/media-player-bar.tsx`                                                   | text   |   674 |   23327 | keep                        |
| `src/components/jarvis/obsidian/create-note-panel.tsx`                                         | text   |   102 |    3831 | keep                        |
| `src/components/jarvis/obsidian/filters-panel.tsx`                                             | text   |    42 |    1545 | keep                        |
| `src/components/jarvis/obsidian/notes-panel.tsx`                                               | text   |    83 |    3241 | keep                        |
| `src/components/jarvis/obsidian/obsidian-model.tsx`                                            | text   |    18 |     346 | keep                        |
| `src/components/jarvis/obsidian/reader-panel.tsx`                                              | text   |   177 |    7109 | keep                        |
| `src/components/jarvis/obsidian/use-obsidian-workspace.tsx`                                    | text   |   301 |    8825 | keep                        |
| `src/components/jarvis/proposal-preview.tsx`                                                   | text   |    46 |    1346 | keep                        |
| `src/components/jarvis/provider-checks.tsx`                                                    | text   |   139 |    4633 | keep                        |
| `src/components/jarvis/recruiter/chat-panel.tsx`                                               | text   |    94 |    3579 | keep                        |
| `src/components/jarvis/recruiter/recruiter-model.tsx`                                          | text   |    17 |     582 | keep                        |
| `src/components/jarvis/recruiter/snapshot-panel.tsx`                                           | text   |    71 |    2917 | keep                        |
| `src/components/jarvis/recruiter/use-recruiter-workspace.tsx`                                  | text   |    90 |    2436 | keep                        |
| `src/components/jarvis/request-actions.tsx`                                                    | text   |   137 |    3837 | keep                        |
| `src/components/jarvis/settings/channels-panel.tsx`                                            | text   |    47 |    1644 | keep                        |
| `src/components/jarvis/settings/connectors-panel.tsx`                                          | text   |    42 |    1493 | keep                        |
| `src/components/jarvis/settings/data-delete-panel.tsx`                                         | text   |   219 |    6935 | keep                        |
| `src/components/jarvis/settings/decision-intelligence-panel.tsx`                               | text   |   122 |    4280 | keep                        |
| `src/components/jarvis/settings/models-panel.tsx`                                              | text   |   179 |    7303 | keep                        |
| `src/components/jarvis/settings/preferences-panel.tsx`                                         | text   |   189 |    7317 | keep                        |
| `src/components/jarvis/settings/secrets-panel.tsx`                                             | text   |   146 |    6095 | keep                        |
| `src/components/jarvis/settings/settings-model.tsx`                                            | text   |   149 |    4373 | keep                        |
| `src/components/jarvis/settings/use-settings-workspace.tsx`                                    | text   |   482 |   15999 | keep                        |
| `src/components/jarvis/settings/voice-panel.tsx`                                               | text   |   344 |   13491 | keep                        |
| `src/components/jarvis/settings/workspace-panel.tsx`                                           | text   |   116 |    4542 | keep                        |
| `src/components/jarvis/shared/agent-activity-card.tsx`                                         | text   |   158 |    5531 | keep                        |
| `src/components/jarvis/shared/jarvis-markdown.tsx`                                             | text   |   198 |    6821 | keep                        |
| `src/components/jarvis/shared/save-to-obsidian-dialog.tsx`                                     | text   |   312 |   11020 | keep                        |
| `src/components/jarvis/shared/swarm-panel.tsx`                                                 | text   |   230 |    8056 | keep                        |
| `src/components/jarvis/skills/catalog-panel.tsx`                                               | text   |   163 |    6576 | keep                        |
| `src/components/jarvis/skills/edit-skill-panel.tsx`                                            | text   |   127 |    5134 | keep                        |
| `src/components/jarvis/skills/skills-model.tsx`                                                | text   |    12 |     251 | keep                        |
| `src/components/jarvis/skills/use-skills-workspace.tsx`                                        | text   |   225 |    6131 | keep                        |
| `src/components/jarvis/test-voice.tsx`                                                         | text   |    97 |    2741 | keep                        |
| `src/components/jarvis/test-workspace.tsx`                                                     | text   |   301 |   10275 | keep                        |
| `src/components/jarvis/today/activity-panel.tsx`                                               | text   |   179 |    7175 | keep                        |
| `src/components/jarvis/today/brain-activity-tags.tsx`                                          | text   |   168 |    4431 | keep                        |
| `src/components/jarvis/today/calendar-panel.tsx`                                               | text   |   275 |    8225 | keep                        |
| `src/components/jarvis/today/command-panel.tsx`                                                | text   |   277 |   11375 | keep                        |
| `src/components/jarvis/today/command.css`                                                      | text   |   459 |    9276 | keep                        |
| `src/components/jarvis/today/connected-tools-panel.tsx`                                        | text   |   204 |    7612 | keep                        |
| `src/components/jarvis/today/execution-panel.tsx`                                              | text   |   141 |    4475 | keep                        |
| `src/components/jarvis/today/header-panel.tsx`                                                 | text   |    91 |    2941 | keep                        |
| `src/components/jarvis/today/inspector-panel.tsx`                                              | text   |   149 |    5998 | keep                        |
| `src/components/jarvis/today/neural-core-canvas.tsx`                                           | text   |  1253 |   38635 | keep                        |
| `src/components/jarvis/today/overview-panel.tsx`                                               | text   |   203 |    7144 | extend (Wave 4)             |
| `src/components/jarvis/today/result-dialog.tsx`                                                | text   |   143 |    4334 | keep                        |
| `src/components/jarvis/today/skill-document-overlay.tsx`                                       | text   |   149 |    4140 | keep                        |
| `src/components/jarvis/today/today-hud-client.tsx`                                             | text   |   206 |    7613 | keep                        |
| `src/components/jarvis/today/today-model.tsx`                                                  | text   |   161 |    4981 | keep                        |
| `src/components/jarvis/today/trace-panel.tsx`                                                  | text   |   104 |    4121 | keep                        |
| `src/components/jarvis/today/use-today-workspace.tsx`                                          | text   |   888 |   27192 | extend (Wave 4)             |
| `src/components/jarvis/today/workspace.tsx`                                                    | text   |   162 |    4425 | keep                        |
| `src/components/jarvis/turn-action-cards.tsx`                                                  | text   |   895 |   32907 | keep                        |
| `src/components/jarvis/types.ts`                                                               | text   |   433 |    9008 | keep                        |
| `src/components/jarvis/voice/browser-live-call-panel.tsx`                                      | text   |   448 |   15164 | keep                        |
| `src/components/jarvis/voice/voice-provider-selector.tsx`                                      | text   |   145 |    4285 | keep                        |
| `src/components/jarvis/voice/voice-stage.tsx`                                                  | text   |   362 |   13058 | keep                        |
| `src/components/motion/boot-preloader.tsx`                                                     | text   |    89 |    2200 | keep                        |
| `src/components/motion/custom-cursor.tsx`                                                      | text   |    67 |    1787 | keep                        |
| `src/components/motion/horizontal-pin-track.tsx`                                               | text   |   102 |    2556 | keep                        |
| `src/components/motion/portfolio-motion.tsx`                                                   | text   |   221 |    6162 | keep                        |
| `src/components/motion/scroll-progress-bar.tsx`                                                | text   |    37 |     713 | keep                        |
| `src/components/motion/skills-marquee-scroll.tsx`                                              | text   |    76 |    1807 | keep                        |
| `src/components/motion/smooth-scroll-provider.tsx`                                             | text   |   142 |    3335 | keep                        |
| `src/components/motion/split-text-reveal.tsx`                                                  | text   |    37 |     702 | keep                        |
| `src/components/motion/velocity-marquee-row.tsx`                                               | text   |    35 |     934 | keep                        |
| `src/components/motion/word-reveal-text.tsx`                                                   | text   |    45 |     914 | keep                        |
| `src/components/sections/about-section.tsx`                                                    | text   |    31 |     940 | keep                        |
| `src/components/sections/contact-section.tsx`                                                  | text   |    49 |    1733 | keep                        |
| `src/components/sections/experience-section.tsx`                                               | text   |   225 |    7523 | keep                        |
| `src/components/sections/hero-section.tsx`                                                     | text   |    72 |    2979 | keep                        |
| `src/components/sections/site-footer.tsx`                                                      | text   |    27 |     806 | keep                        |
| `src/components/sections/site-header.tsx`                                                      | text   |   144 |    4762 | keep                        |
| `src/components/sections/skills-section.tsx`                                                   | text   |    68 |    2070 | keep                        |
| `src/components/sections/work-section.tsx`                                                     | text   |    96 |    3415 | keep                        |
| `src/components/three/environment-rig.ts`                                                      | text   |    98 |    3049 | keep                        |
| `src/components/three/iron-man-canvas.tsx`                                                     | text   |    36 |     845 | keep                        |
| `src/components/three/pose-config.ts`                                                          | text   |    22 |    1037 | keep                        |
| `src/components/three/procedural-bust.ts`                                                      | text   |   158 |    3877 | keep                        |
| `src/components/three/scene-controller.ts`                                                     | text   |   245 |    7142 | keep                        |
| `src/components/three/three-bridge.ts`                                                         | text   |    37 |     856 | keep                        |
| `src/components/ui/badge.tsx`                                                                  | text   |    56 |    1320 | keep                        |
| `src/components/ui/button.tsx`                                                                 | text   |    64 |    2062 | keep                        |
| `src/components/ui/card.tsx`                                                                   | text   |    19 |     345 | keep                        |
| `src/components/ui/confirm-dialog.tsx`                                                         | text   |    42 |     957 | keep                        |
| `src/components/ui/dialog.tsx`                                                                 | text   |    45 |    1458 | keep                        |
| `src/components/ui/empty-state.tsx`                                                            | text   |    44 |    1121 | keep                        |
| `src/components/ui/field.tsx`                                                                  | text   |    44 |     948 | keep                        |
| `src/components/ui/input.tsx`                                                                  | text   |    17 |     518 | keep                        |
| `src/components/ui/live-clock.tsx`                                                             | text   |    33 |     710 | keep                        |
| `src/components/ui/progress-line.tsx`                                                          | text   |    54 |    1164 | keep                        |
| `src/components/ui/section-heading.tsx`                                                        | text   |    24 |     453 | keep                        |
| `src/components/ui/segmented.tsx`                                                              | text   |    61 |    1468 | keep                        |
| `src/components/ui/sheet.tsx`                                                                  | text   |    58 |    1962 | keep                        |
| `src/components/ui/stat-strip.tsx`                                                             | text   |    77 |    2131 | keep                        |
| `src/components/ui/switch.tsx`                                                                 | text   |    27 |     904 | keep                        |
| `src/components/ui/table.tsx`                                                                  | text   |    87 |    1813 | keep                        |
| `src/components/ui/tabs.tsx`                                                                   | text   |   119 |    3057 | keep                        |
| `src/components/ui/textarea.tsx`                                                               | text   |    17 |     532 | keep                        |
| `src/components/ui/tilt-card.tsx`                                                              | text   |    66 |    1685 | keep                        |
| `src/components/ui/toggle.tsx`                                                                 | text   |   124 |    3351 | keep                        |
| `src/config/fallback-portfolio.ts`                                                             | text   |   234 |    7712 | keep                        |
| `src/config/personal-info.ts`                                                                  | text   |    64 |    2292 | keep                        |
| `src/context/assistant-name-context.tsx`                                                       | text   |   118 |    3511 | keep                        |
| `src/context/personal-info-context.tsx`                                                        | text   |    32 |     821 | keep                        |
| `src/hooks/jarvis-event-cursor.ts`                                                             | text   |    22 |     557 | keep                        |
| `src/hooks/use-client-ready.ts`                                                                | text   |    12 |     288 | keep                        |
| `src/hooks/use-gemini-live-voice.ts`                                                           | text   |    63 |    1655 | keep                        |
| `src/hooks/use-gsap-ready.ts`                                                                  | text   |    28 |     685 | keep                        |
| `src/hooks/use-jarvis-live-stream.ts`                                                          | text   |   497 |   14831 | keep                        |
| `src/hooks/use-jarvis-voice.ts`                                                                | text   |  1899 |   61166 | keep                        |
| `src/hooks/use-job-orb-stream.ts`                                                              | text   |    98 |    2420 | keep                        |
| `src/hooks/use-mounted-now-ms.ts`                                                              | text   |    79 |    2044 | keep                        |
| `src/hooks/use-task-presence.ts`                                                               | text   |   103 |    3436 | keep                        |
| `src/lib/assistant-name.ts`                                                                    | text   |   149 |    5035 | keep                        |
| `src/lib/audio-dsp.ts`                                                                         | text   |   630 |   20173 | keep                        |
| `src/lib/cn.ts`                                                                                | text   |     6 |     169 | keep                        |
| `src/lib/design-colors.ts`                                                                     | text   |    37 |    1087 | keep                        |
| `src/lib/design/fonts.ts`                                                                      | text   |    29 |     828 | keep                        |
| `src/lib/fastapi-bridge.ts`                                                                    | text   |   281 |    7368 | keep                        |
| `src/lib/host-urls.ts`                                                                         | text   |    49 |    1436 | keep                        |
| `src/lib/hotkeys.ts`                                                                           | text   |   175 |    5054 | keep                        |
| `src/lib/html-unescape.ts`                                                                     | text   |    13 |     334 | keep                        |
| `src/lib/ist-format.ts`                                                                        | text   |   152 |    4990 | keep                        |
| `src/lib/local-dev-host.ts`                                                                    | text   |    29 |     922 | keep                        |
| `src/lib/onboarding-resume.ts`                                                                 | text   |   147 |    4877 | keep                        |
| `src/lib/reduced-motion.ts`                                                                    | text   |     7 |     186 | keep                        |
| `src/lib/slugify.ts`                                                                           | text   |     8 |     183 | keep                        |
| `src/lib/speech-captions.ts`                                                                   | text   |   114 |    3066 | keep                        |
| `src/lib/speech-locale.ts`                                                                     | text   |    61 |    1902 | keep                        |
| `src/lib/voice-client.ts`                                                                      | text   |   475 |   14617 | keep                        |
| `src/lib/voice-codec.ts`                                                                       | text   |    33 |     974 | keep                        |
| `src/lib/voice-provider.ts`                                                                    | text   |   363 |    8939 | keep                        |
| `src/lib/voice-providers/browser-speech-provider.ts`                                           | text   |    49 |    1289 | keep                        |
| `src/lib/voice-providers/kokoro-client-provider.ts`                                            | text   |   113 |    3293 | keep                        |
| `src/lib/workspace-client.ts`                                                                  | text   |    27 |     729 | keep                        |
| `src/proxy.ts`                                                                                 | text   |   247 |    7340 | keep                        |
| `src/server/crypto/provider-encryption.ts`                                                     | text   |    99 |    2929 | keep                        |
| `src/server/db/database-url.ts`                                                                | text   |    24 |     738 | keep                        |
| `src/server/db/pg-pool.ts`                                                                     | text   |    34 |    1027 | keep                        |
| `src/server/db/prisma.ts`                                                                      | text   |    49 |    1433 | keep                        |
| `src/server/env/postgres.ts`                                                                   | text   |    24 |     729 | keep                        |
| `src/server/net/ssrf-guard.ts`                                                                 | text   |   122 |    3524 | keep                        |
| `src/server/services/portfolio.service.ts`                                                     | text   |    42 |    1376 | keep                        |
| `src/styles/tokens/admin.css`                                                                  | text   |   221 |    6108 | keep                        |
| `src/styles/tokens/portfolio.css`                                                              | text   |   122 |    2439 | keep                        |
| `src/styles/tokens/shared.css`                                                                 | text   |   894 |   18981 | keep                        |
| `src/types/personal-info.ts`                                                                   | text   |    66 |    1228 | keep                        |
| `src/types/portfolio.ts`                                                                       | text   |    57 |    1150 | keep                        |
| `src/types/three.ts`                                                                           | text   |    12 |     179 | keep                        |
| `src/workers/kokoro-tts.worker.ts`                                                             | text   |    22 |     519 | keep                        |
| `tests/browser/candidate_profile.py`                                                           | text   |   186 |    7915 | keep                        |
| `tests/browser/candidate_profile_postgres.py`                                                  | text   |   117 |    4961 | keep                        |
| `tests/browser/task_recall.py`                                                                 | text   |    60 |    2254 | keep                        |
| `tests/chat-dependable.test.ts`                                                                | text   |   194 |    6428 | keep                        |
| `tests/e2e/host-routing.test.ts`                                                               | text   |    32 |    1051 | keep                        |
| `tests/evals/browser-final.test.ts`                                                            | text   |    52 |    1365 | keep                        |
| `tests/gmail-snippet-unescape.test.ts`                                                         | text   |    12 |     377 | keep                        |
| `tests/ist-chat-timestamps.test.ts`                                                            | text   |    11 |     447 | keep                        |
| `tests/jarvis-audio-dsp.test.ts`                                                               | text   |   363 |   12412 | keep                        |
| `tests/jarvis-decision-settings.test.ts`                                                       | text   |    15 |     500 | keep                        |
| `tests/jarvis-event-cursor.test.ts`                                                            | text   |    17 |     681 | keep                        |
| `tests/jarvis-markdown-tool-json.test.ts`                                                      | text   |    26 |     809 | keep                        |
| `tests/jarvis-speech-captions.test.ts`                                                         | text   |    88 |    2694 | keep                        |
| `tests/jarvis-speech-locale.test.ts`                                                           | text   |    30 |    1255 | keep                        |
| `tests/jarvis-v10-ui-monochrome.test.ts`                                                       | text   |   111 |    3768 | keep                        |
| `tests/personal-chrome.test.mjs`                                                               | text   |   104 |    3192 | keep                        |
| `tests/workspace-data.test.ts`                                                                 | text   |    75 |    2475 | keep                        |
| `tsconfig.json`                                                                                | text   |    38 |     848 | keep                        |
| `tsconfig.test.json`                                                                           | text   |    27 |     691 | keep                        |
| `vercel.json`                                                                                  | text   |     5 |      50 | keep                        |
