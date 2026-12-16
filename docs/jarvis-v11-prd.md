# Project JARVIS v11 — Master Product Requirements Document (PRD) & System Architecture

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

**Sovereign Self-Hosted AI OS: FastAPI Migration, Dockerized Ubuntu + Obsidian Stack, Cloudflare Zero Trust (`divyesh.mezudion.com`), Local Postgres (`<= 1 GB` Budget) + Neon DR, Complete Google MCP + Two-Way Tasks, Smart Multi-Provider Router, Candidate Apply Profile & Inline Live-View Browser Agent**

> **Status:** Implemented Baseline (M1–M6). **Current production** adds v12–v15 ([jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md), [DOCUMENTATION-INDEX.md](./DOCUMENTATION-INDEX.md)). Prior: [jarvis-prd.md](./jarvis-prd.md), [jarvis-system-design.md](./jarvis-system-design.md). Backend: [backend/README.md](../backend/README.md).

| Field                    | Specification                                                                                                                                                                 |
| :----------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Target Domain**        | `https://divyesh.mezudion.com` (Single public origin via outbound-only Cloudflare Tunnel — zero open inbound ports)                                                           |
| **Frontend (Thin UI)**   | Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind CSS v4, Three.js (Iron Man `/` + Monochrome `/admin/**` Command Deck)                                        |
| **Unified Backend**      | FastAPI 0.165+ (Python 3.12/3.13), LangGraph 1.2+, official `mcp` Python SDK 2.3+, SQLAlchemy 2.0 (async) + Alembic, APScheduler + ARQ                                        |
| **Primary & Backup DB**  | Local Docker PostgreSQL 17 (`pgvector/pgvector:0.8.7-pg17`) with `pgvector` (768d HNSW) + `pg_trgm` (`<= 1 GB` strict storage budget) + Neon Singapore warm backup/failover   |
| **Cache & Object Store** | Local Docker Redis 7 (hot cache, `StateSnapshot`, cooldowns, browser streams) + Backblaze B2 private S3 (10 GB free — all binaries, proofs, training datasets, DB backups)    |
| **Second Brain**         | Dockerized Obsidian (`lscr.io/linuxserver/obsidian`) sharing a local `/vault` volume with FastAPI real-time indexing + internal Obsidian MCP                                  |
| **LLM Providers**        | Gemini, Groq, Mistral, OpenRouter + NVIDIA NIM, Cloudflare Workers AI, Kilo Code Gateway, & optional Local CPU LLM (PowerInfer / `llama.cpp`)                                 |
| **Integrations**         | Official Google Workspace MCP (`/mcp/v1self`) (Gmail draft-only, Calendar, Drive, Docs, Sheets, Slides, Contacts) + Google Tasks REST two-way sync + Firecrawl MCP + Telegram |
| **Browser Engine**       | Local Indian-IP Playwright/Chromium (primary, live CDP screencast inside `/admin/chat`) + Kernel / Anchor / Browserless cloud fallback                                        |

---

## 1. Executive Vision & Architectural Shift (v10 → v11)

JARVIS v10 proved the full personal operating system across Vercel Serverless, Neon, and Upstash. JARVIS v11 resolves serverless constraints (60s timeouts, cross-region DB hops, cloud browser minute caps, and external orchestration limits) by consolidating the entire backend into a self-hosted FastAPI + Docker stack on your Ubuntu server, exposed safely through a single Cloudflare-gated domain (`https://divyesh.mezudion.com`).

### Core Architectural Invariants

- **Strict Single-Source Memory Split (Zero Sync Conflicts):**
  - **PostgreSQL (Transactional Truth):** Loans, financial ledger, goals, tasks, habits, proposals, job applications, schedules, and Candidate Apply Profile (`StateSnapshot`). Never duplicated into Markdown notes.
  - **Obsidian (Narrative & Second Brain):** Thoughts, ideas, research reports, study notes, decisions, daily journals, project writeups, and compiled Master Dossiers. Auto-indexed into `pgvector` for hybrid semantic + keyword retrieval.
- **Zero-Exposure Networking:** No public server IP or router port forwarding. All ingress flows through outbound Cloudflare Tunnel (`cloudflared`) with Cloudflare Access (Zero Trust) gating admin and Obsidian routes.
- **Strict `<= 1 GB` Database Ceiling:** Zero binaries in Postgres, automated table pruning/rollups, and nightly compressed backups + logical sync to Neon Singapore and Backblaze B2.
- **Hard Safety Guardrails Preserved:** Autonomous email sending (`gmail.send`) stays blocked; financial mutations, destructive calendar deletes, and browser final form submissions stay gated behind explicit `JarvisProposal` / `ActionChip` approval; public `/` endpoints stay isolated behind the `is_public = true` privacy firewall.

---

## 2. Deployment, Network Topology & Docker Compose Stack

### 2.1 Single-Domain Ingress & Zero Trust Routing (`divyesh.mezudion.com`)

```mermaid
flowchart LR
    User["Browser / Mobile / Telegram"] --> CF["Cloudflare Edge DNS & WAF\nhttps://divyesh.mezudion.com"]
    CF -->|"Public Routes\n/, /api/resume, /api/public/ask,\n/api/telegram/webhook, /api/health"| Tunnel["cloudflared Container\n(Outbound Tunnel Only)"]
    CF -->|"Cloudflare Access (Zero Trust)\n/admin/**, /api/admin/**,\n/api/jarvis/**, /ws/browser/**,\n/obsidian/**"| Tunnel

    Tunnel --> Caddy["Caddy Internal Reverse Proxy"]
    Caddy -->|"UI & SSR"| Next["Next.js 16 Thin Frontend\n(:3000)"]
    Caddy -->|"/api/** & /ws/**"| FastAPI["FastAPI JARVIS Backend\n(:8000)"]
    Caddy -->|"/obsidian/** (Access-Gated)"| Obsidian["Obsidian Selkies Container\n(:3001)"]

    Next -->|"Internal HTTP/SSE"| FastAPI
    FastAPI --> PG[("Local PostgreSQL 17\npgvector + pg_trgm")]
    FastAPI --> Redis[("Local Redis 7\nHot Cache + Streams")]
    FastAPI <-->|"Shared /vault Volume\n+ Watchdog"| Obsidian
    FastAPI <-->|"Local CDP + Screencast"| Browser["Playwright Chromium\nIndian-IP Worker"]
    FastAPI -.->|"Optional Private Tagging"| LocalLLM["Local CPU LLM\nPowerInfer / llama.cpp"]

    FastAPI -->|"Nightly Sync + Failover"| Neon[("Neon Singapore\nBackup DB")]
    FastAPI -->|"Binaries + Backups + SFT/DPO"| B2[("Backblaze B2\nPrivate S3")]
    FastAPI -->|"MCP /v1self + Tasks REST"| Google["Google Workspace"]
    FastAPI -->|"Auto-Switch Router"| CloudLLMs["Gemini / Groq / Mistral /\nNVIDIA / Cloudflare / OR / Kilo"]
```

### 2.2 Docker Compose Service Inventory (Ubuntu Server)

| Container                      | Image / Build                         | Internal Port     | Memory Cap (Old-CPU Safe) | Role & Persistence                                                                                                                                                      |
| :----------------------------- | :------------------------------------ | :---------------- | :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caddy`                        | `caddy:2-alpine`                      | `80` (internal)   | `64 MB`                   | Path-based routing (`/api/*`, `/ws/*` → FastAPI; `/obsidian/*` → Obsidian; `/*` → Next.js), WebSocket upgrades, security headers.                                       |
| `cloudflared`                  | `cloudflare/cloudflared:latest`       | none              | `64 MB`                   | Outbound-only tunnel bound to `divyesh.mezudion.com` using `CLOUDFLARE_TUNNEL_TOKEN`. Zero ports published on host.                                                     |
| `web`                          | `./frontend` (Next.js 16 standalone)  | `3000`            | `512 MB`                  | Thin UI shell: Public 3D Iron Man portfolio + Monochrome `/admin/**` Command Deck. Calls `http://api:8000` internally.                                                  |
| `api`                          | `./backend` (Python 3.12 + FastAPI)   | `8000`            | `768 MB`                  | Complete backend: Auth, CMS, Life OS, LangGraph, LLM Router, Obsidian Watchdog, Google MCP, Scheduler, Voice STT/TTS, WebSocket browser relay.                          |
| `worker`                       | `./backend` (ARQ + Playwright)        | internal          | `1024 MB`                 | Background durable job worker (Obsidian indexing, Job Scout, Memory Compactor, Self-Trainer, Neon backup) + Local Indian-IP Playwright/Chromium browser sessions.       |
| `postgres`                     | `pgvector/pgvector:0.8.7-pg17`        | `5432` (internal) | `512 MB`                  | Primary operational + vector DB (`shm_size: 256mb`, volume at `/var/lib/postgresql/data`, `shared_buffers=128MB`, `work_mem=16MB`).                                     |
| `redis`                        | `redis:7-alpine`                      | `6379` (internal) | `128 MB`                  | Single-MGET hot cache (~1ms local), `StateSnapshot`, cooldowns, rate limits, browser live-frame pub/sub, ARQ queue (`--maxmemory 96mb --maxmemory-policy allkeys-lru`). |
| `obsidian`                     | `lscr.io/linuxserver/obsidian:latest` | `3001` (internal) | `512 MB`                  | Web-accessible Obsidian desktop via Selkies (`shm_size: 512mb`), mounting host `./data/obsidian-vault:/config/vault` shared directly with `api` and `worker`.           |
| `local-llm` (optional profile) | PowerInfer / `llama.cpp` server       | `8080` (internal) | `2.5 GB` (opt-in)         | Activated via Docker Compose profile (`--profile local-llm`) for SmallThinker-4B-A0.6B or Qwen 3.5 2B CPU-only background tagging & offline fallback.                   |

### 2.3 Critical Security Rule for Dockerized Obsidian

`lscr.io/linuxserver/obsidian` uses Selkies and includes an internal container terminal with passwordless `sudo` inside the desktop GUI. Therefore:

- **Never** bind port `3000` or `3001` to `0.0.0.0` on the host.
- **Require** a Cloudflare Access Zero Trust Application Policy (Email OTP / Google OAuth restricted strictly to Divyesh's email) on `/obsidian*` and `/admin*` before traffic reaches Caddy.
- **Run** the Obsidian container without Docker socket access or `--privileged`.

---

## 3. Complete FastAPI Backend Migration & Thin Next.js Architecture

### 3.1 Clean Boundary: Next.js (UI) vs. FastAPI (Everything Else)

- **Next.js (`src/`)** owns zero direct runtime DB/LLM calls when `FASTAPI_INTERNAL_URL` is configured (self-hosted Docker stack).
- Server Components fetch data from `http://api:8000/api/...` via `fetchFastApiJson()` (`src/lib/fastapi-bridge.ts`) forwarding the `portfolio_admin_session` cookie; bridge Route Handlers reuse `proxyLifeOsToFastApi()` (`src/server/jarvis/life-os/api-helpers.ts`).
- Client Components call same-origin `/api/...` and `/ws/...` (routed by Caddy straight to FastAPI with zero CORS friction).
- **FastAPI (`backend/`)** owns 100% of business logic, data access, auth, AI orchestration, MCP clients, cron jobs, and browser execution.

### 3.2 FastAPI Repository Structure (`backend/`)

```text
backend/
├── app/
│   ├── main.py                      # FastAPI app, lifespan (DB pool, Redis, Watchdog, APScheduler)
│   ├── core/
│   │   ├── auth.py                  # require_admin, require_runner_or_admin, distributed rate limits
│   │   ├── config.py                # Pydantic Settings (env bootstrap)
│   │   ├── security.py              # HS256 JWT (matching portfolio_admin_session), scrypt, AES-256-GCM ProviderSecret
│   │   ├── redaction.py             # Secret, URI, OTP & live-URL redactor
│   │   ├── storage_guard.py         # <= 1 GB Postgres watchdog + retention pruner
│   │   └── utils.py                 # Shared get_redis, redis_*, get_jarvis_settings & ARQ pool cache
│   ├── db/
│   │   ├── session.py               # Async SQLAlchemy engine (primary local PG + Neon backup pool)
│   │   ├── models/                  # Relational parity with Prisma schema + v11 models
│   │   └── neon_sync.py             # Automated Neon backup & emergency failover switch
│   ├── router/
│   │   ├── model_factory.py         # Multi-provider LangChain/httpx client + WRITE_SAFE_MODELS guard
│   │   ├── quota_rotator.py         # 85% TPM/RPM/RPD/TPD proactive rotation + load balancing
│   │   ├── circuit_breaker.py       # Redis cooldowns (30s/60s/3600s/LA midnight)
│   │   ├── schema_normalizer.py     # Per-provider JSON schema sanitizer + <=2.2k tool slicer
│   │   └── semantic_cache.py        # Redis JSON & hot dossier cache helpers
│   ├── agents/
│   │   ├── workflow.py              # LangGraph StateGraph (0ms Pre-Router -> Planner -> Specialists)
│   │   └── outbound_guards.py       # Anti-hallucination mutation verification, ActionChips & ID scrubber
│   ├── rag/
│   │   ├── hybrid_retriever.py      # pgvector HNSW + pg_trgm/tsvector + RRF (isPublic firewall)
│   │   ├── rule_detector.py         # Layer 1 PersonaRule auto-adaptation
│   │   ├── memory_compactor.py      # Layer 2 nightly (category, is_public) cluster compaction (>=0.82)
│   │   └── training_compiler.py     # Layer 3 + Living Self-Training Vault (Dossier + SFT + DPO JSONL)
│   ├── obsidian/
│   │   ├── vault_watcher.py         # Real-time watchdog observer over /vault -> auto-index to pgvector
│   │   ├── vault_service.py         # Markdown writer (YAML frontmatter, wikilinks, conflict-safe edits)
│   │   └── mcp_server.py            # Internal FastMCP server (mcp SDK) exposing vault tools
│   ├── google_workspace/
│   │   ├── auth.py                  # OAuth2 refresh + Redis access-token cache (no gmail.send)
│   │   ├── mcp_client.py            # Dynamic per-service Streamable HTTP client to Google /mcp/v1self
│   │   └── tasks_sync.py            # Bidirectional Google Tasks REST <-> JarvisTask sync engine
│   ├── browser/
│   │   ├── provider_router.py       # Smart router: local_indian_ip -> kernel -> anchor -> browserless
│   │   ├── local_runner.py          # Playwright Chromium + CDP Page.startScreencast & Take Over input relay
│   │   └── session_manager.py       # Proposal gating, SSRF checks, live URL Redis vault & session state
│   ├── voice/
│   │   ├── stt.py                   # Groq Whisper audio transcription
│   │   └── tts_router.py            # Murf Falcon 2.1 + Paired Edge-TTS twins (80%/95% quota switch)
│   ├── services/                    # b2_storage, background_llm, candidate_profile, resume_service, secrets, state_snapshot
│   ├── jobs/
│   │   └── worker.py                # ARQ async job worker (persistent startup Redis + zero 60s timeout limits)
│   └── api/                         # Routers + WS (/ws/browser/{session_id}) preserving /api/* URL contracts
├── tests/                           # Shared fakes.py + M2-M6, health, security, Neon sync & storage guard suites
├── pyproject.toml                   # Strict Ruff lint/format rules & Hatch config
├── uv.lock                          # Locked Python 3.12 dependency graph (uv)
└── alembic/                         # Schema migrations (0001_jarvis_v11_additive.py)
```

### 3.3 Replacing Serverless-Only Overhead Cleanly

Because FastAPI + ARQ run persistently inside Docker, Upstash Redis, Upstash QStash, and Inngest become optional rather than mandatory:

- **Local Redis 7** replaces Upstash Redis for `<1ms` latency (zero daily command limits).
- **APScheduler + ARQ** replaces QStash + Inngest for the 15-minute briefing tick, 5-minute Google Tasks sync, nightly Memory Compactor (`02:30 IST`), Self-Trainer (`03:00 IST`), Browser Login Health (`06:30 IST`), Job Scout (`08:30 IST`), and Neon Backup (`03:30 IST`).
- Existing `/admin/schedules` UI remains intact—showing `Engine: Local ARQ | Manual` with Pause/Resume, rationale, and Run Now controls.

---

## 4. Database Architecture: Local Primary + Neon Backup & Strict `<= 1 GB` Plan

### 4.1 Local Primary + Neon Warm Disaster Recovery

- **Day-to-Day Operations:** All reads, writes, `StateSnapshot` updates, and `pgvector` HNSW queries hit Local PostgreSQL 17 over the Docker bridge network (`<1–2ms` query time).
- **Automated Neon Sync (`neon_sync.py`):**
  - **Nightly Logical Backup (`03:30 IST`):** Exports a compressed `pg_dump --format=custom` snapshot to Backblaze B2 (`db-backups/jarvis-YYYY-MM-DD.dump.zst`, keeping last 14 daily + 4 weekly snapshots).
  - **Neon Mirror Sync (Every 6 hours + on critical Finance/Resume/Profile writes):** Upserts core operational tables (`AdminUser`, `Project`, `Experience`, `SkillGroup`, `ResumeDocument` metadata, `ProviderSecret`, `JarvisSettings`, `CandidateApplyProfile`, `LifeArea`, `LifeGoal`, `WorkspaceProject`, `JarvisTask`, `HabitDefinition`, `HabitLog`, `FinanceEntry`, `JobApplication`, `PersonaConfig`, `PersonaRule`) into Neon Singapore (excluding bulky transient logs so Neon free 0.5 GB limit is never breached).
  - **Failover Mode (`DB_FAILOVER_MODE`):** If local Postgres fails healthcheck (`SELECT 1`) or reaches 95% of the 1 GB disk cap, FastAPI automatically switches read/write sessions to Neon Singapore and sends an urgent Telegram alert until local storage is reclaimed.

### 4.2 Strict `<= 1 GB` Storage Budget Allocation & Enforcement

| Table Group                                                                                                                                       | Budget Allocation                 | Hard Enforcement & Pruning Policy (`storage_guard.py`)                                                                                                                                                                             |
| :------------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core Operational & CMS** (`FinanceEntry`, `JarvisTask`, `LifeGoal`, `Habit*`, `JobApplication`, `CandidateApplyProfile`, `ProviderSecret`, CMS) | `~25 MB`                          | Never pruned automatically. Zero binary blobs stored (`file_bytes` & `proof_screenshot_base64` strictly `NULL`; stored in Backblaze B2).                                                                                           |
| **Vector Brain** (`KnowledgeEmbedding` + HNSW + `pg_trgm`)                                                                                        | `~450 MB` (~40,000–50,000 chunks) | Superseded (`is_active = false`) chunks purged permanently after 30 days. Nightly Memory Compactor merges near-duplicates (`>= 0.82`).                                                                                             |
| **Chat History** (`JarvisMessage` + `JarvisProposal`)                                                                                             | `~120 MB`                         | Messages older than 90 days are distilled into Obsidian monthly archive notes (`99-JARVIS/Archives/YYYY-MM.md`), backed up to B2 as JSONL, and pruned from Postgres. Expired proposals purged after 14 days.                       |
| **Telemetry & Evals** (`LlmUsageLog`, `CronRunLog`, `TurnFailure`, `AgentFeedback`)                                                               | `~80 MB`                          | `LlmUsageLog` raw rows rolled up into `LlmUsageDailySummary` after 14 days and deleted. `CronRunLog` pruned after 30 days. Resolved `TurnFailure` rows exported to B2 and pruned after 45 days.                                    |
| **WAL, Indexes & Safety Headroom**                                                                                                                | `~325 MB`                         | Weekly `VACUUM (ANALYZE)` + `REINDEX` check. Postgres configured with `max_wal_size = 128MB`.                                                                                                                                      |
| **Hard Cap Watchdog**                                                                                                                             | **1,024 MB Max**                  | Daily check via `SELECT pg_database_size(current_database())`: **70%** → Admin warning badge; **85%** → auto-trigger aggressive log rollup + Telegram alert; **95%** → shed telemetry writes & engage Neon fallback safety notice. |

---

## 5. Obsidian Second Brain & Self-Improving Memory Design

### 5.1 Vault Folder Taxonomy (`/vault`)

Mounted simultaneously inside the `obsidian` container (for visual editing, Graph View, Canvas, and mobile sync via Obsidian Git/Syncthing) and inside `api`/`worker` containers (for zero-latency local file access):

```text
/vault/
├── 00-Inbox/Thoughts/        # Quick voice/chat brain dumps captured by JARVIS
├── 01-Ideas/                 # Startup ideas (Mezudion, Fresh Pallet, side projects)
├── 02-Research/              # Web & Browser Agent deep-research reports with source URLs
├── 03-Study/                 # System design, AI/ML, DSA, and interview prep notes
├── 04-Decisions/             # Architecture Decision Records (ADRs) & life decisions
├── 05-Journals/              # Daily/weekly reflections (YYYY/YYYY-MM-DD.md)
├── 06-Projects/              # Deep technical writeups (Portfolio, JARVIS, Mezudion, etc.)
└── 99-JARVIS/
    ├── Dossier/              # Auto-synced mirror of jarvis-master-dossier.md (read-only)
    └── Archives/             # 90-day compressed chat digests
```

- **Forbidden in Obsidian (Postgres-only):** Tasks, habit check-ins, loan balances, expense entries, and scheduled cron state—preventing dual-write conflicts.

### 5.2 Real-Time Bidirectional Sync Pipeline

1. **Obsidian → JARVIS Brain (Read & Index):**
   - `vault_watcher.py` (`watchdog`) listens for `.md` create/modify/delete events in `/vault` (ignoring `.obsidian/`, `.trash/`, and `99-JARVIS/Dossier/`).
   - Computes `sha256(file_bytes)` and compares against `ObsidianNoteIndex` table in Postgres. Unchanged files incur `0` tokens.
   - Changed files are parsed for YAML frontmatter (`tags`, `category`, `is_public: false` default, `updated`), split into Markdown-heading-aware ~800-char chunks (120-char overlap), optionally auto-tagged/summarized by Cloudflare Workers AI / Local CPU LLM (0 Gemini/Groq cost), embedded via locked `gemini-embedding-2` (`768d`), and upserted into `KnowledgeEmbedding` (`source_type = "obsidian"`, `source_ref = relative_path`).
   - Deleting or renaming a note immediately soft-deletes/updates its old vectors so stale knowledge never leaks into answers.
2. **JARVIS → Obsidian (Capture Thoughts, Ideas & Research):**
   - New `BrainAgent` / `ObsidianAgent` tools (also exposed via internal Python `mcp` `MCPServer`):
     - `capture_thought(title, content, folder, tags, related_topics)`: Writes a clean Markdown file with YAML frontmatter and auto-discovered `[[wikilinks]]` to existing related notes in `/vault`.
     - `append_daily_journal(entry, section)`: Appends timestamped thoughts/reflections into `05-Journals/YYYY/YYYY-MM-DD.md`.
     - `save_research_report(topic, summary, key_findings, sources)`: Persists structured web/browser research into `02-Research/<slug>.md`.
     - `search_obsidian_vault(query, folder?)`: Runs hybrid vector + `pg_trgm` retrieval scoped to `source_type = "obsidian"` and returns exact file paths + excerpts.
3. **Continuous Self-Improvement Loop (Obsidian → Training Vault → Future Personal LLM):**
   - Nightly `03:00 IST` `training_compiler.py` incorporates newly updated Obsidian `04-Decisions/`, `06-Projects/`, and `03-Study/` notes alongside `PersonaRule`, `AgentFeedback`, and `ResumeDocument` into `jarvis-master-dossier.md` (mirrored to `99-JARVIS/Dossier/` + cached in Redis `jarvis:hot:dossier:v1`) and updates `jarvis-sft-dataset.jsonl` + `jarvis-dpo-pairs.jsonl` in Backblaze B2.
   - When SFT reaches `500+` examples and DPO reaches `100+` pairs, you export the B2 JSONL files, fine-tune a small Apache 2.0 base (`Qwen 3.5 2B` / `Gemma 4 E2B`) via Unsloth QLoRA on a free/low-cost cloud GPU, and drop the resulting `.gguf` into the Ubuntu `local-llm` container as your personal zero-cost model.

---

## 6. Smart Multi-Provider LLM Router & Maximum Token-Saving Design

### 6.1 Complete Provider Pool & Workload Specialization Matrix

All external providers speak OpenAI-compatible HTTP (or native Gemini REST) with zero heavy extra SDKs, managed via AES-256-GCM `ProviderSecret` on `/admin/settings`.

| Workload / Specialist                                                                      | Primary Model                                                      | Fallback Chain (Auto-Switch at 85% Quota / 429 / 503 / Empty)                                                                                      | Token & Safety Policy                                                                                        |
| :----------------------------------------------------------------------------------------- | :----------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| `voice` (Live Call & Chit-Chat)                                                            | Groq `qwen/qwen3.8-27b` (`reasoning_effort: none`)                 | Groq `llama-3.1-8b-instant` → Cloudflare `@cf/meta/llama-4-scout-17b-16e-instruct` → Gemini `gemini-2.5-flash-lite` → Mistral `mistral-small-2603` | `max_tokens: 180`, 0 RAG, 0 tools, `3500ms` timeout.                                                         |
| `planner` (Intent & Fan-Out)                                                               | Groq `openai/gpt-oss-20b` (`low/hidden`)                           | Gemini `gemini-2.5-flash-lite` → Cloudflare `@cf/google/gemma-4-26b-a4b-it` → Mistral `mistral-small-2603`                                         | Bypassed completely by 0ms Pre-Router on ~60% of turns.                                                      |
| `ops` & `finance` (`WRITE_SAFE_MODELS` ONLY)                                               | Gemini `gemini-4-hydrogen` (`low/high`, temp `0.1`)                | Groq `openai/gpt-oss-120b` → Mistral `mistral-small-2603`                                                                                          | Strictly locked to write-safe models. Tool schemas sliced to `<= 2.2k` tokens/turn.                          |
| `research` & `browser` (Web / MCP / Live Browser)                                          | Gemini `gemini-4-hydrogen` (`medium`, temp `0.1`)                  | Groq `openai/gpt-oss-120b` → NVIDIA NIM `nemotron-3-ultra-550b-a55b` → Mistral `mistral-small-2603`                                                | Dynamic MCP tool loading (loads only active service tools).                                                  |
| `strategy` & `brain` (Deep Coaching & Synthesis)                                           | Gemini `gemini-4-hydrogen` (`high/xhigh`)                          | NVIDIA NIM `nemotron-3-ultra-550b-a55b` (1M ctx) → NVIDIA NIM `deepseek-v4.1-flash` → Groq `openai/gpt-oss-120b` → OpenRouter `:free`              | Uses cached `[COMPILED MASTER DOSSIER]` prefix.                                                              |
| Background Jobs (Obsidian tagging, Rolling Summary, `rule_detector`, Job Scout pre-filter) | Cloudflare Workers AI (`gemma-4-26b-a4b-it` / `llama-4-scout-17b`) | Local CPU LLM (`SmallThinker-4B-A0.6B` / `Qwen 3.5 2B`) → NVIDIA NIM `deepseek-v4.1-flash` → Kilo Code (`nemotron-3.5-lightning:free`)             | Offloads 50–60% of total daily tokens off Gemini & Groq. (Never send private journals/finance to Kilo Code). |
| Public Recruiter AI (`/api/public/ask`)                                                    | Cloudflare Workers AI (`llama-4-scout-17b-16e-instruct`)           | Groq `openai/gpt-oss-20b` → Gemini `gemini-2.5-flash-lite`                                                                                         | Strict `is_public = true` only; never uses NVIDIA NIM (non-commercial TOS).                                  |
| Embeddings (Strictly Locked)                                                               | Gemini `gemini-embedding-2` (768d)                                 | None (Strict Lock)                                                                                                                                 | Prevents vector-space mismatch in `pgvector`.                                                                |

### 6.2 Five-Layer Token-Saving Engine

1. **0ms Deterministic Pre-Router:** Handles greetings, simple habit pings, pending proposal approvals (`yes`/`approve`), quick thought captures (`"note:"` / `"idea:"`), and direct `ActionChip` clicks with `0` planner tokens.
2. **StateSnapshot Compression:** Injects exact tasks, loan progress, habits, and calendar summary in ~100–150 tokens from local Redis (`jarvis:state:v1`), eliminating redundant SQL/RAG calls.
3. **Dynamic Tool Slicing (`<= 2.2k` tokens):** Never binds all 66 Google MCP tools or all browser/Obsidian tools at once. The pre-router/planner declares `tool_namespaces: ["tasks", "obsidian", "google_docs"]`, and FastAPI binds only the 4–8 tools required for that turn.
4. **Proactive 85% Quota Rotation & Load Balancing:** `quota_rotator.py` tracks live per-model RPM, TPM, RPD, and TPD in local Redis (hydrated from Postgres on restart). At `>= 85%` of any window, traffic smoothly shifts to the next healthy provider before hitting a hard `429`.
5. **Semantic Cache & Content Hashing:** Identical Firecrawl URLs (15m), Google Places searches (10m), Obsidian note hashes (`sha256`), and static dossier prefixes (`jarvis:hot:dossier:v1`) avoid redundant LLM and embedding calls.

---

## 7. Candidate Apply Profile & Proactive Job-Readiness Onboarding

### 7.1 Location & UX (`/admin/preferences` → Career & Apply Profile Tab)

Adds a dedicated **Apply Readiness Profile** inside `/admin/preferences` (also reachable from `/admin/career`) with two modes:

- Structured Auto-Hydrated Form + Completeness Meter (`0–100%`)
- **"Complete with JARVIS" Interactive AI Interview Mode:** JARVIS inspects which required application fields are missing and asks concise, 1–2 question batches (via clickable chips or free text) right in the Preferences drawer or `/admin/chat`, saving answers directly to `CandidateApplyProfile`.

### 7.2 Resume Auto-Hydration vs. Missing Screening Questions (`CandidateApplyProfile` Schema)

| Field Group                                                  | Source                       | Exact Fields Stored                                                                                                                                                                                |
| :----------------------------------------------------------- | :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Auto-Hydrated From Active Resume (editable override)**     | `ResumeDocument.parsed_json` | `full_name`, `email`, `total_experience_years`, `current_role`, `current_company`, `primary_skills[]`, `highest_education`, `top_projects_summary`                                                 |
| **Compensation & Notice (AI asks if missing)**               | Interactive Onboarding Q&A   | `current_ctc_inr`, `expected_ctc_min_inr`, `expected_ctc_target_inr`, `variable_bonus_notes`, `is_ctc_negotiable`, `notice_period_days`, `is_serving_notice`, `earliest_joining_date`              |
| **Location, Work Mode & Auth (AI asks if missing)**          | Interactive Onboarding Q&A   | `current_city`, `preferred_locations[]`, `willing_to_relocate`, `work_mode_preference` (`remote \| hybrid \| onsite \| any`), `work_authorization_india`, `requires_visa_sponsorship`              |
| **Links & Contact (AI asks if missing)**                     | Interactive Onboarding Q&A   | `phone_number`, `portfolio_url` (`https://divyesh.mezudion.com`), `github_url`, `linkedin_url`, `leetcode_or_other_urls[]`                                                                         |
| **Standard Screening Narrative Bank (AI drafts & confirms)** | AI-Drafted + User-Approved   | `reason_for_switch`, `three_line_pitch`, `proudest_project_metric`, `preferred_company_stage`, `custom_qa_overrides` (JSON map of common questions like _"Are you comfortable with a 5-day WFO?"_) |

### 7.3 Runtime Integration

- Whenever a user uploads a new Resume PDF on `/admin/resume`, FastAPI refreshes the auto-hydrated fields without overwriting manually confirmed CTC/Notice answers, and flags any newly detected gaps.
- When Job Scout scores roles or the Browser Agent fills an ATS/Naukri/Instahyre form, it pulls exact deterministic answers from `CandidateApplyProfile` first—only calling an LLM for custom open-ended essays grounded in `ResumeDocument` + Obsidian `06-Projects/`. If a form asks a brand-new required question not in the profile, JARVIS pauses and asks the user in Chat/Telegram, then saves the answer back into `custom_qa_overrides` so it is never asked twice.

---

## 8. Complete Google Workspace MCP & Two-Way Google Tasks Sync

### 8.1 Official Google Workspace MCP Integration (`google_workspace/mcp_client.py`)

Uses the official Python `mcp` SDK (`2.3+`, Streamable HTTP transport) to connect directly to Google's hosted `/mcp/v1self` endpoints (non-interactive headless endpoints avoiding MCP form elicitation hangs), reusing your encrypted Google OAuth refresh token (`google_refresh_token`) and Redis access-token cache (`jarvis:google:access-token:v1`):

| Service      | Endpoint                                        | Scopes Requested               | Dynamic Tool Slice Exposed to JARVIS                                            | Safety Guardrail                                                                                    |
| :----------- | :---------------------------------------------- | :----------------------------- | :------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------- |
| **Gmail**    | `https://gmailmcp.googleapis.com/mcp/v1self`    | `gmail.modify`                 | `search_threads`, `get_message`, `create_draft`, `manage_labels`                | Draft-only. `gmail.send` scope & send actions are hard-blocked; opens Gmail Draft via `ActionChip`. |
| **Calendar** | `https://calendarmcp.googleapis.com/mcp/v1self` | `calendar`                     | `list_events`, `find_free_time`, `create_event`, `update_event`, `delete_event` | Event deletion requires `delete_calendar_event` `JarvisProposal`.                                   |
| **Drive**    | `https://drivemcp.googleapis.com/mcp/v1self`    | `drive.file`, `drive.readonly` | `search_files`, `read_file_content`, `create_file`, `copy_file`                 | Read/create only; destructive delete/share disabled.                                                |
| **Docs**     | `https://docsmcp.googleapis.com/mcp/v1self`     | `documents`                    | `get_document`, `create_document`, `append_or_update_text`                      | Ideal for project specs, cover letters, interview guides.                                           |
| **Sheets**   | `https://sheetsmcp.googleapis.com/mcp/v1self`   | `spreadsheets`                 | `get_spreadsheet`, `read_range`, `append_rows`, `update_range`                  | Syncs monthly Finance ledger exports or Job Application tracker sheets on request.                  |
| **Slides**   | `https://slidesmcp.googleapis.com/mcp/v1self`   | `presentations`                | `get_presentation`, `create_presentation`, `replace_text_placeholders`          | Best used for structured outline decks & template fills.                                            |
| **Contacts** | `https://peoplemcp.googleapis.com/mcp/v1`       | `contacts.readonly`            | `search_contacts`                                                               | Looks up recruiter/client emails before creating Gmail drafts.                                      |

**Lazy Connection & Caching:** FastAPI caches each service's filtered tool schema in Redis for 24h and opens a Streamable HTTP MCP connection only when the planner selects that namespace—keeping turn token footprint lean and staying comfortably inside Google's free 5,000 MCP requests/day/product Standard Tier.

### 8.2 Bidirectional Google Tasks Sync (`google_workspace/tasks_sync.py`)

Since Google Tasks does not yet have a hosted MCP server, JARVIS implements a clean two-way REST sync (`https://tasks.googleapis.com/tasks/v1`, scope `https://www.googleapis.com/auth/tasks`):

- **Schema Additions on `JarvisTask`:** `google_task_id` (unique nullable), `google_task_list_id`, `google_etag`, `google_updated_at`, `sync_status` (`synced | pending_push | error`).
- **JARVIS → Google (Real-Time Push):** Every task creation, title/due-date edit, status toggle (`todo`/`done`), `ActionChip` tap, or deletion dispatches an async background ARQ task pushing the exact mutation to Google Tasks within ~1–2 seconds.
- **Google → JARVIS (5-Minute Pull):** FastAPI APScheduler polls `tasks.list?showCompleted=true&showHidden=true&updatedMin=<last_sync_iso>` every 5 minutes (plus an on-demand **"Sync Tasks Now"** button in `/admin/workspace`), upserting edits/completions made on your phone or Gmail sidebar back into local Postgres and invalidating `jarvis:state:v1`.
- **Conflict Resolution:** Last-write-wins using UTC `updated_at` vs. Google's `updated` timestamp; tombstoned deletions propagate cleanly without resurrecting deleted tasks.

---

## 9. Local Indian-IP Browser Agent, Inline Chat Live View & General Action Mode

### 9.1 Hybrid Browser Provider Priority (`browser/provider_router.py`)

Because the Ubuntu server runs on your local Indian IP, browser routing flips to local-first with cloud fallbacks:

1. **`local_indian_ip` (Primary — $0 Cost):** Playwright Chromium running inside the `worker` Docker container with persistent encrypted browser profiles (`SessionVaultEntry`) and real Indian network routing—ideal for Naukri, Instahyre, Hirist, Indian career portals, and web research.
2. **Cloud Fallbacks (`kernel` → `anchor` → `browserless`):** Automatically engaged if local RAM `> 80%`, local concurrent session limit (max 1 active local browser on old CPU) is busy, or a site blocks the local IP.

### 9.2 Live Interactive Browser View Inside `/admin/chat`

When you ask JARVIS to research a website, verify live pricing/docs, or apply to a job, Chat renders an inline collapsible **Live Browser Viewport Card** right inside the conversation stream:

- **Transport:** Playwright starts a lightweight Chrome DevTools Protocol screencast (`Page.startScreencast`, JPEG quality `60`, max width `1280`, `2–4 FPS` to keep CPU & Cloudflare Tunnel bandwidth tiny) and publishes frames to Redis pub/sub → FastAPI authenticated WebSocket (`/ws/browser/{session_id}`) → Next.js `<canvas>` viewer inside `CommandChatV9`.
- **Interactive Human-in-the-Loop Controls (Inline in Chat):**
  - **Live Action Log:** Real-time step pills (_"Opened url..."_, _"Filled Expected CTC..."_, _"Waiting for your confirmation"_).
  - **Pause / Resume AI:** Freezes the agent loop cleanly.
  - **Take Over:** Enables direct mouse click, scroll, and keyboard input over the WebSocket into Playwright so you can solve a CAPTCHA, enter an OTP, or log in directly inside Chat without switching windows.
  - **Approve Submit:** Required before any final form submit, login mutation, or external action executes.
  - **Save to Obsidian:** Captures page findings/summary + screenshot proof into `02-Research/<slug>.md` (proofs archived to B2).
  - **Kill:** Immediately closes the browser context and clears the Redis live channel.

### 9.3 Dual Browser Operating Modes

- **Job Application Mode:** Uses `CandidateApplyProfile` + active Resume PDF + `browser_apply_plan` → `browser_apply_submit` two-stage gating + 24h Session Vault + LinkedIn assist-only safety + B2 confirmation screenshot proof.
- **General Web Research & Action Mode ("Do Anything" with Guardrails):**
  - Examples: _"Research top 5 PG options near Mahadevapura with reviews and save to Obsidian"_, _"Open X website, compare plans, and put them in a Google Sheet"_, or _"Go to portal Y and prepare this form for me"_.
  - `BrowserAgent` + `ResearchAgent` combines Firecrawl MCP (fast headless search/scrape), Google Places, and Live Playwright Chromium (for JS-heavy/interactive sites), streaming the live viewport in Chat.
  - **Action Safety Boundary:** Read, navigate, scroll, search, filter, and extract run autonomously. Any form submission, account purchase/payment, password entry, message/email send, or destructive delete pauses in review state and renders an inline **Approve Action / Skip** chip in Chat and Telegram.

---

## 10. Database Schema Additions (v11 Migration)

All v10 tables are preserved identically in local PostgreSQL (`pgvector/pgvector:0.8.7-pg17`). v11 adds:

| Table / Column Change                    | Key Fields                                                                                                                                                                                                                                                                                               | Purpose                                                                                                                 |
| :--------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| **`CandidateApplyProfile`** (new)        | `id`, `current_ctc_inr`, `expected_ctc_min_inr`, `expected_ctc_target_inr`, `notice_period_days`, `current_city`, `preferred_locations[]`, `work_mode`, `willing_to_relocate`, `work_auth`, `phone`, `links_json`, `narrative_bank_json`, `custom_qa_overrides_json`, `completeness_score`, `updated_at` | Single source of truth for job-application screening answers (hydrated with Resume + interactive Q&A).                  |
| **`ObsidianNoteIndex`** (new)            | `id`, `relative_path` (UK), `folder`, `title`, `content_hash`, `frontmatter_json`, `tags[]`, `wikilinks[]`, `is_public`, `chunk_count`, `last_indexed_at`                                                                                                                                                | Tracks `/vault` file hashes so unchanged notes use `0` embedding tokens and deletes clean up vectors.                   |
| **`LlmUsageDailySummary`** (new)         | `date_ist`, `provider`, `model`, `surface`, `request_count`, `input_tokens`, `output_tokens`, `error_count`, `avg_latency_ms`                                                                                                                                                                            | Enables pruning raw `LlmUsageLog` rows after 14 days while keeping long-term `/admin/usage` history under the 1 GB cap. |
| **`JarvisTask`** (columns added)         | `google_task_id` (UK), `google_task_list_id`, `google_etag`, `google_updated_at`, `sync_status`                                                                                                                                                                                                          | Powers conflict-safe bidirectional Google Tasks sync.                                                                   |
| **`BrowserSession`** (columns added)     | `mode` (`job_apply \| web_research \| web_action`), `provider_used` (`local_indian_ip \| kernel \| anchor \| browserless`), `obsidian_note_path`                                                                                                                                                         | Extends browser sessions beyond jobs to general inline Chat research & actions.                                         |
| **`ProviderSecret`** (new provider keys) | `nvidia_api_key`, `cloudflare_account_id`, `cloudflare_api_token`, `kilo_gateway_enabled`, `local_llm_url`, `neon_backup_url`                                                                                                                                                                            | AES-256-GCM encrypted on `/admin/settings`, keeping `CachedProviderKeys` cleanly typed.                                 |

---

## 11. Phased Implementation Roadmap (Cursor-Ready Milestones)

Migrate incrementally so your live site stays operational throughout the transition:

| Milestone                                                                        | Scope & Deliverables                                                                                                                                                                                                                                                                                                           | Exit Criteria / Verification                                                                                                                                                                                                |
| :------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1 — Docker Ubuntu Infrastructure & Cloudflare Zero Trust**                    | `docker-compose.yml` (`caddy`, `cloudflared`, `postgres 0.8.7-pg17`, `redis`, `obsidian`), Cloudflare Tunnel on `divyesh.mezudion.com`, Cloudflare Access policies on `/admin*` and `/obsidian*`, Neon data import script, `storage_guard.py` (1 GB watchdog + B2 nightly `pg_dump` + Neon sync).                              | `https://divyesh.mezudion.com` live with zero open host ports; Obsidian GUI reachable only after Cloudflare Access login; local PG `<100 MB` with verified Neon backup.                                                     |
| **M2 — Complete FastAPI Backend Port & Thin Next.js Cutover**                    | Port Auth (`portfolio_admin_session` JWT), CMS, Life OS, Finance, Proposals, LangGraph Auto/Manual Engine, Voice STT/TTS, Telegram webhook, and APScheduler + ARQ jobs into `backend/`; refactor Next.js pages/components to call FastAPI HTTP/SSE endpoints.                                                                  | All existing v10 routes, SSE chat, Live Call, Telegram bot, Resume Auto-Sync, and `/admin/usage` pass integration + E2E tests against FastAPI.                                                                              |
| **M3 — Smart Multi-Provider Router & Token Saver Upgrade**                       | Add NVIDIA NIM, Cloudflare Workers AI, Kilo Code Gateway, and optional `local-llm` (PowerInfer/`llama.cpp` profile) to `/admin/settings`, `quota_rotator.py`, and `model_factory.py`; offload background jobs & Recruiter AI; keep `WRITE_SAFE_MODELS` locked.                                                                 | Golden eval suite (S1–S9) maintains `>= 95%` pass rate; Gemini/Groq daily token consumption drops by `>= 45%` on background workloads.                                                                                      |
| **M4 — Obsidian Shared-Volume Watchdog, Tools & Self-Improving Brain**           | Implement `vault_watcher.py`, `ObsidianNoteIndex`, `vault_service.py` (YAML + `[[wikilinks]]`), internal Python `MCPServer`, Chat/Voice/Telegram thought/idea/research capture tools, and nightly `training_compiler.py` dossier mirror into `99-JARVIS/Dossier/`.                                                             | Editing a note in Docker Obsidian indexes into `/admin/brain` within 5 seconds; sharing an idea in Chat creates a formatted Markdown file visible live in Obsidian.                                                         |
| **M5 — Complete Google Workspace MCP + Two-Way Google Tasks Sync**               | Implement `google_workspace/mcp_client.py` targeting `/mcp/v1self` (Gmail draft-only, Calendar, Drive, Docs, Sheets, Slides, Contacts) with per-turn dynamic tool slicing + `tasks_sync.py` bidirectional sync (instant push + 5m pull).                                                                                       | Editing a task on phone Google Tasks updates `/admin/workspace` & `StateSnapshot` within 5m; JARVIS creates a Google Doc/Sheet & Gmail draft without loading all 66 schemas.                                                |
| **M6 — Candidate Apply Profile Q&A + Local Indian-IP Browser Live View in Chat** | Build `/admin/preferences` Career & Apply Profile (resume hydration + AI Q&A onboarding + completeness score), local Playwright Chromium + CDP screencast WebSocket (`/ws/browser/{session_id}`), inline Chat Live Viewport with Pause/Take Over/Approve Submit/Save to Obsidian controls, and General Research & Action Mode. | Missing CTC/Notice questions asked & saved cleanly; asking JARVIS to research a site or prepare a job application opens an interactive live browser view directly inside `/admin/chat` using the Ubuntu server's Indian IP. |

---

## 12. Verification, DRY Utilities & CI/CD Hardening (Shipped)

- **Shared Backend Utilities & Worker Reuse:** Common Redis (`get_redis`, `redis_get_str`, `redis_set_str`, `redis_delete`, `redis_incr`), default `JarvisSettings`, and cached `enqueue_arq_job` helpers live in `backend/app/core/utils.py`; `backend/app/jobs/worker.py` maintains one persistent startup Redis connection across all 10 ARQ jobs; `backend/tests/fakes.py` centralizes `FakeRedis`, `FakeResult`, `PubSubDouble`, and `make_enc_secret`.
- **Shared Frontend Proxy Bridge:** `proxyLifeOsToFastApi()` (`src/server/jarvis/life-os/api-helpers.ts`) and `fetchFastApiJson()` (`src/lib/fastapi-bridge.ts`) unify admin authentication, `FASTAPI_INTERNAL_URL` fallback/503 responses, cookie forwarding, and error mapping across thin Next.js bridge routes.
- **Unified Local/CI Quality Gates:** `backend/pyproject.toml` enforces Ruff (`E`, `F`, `I`, `UP`, `B`, `SIM`, `PIE`, `RUF`, `ASYNC`) and `ruff format`; `scripts/verify-backend.sh` runs identically across `.lintstagedrc.json`, `.husky/pre-commit`, and `.github/workflows/ci.yml` parallel `frontend`, `backend` (`uv sync --frozen`), and `infra` (`docker compose config -q` + `bash -n`) jobs.
