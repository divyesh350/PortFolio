# JARVIS server module

## Overview

JARVIS is the portfolio admin **operator** through **v8**, plus **v9.1 Addendum A** (approved browser apply and Google Places): **Auto** LangGraph multi-agent orchestration (Groq `qwen/qwen3.8-27b` non-reasoning `voice` primary, `gemini-4-hydrogen` at temperature `0.1` for `ops`, clamped Groq `openai/gpt-oss-20b` planner, and Gemini 4 Hydrogen specialists) or **Manual** tiered `llm-router.ts`. v8 adds fuzzy entity resolution, full-field Life OS patch tools, dynamic `preferredAddress`, Web and Telegram ActionChips, a Smart Template Engine, and Google Calendar plus read/draft-only Gmail. The module also covers streaming Command Deck chat with route pills and `AgentFeedback`, dual-track Web Speech + Groq Whisper live call (Commute Mock Interview & Gemini scorecard), Murf/Edge twins, Life OS tasks/habits/finance, adaptive hybrid RAG with `isPublic` firewalling and 4-tab ingestion, 3-layer continual adaptation, **Living Self-Training Vault**, private **Backblaze B2** offload, and the **QStash + Inngest** router. Full docs: [docs/jarvis-v9.1-addendum-a.md](../../../docs/jarvis-v9.1-addendum-a.md), [docs/jarvis-v8-prd.md](../../../docs/jarvis-v8-prd.md), [docs/jarvis-v7-prd.md](../../../docs/jarvis-v7-prd.md), [docs/jarvis-v6-prd.md](../../../docs/jarvis-v6-prd.md), [docs/jarvis-system-design.md](../../../docs/jarvis-system-design.md), and [docs/jarvis-prd.md](../../../docs/jarvis-prd.md). Root guide: [README](../../../README.md).

## Responsibilities

- **Orchestration**: `orchestrationMode` **auto** runs `graph/workflow.ts` (pre-router, planner, parallel agents with Layer 1/3 rule+correction injection, stable `[COMPILED MASTER DOSSIER]` prefix injection for high-context agents, conditional synthesizer); **manual** runs `llm-router.ts` fast/reasoning tiers with per-provider model overrides.
- **Multi-Provider LLM Routing & Circuit Breaker**: LangChain `createRoutedChatModel()` with `.withFallbacks()`, Redis cooldowns (`cooldown:<provider>:<model>`, exact LA midnight for Gemini daily limits), and `hot-cache.ts` single-`MGET` context loading (`persona`, `profile`, `keys`, `settings`, `rules`, `summary`, Murf usage/cooldown, cooldown map).
- **Adaptive RAG, 4-Tab Ingestion & Compaction**: Query rewriting, `NeonHybridRetriever` (pgvector + FTS/`pg_trgm` RRF, floor `0.68`, `450`-token cap), `0.80` same-category deduplication & superseding (`ingest-memory.ts`), 4-tab document chunker (`~800` chars w/ `120` overlap via PDF Gemini multimodal, `mammoth` `.docx`, Firecrawl URL, GitHub REST API, and manual text in `brain-ingest-service.ts`, archiving source files to B2 `brain-docs/`), and `02:30 IST` `(category, isPublic)`-partitioned cluster compaction at cosine `>= 0.82` (`memory-compactor.ts`).
- **3-Layer Continual Adaptation & Living Self-Training Vault**: Layer 1 `after()` behavioral rule detection (`rule-detector.ts` + `persona-rules-repository.ts` + `jarvis:hot:rules:v1`), Layer 2 `0.80` supersede + nightly compactor, Layer 3 `AgentFeedback` thumbs/corrections (`feedback-service.ts`), plus nightly `03:00 IST` / post-resume-sync **Self-Trainer** (`rag/training-compiler.ts`, `rag/dossier-cache.ts`) synthesizing scrubbed Dossier `.md`, ChatML SFT `.jsonl` (2 synthetic pairs/`PersonaRule`), and DPO `.jsonl` backed to `TrainingArtifact` + B2 + `jarvis:hot:dossier:v1`.
- **Backblaze B2 Object Storage**: Isolated AES-256-GCM credentials (`storage/b2-secret-service.ts`) and zero-ACL S3 helper (`storage/b2-client.ts`) offloading resumes, Brain docs, proof screenshots, and training snapshots with seamless Neon `fileBytes` / `proofScreenshotBase64` dual-read fallback.
- **2-Engine Execution Router & Inngest Keys**: Keeps Upstash QStash (`*/15`) for lightweight ticks/briefings/reminders and routes heavy pipelines (`job_scout`, `memory_compactor`, `brain_ingest`, `self_trainer`) to Inngest (`src/inngest/functions/*` via `/api/inngest`), with DB-first encrypted credentials (`jobs/inngest-secret-service.ts`) and automatic inline failover at `>= 85%` (`42,500 / 50,000` steps in `jobs:usage:inngest:<IST YYYY-MM>`).
- **Resume Auto-Sync, Career Pipeline & Public Firewall**: Multimodal `gemini-4-hydrogen` PDF parsing (`<= 8 MB`), non-destructive diff against `Project`/`Experience`/`SkillGroup`, transactional sync + `/` revalidation + Brain indexing + Self-Trainer dispatch (`resume/resume-service.ts`); direct-ATS Job Scout (`jobs/job-scout.ts`, `jobs/domain-policy.ts`), Prep Kit (`jobs/prep-kit-service.ts`), and Runner Bearer token bridge (`jobs/runner-token-service.ts`); public `/api/public/ask` isolation (`public-recruiter-service.ts`) and `< 55`-word Commute Mock Interview voice mode (`voice/interview-service.ts`).
- **v9.1 Browser Agent & Places**: `browser/` owns site policy, the session state machine, Redis-only live URLs, and worker events. `places/` owns Places API (New) auth (`api_key`, `oauth`, `auto`) and Text Search. `proposeBrowserApplication` is a write tool on OpsAgent. `placesSearch` is read-only on ResearchAgent. Secrets `browserless_token`, `browserless_proxy`, and `google_places_api_key` stay outside `CachedProviderKeys`.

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
├── router/
│   ├── gemini-hydrogen.ts     # Pinned Gemini 4 (Hydrogen/Argon) & thinking_level mapping
│   └── model-factory.ts       # LangChain ChatModel .withFallbacks(), gpt-oss clamping, caps & cooldownMap
├── storage/
│   ├── b2-secret-service.ts   # AES-256-GCM Backblaze B2 creds (isolated from CachedProviderKeys)
│   └── b2-client.ts           # Private S3Client for Backblaze B2 (zero ACL headers) & dual-read helpers
├── rag/
│   ├── query-rewriter.ts      # Groq 20B standalone query rewriter with Gemini 4 fallback
│   ├── hybrid-retriever.ts    # NeonHybridRetriever (pgvector cosine + pg_trgm/ts_rank RRF, <= 450t)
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
├── browser/                     # v9.1 session machine, site policy, live URL, worker events
├── places/                      # v9.1 Places API (New) key, OAuth, and Text Search
├── google/
│   ├── google-auth.ts           # OAuth2 vault, scope guard (no gmail.send), Redis access token
│   ├── calendar-service.ts      # Calendar CRUD, propose-delete, ScheduleWindow sync
│   └── gmail-service.ts         # Inbox search, thread read, draft create (never send)
├── life-os/                     # v7 areas, goals, habits, finance, plus v8:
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
├── usage-aggregate.ts         # Usage bucket stats & Auto-vs-Manual token efficiency math
├── usage-repository.ts        # LlmUsageLog, Redis daily request counts & Murf quota overview
├── chat-service.ts            # Proposal gate intercept + Auto LangGraph / Manual loop switcher
├── types.ts                   # TypeScript interfaces and typed error contracts
└── README.md                  # Module architecture & developer documentation
```

## Key Files

| File                             | Purpose                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------- |
| `graph/workflow.ts`              | Compiled LangGraph: pre-router, planner fan-out, agents, synthesizer              |
| `router/model-factory.ts`        | `createRoutedChatModel()` profiles, fallbacks, IST daily usage counters           |
| `router/gemini-hydrogen.ts`      | Pinned Gemini 4 id and `thinking_level` mapping                                   |
| `storage/b2-client.ts`           | Private Backblaze B2 S3 upload/stream/presign/delete helpers (zero ACL headers)   |
| `storage/b2-secret-service.ts`   | AES-256-GCM Backblaze B2 credentials & bucket verification                        |
| `jobs/execution-router.ts`       | 2-engine QStash + Inngest router (`dispatchJarvisJob`), DB hydration & 85% guard  |
| `jobs/inngest-secret-service.ts` | AES-256-GCM Inngest credentials, 60s cache + invalidation, client hydration, test |
| `rag/training-compiler.ts`       | Compiles `jarvis-master-dossier.md`, ChatML SFT, and DPO JSONL with redaction     |
| `rag/dossier-cache.ts`           | `jarvis:hot:dossier:v1` Redis cache, Neon fallback & rupee export sanitizer       |
| `rag/hybrid-retriever.ts`        | Gated hybrid retrieval (vector + lexical RRF)                                     |
| `rag/ingest-memory.ts`           | `after()` fact extraction and >0.80 same-category supersede                       |
| `rag/rule-detector.ts`           | `after()` Groq 20B dynamic `PersonaRule` extraction & conflict supersede          |
| `rag/memory-compactor.ts`        | Nightly `02:30 IST` cosine `>= 0.82` lossless cluster compaction                  |
| `rag/brain-ingest-service.ts`    | Unified Files/URL/GitHub/Text `~800`-char RAG chunker + B2 archive                |
| `feedback-service.ts`            | Explicit thumbs-up/down `AgentFeedback` + Redis correction hot block              |
| `resume/resume-service.ts`       | Multimodal Gemini 4 Hydrogen PDF parser, B2/Neon dual-read, safe CMS diff & sync  |
| `schedules-hub-service.ts`       | Scheduled Jobs Control Center (5 system jobs, engine meter & `CronRunLog`)        |
| `jobs/domain-policy.ts`          | Direct career/ATS domain enforcement (blocks aggregators)                         |
| `jobs/job-scout.ts`              | Daily `08:30 IST` Firecrawl ATS discovery, Gemini scoring & Telegram alerts       |
| `jobs/prep-kit-service.ts`       | 1-click Gemini 4 Hydrogen Tailor Resume & Interview Prep Kit generator            |
| `jobs/runner-token-service.ts`   | Encrypted `JOB_RUNNER_TOKEN` storage & `timingSafeEqual` verification             |
| `browser/`                       | Apply policy, session machine, Redis live URL, worker poll/events                 |
| `places/`                        | Places Text Search, field masks, key/OAuth/auto auth, no-website post-filter      |
| `public-recruiter-service.ts`    | Public `/api/public/ask` firewall (`isPublic = true` + 15/hr IP cap)              |
| `voice/interview-service.ts`     | Hands-free Commute Mock Interview turns & post-call Gemini scorecard              |
| `voice/tts-router.ts`            | Murf monthly quota, 95% Edge failover, channel-aware routing                      |
| `llm-router.ts`                  | **Manual mode only** — fast/reasoning tier cascade                                |
| `router-config.ts`               | Manual-tier model IDs, base URLs, locked embedding config                         |
| `circuit-breaker.ts`             | Upstash Redis cooldowns and LA midnight for Gemini dailies                        |
| `chat-service.ts`                | Proposal intercept, Auto graph vs Manual tool loop switch                         |

## Design Decisions

1. **Auto profile matrix (`router/model-factory.ts`)** — `voice`: Groq `qwen/qwen3.8-27b` (`none`) → `llama-3.1-8b-instant` → Gemini 4 `low` → Mistral → OpenRouter (`maxTokens: 180`, `3500ms`); `ops`: Gemini 4 Hydrogen `low` at temperature `0.1` → Groq `openai/gpt-oss-20b` (`low`/`hidden`) → OpenRouter (`maxTokens: 320`; synthesizer `350`); `finance` / `brain` / `research` default temperature `0.1`; `finance` / `brain`: Gemini 4 `high` → `gpt-oss-120b`; `research`: Gemini 4 `medium` → `gpt-oss-120b`; `strategy`: Gemini 4 `xhigh` → `gpt-oss-120b`; `planner`: Groq 20B (`maxTokens: 260`, `3500ms`). Single planned tasks bypass the synthesizer. Voice action and query turns use `OpsAgent` or `FinanceAgent` with `voiceMode` instead of the zero-tool `VoiceAgent`.
2. **Voice low-latency & Mock Interview (`voice-service.ts`, `interview-service.ts`)** — Client Web Speech fast JSON path vs automatic Groq Whisper rescue, `[ASR alternatives]` candidate hints, 0-Neon-query `VoiceAgent` on hot cache, off-critical-path `JarvisMessage` + Murf `INCRBY` writes in `after()`, plus `interviewMode: true` routing for `< 55`-word spoken interview rounds and Gemini 4 Hydrogen scorecards.
3. **3-Layer Continual Adaptation & Living Self-Training Vault** — Layer 1 `PersonaRule` detection (`after()`) invalidates `jarvis:hot:rules:v1`; Layer 2 `0.80` same-category supersede and `02:30 IST` `(category, isPublic)` cluster compaction (`>= 0.82`) eliminate stale duplicates without leaking private facts; Layer 3 `AgentFeedback` caches recent negative corrections per agent; Nightly `03:00 IST` (and post-resume-sync) compilation synthesizes scrubbed Dossier Markdown (`jarvis:hot:dossier:v1` prefix injected into `StrategyAgent`, `BrainAgent`, Commute Mock Interview, Job Scout, plus on-demand `readSelfDossier`), ChatML SFT, and DPO JSONL with optional rupee/salary export sanitization.
4. **Private Backblaze B2 Offload with Dual-Read Fallback (`storage/b2-client.ts`)** — Private B2 buckets forbid per-object ACL overrides (`ACL` omitted in every `PutObjectCommand`). Heavy binaries (`resumes/v{N}/`, `brain-docs/{docGroupId}/`, `job-proofs/{jobId}/`, `training/`) upload to B2 when configured, leaving `ResumeDocument.fileBytes` / `proofScreenshotBase64` `null`, while dual-read helpers seamlessly serve legacy Neon blobs if unmigrated or when B2 is unreachable.
5. **2-Engine Execution Router & DB-First Inngest Hydration (`jobs/execution-router.ts`, `jobs/inngest-secret-service.ts`)** — Upstash QStash `*/15` triggers `/api/cron/jarvis`, dispatching heavy multi-step pipelines (`job_scout`, `memory_compactor`, `brain_ingest`, `self_trainer`) to Inngest (`/api/inngest`) with `jobs:usage:inngest:<IST YYYY-MM>` automatic inline failover at `>= 42,500` steps. Inngest keys stored in Neon override `.env` and are applied onto both `inngest.setEnvVars()` and runtime `client.options` so Inngest SDK per-request `initRequest()` cannot revert DB keys back to env defaults.
6. **Public Privacy Firewall & Local Browser Isolation** — Unauthenticated routes (`/api/resume`, `/api/public/ask`) read solely `ResumeDocument`, published CMS tables, and `isPublic = true` vectors. Playwright and Stagehand stay inside `scripts/job-runner/`. Scout discovery still uses `domain-policy.ts`. Approved browser sessions use `browser/navigation-policy.ts` and the same `timingSafeEqual` Bearer token on `/api/jarvis/browser/worker/*`.
7. **v9.1 live URL and Places credentials** — `jarvis:browser:live-url:{sessionId}` is the only store for a Browserless live URL. `omitBrowserSecrets()` and `redaction.ts` strip `browserless.io` URLs before Postgres, logs, or Telegram. Places and Browserless secrets are database-then-env and are excluded from the AI key hot cache. A Places mode does not fall across to the other credential. LinkedIn sessions never receive `browser_apply_submit`.

## Dependencies

- `inngest` — Single-deploy step-memoized durable workflows (`/api/inngest`)
- `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` — Backblaze B2 S3-compatible private object storage
- `langchain`, `@langchain/core`, `@langchain/langgraph`, `@langchain/openai`, `@langchain/google-genai` — Auto orchestration and routed chat models
- `@upstash/redis`, `@upstash/qstash` — Hot cache, cooldowns, rolling summary, feedback cache, public IP rate limits, Murf & Inngest counters, 15m QStash ticks
- `mammoth` — `.docx` plain-text extraction for `/admin/brain` RAG ingestion
- `openai` — Manual-mode completions and OpenAI-compatible endpoints
- `pgvector` / `pg_trgm` — Hybrid memory retrieval & cosine indexing on Neon
- `zod` — Planner schemas, extraction payloads, prep kits, settings & tool args validation
