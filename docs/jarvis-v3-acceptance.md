# JARVIS v3 acceptance evidence

Recorded 26 Dec 2026 against the uncommitted working tree. This is a sign-off inventory, not a rollout, latency, or resource-improvement claim. Feature flags `LANGCHAIN_DRAFT_EDITS`, `LANGGRAPH_TASK_REVIEW`, and `OBSCURA_ENABLED` stayed unset/off. Nothing was committed or deployed.

Baseline measurements in [jarvis-v3-baseline.md](./jarvis-v3-baseline.md) still have profile placeholders. No before/after latency or resource numbers were collected.

## Environment

- Local API: `GET http://127.0.0.1:8000/api/health` returned `{"status":"ok","database":"connected","target":"local","redis":"connected"}`.
- Local schema: `cd backend && uv run alembic current` reported `0029_task_review_graph (head)`.
- Signed-in browser checks used `http://localhost:3000` with the local admin session. `GET /api/settings` without a session returned 401; with the session it returned 200.
- Disposable Postgres: container `jarvis-v3-pg`, image `pgvector/pgvector:0.8.7-pg17`, bind `127.0.0.1:55432`. Tests used `JARVIS_TEST_POSTGRES_URL=postgresql+asyncpg://jarvis:jarvis@127.0.0.1:55432/jarvis`. Local `5433` and production `5432` were not used.
- Mail and Today Calendar both showed **Reconnect Google Workspace in Settings.** No personal Gmail, Calendar, or Sheets writes were attempted.

## Commands

| Command                                                                                                                                                                                                                                                 | Result                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `pnpm lint`                                                                                                                                                                                                                                             | passed (`eslint --max-warnings=0`)                        |
| `pnpm typecheck`                                                                                                                                                                                                                                        | passed                                                    |
| `pnpm test`                                                                                                                                                                                                                                             | 74 passed, 0 failed, 0 skipped                            |
| `pnpm test:evals`                                                                                                                                                                                                                                       | 30 passed                                                 |
| `pnpm test:e2e`                                                                                                                                                                                                                                         | 6 passed                                                  |
| `pnpm build`                                                                                                                                                                                                                                            | passed (Next.js 16.4.6)                                   |
| `JARVIS_TEST_POSTGRES_URL=postgresql+asyncpg://jarvis:jarvis@127.0.0.1:55432/jarvis` plus `backend/tests/test_approval_postgres.py`, `test_task_review_postgres.py`, `test_jarvis_postgres.py`, `test_life_os_rls_writes.py`, `test_v16_schema_0021.py` | 18 passed                                                 |
| `JARVIS_TEST_POSTGRES_URL=... bash scripts/verify-backend.sh --check`                                                                                                                                                                                   | Ruff format/lint passed; pytest **523 passed, 4 skipped** |
| `CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q`                                                                                                                                                                                                 | passed                                                    |

Pytest skips with the disposable URL set:

- `tests/evals/test_recall.py`: private recall dataset and evaluation database required
- `tests/test_live_media.py`: requires FFmpeg
- `tests/test_live_quality_eval.py`: opt-in `JARVIS_RUN_LIVE_EVALS=1`
- `tests/test_task_socket.py`: needs `JARVIS_TEST_SOCKET` disposable Postgres socket

Obscura was not enabled. The `obscura` Compose profile was not started. [backend/scripts/obscura_benchmark.py](../backend/scripts/obscura_benchmark.py) was not run. No 10 cold / 10 warm samples were collected.

## Browser notes

Desktop viewport 1440×900 and a previous 390×844 mobile pass on the same local app.

Passed observations:

- `/life-os?tab=finance` selected the Finance tab.
- `/life-os?tab=tasks&id=c1a2b2f7fb03d2c8299bd8c11cc0` selected Tasks and highlighted **Receipt Recheck**.
- Chat dirty title **Receipt Recheck** disabled Approve. Enter in the title left the proposal `pending` at revision 2.
- Today Approve on the clean draft created one task. Receipt text **Saved · Receipt Recheck** stayed visible with **Open task** → `/life-os?tab=tasks&id=c1a2b2f7fb03d2c8299bd8c11cc0`.
- Chat transcript for the same proposal showed the same receipt and destination after reload.
- Today initially dropped the editor as soon as `/api/jarvis/today` removed the pending row. That receipt path failed, then the Today/Chat drawer/Mail/Calendar surfaces were changed to keep the editor mounted after approve. Re-verify passed on Today and Chat.
- Keyboard: title field through Approve was reachable; dirty Approve stayed disabled.
- Mobile: the editor used a full-screen portal. The portal needed an `admin-command-deck` wrapper so command-deck tokens applied.

Blocked observations:

- Mail Pending drafts and Today Calendar: Google Workspace reconnect required. No Mail or Calendar editor, dirty, Enter, or receipt flow ran.
- Next.js hydration overlays appeared on Today (`workspace.tsx`) and Chat empty state. They did not block the approval flows above.

## A01–A10

| ID  | Status   | Evidence                                                                                                                                                                                                                                                                                              |
| --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A01 | passed   | Browser dirty drafts disabled Approve on Today and Chat. `tests/jarvis-editable-approvals.test.ts` asserts dirty/clean guards. `backend/tests/test_editable_approvals_drafts.py::test_patch_increments_revision_and_stale_approve_conflicts` rejects a stale approve.                                 |
| A02 | untested | Unit coverage exists for edit-id replay/conflict (`test_identical_edit_id_replays_and_mismatched_body_conflicts`) and Postgres concurrent patch (`test_concurrent_patch_keeps_one_winning_revision`). Two live tabs writing different titles, delayed responses, and reconnect UI were not exercised. |
| A03 | untested | Undo reverse-patch unit tests passed (`tests/jarvis-draft-patch.test.ts`, `test_undo_reverse_includes_explicit_clears_and_keeps_zero`). Live generation-during-manual-edit and undo-after-refresh were not run.                                                                                       |
| A04 | untested | `test_approval_reserves_once_and_persists_receipts` passed on disposable Postgres. Batch coverage is a source assertion in `test_editable_approvals_batch.py`. Injected item-two batch failure with zero local writes was not executed as a live or DB fixture in this pass.                          |
| A05 | untested | `test_target_resolution_first_and_ambiguous` passed. Two open drafts in the signed-in UI were not edited by “Make the first one…” / ambiguous “Move it to Friday”.                                                                                                                                    |
| A06 | untested | `test_sixty_labeled_commands` ran 64 deterministic fixtures (en 44, hi-en 16, gu 4) with `LANGCHAIN_DRAFT_EDITS` off. That is not a live LangChain comparison, latency/cost report, or provider-failover edit run.                                                                                    |
| A07 | blocked  | Typed renderer tests passed. Text-only voice helpers assert partial transcripts do not apply and “looks good” only focuses Approve. No real microphone or recorded-audio staging run was available. Text-only coverage does not pass A07.                                                             |
| A08 | untested | Finance unit tests passed (`test_editable_approvals_finance.py`, `test_finance_amounts.py`, `test_planning_bare_one_does_not_set_amount`). The full screenshot conversation across refresh and provider failover was not replayed in the browser.                                                     |
| A09 | untested | Task create receipt and `/life-os?tab=tasks&id=` readback passed from Today and Chat. Hard-refresh restore of every entity, Inbox, and field-diff “Saved with differences” were not fully walked.                                                                                                     |
| A10 | blocked  | External email/calendar/Sheets/browser submit need sandbox accounts. Local Workspace is disconnected. No sandbox Gmail/Calendar/Sheets credentials were configured for this pass.                                                                                                                     |

## T01–T14

| ID  | Status   | Evidence                                                                                                                                                                                                                                                        |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T01 | untested | Browser created task drafts that stayed unwritten until approve, then one matching Life OS row. Generate-description plus voice priority change were not run.                                                                                                   |
| T02 | untested | `test_clear_description_and_due_date` and undo unit tests passed. The live clear/undo round trip was not clicked through.                                                                                                                                       |
| T03 | untested | Editor source ignores stale suggestion revisions. A live second-tab generation race was not run.                                                                                                                                                                |
| T04 | untested | `test_project_delete_preview_includes_linked_tasks` passed. Live delete-cancel was not run.                                                                                                                                                                     |
| T05 | untested | `test_planning_bare_one_does_not_set_amount` passed. The screenshot conversation was not replayed in Chat.                                                                                                                                                      |
| T06 | untested | Amount rejection and explicit ₹0.01 unit tests passed. Every write path was not submitted from the UI.                                                                                                                                                          |
| T07 | untested | `test_t07_two_budgets_then_one_rent_expense` passed in memory. Live finance approve was not run.                                                                                                                                                                |
| T08 | untested | `test_finance_void_requires_reason_before_approve` passed. Live void history was not inspected.                                                                                                                                                                 |
| T09 | untested | Postgres receipt reservation passed. Live double-click, old batch replay, and timeout reconnect were not run.                                                                                                                                                   |
| T10 | untested | Relative due UTC unit tests passed. Owner/chat/device/timezone switching during review was not run.                                                                                                                                                             |
| T11 | untested | `test_habit_log_repeat_does_not_toggle_off` passed. Calendar conflict preview is blocked by Workspace reconnect.                                                                                                                                                |
| T12 | untested | Keyboard and 390×844 mobile editor checks ran. Screen reader and offline recovery were not run.                                                                                                                                                                 |
| T13 | untested | In-memory create-until-approve covers task, project, area, goal, habit, finance entry/budget, commitment, reminder, and schedule. Subtask and habit-log have separate guards. Read/edit/remove for all 12 types, snapshot cache, and reload were not completed. |
| T14 | blocked  | Mail, Calendar, Sheets, Inbox, and alternative-client approvals need sandbox Workspace accounts. Local UI only showed the reconnect alert.                                                                                                                      |

## F01–F04

| ID  | Status   | Evidence                                                                                                                                                                                                                                       |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F01 | passed   | [jarvis-v3-baseline.md](./jarvis-v3-baseline.md) inventories CI, dependencies, and duplicate approval paths. This pass did not add a new dependency lock review beyond the existing baseline.                                                  |
| F02 | untested | LangChain packages import (`test_import_smoke_langchain_and_checkpoint`). The live edit path remains the deterministic interpreter while `LANGCHAIN_DRAFT_EDITS` is off. No old-vs-new output comparison was run.                              |
| F03 | untested | Flag-off graph unit tests passed (`test_task_review_graph.py`). Postgres checkpoint recovery `test_postgres_checkpoint_survives_recompile` passed on `55432`. Crash/rollback rehearsal against a running worker with the flag on was not done. |
| F04 | untested | Obscura remained disabled. No isolation checks or browser scorecard samples were collected.                                                                                                                                                    |

## PR1–PR8

| ID  | Status   | Evidence                                                                                                                                                                                                                                                                                                   |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR1 | untested | Baseline inventory exists. Profile placeholders were not filled. No PR1 before/after measurements.                                                                                                                                                                                                         |
| PR2 | untested | P0 unit/Postgres tests and dirty-approve browser checks passed. Full A02–A04 live evidence is incomplete.                                                                                                                                                                                                  |
| PR3 | untested | Decision/suggestion/validation boundaries exist in the working tree. Public-contract freeze was not separately audited in this pass.                                                                                                                                                                       |
| PR4 | untested | Deterministic 64-command fixture passed with the LangChain flag off. Offline old/new comparison was not run.                                                                                                                                                                                               |
| PR5 | untested | Task-review graph tests and disposable Postgres checkpoint recovery passed. Flag remains off. Storage forecast test passed; live rollback rehearsal did not run.                                                                                                                                           |
| PR6 | untested | Voice helpers live under `src/hooks/voice/`; chat session/facts/background hooks were extracted; `useJarvisVoice` and `useChatWorkspace` remain the facades. `use-jarvis-voice.ts` is still 1803 lines and still constructs `MediaRecorder`. T01–T13, microphone, and full cross-tab tests are incomplete. |
| PR7 | blocked  | F04 untested. T14/A10 blocked without sandbox external accounts.                                                                                                                                                                                                                                           |
| PR8 | untested | Duplicate-path retirement and measured comparison with PR1 were not done. Full CI in this pass passed, which is not a PR8 close.                                                                                                                                                                           |

## Remaining skips and non-claims

- No improvement claim for PATCH latency, approval-to-receipt latency, SQL statements, model calls, or editor rerenders.
- No production deploy, flag enablement, or Obscura promotion.
- `jarvis-v3-pg` is disposable proof infrastructure and is removed after this report.
