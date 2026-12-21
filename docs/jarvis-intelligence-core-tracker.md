# JARVIS Intelligence Core — Implementation Tracker

- **Base branch / SHA:** `origin/main` at `8fd4e650fd51eaa082ded6c127491a426eb2568b`
- **Feature branch:** `feat/jarvis-intelligence-core`
- **Brief:** `JARVIS-Intelligence-Core-PRD.md` (21 Dec 2026)

## Baseline probes (reproduced before edits → verified after)

| #   | Probe                                                                                                                                       | Baseline output                                                                                                                          | Post-implementation output                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `route_prompt_to_agents("Teach me about RAG")` + `get_tool_names_for_agents`                                                                | `['obsidian', 'life_os']` -> `['obsidian_save_note', 'obsidian_create_canvas', 'obsidian_link_project', 'life_os_read', 'propose_crud']` | `[]` -> `[]` (zero unrelated tools on tutoring/conversation turns)                                                                                             |
| 2   | `classify_turn_intent("Find jobs for me with a salary above ₹50,000.")`                                                                     | `memory_input`                                                                                                                           | `job_discovery` (with `minSalaryInr=50000`, `salaryPeriod="monthly"`, `no_apply`, never writes income)                                                         |
| 3   | `split_background_and_lead("While we practise English, find five FastAPI jobs in Bengaluru and compare each with my résumé. Don't apply.")` | `([], None)`                                                                                                                             | `[("Job Scout", ...)]` + conversational lead preserved + `no_apply` stripped before action check                                                               |
| 4   | `extract_typed_facts("મારું નામ રિયા છે.")`                                                                                                    | `[]`                                                                                                                                     | `[ExtractedFact(subject_key="profile.name", content="Name: રિયા")]` (plus Roman Gujarati, Devanagari Hindi, Hinglish)                                          |
| 5   | `orchestrator.py` structured retrieval                                                                                                      | `query_structured_facts(db, scope=active_scope, limit=40)` (recency-only cap)                                                            | Relevance-first pool scan (`limit=250..500` in SQL before ranking by exact subject, overlap, scope, confidence, recency)                                       |
| 6   | `orchestrator.py` research follow-up                                                                                                        | Selects single newest `chat_research` row in session                                                                                     | Resolves referenced `researchArtifactId` from `session_ctx` / turn metadata first, skipping `Superseded` rows; deterministic ordinal check refuses fabrication |

## PR review follow-up

The workflow suite in `backend/tests/test_intelligence_workflows.py` covers explicit memory opt-outs, delayed writes, real serialized job listings, scope and display order, queue failures, retry and cancellation, and suggested time blocks. Chat history remains separate from long-term memory. Job discovery uses fixture search results and an in-process broker double. The local backend suite with disposable PostgreSQL passed 186 tests and skipped the opt-in live AI evaluation.

The Today panel proposes one focus window based on known Life OS routines, reminders and task estimates. It makes no bookings. External calendar availability, live provider behavior, physical voice devices and the hosted preview require separate validation.

## Initial verification suite results

- `bash scripts/verify-backend.sh --check`: **202 files formatted, Ruff clean, 162 passed, 11 skipped** (includes 18 new tests in `backend/tests/test_intelligence_core.py`, 62-case held-out intent benchmark ≥ 95%, and 41-case held-out memory benchmark ≥ 95%)
- `(cd backend && uv lock --check)`: **passed** (`Resolved 105 packages`)
- `pnpm format:check`: **passed**
- `pnpm typecheck`: **passed**
- `pnpm lint`: **passed** (`eslint --max-warnings=0`)
- `pnpm test`: **38/38 passed** (including monochrome UI check)
- `pnpm test:evals`: **30/30 passed**
- `pnpm test:e2e`: **6/6 passed**
- `CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q`: **passed**

## Requirements status

| ID    | Requirement                                                                                    | Implementation                                                                                                             | Status  | Remaining risks / unverified                                                  |
| ----- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------- |
| IC-01 | Request understanding, zero unrelated tools, references, prohibitions, multilingual            | `turn_decision.py`, `intent.py`, `agent_registry.py`, `orchestrator.py`                                                    | Passed  | Live LLM semantic fallback requires configured provider keys                  |
| IC-02 | Trustworthy memory, Gujarati/Hindi extraction, scoped prefs, relevance-first retrieval, forget | `memory_service.py` (multilingual names, annual/CTC vs monthly, project owners, scoped prefs, `preview_forget_scope`)      | Passed  | Real pgvector embedding outage test requires disposable Postgres env var      |
| IC-03 | Bounded background work, compound splitter, revisions, cancellation cascade, display order     | `background_agents.py` (`revise_background_job_search`, `cancel_background_task`, `retry_background_task`, revision guard) | Passed  | Live ARQ + Redis worker soak test requires running Redis/Postgres             |
| IC-04 | Task-aware model routing, health tracking, verification helpers, undisclosed salary grouping   | `llm_router.py` (health metrics, `task_type`, `min_context_window`, `routingReason`), `verification.py`                    | Passed  | Live provider latency/quality comparison requires opt-in API keys             |
| IC-05 | UI polish, Neural Core portrait fix, plain Brain labels, compact Chat/Agents activity card     | `neural-core-canvas.tsx` (`ResizeObserver` + isotropic scale), `facts-privacy-panel.tsx`, `agent-activity-card.tsx`        | Partial | Live browser visual screenshots & physical mobile IME/voice checks unverified |

## Regression matrix (T01–T20)

| ID  | Scenario                                                             | Status  | Notes                                                                                         |
| --- | -------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| T01 | Teach me RAG (zero tools)                                            | Passed  | `test_t01_teach_me_rag_zero_unrelated_tools`                                                  |
| T02 | Informational Gmail vs inbox read                                    | Passed  | `test_t02_informational_gmail_vs_inbox_read`                                                  |
| T03 | Job salary filter vs own income                                      | Passed  | `test_t03_job_salary_filter_never_memory_or_income`                                           |
| T04 | Cash-flow range calculation, zero ledger writes                      | Passed  | Fixed `spend ₹8,000–₹10,000 on rent` regex in `cashflow.py`                                   |
| T05 | Hypothetical salary vs correction + annual/LPA                       | Passed  | `test_t04_t05_cashflow_ranges_and_scenario_separation`                                        |
| T06 | 16–20k char profile, introvert, two projects                         | Passed  | `test_t06_introvert_and_multiple_projects_stay_separate`                                      |
| T07 | Acknowledge-only mode suspends actions                               | Passed  | `test_t07_ack_only_mode_suspends_all_tools`                                                   |
| T08 | Gujarati intro + Roman Gujarati + source vs reply lang               | Passed  | `test_t08_gujarati_intro_roman_gujarati_and_reply_language_separation`                        |
| T09 | Context-scoped preferences (meetings vs studying)                    | Passed  | `test_t09_context_scoped_preferences_preserved_separately`                                    |
| T10 | 60 newer unrelated facts, older relevant fact survives               | Passed  | `test_t10_older_relevant_fact_survives_60_newer_unrelated_facts`                              |
| T11 | Compound English practice + job search -> remote only                | Passed  | `test_t11_compound_english_and_job_search_splitter_and_amendment`                             |
| T12 | Compare 2nd and 4th after competing task; 3-item honesty             | Passed  | `test_t12_ordinal_resolution_and_missing_fourth_honesty`                                      |
| T13 | Cancel cascade, revision supersede, chat isolation                   | Passed  | `test_t13_cancel_cascade_and_revision_supersede`                                              |
| T14 | Redis down, worker restart, out-of-order seq, Forget                 | Partial | Existing `test_dependable_assistant.py` passes; live Redis/PG restart unverified              |
| T15 | Multi-account + temp + recruiter + voice + Telegram scope            | Passed  | `test_t15_redis_key_scope_isolation` + existing `test_dependable_assistant.py`                |
| T16 | Prompt injection, prohibitions, expired proposal, duplicate approval | Passed  | `test_t16_prohibitions_never_allow_write_or_apply` + existing approval tests                  |
| T17 | 429, malformed JSON, mid-stream timeout, outage, override            | Passed  | Existing `llm_router` + `test_ic04_model_health_requires_multiple_samples`                    |
| T18 | Job dedup, unknown salary group, contradictory location              | Passed  | `test_t18_job_dedup_unknown_salary_and_location_conflict`                                     |
| T19 | Feasible day plan, overdue/overlap/completed/dismissed               | Partial | Local task, schedule, quiet hours and dismissal fixture passed. External calendar unverified. |
| T20 | 500-msg transcript, long paste, concurrent runs, mobile/Core         | Partial | `windowMessages` + `ResizeObserver` fix verified via tests/typecheck; live device N/A         |

## Schema & rollback notes

- **Database migrations:** None required. Current Alembic head remains `0020_jarvis_dependable_assistant`.
- **Environment variables:** No new required env vars.
- **Rollback:** Revert the commits on `feat/jarvis-intelligence-core`.
