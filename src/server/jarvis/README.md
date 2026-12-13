# JARVIS server module

## Overview

JARVIS is the portfolio admin **operator** — production runtime is the self-hosted Python FastAPI stack ([backend/README.md](../../../backend/README.md)): `api:8000` (tenant + owner on `divyesh`) + `owner_api:8001` (owner host) behind two-host Caddy/Cloudflare ([two-host-production-layout.md](../../../docs/two-host-production-layout.md)). This TypeScript `src/server/jarvis/` tree is the Next.js **fallback** when `FASTAPI_INTERNAL_URL` is unset and houses v1–v10 deterministic tests/evals plus a **tier-1 fast-read mirror** at `router/tier1-fast-read.ts` (parity with Python `tier1_fast_read.py`). v13–v15 Command Center UI lives in `src/components/admin/command-center/` (see [jarvis-v15-flagship-os-prd.md](../../../docs/jarvis-v15-flagship-os-prd.md), [jarvis-v14-agentic-os-prd.md](../../../docs/jarvis-v14-agentic-os-prd.md)). Built on v8 + v9.1 Addendum A + v10 integrity, multi-provider quota rotation/load balancing, AI-vs-infra observability, deterministic evals, hybrid cloud browser routing, and monochrome `/admin/**` UI (`/admin/chat`, with `/admin/jarvis` redirecting there). It runs **Auto** LangGraph multi-agent orchestration (non-reasoning Groq `qwen/qwen3.8-27b` `voice` primary, `gemini-4-hydrogen` at temperature `0.1` for `ops`/`finance`/`brain`/`research`/`strategy` with Groq `openai/gpt-oss-120b` & Mistral `mistral-small-2603` failover/balancing, clamped Groq `openai/gpt-oss-20b` planner, `RoutedFallbackRunnable` streaming failover, and `WRITE_SAFE_MODELS` gating) or **Manual** tiered `llm-router.ts` (integrated with `quota-rotator.ts` and `EmptyCandidateOutputError` recovery). It also includes fuzzy entity resolution, full-field Life OS patch tools, dynamic `preferredAddress`, Web and Telegram ActionChips, a Smart Template Engine, Google Calendar + read/draft-only Gmail, `StateSnapshot` parity (`WriteResult<T>` idempotency), streaming Command Deck chat (`52_000ms` SSE deadline guard + clickable `retry_turn`), `/admin/usage` observability, dual-track Web Speech + Groq Whisper live call (Commute Mock Interview & Gemini scorecard), Murf/Edge twins, Life OS tasks/habits/finance, adaptive hybrid RAG with `isPublic` firewalling and 4-tab ingestion, 3-layer continual adaptation + 8-rule Constitution + `TurnFailure` capture, **Living Self-Training Vault**, private **Backblaze B2** offload, **QStash + Inngest** router, and Hybrid Browser Apply (`Kernel`, `Anchor`, `Browserless`, local worker) + 24h AES-256-GCM Session Vault (`/admin/settings/browser-logins`). Full docs: [docs/jarvis-v11-prd.md](../../../docs/jarvis-v11-prd.md), [docs/jarvis-v9.1-addendum-a.md](../../../docs/jarvis-v9.1-addendum-a.md), [docs/jarvis-v8-prd.md](../../../docs/jarvis-v8-prd.md), [docs/jarvis-v7-prd.md](../../../docs/jarvis-v7-prd.md), [docs/jarvis-v6-prd.md](../../../docs/jarvis-v6-prd.md), [docs/jarvis-system-design.md](../../../docs/jarvis-system-design.md), and [docs/jarvis-prd.md](../../../docs/jarvis-prd.md). Root guide: [README](../../../README.md).

## Responsibilities

- **Orchestration & Write Safety**: `orchestrationMode` **auto** runs `graph/workflow.ts` (pre-router, planner, parallel agents with Layer 1/3 rule+correction injection, Operating Constitution + top-3 exemplar injection, per-hop router re-evaluation, `attemptedEmptyCandidates` exclusion, `requireWriteSafe` separation between tool-calling and prose/wrapUp turns, `StateSnapshot` ground-truth context, and conditional synthesizer); **manual** runs `llm-router.ts` fast/reasoning tiers with per-provider model overrides and `quota-rotator.ts` ranking.
- **Multi-Provider LLM Routing, Quota Rotation & Schema Normalization**: LangChain `createRoutedChatModel()` wraps candidates in `RoutedFallbackRunnable` with buffer-before-yield streaming failover, initial payload + per-chunk idle timeouts (`PROFILE_DEFAULT_TIMEOUT_MS`), `EmptyCandidateOutputError` (30s cooldown) protection, `WRITE_SAFE_MODELS` gating (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, `mistral-small-2603`), `router/quota-rotator.ts` (85% TPM/RPM/RPD/TPD threshold + `rankBalancedCandidates()` load balancing & token-save routing), `router/tool-schema-normalizer.ts` + non-strict `strict: false` OpenAI-compat schemas, Redis cooldowns (`cooldown:<provider>:<model>`, exact LA midnight for Gemini daily limits), and `hot-cache.ts` single-`MGET` context loading.
- **Observability & State Parity (`/admin/usage`, `StateSnapshot`)**: `state-selectors.ts`, `state-snapshot-service.ts`, and `state-query-service.ts` keep UI cards, Money `"Paid"` locks, and chat replies consistent via `jarvis:state:v1` + `WriteResult<T>` idempotency. `usage-aggregate.ts` and `usage-repository.ts` separate `AI_USAGE_SURFACES` (`chat`, `embedding`, `transcription`) from infra calls, hydrate Postgres quota fallback (`mergeModelQuotaSnapshotsFromDb()`), estimate missing tokens on `200 OK` OpenAI-compat/Mistral streams, and surface unmatched `TurnFailure` rows alongside provider/SSE errors.
- **Adaptive RAG, 4-Tab Ingestion & Compaction**: Query rewriting, `NeonHybridRetriever` (pgvector + FTS/`pg_trgm` RRF, floor `0.68`, `450`-token cap), `rag/memory-hygiene.ts` (`hasTypedStateHome` blocking stale numeric state in vector memory), `0.80` same-category deduplication & superseding (`ingest-memory.ts`), 4-tab document chunker (`~800` chars w/ `120` overlap via PDF Gemini multimodal, `mammoth` `.docx`, Firecrawl URL, GitHub REST API, and manual text in `brain-ingest-service.ts`, archiving source files to B2 `brain-docs/`), and `02:30 IST` `(category, isPublic)`-partitioned cluster compaction at cosine `>= 0.82` (`memory-compactor.ts`).
- **3-Layer Continual Adaptation, Constitution, Failures & Living Self-Training Vault**: Layer 1 `after()` behavioral rule detection (`rule-detector.ts` + `persona-rules-repository.ts` + `jarvis:hot:rules:v1`), Layer 2 `0.80` supersede + nightly compactor, Layer 3 `AgentFeedback` thumbs/corrections (`feedback-service.ts`), **Training Module** (`training/constitution.ts` 8-rule core, `training/playbooks/`, `training/exemplar-retriever.ts`, `training/failures-service.ts` `TurnFailure` ledger across web/Telegram/voice/feedback), plus nightly `03:00 IST` / post-resume-sync **Self-Trainer** (`rag/training-compiler.ts`, `rag/dossier-cache.ts`) synthesizing scrubbed Dossier `.md`, ChatML SFT `.jsonl`, and DPO `.jsonl` backed to `TrainingArtifact` + B2 + `jarvis:hot:dossier:v1`.
- **Backblaze B2 Object Storage**: Isolated AES-256-GCM credentials (`storage/b2-secret-service.ts`) and zero-ACL S3 helper (`storage/b2-client.ts`) offloading resumes, Brain docs, proof screenshots, and training snapshots with seamless Neon `fileBytes` / `proofScreenshotBase64` dual-read fallback.
- **2-Engine Execution Router & Inngest Keys**: Keeps Upstash QStash (`*/15`) for lightweight ticks/briefings/reminders and routes heavy pipelines (`job_scout`, `memory_compactor`, `brain_ingest`, `self_trainer`, `jarvis/browser.apply`, `jarvis/browser.login_health`) to Inngest (`src/inngest/functions/*` via `/api/inngest`), with DB-first encrypted credentials (`jobs/inngest-secret-service.ts`) and automatic inline failover at `>= 85%` (`42,500 / 50,000` steps in `jobs:usage:inngest:<IST YYYY-MM>`).
- **Resume Auto-Sync, Career Pipeline & Public Firewall**: Multimodal `gemini-4-hydrogen` PDF parsing (`<= 8 MB`), non-destructive diff against `Project`/`Experience`/`SkillGroup`, transactional sync + `/` revalidation + Brain indexing + Self-Trainer dispatch (`resume/resume-service.ts`); direct-ATS Job Scout (`jobs/job-scout.ts`, `jobs/domain-policy.ts`), Prep Kit (`jobs/prep-kit-service.ts`), and Runner Bearer token bridge (`jobs/runner-token-service.ts`); public `/api/public/ask` isolation (`public-recruiter-service.ts`) and `< 55`-word Commute Mock Interview voice mode (`voice/interview-service.ts`).
- **v9.1 / v10 Hybrid Browser Agent, Session Vault & Places**: `browser/` owns `provider-router.ts` (`Kernel` `remote_exec`, `Anchor`, `Browserless`, local Chromium), `remote-playbooks/*`, AES-256-GCM 24h `session-vault-service.ts`, `site-login-service.ts`, daily `login-health-service.ts`, site policy, session state machine, Redis-only live URLs, and worker events. `places/` owns Places API (New) auth (`api_key`, `oauth`, `auto`) and Text Search. `proposeBrowserApplication` is a write tool on OpsAgent. `placesSearch` is read-only on ResearchAgent. Secrets `kernel_api_key`, `anchor_api_key`, `browserless_token`, `browserless_proxy`, and `google_places_api_key` stay outside `CachedProviderKeys`.

## Directory Structure

```
src/server/jarvis/
├── default-persona.ts         # Immutable canonical Persona v1 constant (no hardcoded targets)
├── router-config.ts           # Centralized multi-provider routing tables & locked embedding config
├── circuit-breaker.ts         # Upstash Redis & local cooldown circuit breaker
├── redaction.ts               # Outbound secret & token sanitization filter
├── hot-cache.ts               # Single Singapore Redis MGET for persona, profile, keys, settings, rules, summary & cooldowns
├── llm-router.ts              # Manual-mode tiered LLM completion & streaming executor
├── feedback-service.ts        # Layer 3 AgentFeedback persistence, Redis cache & correction prompt builder
├── persona-rules-repository.ts# PersonaRule CRUD, scope lookup & atomic conflict superseding
├── cron-log-repository.ts     # CronRunLog persistence (w/ engine tag) & latest-run queries for /admin/schedules
├── schedules-hub-service.ts   # Unified 5-system/window/reminder hub loader, engine meter, pause toggles & telemetry
├── public-recruiter-service.ts# Public Recruiter AI context loader (isPublic = true only) & Redis IP rate limiter
├── service-health.ts          # 3rd-party integration health probes for /admin & /admin/usage
├── state-selectors.ts         # Single-source Life OS / Finance / Career selectors (StateSnapshot parity)
├── state-snapshot-service.ts  # Redis jarvis:state:v1 snapshot builder & cache invalidation
├── state-query-service.ts     # Fast typed state-answer resolver & Money Paid lock helper
├── turn-state-service.ts      # Turn-level routing, tool-receipt & retry/error state coordination
├── user-facing-error.ts       # Safe admin error normalization & UserFacingError formatter
├── write-result.ts            # Structured WriteResult<T> & 60s idempotency helpers
├── router/
│   ├── gemini-hydrogen.ts     # Pinned Gemini 4 (Hydrogen/Argon) & thinking_level mapping
│   ├── model-factory.ts       # RoutedFallbackRunnable, WRITE_SAFE_MODELS, profiles, timeouts & caps
│   ├── quota-rotator.ts       # 85% TPM/RPM/RPD/TPD quota rotation & multi-provider load balancing
│   └── tool-schema-normalizer.ts # Per-provider Zod/JSON schema normalization & <=2.2k Ops tool slicing
├── training/
│   ├── constitution.ts        # 8-rule immutable Operating Constitution prompt block
│   ├── exemplar-retriever.ts  # Top-3 domain exemplar retrieval for grounded turns
│   ├── failures-service.ts    # TurnFailure capture, filtering & JSONL export service
│   └── playbooks/             # Versioned domain playbooks & registry
├── storage/
│   ├── b2-secret-service.ts   # AES-256-GCM Backblaze B2 creds (isolated from CachedProviderKeys)
│   └── b2-client.ts           # Private S3Client for Backblaze B2 (zero ACL headers) & dual-read helpers
├── rag/
│   ├── query-rewriter.ts      # Groq 20B standalone query rewriter with Gemini 4 fallback
│   ├── hybrid-retriever.ts    # NeonHybridRetriever (pgvector cosine + pg_trgm/ts_rank RRF, <= 450t)
│   ├── memory-hygiene.ts      # hasTypedStateHome guard blocking stale numeric state in vector memory
│   ├── ingest-memory.ts       # after() durable fact extractor & >0.80 same-category supersede
│   ├── rule-detector.ts       # Layer 1 after() Groq 20B dynamic PersonaRule extraction
│   ├── memory-compactor.ts    # Nightly 02:30 IST lossless cluster compactor (cosine >= 0.82, partitioned by category+isPublic)
│   ├── brain-ingest-service.ts# 4-tab Brain uploader (B2 archive + PDF Gemini, DOCX mammoth, URL Firecrawl, GitHub, Text)
│   ├── dossier-cache.ts       # jarvis:hot:dossier:v1 Redis + TrainingArtifact fallback + financial export sanitizer
│   └── training-compiler.ts   # Nightly 03:00 IST Dossier Markdown + ChatML SFT + DPO JSONL builder + redactSecrets
├── resume/
│   └── resume-service.ts      # Multimodal Gemini 4 Hydrogen PDF extractor, B2 offload/dual-read, CMS diff & sync
├── jobs/
│   ├── domain-policy.ts       # Direct career/ATS allowlist & aggregator blocklist + canonical urlHash
│   ├── execution-router.ts    # 2-engine QStash + Inngest dispatcher, DB key hydration & 85% quota failover
│   ├── inngest-secret-service.ts # AES-256-GCM Inngest keys (DB > .env), 60s cache & Event API health test
│   ├── job-scout.ts           # Daily 08:30 IST Firecrawl ATS discovery, Gemini scoring & Telegram shortlist
│   ├── prep-kit-service.ts    # 1-click Gemini JD gap, cold DM & top 5 interview Qs generator
│   └── runner-token-service.ts# Encrypted job_runner_token (`jvr_...`) storage & timingSafeEqual verification
├── formatters/
│   ├── outbound-formatter.ts    # Zero-ID sanitizer, ActionChip contract, channel formatting
│   ├── smart-template-engine.ts # v8 Web Markdown / Telegram HTML card catalog
│   └── telegram-templates.ts    # HTML cards and ActionChip inline keyboards
├── browser/                     # v9.1/v10 hybrid provider-router (Kernel/Anchor/Browserless/local), remote-playbooks, 24h Session Vault, login health & worker events
├── places/                      # v9.1 Places API (New) key, OAuth, and Text Search
├── google/
│   ├── google-auth.ts           # OAuth2 vault, scope guard (no gmail.send), Redis access token
│   ├── calendar-service.ts      # Calendar CRUD, propose-delete, ScheduleWindow sync
│   └── gmail-service.ts         # Inbox search, thread read, draft create (never send)
├── life-os/                     # v7 areas, goals, habits, finance, plus v8/v11:
│   ├── api-helpers.ts           # Admin session guard, handleLifeOsError, & shared proxyLifeOsToFastApi() bridge
│   ├── entity-resolver.ts       # Fuzzy title match + jarvis:pending-slot:<channel>
│   ├── ops-patch-tools.ts       # updateTask / updateWorkspaceProject / updateLifeGoal / updateHabitDefinition
│   └── quick-action-service.ts  # Web ActionChip executor and 60s idempotency
├── system-reset-service.ts      # Selective reset; secrets, settings, and public CMS stay locked
├── graph/
│   ├── state.ts               # Typed LangGraph Annotation.Root & RouteTrace contract
│   ├── rolling-summary.ts     # 4-turn ~300-token Redis rolling summary refreshed in after()
│   ├── tool-slice.ts          # Per-agent scoped LangChain tool bindings (incl. readSelfDossier) over dispatchTool
│   ├── planner.ts             # 0ms pre-router + Groq 20B structured planner (Send fan-out max 4)
│   ├── synthesizer.ts         # Multi-agent merger (bypassed on 1-task turns)
│   ├── workflow.ts            # Compiled StateGraph orchestrator
│   └── agents/                # Voice, Ops, Finance, Research, Brain & Strategy specialist nodes
├── voice/
│   ├── voice-twins.ts         # Murf Falcon 2.1 <-> Edge-TTS neural twin map & quota thresholds
│   ├── tts-router.ts          # Usage-aware Murf monthly quota router (80% amber, 95% Edge failover)
│   └── interview-service.ts   # Hands-free Commute Mock Interview spoken turns (< 55w) & post-call Gemini scorecard
├── embedding.ts               # Locked Gemini embedContent REST client (768d)
├── memory-repository.ts       # pgvector cosine distance retrieval & memory CRUD
├── persona-repository.ts      # Persona versioning, transaction rollbacks, & meta-prompting
├── fact-extraction.ts         # Deferred fact extraction entrypoint (delegates to rag/ingest-memory.ts)
├── money.ts                   # Paise conversions & INR formatting
├── categories.ts              # Task tags, job statuses, finance entry types, weekdays
├── profile-repository.ts      # LifeGoal, HabitDefinition, ScheduleWindow (with rationale & isPaused)
├── proposal-repository.ts     # JarvisProposal queue, 24h expiry, deduplication & atomic execution
├── tool-definitions.ts        # Dynamic tool schemas (incl. rationale & readSelfDossier) & Firecrawl
├── tool-orchestrator.ts       # Manual bounded tool loop & shared dispatchTool handler
├── mcp/firecrawl.ts           # Short-lived Streamable HTTP Firecrawl MCP client with 15m Redis cache
├── voice-service.ts           # Domain-prompted Groq Whisper STT + quota-routed Murf/Edge TTS & live call audio
├── voice-turn-guards.ts       # Web Speech confidence/clarity gate, ASR alternatives hint, & live-call VAD state machine
├── voice-settings-repository.ts # Singleton JarvisSettings (voice, orchestrationMode, systemJobStates, jobScoutConfig)
├── web-reminder-inbox.ts      # Redis (`jarvis:web-reminders:v1`) + memory fallback due reminder inbox
├── notification-repository.ts # Persistent JarvisNotification inbox, unread counts & Telegram delivery ledger
├── proactive-nudge-service.ts # IST daily-deduped AI nudges for due tasks & unlogged habits
├── briefing-dispatcher.ts     # 15m IST ScheduleWindow tick, isPaused guards, CronRunLog & dual-channel alerts
├── telegram-service.ts        # Bot API client with inline keyboards & callback answers
├── telegram-webhook.ts        # Inbound message, voice, prop:/opt:/job:/task:/habit: callbacks
├── usage-aggregate.ts         # AI-vs-infra separation (AI_USAGE_SURFACES), model breakdown & efficiency math
├── usage-repository.ts        # Bounded AI/error queries, Postgres quota hydration, unmatched TurnFailure merge
├── chat-service.ts            # Proposal gate intercept, Auto LangGraph (52s deadline) vs Manual loop switcher & SSE flush
├── types.ts                   # TypeScript interfaces and typed error contracts
└── README.md                  # Module architecture & developer documentation
```

## Key Files

| File                               | Purpose                                                                                                        |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `graph/workflow.ts`                | Compiled LangGraph: pre-router, planner fan-out, per-hop routing, agents, synth                                |
| `router/model-factory.ts`          | `RoutedFallbackRunnable`, `WRITE_SAFE_MODELS`, timeouts, fallbacks & telemetry                                 |
| `router/quota-rotator.ts`          | 85% TPM/RPM/RPD/TPD rotation & `rankBalancedCandidates()` load balancing                                       |
| `router/tool-schema-normalizer.ts` | Provider-specific JSON schema normalization & `<= 2.2k` Ops tool slicing                                       |
| `router/gemini-hydrogen.ts`        | Pinned Gemini 4 id and `thinking_level` mapping                                                                |
| `storage/b2-client.ts`             | Private Backblaze B2 S3 upload/stream/presign/delete helpers (zero ACL headers)                                |
| `storage/b2-secret-service.ts`     | AES-256-GCM Backblaze B2 credentials & bucket verification                                                     |
| `jobs/execution-router.ts`         | 2-engine QStash + Inngest router (`dispatchJarvisJob`), DB hydration & 85% guard                               |
| `jobs/inngest-secret-service.ts`   | AES-256-GCM Inngest credentials, 60s cache + invalidation, client hydration, test                              |
| `rag/training-compiler.ts`         | Compiles `jarvis-master-dossier.md`, ChatML SFT, and DPO JSONL with redaction                                  |
| `rag/dossier-cache.ts`             | `jarvis:hot:dossier:v1` Redis cache, Neon fallback & rupee export sanitizer                                    |
| `rag/hybrid-retriever.ts`          | Gated hybrid retrieval (vector + lexical RRF)                                                                  |
| `rag/ingest-memory.ts`             | `after()` fact extraction and >0.80 same-category supersede                                                    |
| `rag/rule-detector.ts`             | `after()` Groq 20B dynamic `PersonaRule` extraction & conflict supersede                                       |
| `rag/memory-compactor.ts`          | Nightly `02:30 IST` cosine `>= 0.82` lossless cluster compaction                                               |
| `rag/brain-ingest-service.ts`      | Unified Files/URL/GitHub/Text `~800`-char RAG chunker + B2 archive                                             |
| `feedback-service.ts`              | Explicit thumbs-up/down `AgentFeedback` + Redis correction hot block                                           |
| `resume/resume-service.ts`         | Multimodal Gemini 4 Hydrogen PDF parser, B2/Neon dual-read, safe CMS diff & sync                               |
| `schedules-hub-service.ts`         | Scheduled Jobs Control Center (5 system jobs, engine meter & `CronRunLog`)                                     |
| `jobs/domain-policy.ts`            | Direct career/ATS domain enforcement (blocks aggregators)                                                      |
| `jobs/job-scout.ts`                | Daily `08:30 IST` Firecrawl ATS discovery, Gemini scoring & Telegram alerts                                    |
| `jobs/prep-kit-service.ts`         | 1-click Gemini 4 Hydrogen Tailor Resume & Interview Prep Kit generator                                         |
| `jobs/runner-token-service.ts`     | Encrypted `JOB_RUNNER_TOKEN` storage & `timingSafeEqual` verification                                          |
| `browser/`                         | Smart Provider Router (`Kernel`/`Anchor`/`Browserless`/local), 24h Session Vault, login health & worker events |
| `state-snapshot-service.ts`        | Redis `jarvis:state:v1` snapshot parity & cache invalidation                                                   |
| `state-selectors.ts`               | Single-source selectors for Life OS, Money progress & Career stats                                             |
| `write-result.ts`                  | `WriteResult<T>` idempotent mutation wrapper                                                                   |
| `user-facing-error.ts`             | Safe admin/chat error classification (`UserFacingError`)                                                       |
| `training/*`                       | 8-rule Operating Constitution, playbooks, top-3 exemplars & `TurnFailure` capture                              |
| `rag/memory-hygiene.ts`            | `hasTypedStateHome` filter blocking stale numeric state in vector memory                                       |
| `places/`                          | Places Text Search, field masks, key/OAuth/auto auth, no-website post-filter                                   |
| `public-recruiter-service.ts`      | Public `/api/public/ask` firewall (`isPublic = true` + 15/hr IP cap)                                           |
| `voice/interview-service.ts`       | Hands-free Commute Mock Interview turns & post-call Gemini scorecard                                           |
| `voice/tts-router.ts`              | Murf monthly quota, 95% Edge failover, channel-aware routing                                                   |
| `llm-router.ts`                    | **Manual mode** — fast/reasoning tier cascade + `quota-rotator` & `200 OK` fallback tokens                     |
| `router-config.ts`                 | Manual-tier model IDs, base URLs, locked embedding config                                                      |
| `circuit-breaker.ts`               | Upstash Redis cooldowns and LA midnight for Gemini dailies                                                     |
| `chat-service.ts`                  | Proposal intercept, Auto graph vs Manual tool loop switch                                                      |

## Design Decisions

1. **Auto profile matrix, multi-provider balancing & failover (`router/model-factory.ts`, `router/quota-rotator.ts`, `llm-router.ts`)** —
   - `voice`: Groq `qwen/qwen3.8-27b` (`reasoning_effort: "none"`) -> Groq `llama-3.1-8b-instant` -> Gemini 4 `low` -> Mistral `mistral-small-2603` -> OpenRouter `google/gemma-4-31b-it:free` -> `openrouter/free` (`maxTokens: 180`, `3500ms`).
   - `ops` (temperature `0.1`, `maxTokens: 320`, `12000ms`): Gemini 4 `low` -> Groq `openai/gpt-oss-120b` -> Mistral `mistral-small-2603` (restricted to `WRITE_SAFE_MODELS`; prose/wrapUp turns pass `requireWriteSafe: false`).
   - `finance` (temperature `0.1`, `15000ms`): Gemini 4 `high` -> Groq `openai/gpt-oss-120b` -> Mistral `mistral-small-2603` (`WRITE_SAFE_MODELS` only).
   - `brain` (temperature `0.1`, `15000ms`) & `research` (temperature `0.1`, `15000ms`): Gemini 4 (`high`/`medium`) -> Groq `openai/gpt-oss-120b` -> Mistral `mistral-small-2603` -> OpenRouter free tiers.
   - `strategy` (`18000ms`): Gemini 4 `xhigh` -> Groq `openai/gpt-oss-120b` -> Mistral `mistral-small-2603` -> OpenRouter free tiers; `planner`: Groq `openai/gpt-oss-20b` -> Gemini 4 `low` -> Mistral `mistral-small-2603` -> Gemini `2.5-flash-lite` -> `openrouter/free` (`maxTokens: 260`, `3500ms`).
   - `RoutedFallbackRunnable` buffers initial empty/keepalive chunks before yielding, enforces initial payload + per-chunk idle timeouts (`STREAM_CANDIDATE_TIMEOUT_MS = 20000` in manual streaming), raises `EmptyCandidateOutputError` (30s cooldown) when a 200 response emits zero text and zero tool calls, re-evaluates candidates per agent hop (`attemptedEmptyCandidates` exclusion), applies non-strict schema normalization (`strict: false`), and reorders candidates via `rankBalancedCandidates()` (85% TPM/RPM/RPD/TPD threshold + multi-provider load balancing & read-only `token_save`). Single planned tasks bypass the synthesizer. Voice action/query turns use `OpsAgent` or `FinanceAgent` with `voiceMode` instead of the zero-tool `VoiceAgent`.
2. **Voice low-latency & Mock Interview (`voice-service.ts`, `interview-service.ts`)** — Client Web Speech fast JSON path vs automatic Groq Whisper rescue, `[ASR alternatives]` candidate hints, 0-Neon-query `VoiceAgent` on hot cache, off-critical-path `JarvisMessage` + Murf `INCRBY` writes in `after()`, plus `interviewMode: true` routing for `< 55`-word spoken interview rounds and Gemini 4 Hydrogen scorecards.
3. **3-Layer Continual Adaptation & Living Self-Training Vault** — Layer 1 `PersonaRule` detection (`after()`) invalidates `jarvis:hot:rules:v1`; Layer 2 `0.80` same-category supersede and `02:30 IST` `(category, isPublic)` cluster compaction (`>= 0.82`) eliminate stale duplicates without leaking private facts; Layer 3 `AgentFeedback` caches recent negative corrections per agent; Nightly `03:00 IST` (and post-resume-sync) compilation synthesizes scrubbed Dossier Markdown (`jarvis:hot:dossier:v1` prefix injected into `StrategyAgent`, `BrainAgent`, Commute Mock Interview, Job Scout, plus on-demand `readSelfDossier`), ChatML SFT, and DPO JSONL with optional rupee/salary export sanitization.
4. **Private Backblaze B2 Offload with Dual-Read Fallback (`storage/b2-client.ts`)** — Private B2 buckets forbid per-object ACL overrides (`ACL` omitted in every `PutObjectCommand`). Heavy binaries (`resumes/v{N}/`, `brain-docs/{docGroupId}/`, `job-proofs/{jobId}/`, `training/`) upload to B2 when configured, leaving `ResumeDocument.fileBytes` / `proofScreenshotBase64` `null`, while dual-read helpers seamlessly serve legacy Neon blobs if unmigrated or when B2 is unreachable.
5. **2-Engine Execution Router & DB-First Inngest Hydration (`jobs/execution-router.ts`, `jobs/inngest-secret-service.ts`)** — Upstash QStash `*/15` triggers `/api/cron/jarvis`, dispatching heavy multi-step pipelines (`job_scout`, `memory_compactor`, `brain_ingest`, `self_trainer`) to Inngest (`/api/inngest`) with `jobs:usage:inngest:<IST YYYY-MM>` automatic inline failover at `>= 42,500` steps. Inngest keys stored in Neon override `.env` and are applied onto both `inngest.setEnvVars()` and runtime `client.options` so Inngest SDK per-request `initRequest()` cannot revert DB keys back to env defaults.
6. **Public Privacy Firewall & Local Browser Isolation** — Unauthenticated routes (`/api/resume`, `/api/public/ask`) read solely `ResumeDocument`, published CMS tables, and `isPublic = true` vectors. Playwright and Stagehand stay inside `scripts/job-runner/`. Scout discovery still uses `domain-policy.ts`. Approved browser sessions use `browser/navigation-policy.ts` and the same `timingSafeEqual` Bearer token on `/api/jarvis/browser/worker/*`.
7. **v9.1 / v10 Hybrid Browser Router, 24h Session Vault, Live URL & Places credentials** — `provider-router.ts` selects between `Kernel` (`remote_exec` via Inngest `jarvis/browser.apply`), `Anchor`, `Browserless`, and local Chromium (`scripts/job-runner/`). `jarvis:browser:live-url:{sessionId}` is the only store for live session URLs; `omitBrowserSecrets()` and `redaction.ts` strip cloud browser URLs/cookies before Postgres, logs, or Telegram. `/admin/settings/browser-logins` encrypts 24h site sessions (`session-vault-service.ts`, checked daily by `jarvis/browser.login_health`). Places and Browser provider secrets (`kernel_api_key`, `anchor_api_key`, `browserless_token`, `browserless_proxy`, `google_places_api_key`) are database-then-env and excluded from `AI_PROVIDERS` and `CachedProviderKeys`. A Places mode does not fall across to the other credential. LinkedIn sessions stay assist-only and never receive `browser_apply_submit`.
8. **AI-vs-Infra Observability, Postgres Quota Fallback & SSE Deadline (`usage-aggregate.ts`, `usage-repository.ts`, `chat/route.ts`)** — `/admin/usage` strictly separates `AI_USAGE_SURFACES` (`chat`, `embedding`, `transcription`) from infra telemetry (`qstash`, `redis`, `b2`, `google`, `browser`) using parallel bounded queries (`aiRows`, `errRows`), hydrates `rpd`/`tpd`/`rpm`/`tpm` from Postgres `effectiveTodayRows` via `mergeModelQuotaSnapshotsFromDb()`, estimates fallback tokens for `200 OK` streams missing `usage_metadata`, and surfaces unmatched `TurnFailure` errors. `POST /api/jarvis/chat` enforces `ROUTE_DEADLINE_MS = 52_000` and a bounded (`2000ms`) `usagePromises` flush alongside `after()`, while `CommandChatV9.tsx` surfaces inline errors with a clickable `retry_turn` chip.

9. **Thin Next.js -> FastAPI Bridge (`src/lib/fastapi-bridge.ts`, `life-os/api-helpers.ts`)** — In self-hosted v11 Docker deployments (`FASTAPI_INTERNAL_URL=http://api:8000`), Server Components use `fetchFastApiJson()` with `portfolio_admin_session` cookie forwarding and `cache: "no-store"`, while bridge route handlers reuse `proxyLifeOsToFastApi()` cleanly to avoid duplicated auth/proxy/error boilerplate.

## Dependencies

- `inngest` — Single-deploy step-memoized durable workflows (`/api/inngest`)
- `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` — Backblaze B2 S3-compatible private object storage
- `langchain`, `@langchain/core`, `@langchain/langgraph`, `@langchain/openai`, `@langchain/google-genai` — Auto orchestration and routed chat models
- `@upstash/redis`, `@upstash/qstash` — Hot cache, cooldowns, rolling summary, feedback cache, public IP rate limits, Murf & Inngest counters, 15m QStash ticks
- `mammoth` — `.docx` plain-text extraction for `/admin/brain` RAG ingestion
- `openai` — Manual-mode completions and OpenAI-compatible endpoints
- `pgvector` / `pg_trgm` — Hybrid memory retrieval & cosine indexing on Neon
- `zod` — Planner schemas, extraction payloads, prep kits, settings & tool args validation
