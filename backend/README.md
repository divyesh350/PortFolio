# JARVIS v12 FastAPI Backend (`backend/`)

## Overview

Unified Python backend for **Divyesh Portfolio + Project JARVIS v12** running on an isolated Docker bridge network (`jarvis-api` + `jarvis-worker` behind internal Caddy and outbound Cloudflare Tunnel `https://divyesh.mezudion.com`). Supports both single-owner self-hosted mode (`SAAS_MODE=false`) and multi-tenant commercial SaaS (`SAAS_MODE=true` with PostgreSQL `FORCE ROW LEVEL SECURITY`, per-tenant HKDF-SHA256 envelope encryption, `t:{tenantId}:` Redis / `/vault/tenants/{tenantId}` / `tenants/{tenantId}/` B2 namespace isolation, Stripe + Razorpay billing, and Starter/Pro/Ultra entitlements). Consolidates authentication, portfolio CMS, Life OS, Money OS, Universal Approval Engine, 5-stage Onboarding, LangGraph Glass-Box orchestration, multi-provider LLM quota routing, Obsidian Second Brain watchdog + MCP server, Google Workspace MCP + bidirectional Google Tasks sync, Candidate Apply Profile, local Indian-IP Playwright CDP browser automation, Backblaze B2 backups, Neon Singapore disaster-recovery mirroring, and `<= 1 GB` Postgres storage protection into a single persistent async runtime without serverless timeout limits.

Full specifications: [docs/jarvis-v12-prd.md](../docs/jarvis-v12-prd.md) and [docs/jarvis-v11-prd.md](../docs/jarvis-v11-prd.md). Root guide: [README.md](../README.md). Cloudflare Zero Trust setup: [infra/cloudflare/setup.md](../infra/cloudflare/setup.md).

## Responsibilities

- **Auth, Security & Public Isolation (`app/core/`)**: HS256 JWT sessions (`portfolio_admin_session` with `{ sub, email, name, userId, role, onboardingComplete }`), scrypt passwords, AES-256-GCM `ProviderSecret` vault, `job_runner_token` Bearer verification (`timingSafeEqual`), Redis sliding rate limits, secret/URI/OTP/live-URL redaction, shared Redis/settings/ARQ helpers (`core/utils.py`), and `<= 1 GB` database storage watchdog (`core/storage_guard.py`).
- **Local PG17 + Neon Singapore DR (`app/db/`)**: Async SQLAlchemy 2.0 primary pool against `pgvector/pgvector:0.8.7-pg17` (768d HNSW + `pg_trgm`), `alembic` migrations (`0001_jarvis_v11_additive.py`, `0002_jarvis_assistant_name.py`), compressed `pg_dump` backups to Backblaze B2 (`14` daily + `4` weekly), 6-hour core operational mirror sync to Neon Singapore, and automatic read/write failover (`DB_FAILOVER_MODE` or `>= 95%` storage breach).
- **Multi-Provider Router & Quota Protection (`app/router/`)**: Proactive 85% TPM/RPM/RPD/TPD tracking in Redis hydrated from `LlmUsageLog`, balanced provider routing across Gemini, Groq, Mistral, OpenRouter, NVIDIA NIM, Cloudflare Workers AI, Kilo Code Gateway, and optional local CPU LLM (`--profile local-llm`), `WRITE_SAFE_MODELS` gating (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, `mistral-small-2603`), per-provider schema sanitization + `<= 2.2k` tool slicing, Redis/local cooldown circuit breakers, and semantic/dossier cache (`jarvis:hot:dossier:v1`).
- **LangGraph Orchestration & Outbound Safety (`app/agents/`)**: `StateGraph` turn execution (`0ms` deterministic pre-router -> planner -> specialists), Google namespace routing, quick Obsidian idea capture, mutation receipt verification (`verify_mutation_receipts`), ID scrubbing, and rolled-up conversation summaries.
- **Obsidian Shared-Volume Brain & Internal MCP (`app/obsidian/`, `app/rag/`)**: Real-time `watchdog` indexing over `/vault` with SHA-256 `ObsidianNoteIndex` deduplication, safe frontmatter + `[[wikilink]]` Markdown writing, Streamable HTTP/FastMCP tools (`obsidian_mcp`), hybrid vector + `pg_trgm` retrieval (`isPublic` firewall), Layer 1 `PersonaRule` detection, Layer 2 `02:30 IST` memory compaction (`>= 0.82`), and Layer 3 `03:00 IST` Master Dossier + SFT/DPO compilation (`training_compiler.py`).
- **Google Workspace MCP & Tasks Sync (`app/google_workspace/`)**: OAuth2 credential vault + Redis token cache (`jarvis:google:access-token:v1`), hard `gmail.send` / destructive-scope blocking, dynamic Streamable HTTP client targeting Google `/mcp/v1self` (Gmail drafts, Calendar, Drive, Docs, Sheets, Slides, Contacts), and LWW bidirectional REST sync with deletion tombstones between `JarvisTask` and Google Tasks (`*/5` scheduler + instant ARQ push).
- **Candidate Apply Profile & Local Indian-IP Browser (`app/services/candidate_profile.py`, `app/browser/`)**: Resume auto-hydration + interactive AI Q&A completeness scoring (`0–100%`), smart browser provider router (`local_indian_ip` -> `kernel` -> `anchor` -> `browserless` honoring 80% RAM cap, 1 concurrent local session, kill switch, and 15m circuit breakers), Playwright Chromium CDP screencast (`Page.startScreencast` over Redis pub/sub -> `/ws/browser/{session_id}`), interactive Pause/Take Over/Submit/Save controls, SSRF URL validation, and two-stage proposal gating (`browser_apply_plan` -> `browser_apply_submit`).
- **Voice, Background Jobs & Scheduler (`app/voice/`, `app/jobs/`, `app/main.py`)**: Groq Whisper STT + quota-aware Murf Falcon 2.1 / paired Edge-TTS synthesis; FastAPI lifespan `AsyncIOScheduler` (`Asia/Kolkata`) + persistent ARQ `WorkerSettings` (`on_worker_startup` shared Redis client across storage guard, B2 backup, Neon sync, vault index, memory compactor, training compiler, Google Tasks sync, and local browser execution).

## Directory Structure

```text
backend/
├── alembic/
│   ├── env.py
│   └── versions/
│       ├── 0001_jarvis_v11_additive.py
│       ├── 0002_jarvis_assistant_name.py
│       ├── 0003_jarvis_v12_m1_browser_glassbox.py
│       ├── 0004_jarvis_v12_m3_onboarding_preferences.py
│       └── 0005_jarvis_v12_m4_multitenant_rls.py
├── app/
│   ├── main.py                        # FastAPI app, lifespan (DB, Redis, APScheduler, Vault Watcher)
│   ├── api/                           # FastAPI routers + WebSocket endpoints preserving /api/* contracts
│   │   ├── admin_ops.py               # Usage hub, schedules, notifications, feedback, failures, reset, settings
│   │   ├── auth.py                    # /api/auth/{login,logout,me}
│   │   ├── billing.py                 # /api/billing/{status,checkout,webhook} & /api/admin/saas-metrics
│   │   ├── brain_jobs_browser.py      # Brain RAG, training vault, Obsidian sync, job scout, runner, B2, voice preview
│   │   ├── candidate_browser.py       # CandidateApplyProfile, browser sessions, /ws/browser/{session_id} CDP WS
│   │   ├── cms.py                     # Public portfolio/resume + admin CMS CRUD, Multimodal Resume Sync & Drive import (/api/admin/resume/from-drive)
│   │   ├── google_workspace.py        # Google OAuth connect/callback/status, Drive resume listing & manual Google Tasks sync
│   │   ├── health.py                  # /api/health (Local PG17 / Neon DR + Redis probe)
│   │   ├── jarvis.py                  # /api/public/ask, /api/jarvis/{chat,voice-turn,voices}, /api/telegram/webhook
│   │   ├── life_os.py                 # StateSnapshot, StateSummaryPayload UI parity, Life/Money OS, /api/jarvis/approvals/*
│   │   └── onboarding.py              # 5-stage SaaS onboarding draft, live key verify, voice extract, atomic commit & behavior prefs
│   ├── agents/
│   │   ├── outbound_guards.py         # Mutation verification, ActionChips, internal ID scrubber
│   │   └── workflow.py                # LangGraph StateGraph orchestration & deterministic fast paths
│   ├── browser/
│   │   ├── local_runner.py            # Local Playwright Chromium + CDP screencast streamer & Take Over input relay
│   │   ├── provider_router.py         # Smart router (local_indian_ip -> kernel -> anchor -> browserless)
│   │   └── session_manager.py         # SSRF validation, proposal gating, live URL Redis vault & session commands
│   ├── core/
│   │   ├── auth.py                    # require_admin, require_runner_or_admin, Redis distributed rate limiter
│   │   ├── config.py                  # Pydantic Settings
│   │   ├── redaction.py               # Secret/URI/OTP/live-URL scrubber
│   │   ├── security.py                # HS256 JWT, scrypt password hash, AES-256-GCM ProviderSecret crypto
│   │   ├── storage_guard.py           # <= 1 GB PG watchdog, rollup/archive pruner & CLI (`report`, `enforce`)
│   │   └── utils.py                   # Shared get_redis, redis_* string/int helpers, get_jarvis_settings, ARQ pool cache
│   ├── db/
│   │   ├── models/                    # cms.py, jarvis.py, life_os.py, v11.py, base.py
│   │   ├── neon_sync.py               # Compressed B2 pg_dump + Neon Singapore sync & CLI (`import-neon`, `sync-neon`, `backup`)
│   │   └── session.py                 # AsyncEngine manager with Neon failover switching
│   ├── google_workspace/
│   │   ├── auth.py                    # OAuth2 exchange/refresh + gmail.send/URL blocks + Redis token cache
│   │   ├── mcp_client.py              # Streamable HTTP MCP client (/mcp/v1self) + tool filtering & schemas
│   │   └── tasks_sync.py              # Bidirectional LWW Google Tasks <-> JarvisTask engine + tombstones
│   ├── jobs/
│   │   └── worker.py                  # ARQ WorkerSettings + shared DB/Redis runner for all 10 background jobs
│   ├── obsidian/
│   │   ├── mcp_server.py              # FastMCP obsidian_mcp server exposing vault tools
│   │   ├── vault_service.py           # Frontmatter, [[wikilinks]], safe path checks, journal/research writers
│   │   └── vault_watcher.py           # Real-time watchdog + async offloaded scan_and_sync_vault
│   ├── rag/
│   │   ├── hybrid_retriever.py        # pgvector HNSW + pg_trgm/FTS RRF retrieval with isPublic firewall
│   │   ├── memory_compactor.py        # Nightly lossless cluster compaction
│   │   ├── rule_detector.py           # Salutation & standing behavioral rule extractor
│   │   └── training_compiler.py       # Master Dossier, ChatML SFT, and DPO JSONL compiler
│   ├── router/
│   │   ├── circuit_breaker.py         # Redis + in-memory provider/model cooldowns (LA midnight reset for Gemini daily limits)
│   │   ├── model_factory.py           # Multi-provider HTTP/LLM execution, WRITE_SAFE_MODELS guard, fallback chain
│   │   ├── quota_rotator.py           # 85% TPM/RPM/RPD/TPD rotation, load balancing & DB quota hydration
│   │   ├── schema_normalizer.py       # Cross-provider tool schema sanitization & <=2.2k slicer
│   │   └── semantic_cache.py          # JSON cache & hot dossier helpers
│   ├── services/
│   │   ├── b2_storage.py              # Private S3 Backblaze B2 upload/download/verify helpers
│   │   ├── background_llm.py          # Offloaded summaries, tagging & non-critical background inference
│   │   ├── candidate_profile.py       # CandidateApplyProfile hydration, completeness scoring & Q&A interview
│   │   ├── resume_service.py          # Multimodal Gemini PDF parser, CMS diff & transactional sync
│   │   ├── secrets.py                 # DB > env ProviderSecret resolver + AES-256-GCM upserts
│   │   └── state_snapshot.py          # Single-source StateSnapshot builder, jarvis:state:v1 cache & get_ui_state_summary() UI contract
│   └── voice/
│       ├── stt.py                     # Groq Whisper audio transcription
│       └── tts_router.py              # Murf Falcon 2.1 + Edge-TTS quota-routed speech synthesis
├── tests/
│   ├── fakes.py                       # Shared FakeRedis, FakeResult, PubSubDouble, make_enc_secret
│   └── test_*.py                      # M2–M6, health, security, Neon sync, and storage guard suites
├── Dockerfile
├── alembic.ini
├── pyproject.toml                     # Hatch build, deps ([browser], [dev]), pytest config, strict Ruff rules
└── uv.lock
```

## Setup & Development

```bash
cd backend

# Install runtime + dev dependencies (matches uv.lock)
uv sync --frozen --extra dev

# Optional: run local Postgres 17 dev container from repo root
# docker compose -f docker-compose.dev.yml up -d

# Apply Alembic migrations
uv run alembic upgrade head

# Start API locally (hot reload)
uv run uvicorn app.main:app --reload --port 8000

# Start ARQ worker locally
uv run arq app.jobs.worker.WorkerSettings
```

## Verification & Linting

From the repository root, [verify-backend.sh](../scripts/verify-backend.sh) is the single source of truth used by both Husky pre-commit hooks and GitHub Actions CI:

```bash
bash scripts/verify-backend.sh --check       # Ruff format check + Ruff lint + Pytest (35 tests)
bash scripts/verify-backend.sh --fast        # Ruff format check + Ruff lint only
bash scripts/verify-backend.sh --fix         # Auto-fix lint issues & format Python files
```

Or run directly inside `backend/`:

```bash
cd backend
uv lock --check
.venv/bin/ruff format --check .
.venv/bin/ruff check .
.venv/bin/pytest -v
```

## Scheduled Jobs (`Asia/Kolkata`)

| Job Key                       | Schedule                   | Engine            | Purpose                                                                 |
| ----------------------------- | -------------------------- | ----------------- | ----------------------------------------------------------------------- |
| `m1_storage_guard_daily`      | `15 2 * * *` (`02:15 IST`) | APScheduler / ARQ | Enforce `<= 1 GB` PG cap (70% warn, 85% prune+alert, 95% failover)      |
| `m4_memory_compactor_nightly` | `30 2 * * *` (`02:30 IST`) | APScheduler / ARQ | Lossless vector memory cluster compaction (`>= 0.82` cosine)            |
| `m4_self_trainer_nightly`     | `0 3 * * *` (`03:00 IST`)  | APScheduler / ARQ | Compile Master Dossier + SFT/DPO JSONL to `/vault`, B2 & Redis          |
| `m1_nightly_b2_backup`        | `30 3 * * *` (`03:30 IST`) | APScheduler / ARQ | Compressed `pg_dump` -> Backblaze B2 (`14` daily + `4` weekly retained) |
| `m1_neon_mirror_sync`         | `10 0,6,12,18 * * *`       | APScheduler / ARQ | Incremental mirror upsert of core tables to Neon Singapore DR           |
| `m5_google_tasks_sync`        | Every `5 minutes`          | APScheduler / ARQ | Bidirectional Google Tasks REST <-> `JarvisTask` LWW sync               |

## Operational CLIs (Inside Docker `api` Container)

```bash
# Import core tables one-time from Neon Singapore -> Local PG17
docker compose exec api python -m app.db.neon_sync import-neon

# Mirror local core tables to Neon DR or trigger compressed B2 backup
docker compose exec api python -m app.db.neon_sync sync-neon
docker compose exec api python -m app.db.neon_sync backup-b2

# Inspect 1 GB storage watchdog status or run retention pruning
docker compose exec api python -m app.core.storage_guard report
docker compose exec api python -m app.core.storage_guard enforce
```

## Design Decisions

1. **Shared Fail-Open Infrastructure Helpers (`core/utils.py`)**: Centralizing `get_redis(request)`, `redis_get_str`, `redis_set_str`, `redis_delete`, `redis_incr`, `get_jarvis_settings`, and per-loop cached `enqueue_arq_job` removes duplicated Redis `try/except` and SQLAlchemy settings queries while ensuring transient Redis failures degrade gracefully rather than breaking requests.
2. **Persistent Worker Connections (`jobs/worker.py`)**: Opening one decoded `Redis` client on ARQ startup (`on_worker_startup` / `on_worker_shutdown`) eliminates per-job connection handshakes across background tasks.
3. **Strict Isolation & Outbound Guardrails**: `WRITE_SAFE_MODELS` restricts write/tool-calling turns; `gmail.send` scopes/actions are rejected; `CandidateApplyProfile` feeds deterministic ATS answers before falling back to an LLM; and `/api/public/ask` + `/api/resume` stay strictly isolated via `isPublic = true`.
4. **Unified CI/Pre-commit Parity**: `.husky/pre-commit`, `.lintstagedrc.json`, and `.github/workflows/ci.yml` execute `scripts/verify-backend.sh` so strict Ruff rules (`E`, `F`, `I`, `UP`, `B`, `SIM`, `PIE`, `RUF`, `ASYNC`) and `pytest` always match local checks.
5. **UI / API Contract Parity (`services/state_snapshot.py`, `api/life_os.py`)**: `get_ui_state_summary()` maps internal Life OS / Finance / Habits / Setup state directly onto the Next.js `StateSummaryPayload` contract (`dateLabel`, `istDateKey`, `greeting`, `salutation`, `goals`, `tasks`, `habits`, `money`, `schedules`, `services`, `setup`) for `/api/admin/state/summary`, while keeping `get_state_summary()` intact for Redis `StateSnapshot` and `/api/admin/life-os/finance`.
