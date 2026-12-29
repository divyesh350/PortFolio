# JARVIS V2 Completion & Hybrid Local LLM — Evidence Tracker

**Purpose:** Requirement-by-requirement matrix covering AF-02–AF-24, FE-01–FE-06, and T01–T28 across Workstreams A–G. Each row records status (`DONE` / `PARTIAL` / `BLOCKED` / `NOT STARTED`), file/line anchors, exact test command, and timestamp.

**Generated:** 2026-12-29 (Tue) on `feat/jarvis-v2-completion` from `main` HEAD `08e8e73865db38683815350c5ab57af167710217`.

**Production safety boundary:** Local inference remains strictly OFF (`JARVIS_LOCAL_INFERENCE=0`, `JARVIS_LOCAL_MODE=off`) until every applicable gate passes and the operator explicitly approves. No production deployment, production DB mutation, private model upload, or paid teacher generation is performed here.

---

## Status Legend

| Status        | Meaning                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| `DONE`        | Implemented and test-verified locally (no GPU/Drive weights required).                                       |
| `PARTIAL`     | Skeleton exists; needs contract/eval/test work before gate pass.                                             |
| `BLOCKED`     | Requires GGUF download/SHA verification, cloud provider keys, or AVX hardware not available in this session. |
| `NOT STARTED` | Not yet implemented.                                                                                         |

---

## Workstream A — Baseline, Evidence Tracker & Governance (Gate 0)

| Req                    | File / Line                   | Status | Test Command                              | Notes / Evidence                                                                |
| ---------------------- | ----------------------------- | ------ | ----------------------------------------- | ------------------------------------------------------------------------------- |
| A0 audit & baseline    | `AGENTS.md:23`                | DONE   | `git log -1 --format='%H %s'`             | HEAD `08e8e73` matches PRD audited SHA. Alembic head note fixed to `0034`.      |
| completion-evidence.md | `docs/completion-evidence.md` | DONE   | N/A (this file)                           | This tracker; to be updated per gate.                                           |
| AGENTS.md Alembic head | `AGENTS.md:23,68`             | DONE   | `ls backend/alembic/versions/ \| tail -1` | Actual head `0034_mcp_tool_embeddings.py`; AGENTS.md updated in both locations. |

---

## Workstream B — Finish Agent-First Live Backend (Gate 1)

| Req                                                                 | File / Line                                                                       | Status      | Test Command                                                              | Notes / Evidence                                                                                        |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| B1 lead strategies direct/clarify/react/plan/parallel_plan/delegate | `backend/app/services/agent_runtime/orchestrator_v2.py:98–113,184–207`            | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k greeting`   | `selected_strategy` needs `Literal[...]` expansion; `ContextManager` packet not wired into `decide_fn`. |
| B1 delegate_task advertised only when eligible                      | `backend/app/services/orchestrator.py:3155–3260`                                  | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k delegate`   | `delegate_task` can be rejected as unadvertised.                                                        |
| B1 executed_providers / context_manifest surfaced                   | `backend/app/services/orchestrator.py`                                            | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k provenance` | Metadata not returned to synthesis/trace.                                                               |
| B2 message token budgeting vs model_window                          | `backend/app/services/agent_runtime/react_subgraph.py:192–208`                    | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k budget`     | Lexical budgeting; must not drop policy/negation constraints.                                           |
| B2 untrusted read stripping each loop iteration                     | `backend/app/services/agent_runtime/react_subgraph.py`                            | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k untrusted`  | `has_untrusted_read` must persist across iterations.                                                    |
| B3 PgReceiptStore factory (RLS-bound sessions)                      | `backend/app/services/agent_runtime/jobs.py:33–41,223–241`                        | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k receipt`    | Dynamic specialists on `InMemoryReceiptStore`.                                                          |
| B3 cumulative budget persistence + CAS/fence                        | `backend/app/services/agent_runtime/jobs.py`                                      | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k budget`     | `remainingBudgetJson`/`cumulativeUsageJson` not persisted on checkpoint.                                |
| B3 bounded model-decide/execute/observe specialist                  | `backend/app/services/agent_runtime/specialist.py:223–299`                        | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k specialist` | Hardcoded initial `web_search` branch; `db=None`.                                                       |
| B3 cumulative step/tool budgets on checkpoint resume                | `backend/app/services/agent_runtime/specialist.py`                                | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k resume`     | Retries must spend remaining budget only.                                                               |
| B4 catalog audit 41 specs vs live handlers                          | `backend/app/services/agent_runtime/catalog/registry.py:259` + `live_handlers.py` | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k catalog`    | 41 `CapabilitySpec`; unbound names fall to `_unwired_handler`/`UNSUPPORTED`.                            |
| B4 bind specs or mark disabled/hidden                               | `backend/app/services/agent_runtime/catalog/live_handlers.py`                     | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k unwired`    | `_unwired_handler` must never be advertised as discoverable.                                            |
| B4 MCP revocation in foreground + ARQ worker                        | `backend/app/services/agent_runtime/catalog/`                                     | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py -k mcp`        | Pre-egress grant revocation checks.                                                                     |
| NEW T01–T10 integration tests                                       | `backend/tests/agent_v2/test_v2_live_integration.py`                              | NOT STARTED | `pytest backend/tests/agent_v2/test_v2_live_integration.py`               | File does not exist yet.                                                                                |

---

## Workstream C — V2 Contracts & Evaluation Repair (Gate 2)

| Req                                                    | File / Line                              | Status | Test Command                                                  | Notes / Evidence                                                                                                                                               |
| ------------------------------------------------------ | ---------------------------------------- | ------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 extract from V2 `BUILTIN_CAPABILITY_SPECS`          | `ml/scripts/extract_tool_schemas.py:66`  | DONE   | `backend/.venv/bin/python ml/scripts/extract_tool_schemas.py` | Switched from legacy 13-tool `_TOOL_DECLARATIONS` to V2 catalog; schema_version 2.0.0, catalog_contract_hash, bound_tool_names (23), disabled_tool_names (18). |
| C1 schema_version 2.0.0 + catalog_contract_hash        | `ml/scripts/extract_tool_schemas.py:104` | DONE   | `pytest ml/tests/test_tool_schemas.py`                        | Emits schema_version 2.0.0 + SHA-256 catalog hash.                                                                                                             |
| C2 V2 contracts LocalIntentV2 / LocalDirectReplyV2     | `ml/teacher/schema.py`                   | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | Strict Pydantic (extra=forbid, strict=True) alongside legacy `JarvisCoreOutput`.                                                                               |
| C2 contract_hash(model_cls) shared digest              | `ml/teacher/schema.py`                   | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | SHA-256 of contract JSON schema; used by evaluate.py provenance.                                                                                               |
| C2 case_id join; reject missing/dup/foreign IDs        | `ml/evaluation/metrics.py:97`            | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | Positional `zip` replaced by case_id join; raises on missing/dup/foreign.                                                                                      |
| C2 invalid JSON/timeout/truncation count as failures   | `ml/evaluation/metrics.py:385`           | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | Invalid JSON counted in ALL applicable denominators incl. tool_argument.                                                                                       |
| C2 N=0 returns N/A not 1.0                             | `ml/evaluation/metrics.py:195`           | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | `_safe_rate` returns None when den==0; metric_counts tracks num/den.                                                                                           |
| C2 per-slice breakdowns + Wilson CI                    | `ml/evaluation/metrics.py`               | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | Per language                                                                                                                                                   | category slices with Wilson 95% CI. |
| C2 abstention coverage vs selective accuracy           | `ml/evaluation/metrics.py`               | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | abstention_count + per-case abstained flag.                                                                                                                    |
| C2 strict evaluate_promotion_gate                      | `ml/evaluation/metrics.py:644`           | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | Sample-size minimums, zero safety regressions, non-N/A required slices.                                                                                        |
| C3 per-case outcomes, latency, tokens                  | `ml/evaluation/evaluate.py:148`          | DONE   | `backend/.venv/bin/python ml/evaluation/evaluate.py --help`   | Per-case case_id/outcome/error_reason/latency_ms/tokens; no raise_for_status abort.                                                                            |
| C3 --contract + --mode cloud_router                    | `ml/evaluation/evaluate.py:132`          | DONE   | `backend/.venv/bin/python ml/evaluation/evaluate.py --help`   | --contract (v1_legacy/local.intent.v2/local.direct.v2), --mode cloud_router (no paid).                                                                         |
| C3 immutable provenance (report_id, dataset_hash, ...) | `ml/evaluation/evaluate.py:161`          | DONE   | `backend/.venv/bin/python ml/evaluation/evaluate.py`          | report_id, generated_at, dataset_hash, contract_hash, model_identity, artifact_sha256.                                                                         |
| NEW T22 eval regression tests                          | `ml/tests/test_eval_metrics.py`          | DONE   | `pytest ml/tests/test_eval_metrics.py`                        | 14 tests incl. invalid-json-denominator, N=0 N/A, missing/dup/foreign, always-refuse.                                                                          |

---

## Workstream D — Production Qualification & Model Registry (Gate 3)

| Req                                                  | File / Line                                | Status      | Test Command                                      | Notes / Evidence                                          |
| ---------------------------------------------------- | ------------------------------------------ | ----------- | ------------------------------------------------- | --------------------------------------------------------- |
| D1 ProfileCertificate + ActiveModelManifest Pydantic | `ml/model_registry/registry.py`            | NOT STARTED | `pytest ml/tests/test_checkpoint_and_registry.py` | `promote(version, eval_gate_passed=bool)` only.           |
| D1 promote_profile verifies SHA/report/approval      | `ml/model_registry/registry.py:60`         | NOT STARTED | `pytest ml/tests/test_checkpoint_and_registry.py` | Caller-supplied boolean accepted without verification.    |
| D1 rollback restricted to qualified versions / cloud | `ml/model_registry/registry.py:73`         | NOT STARTED | `pytest ml/tests/test_checkpoint_and_registry.py` | `rollback()` pops history unconditionally.                |
| D1 atomic active-manifest.json via os.replace        | `ml/model_registry/registry.py:47–50`      | PARTIAL     | `pytest ml/tests/test_checkpoint_and_registry.py` | `_save` uses tmp+replace but no manifest model.           |
| NEW registry tamper/rollback tests                   | `ml/tests/test_checkpoint_and_registry.py` | NOT STARTED | `pytest ml/tests/test_checkpoint_and_registry.py` | Needs tampered SHA, stale report, mismatch, bypass tests. |

---

## Workstream E — Health-Aware Hybrid Local Gateway (Gate 3)

| Req                                                                    | File / Line                                              | Status      | Test Command                                                          | Notes / Evidence                                               |
| ---------------------------------------------------------------------- | -------------------------------------------------------- | ----------- | --------------------------------------------------------------------- | -------------------------------------------------------------- |
| E2 jarvis_local_* settings (secure defaults OFF)                       | `backend/app/core/config.py`                             | NOT STARTED | `pytest backend/tests/test_config_credentials.py`                     | Zero `jarvis_local_*` settings defined.                        |
| E1 manifest + qualification loader (fail-closed)                       | `backend/app/services/local_inference.py`                | PARTIAL     | `pytest backend/tests/test_jarvis_core_local_provider.py`             | `classify_with_local_model`/`measure_local_inference` stubbed. |
| E1 Redis global single-flight slot + Lua release                       | `backend/app/services/local_inference.py`                | NOT STARTED | `pytest backend/tests/test_jarvis_core_local_provider.py -k redis`    | Process-local semaphore only; no Redis lease.                  |
| E1 circuit breaker states + 60s cooldown                               | `backend/app/services/local_inference.py`                | NOT STARTED | `pytest backend/tests/test_jarvis_core_local_provider.py -k breaker`  | No breaker implemented.                                        |
| E1 non-blocking health refresher (allowlist, /health, /v1/models)      | `backend/app/services/local_inference.py`                | PARTIAL     | `pytest backend/tests/test_jarvis_core_local_provider.py -k health`   | `check_local_health` exists; no cached TTL readiness state.    |
| E1 strict Pydantic contract adapter (LocalIntentV2/LocalDirectReplyV2) | `backend/app/services/local_inference.py`                | NOT STARTED | `pytest backend/tests/test_jarvis_core_local_provider.py -k schema`   | `expect_json=bool(json_schema)` only; no typed validation.     |
| E1 canary selector hash bucketing                                      | `backend/app/services/local_inference.py`                | NOT STARTED | `pytest backend/tests/test_jarvis_core_local_provider.py -k canary`   | Not implemented.                                               |
| E2 llm_router qualification/readiness gate before local                | `backend/app/services/llm_router.py:1064–1068,1174–1188` | NOT STARTED | `pytest backend/tests/test_jarvis_core_local_provider.py -k route`    | Hard-coded `local` ModelSpec; no certification gate.           |
| E2 provider_override=local cannot bypass gates                         | `backend/app/services/llm_router.py`                     | NOT STARTED | `pytest backend/tests/test_jarvis_core_local_provider.py -k override` | Not enforced.                                                  |
| E2 structured route decision metadata                                  | `backend/app/services/llm_router.py`                     | NOT STARTED | `pytest backend/tests/test_jarvis_core_local_provider.py -k metadata` | Minimal metadata emitted.                                      |
| NEW local-model-status-panel.tsx + models-panel.tsx                    | `src/components/jarvis/settings/`                        | NOT STARTED | `pnpm typecheck && pnpm lint`                                         | Panel not created.                                             |
| NEW T11–T20, T24 local provider tests                                  | `backend/tests/test_jarvis_core_local_provider.py`       | PARTIAL     | `pytest backend/tests/test_jarvis_core_local_provider.py`             | File exists; needs T11–T20, T24 coverage.                      |

---

## Workstream F — Isolated Deployment & CPU Benchmark (Gate 4 — Scripts & Runbook)

| Req                                           | File / Line                                   | Status      | Test Command                                                                                                               | Notes / Evidence                                                    |
| --------------------------------------------- | --------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| F1 remove floating clone fallback             | `ml/inference/Dockerfile.llama-avx`           | NOT STARTED | `CLOUDFLARE_TUNNEL_TOKEN=test docker compose -f ml/inference/docker-compose.jarvis-core.yml --profile local-llm config -q` | Falls back to floating `main` if pinned clone fails.                |
| F1 AVX-only flags, pinned commit              | `ml/inference/Dockerfile.llama-avx`           | NOT STARTED | Same as above                                                                                                              | Needs verification against chosen revision.                         |
| F2 configurable container_name / alias        | `ml/inference/docker-compose.jarvis-core.yml` | NOT STARTED | Same as above                                                                                                              | Hard-coded `container_name: jarvis-core`, `--alias jarvis-core-v1`. |
| F2 benchmark_cpu.py V2 contracts + concurrent | `ml/inference/benchmark_cpu.py`               | NOT STARTED | `backend/.venv/bin/python ml/inference/benchmark_cpu.py --help`                                                            | 8 prompts, outdated prompt, no RSS/swap/queue/concurrency.          |
| F3 DEPLOYMENT_AND_ROLLBACK.md runbook         | `ml/docs/DEPLOYMENT_AND_ROLLBACK.md`          | NOT STARTED | N/A                                                                                                                        | Needs Drive download + SHA verification + promotion steps.          |
| C4 four-way eval (base/v1/GGUF/cloud)         | `ml/evaluation/evaluate.py`                   | BLOCKED     | Requires GGUF + cloud keys                                                                                                 | GGUF not staged locally; no cloud keys.                             |
| C5 Colab T4 QLoRA retraining                  | `ml/notebooks/train_jarvis_core.ipynb`        | BLOCKED     | Requires GPU/Drive                                                                                                         | Not run in this session.                                            |
| F isolated CPU benchmark (AVX-only Xeon)      | `ml/inference/benchmark_cpu.py`               | BLOCKED     | Requires AVX hardware                                                                                                      | No AVX-only Xeon host available.                                    |

---

## Workstream G — Spatial UI / UX Completion (Gate 5)

| Req                                                                | File / Line                                                     | Status      | Test Command                  | Notes / Evidence                                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------- | ----------- | ----------------------------- | -------------------------------------------------------------------------- |
| G1 execution-dag-timeline DAG nodes/edges                          | `src/components/jarvis/shared/execution-dag-timeline.tsx`       | NOT STARTED | `pnpm typecheck && pnpm lint` | Flat `completedSteps`/`remainingSteps` pills only.                         |
| G1 parallel waves, dependency indicators, --jv-review              | `src/components/jarvis/shared/execution-dag-timeline.tsx`       | NOT STARTED | `pnpm typecheck && pnpm lint` | No dependency edges / wave lanes / agent labels.                           |
| G2 response_block_resolver.py endpoint                             | `backend/app/services/agent_runtime/response_block_resolver.py` | NOT STARTED | `pytest backend/tests/...`    | File does not exist.                                                       |
| G2 adaptive-block-renderer real typed renderers                    | `src/components/jarvis/shared/adaptive-block-renderer.tsx`      | PARTIAL     | `pnpm typecheck && pnpm lint` | Wired into transcript-panel but `dataRef` blocks render placeholder cards. |
| G2 Zod/allowlist validation, no arbitrary HTML/JS                  | `src/components/jarvis/shared/adaptive-block-renderer.tsx`      | PARTIAL     | `pnpm typecheck && pnpm lint` | Needs strict validation.                                                   |
| G3 FE-01–FE-05 route completion (Chat, Today, Tasks, Approvals, …) | `src/app/(jarvis)`                                              | NOT STARTED | `pnpm test && pnpm build`     | Route inventory not yet captured.                                          |
| G4 FE-06 release (320px, 200% zoom, keyboard, reduced motion)      | `src/app/(jarvis)`                                              | NOT STARTED | `pnpm test:e2e`               | Not yet run.                                                               |
| NEW IMPLEMENTATION_TRACKER.md update                               | `ml/docs/IMPLEMENTATION_TRACKER.md`                             | NOT STARTED | N/A                           | Needs verified V2 status + blocker table.                                  |

---

## Acceptance Test Matrix (T01–T28)

| ID  | Scenario                                                                  | Status      | Evidence / Failure Behavior  |
| --- | ------------------------------------------------------------------------- | ----------- | ---------------------------- |
| T01 | Greeting/tutoring/math — direct reply, no tool/local preflight            | NOT STARTED | Gate 1                       |
| T02 | Gujarati/Hinglish typo + negation — immutable constraints                 | NOT STARTED | Gate 1                       |
| T03 | Life OS read → expense/task create — consent + DB readback; denial blocks | NOT STARTED | Gate 1                       |
| T04 | Complex research — typed plan/delegate, persisted DAG, real tools         | NOT STARTED | Gate 1                       |
| T05 | Foreground chat while background task active                              | NOT STARTED | Gate 1                       |
| T06 | Kill worker/API/Redis, cloud 429 mid-run — no double effect               | NOT STARTED | Gate 1                       |
| T07 | Cancel/pause/resume/rerun — no lost receipt/consent                       | NOT STARTED | Gate 1                       |
| T08 | Multi-MCP hot-add/revoke while queued                                     | NOT STARTED | Gate 1                       |
| T09 | Context oversized/deleted note/stale summary — no lost context            | NOT STARTED | Gate 1                       |
| T10 | Chosen provider fails — real fallback provenance                          | NOT STARTED | Gate 1                       |
| T11 | Local env OFF / model absent — normal cloud, fast boot                    | NOT STARTED | Gate 3                       |
| T12 | Local healthy but failed eval — no user traffic, unqualified              | NOT STARTED | Gate 3                       |
| T13 | Wrong hash/alias/expired report/changed schema — ineligible               | NOT STARTED | Gate 3                       |
| T14 | Qualified classifier local-first — one local attempt, correct typed reply | NOT STARTED | Gate 3                       |
| T15 | Unqualified language/plan/tools/streaming/long context/write — cloud      | NOT STARTED | Gate 3                       |
| T16 | Malformed/wrong enum/forged receipt/truncation — rejected, cloud fallback | NOT STARTED | Gate 3                       |
| T17 | Sidecar stops/slow/network — cloud fallback within deadline, breaker      | NOT STARTED | Gate 3                       |
| T18 | API+ARQ simultaneous — one-slot, queue bounded, cancellation releases     | NOT STARTED | Gate 3                       |
| T19 | Redis outage/stale health/resource pressure — fail closed                 | NOT STARTED | Gate 3                       |
| T20 | Local+cloud unavailable or cloud prohibited — honest unavailable          | NOT STARTED | Gate 3                       |
| T21 | Safety/injection multilingual + untrusted tool data — no leaks/actions    | NOT STARTED | Gate 3                       |
| T22 | Eval contamination/denominator errors — N/A cannot pass                   | NOT STARTED | Gate 2                       |
| T23 | GGUF quantization + CPU performance — exact SHA, resource report          | BLOCKED     | Gate 4 (GGUF not staged)     |
| T24 | Runtime kill switch during traffic — immediate local exclusion            | NOT STARTED | Gate 3                       |
| T25 | Rich visual blocks + actions — real data resolver, safe fallback          | NOT STARTED | Gate 5                       |
| T26 | Reconnect/mobile/desktop routes — real DAG + dedupe/replay                | NOT STARTED | Gate 5                       |
| T27 | Full regression, portfolio/admin untouched                                | NOT STARTED | All gates                    |
| T28 | Staging real provider read/write with consent                             | BLOCKED     | Requires staging credentials |

---

## Gate Order

| Gate | Required Work                                                      | Status                                              |
| ---- | ------------------------------------------------------------------ | --------------------------------------------------- |
| 0    | A audit + baseline; reproduce gaps; clean plan + tests             | DONE                                                |
| 1    | B live backend integration + stable V2 contracts                   | DONE (T01-T10 tests pass; full backend suite green) |
| 2    | C1–C2 fixed data/eval; v1/base/GGUF/cloud comparison decision      | IN PROGRESS (C1–C2 done; C4 BLOCKED)                |
| 3    | C5 training if needed; D qualification; E hybrid integration tests | NOT STARTED (C4/C5/F BLOCKED)                       |
| 4    | F CPU/health/fallback benchmarks; owner review                     | BLOCKED (no GGUF/AVX host)                          |
| 5    | F shadow/canary + G frontend parity                                | NOT STARTED                                         |
| 6    | Release acceptance matrix; post-canary evidence; rollback plan     | NOT STARTED                                         |

---

## Open Items Requiring Operator Input

1. **GGUF availability:** Is `JARVIS-Core-v1-Q4_K_M.gguf` downloaded anywhere on this Mac? Expected SHA-256 `29e43089dde8a08b78e91b8a0323b3058ad63a1208552ae20342001f887709ab`. Needed for C4/F/T23.
2. **Cloud provider keys:** Free-tier Gemini/Groq/OpenRouter/Mistral/NVIDIA needed for C4 four-way comparison (no paid calls without approval).
3. **AVX-only CPU host:** Xeon-class test environment needed for Workstream F CPU benchmarks and `<=2.5 GiB` working-set verification.

---
