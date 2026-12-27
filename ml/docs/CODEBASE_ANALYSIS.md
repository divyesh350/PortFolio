# JARVIS Codebase Analysis Report

Grounded strictly in the live repository (`feat/jarvis-core-model-training` branched from `main`).

## 1. Existing AI Agents (`backend/app/services/agent_registry.py`)

9 registered agents (single authoritative registry):

| Agent ID    | Name                  | Role                                | Assigned Tools                                                                                                         |
| ----------- | --------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `auto`      | Auto (Orchestrator)   | Master Orchestrator                 | Routes to specialists; free-first LLM router                                                                           |
| `life_os`   | Life OS & Finance     | Operations & Ledger Specialist      | `life_os_read`, `propose_crud`                                                                                         |
| `research`  | Research & Leads      | Deep Research & Lead-Gen Specialist | `research`, `obsidian_save_note`                                                                                       |
| `obsidian`  | Obsidian Second Brain | Knowledge & Living Wiki Specialist  | `obsidian_read_note`, `obsidian_search_vault`, `obsidian_save_note`, `obsidian_create_canvas`, `obsidian_link_project` |
| `browser`   | Browser & Job Applier | Live Browser & Session Automation   | `browser_open_or_apply`                                                                                                |
| `workspace` | Google Workspace      | Calendar & files                    | `workspace_read`, `workspace_propose`                                                                                  |
| `gmail`     | Gmail Monitor         | Inbox Attention & Triage            | `gmail_check_attention`, `gmail_propose_send`                                                                          |
| `skills`    | Skill Architect       | Reusable Workflow & Skill Builder   | `life_os_read`, `workspace_read`, `gmail_check_attention`, `research`, `obsidian_search_vault`, `obsidian_save_note`   |
| `strategy`  | Strategy & Career     | Career & Portfolio Strategist       | `life_os_read`, `research`, `obsidian_save_note`                                                                       |

## 2. Actual Callable Tools (`backend/app/services/neural/routing.py`)

13 verified tools extracted automatically to `ml/configs/tool_schemas.json`:

- **Read-only tools (6):** `life_os_read`, `research`, `obsidian_read_note`, `obsidian_search_vault`, `gmail_check_attention`, `workspace_read`.
- **Obsidian write tools (3):** `obsidian_save_note`, `obsidian_create_canvas`, `obsidian_link_project`.
- **Approval-gated write/action tools (4):** `propose_crud`, `workspace_propose`, `gmail_propose_send`, `browser_open_or_apply`.

No tool named `search_jobs`, `apply_job`, `list_events`, `list_unread`, `send_email`, `open_page`, `check_status`, or `cancel_task` exists as a direct LLM function declaration. Those are mapped either to real tools or to backend control actions / agent routing.

## 3. AI Provider Router & Fallback (`backend/app/services/llm_router.py`)

- Single live router (`call_llm`, `select_candidate_models`) — no second router permitted.
- Policies: `free_first_best` (default), `best_quality`, `hybrid`, `performance`.
- Providers: Gemini, Groq, OpenRouter, Mistral, NVIDIA NIM, OpenAI, Anthropic, DeepSeek (+ optional `local` JARVIS Core added default OFF).
- Redis 429 cooldown circuit breaker, TPM headroom tracking, health bonus/penalty ranking, Groq 413 retry window shrink, and `Settings.allows_private(provider)` gating.
- Tool hops prefer fast non-reasoning models; `WRITE_TOOL_NAMES` require `write_safe=True`.

## 4. Memory & RAG (`backend/app/rag/hybrid_retriever.py`)

- Hybrid `pgvector` HNSW cosine similarity (768d `gemini-embedding-2`, floor `0.65`) + weighted PostgreSQL lexical/trigram FTS fused via Reciprocal Rank Fusion (`K=60`).
- Strict tenant/owner scoping BEFORE ranking, per-session isolation for `chat_session`, shared `major_memory` and `obsidian_note`.
- `isPublic=true` isolation for public endpoints.

## 5. Multi-Agent Orchestration & Swarm (`backend/app/services/swarm/`)

- `SwarmPlan` schema (`PLAN_JSON_SCHEMA`): 2–5 steps, max 3 concurrent workers, max 2 attempts per step, 240s timeout.
- Workers restricted to `READ_ONLY_WORKER_TOOLS`; write tools stay gated through approvals.

## 6. Browser Automation & Career Workflows (`backend/app/browser/`, `backend/app/services/job_workflow.py`)

- Playwright lives exclusively in `jarvis-worker` (`INSTALL_PLAYWRIGHT=true`), never in `src/app`.
- Providers: `docker_chromium`, `browserless`, `anchor`, `kernel` (optional `obscura` CDP sidecar profile).
- Job discovery stays **assist-only** (`no_apply` prohibition enforced by `turn_decision.py`). Submitting applications requires explicit approval via `browser_open_or_apply`.

## 7. Google Workspace & Gmail (`backend/app/services/workspace_actions.py`, `gmail_delivery.py`)

- `workspace_read` handles calendar (max 8 days) and Drive files.
- `workspace_propose` requires `eventId` + `etag` from a prior read before calendar edit/delete; `create_sheet` supports new files or tabs via `spreadsheetId`.
- `gmail_propose_send` queues approval-gated drafts delivered via `gmail_delivery.py`.

## 8. Approvals, Permissions & Receipts (`backend/app/services/approvals/`, `execution_receipt.py`)

- `JarvisProposal` + LangGraph task review interrupt (`task-review-v1`, behind `LANGGRAPH_TASK_REVIEW` flag).
- Editable draft revisions; checkpoints cannot grant permission.
- `ToolReceipt` tracks `scope`, `run_id`, `operation_id`, `status` (`succeeded`/`empty`/`failed`/`unavailable`), `observed_at`, `expires_at` (15m TTL), `validated`, `error_class`.

## 9. Background Tasks & Run States (`backend/app/services/background_agents.py`, `run_state.py`, `browser/worker.py`)

- ARQ jobs: `execute_browser_session_job`, `suggest_skill_from_turn_job`, `distill_turn_memory_job`, `qa_form_job`, `resume_task_review_job`.
- Canonical run state mapping: `queued`, `running`, `paused` → `waiting_approval`, `completed` → `succeeded`, `failed`, `cancelled`, `partial`, `superseded`.

## 10. Existing Limitations & Reliability Notes

- `local_inference.py` previously returned `None` unconditionally (stubbed Wave 5 hook); now extended safely with single-slot semaphore queue cap, timeout, non-thinking payload, and automatic cloud fallback while defaulting OFF.
- `Settings.allows_private(provider)` requires explicit opt-in via `JARVIS_TRUSTED_PRIVATE_PROVIDERS` before private prompts route to a provider.
- Production server has AVX only (no AVX2/AVX-512), requiring explicit non-native `llama.cpp` compilation flags.
- `db_hard_cap_bytes` is 1 GB; binary model weights MUST stay outside PostgreSQL and Git history.
