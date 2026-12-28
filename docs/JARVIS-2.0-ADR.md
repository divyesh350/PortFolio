# JARVIS 2.0 — Architecture Decision Records (ADR)

Recorded 28 Dec 2026 for branch `feat/jarvis-v2-agent-runtime`.

## ADR-001: Branch base

- **Decision:** Branch `feat/jarvis-v2-agent-runtime` from local `main` (`6726da520e9ffff71aa1e5c26bb174dc9f344335`) rather than `origin/main` (`ad129fc1f61ab5f156c362317d6efdd4e380465f`).
- **Context:** Local `main` already contains the merged `feat/jarvis-core-model-training` commit (`56d169b`), and `ml/training/train_qlora.py` has uncommitted edits relative to `6726da5`.
- **Consequence:** Preserves existing local work cleanly; `ml/training/train_qlora.py` stays untouched and unstaged throughout this branch.

## ADR-002: Strangler runtime behind `JARVIS_AGENT_RUNTIME`

- **Decision:** Keep `orchestrator.py` as a compatibility facade and gate the LangGraph agent runtime behind `JARVIS_AGENT_RUNTIME=v1|v2` (default `v1`) and `JARVIS_AGENT_V2_SHADOW=false`.
- **Context:** Already-installed `langgraph` (`1.3.6`) and `langgraph-checkpoint-postgres` (`3.3.0`) power the optional approval review graph (`task_review_graph.py`). Introducing a feature flag allows instant app-layer rollback without dropping additive schema tables.

## ADR-003: Single LLM gateway & strict-free lock

- **Decision:** Keep `backend/app/services/llm_router.py` as the sole LLM gateway. Default `free_only=True` whenever `llmRotationPolicy == "free_first_best"` and fail closed on settings-read failure. Enforce TPM headroom in `select_candidate_models` and `call_llm`.
- **Context:** Prior defaults (`free_only=False`) risked unintended billed calls if settings reads failed or policies drifted.

## ADR-004: Reuse `DurableTaskRun`, `JarvisProposal`, ARQ, and Prisma DDL ownership

- **Decision:**
  - Extend `DurableTaskRun` additively for v2 background tasks rather than creating a parallel task table or continuing to abuse `JarvisArtifact(sourceType="agent_task")`.
  - Add `JarvisEventJournal` (monotonic scoped `seq`), `JarvisOutboxEvent` (transactional ARQ enqueue), `JarvisEvidenceRecord` (immutable tool proofs), `JarvisAgentConfig`, and `RoutineOccurrence`.
  - Keep `JarvisProposal` as the single approval store (fixing `FinanceEntry` scoping, `browser_apply_submit` ledger bypass, and reject-path resume pending).
  - Follow `docs/JARVIS-DATABASE-MIGRATIONS.md`: Prisma owns deployment DDL (`prisma/schema.prisma` + `prisma/migrations/20261228000000_jarvis_v2_agent_runtime/migration.sql`), aligned with SQLAlchemy models and Alembic `0030_jarvis_v2_agent_runtime.py`.

## ADR-005: Legacy data ownership reconciliation

- **Decision:** Do not automatically reassign or delete `(tenantId='default', ownerId='default')` rows into SSO accounts. Ship `backend/scripts/audit_memory_scopes.py` (read-only counts, zero PII) and owner-review import APIs.

## ADR-006: Optional dependencies deferred without silent installation

- **Decision:** Keep `composio` uninstalled behind `JARVIS_COMPOSIO_ENABLED=false` (clean protocol + fake-SDK contract tests + native Google + existing `mcp` `2.3.0`). Do not silently add `@playwright/test` without owner approval.

## ADR-007: Owner + tenant RLS hardening & CSRF protection

- **Decision:** Extend PostgreSQL session context to bind both `app.current_tenant_id` and `app.current_owner_id` (re-applied after mid-request commits, fail closed on error), enforce owner+tenant RLS on scoped tables, and add Origin/Referer CSRF verification for cookie-authenticated mutations on FastAPI.

## ADR-008: Postgres loopback binding in Compose

- **Decision:** Bind `postgres` in `docker-compose.yml` to `127.0.0.1:5432:5432` to match `docker-compose.local.yml` and avoid publishing Postgres on `0.0.0.0`.
