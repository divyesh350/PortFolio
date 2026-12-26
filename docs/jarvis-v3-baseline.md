# JARVIS v3 implementation baseline

Pinned against `b19f0f8` and the working tree on 26 Dec 2026. This is an inventory, not a release claim.

## CI and secrets

- Tracked `.env.example` lists every `SECRET_CATALOG` env name, including `AUTH_SECRET`.
- Pytest skips repo `.env` (`load_repo_dotenv` returns early under pytest).
- `backend/tests/conftest.py` sets an isolated ephemeral `AUTH_SECRET` when the process has none.
- Postgres integration tests skip unless `JARVIS_TEST_POSTGRES_URL` points at a disposable instance. CI now provisions `pgvector/pgvector:0.8.7-pg17` and sets that URL.

## Dependencies

| Package                         | Current                       | Runtime use                                                    |
| ------------------------------- | ----------------------------- | -------------------------------------------------------------- |
| `langgraph`                     | locked 1.3.6 after the v3 add | task-review interrupt behind `LANGGRAPH_TASK_REVIEW`           |
| `langchain`                     | locked 1.7.1                  | structured draft interpretation behind `LANGCHAIN_DRAFT_EDITS` |
| `langgraph-checkpoint-postgres` | locked 3.3.0                  | AsyncPostgresSaver when the graph flag is on                   |
| JS `@langchain/*` / `langchain` | installed, unused in `src/`   | keep off the TypeScript client                                 |
| `@tanstack/react-query`         | used by Life OS               | reuse for draft queries                                        |
| `zustand`                       | chat + browser stores         | transient editor UI                                            |
| `cmdk`                          | installed, unused             | relationship search                                            |

## Duplicate approval paths

| Surface                   | Path                                                                    | Risk before P0                            |
| ------------------------- | ----------------------------------------------------------------------- | ----------------------------------------- |
| Editor                    | `ApprovalEditor` flush then decide with render-time `detail`            | stale revision, approve after failed save |
| Decide helper             | `loadProposalBinding` trusts caller fallback                            | skips refetch after PATCH                 |
| Today HUD                 | extra Approve/Reject next to the editor                                 | bypasses dirty/save guards                |
| Chat cards                | extra Approve/Reject next to the editor                                 | same                                      |
| Context drawer            | extra Approve/Reject next to the editor                                 | same                                      |
| Mail / Calendar / Browser | `decideProposalRequest` without editor flush                            | stale client binding possible             |
| Batch                     | `POST /proposals/batch-decide` loops `decide_proposal_with_side_effect` | each item commits independently           |
| Chat edits                | `handle_draft_conversation` + regex parser                              | latest draft, partial clause parse        |
| Suggestions               | `grounded_suggestion` and conversation handler                          | fixed template sentence                   |

## Profile placeholders

Capture before/after with the same fixtures:

- PATCH acknowledgement latency
- approval-to-receipt latency
- SQL statements per approve
- model calls per draft edit
- editor rerenders per keystroke

No improvement claim without those measurements.
