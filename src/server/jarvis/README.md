# JARVIS server module

## Overview

JARVIS is the portfolio admin **operator** and v5 platform engine: **Auto** LangGraph multi-agent orchestration (Groq `qwen/qwen3.8-27b` non-reasoning `voice` primary, clamped Groq `openai/gpt-oss-*` planner/ops, and Gemini 4 Hydrogen specialists) or **Manual** tiered `llm-router.ts`, streaming Command Deck chat with route pills and `AgentFeedback` controls, dual-track Web Speech + Groq Whisper live call (with Commute Mock Interview Mode & Gemini scorecard), Murf/Edge twins, tasks/habits/finance, adaptive hybrid RAG with `isPublic` firewalling and 4-tab ingestion, 3-layer continual adaptation, Multimodal Resume Auto-Sync, Scheduled Jobs Hub + `CronRunLog`, Direct Career-Page Job Scout + Prep Kits + encrypted runner token bridge, and sandboxed Public Recruiter AI (`/api/public/ask`). Full docs: [docs/jarvis-v5-prd.md](../../../docs/jarvis-v5-prd.md), [docs/jarvis-system-design.md](../../../docs/jarvis-system-design.md), and [docs/jarvis-prd.md](../../../docs/jarvis-prd.md). Root guide: [README](../../../README.md).

## Responsibilities

- **Orchestration**: `orchestrationMode` **auto** runs `graph/workflow.ts` (pre-router, planner, parallel agents with Layer 1/3 rule+correction injection, conditional synthesizer); **manual** runs `llm-router.ts` fast/reasoning tiers with per-provider model overrides.
- **Multi-Provider LLM Routing & Circuit Breaker**: LangChain `createRoutedChatModel()` with `.withFallbacks()`, Redis cooldowns (`cooldown:<provider>:<model>`, exact LA midnight for Gemini daily limits), and `hot-cache.ts` single-`MGET` context loading (`persona`, `profile`, `keys`, `settings`, `rules`, `summary`, Murf usage/cooldown, cooldown map).
- **Adaptive RAG, 4-Tab Ingestion & Compaction**: Query rewriting, `NeonHybridRetriever` (pgvector + FTS/`pg_trgm` RRF, floor `0.68`, `450`-token cap), `0.80` same-category deduplication & superseding (`ingest-memory.ts`), 4-tab document chunker (`~800` chars w/ `120` overlap via PDF Gemini multimodal, `mammoth` `.docx`, Firecrawl URL, GitHub REST API, and manual text in `brain-ingest-service.ts`), and `02:30 IST` `(category, isPublic)`-partitioned cluster compaction at cosine `>= 0.82` (`memory-compactor.ts`).
- **3-Layer Continual Adaptation**: Layer 1 `after()` behavioral rule detection (`rule-detector.ts` + `persona-rules-repository.ts` + `jarvis:hot:rules:v1`), Layer 2 `0.80` supersede + nightly compactor, and Layer 3 `AgentFeedback` thumbs/corrections cached under `jarvis:hot:feedback:<agentName>` (`feedback-service.ts`).
- **Resume Auto-Sync**: Multimodal `gemini-4-hydrogen` PDF parsing (`<= 8 MB`), non-destructive diff against `Project`, `Experience`, `SkillGroup`, transactional sync + portfolio revalidation + public Brain indexing (`resume/resume-service.ts`).
- **Scheduled Automation & Career Pipeline**: 15m QStash tick, `isPaused` + `systemJobStates` controls, `CronRunLog` audit trail (`schedules-hub-service.ts`, `cron-log-repository.ts`), `08:30 IST` direct-ATS Job Scout (`jobs/job-scout.ts`, strict `jobs/domain-policy.ts` aggregator blocklist), 1-click Prep Kit (`jobs/prep-kit-service.ts`), and Bearer token validation for the isolated MacBook runner (`jobs/runner-token-service.ts`).
- **Public Firewall & Interview Voice**: `public-recruiter-service.ts` isolates `/api/public/ask` to `isPublic = true` + published CMS rows (`15 req/hr` IP rate limit, `300`c input, `250`t output); `voice/interview-service.ts` runs `< 55`-word spoken engineering mock interviews and post-call Gemini scorecards.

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
├── cron-log-repository.ts     # CronRunLog persistence & latest-run queries for /admin/schedules
├── schedules-hub-service.ts   # Unified system/window/reminder hub loader, pause toggles & telemetry
├── public-recruiter-service.ts# Public Recruiter AI context loader (isPublic = true only) & Redis IP rate limiter
├── router/
│   ├── gemini-hydrogen.ts     # Pinned Gemini 4 (Hydrogen/Argon) & thinking_level mapping
│   └── model-factory.ts       # LangChain ChatModel .withFallbacks(), gpt-oss clamping, caps & cooldownMap
├── rag/
│   ├── query-rewriter.ts      # Groq 20B standalone query rewriter with Gemini 4 fallback
│   ├── hybrid-retriever.ts    # NeonHybridRetriever (pgvector cosine + pg_trgm/ts_rank RRF, <= 450t)
│   ├── ingest-memory.ts       # after() durable fact extractor & >0.80 same-category supersede
│   ├── rule-detector.ts       # Layer 1 after() Groq 20B dynamic PersonaRule extraction
│   ├── memory-compactor.ts    # Nightly 02:30 IST lossless cluster compactor (cosine >= 0.82, partitioned by category+isPublic)
│   └── brain-ingest-service.ts# 4-tab Brain uploader (PDF Gemini, DOCX mammoth, URL Firecrawl, GitHub, Text) + ~800c chunker
├── resume/
│   └── resume-service.ts      # Multimodal Gemini 4 Hydrogen PDF extractor, CMS diff & transactional sync
├── jobs/
│   ├── domain-policy.ts       # Direct career/ATS allowlist & aggregator blocklist + canonical urlHash
│   ├── job-scout.ts           # Daily 08:30 IST Firecrawl ATS discovery, Gemini scoring & Telegram shortlist
│   ├── prep-kit-service.ts    # 1-click Gemini JD gap, cold DM & top 5 interview Qs generator
│   └── runner-token-service.ts# Encrypted job_runner_token (`jvr_...`) storage & timingSafeEqual verification
├── graph/
│   ├── state.ts               # Typed LangGraph Annotation.Root & RouteTrace contract
│   ├── rolling-summary.ts     # 4-turn ~300-token Redis rolling summary refreshed in after()
│   ├── tool-slice.ts          # Per-agent scoped LangChain tool bindings over dispatchTool
│   ├── planner.ts             # 0ms pre-router + Groq 20B structured planner (Send fan-out max 4)
│   ├── synthesizer.ts         # Multi-agent merger (bypassed on 1-task turns)
│   ├── workflow.ts            # Compiled StateGraph orchestrator
│   └── agents/                # Voice, Ops, Finance, Research, Brain & Strategy specialist nodes (inject rules + feedback)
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
├── tool-definitions.ts        # Dynamic tool schemas including rationale on schedule/reminder tools & Firecrawl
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
├── telegram-webhook.ts        # Inbound message, voice, prop:/opt:/job: callback_query handler
├── usage-aggregate.ts         # Usage bucket stats & Auto-vs-Manual token efficiency math
├── usage-repository.ts        # LlmUsageLog, Redis daily request counts & Murf quota overview
├── chat-service.ts            # Proposal gate intercept + Auto LangGraph / Manual loop switcher
├── types.ts                   # TypeScript interfaces and typed error contracts
└── README.md                  # Module architecture & developer documentation
```

## Key Files

| File                           | Purpose                                                                     |
| ------------------------------ | --------------------------------------------------------------------------- |
| `graph/workflow.ts`            | Compiled LangGraph: pre-router, planner fan-out, agents, synthesizer        |
| `router/model-factory.ts`      | `createRoutedChatModel()` profiles, fallbacks, IST daily usage counters     |
| `router/gemini-hydrogen.ts`    | Pinned Gemini 4 id and `thinking_level` mapping                             |
| `rag/hybrid-retriever.ts`      | Gated hybrid retrieval (vector + lexical RRF)                               |
| `rag/ingest-memory.ts`         | `after()` fact extraction and >0.80 same-category supersede                 |
| `rag/rule-detector.ts`         | `after()` Groq 20B dynamic `PersonaRule` extraction & conflict supersede    |
| `rag/memory-compactor.ts`      | Nightly `02:30 IST` cosine `>= 0.82` lossless cluster compaction            |
| `rag/brain-ingest-service.ts`  | Unified Files/URL/GitHub/Text `~800`-char RAG chunker + `isPublic` firewall |
| `feedback-service.ts`          | Explicit thumbs-up/down `AgentFeedback` + Redis correction hot block        |
| `resume/resume-service.ts`     | Multimodal Gemini 4 Hydrogen PDF parser, safe CMS diff, transactional sync  |
| `schedules-hub-service.ts`     | Scheduled Jobs Control Center telemetry & `CronRunLog` aggregator           |
| `jobs/domain-policy.ts`        | Direct career/ATS domain enforcement (blocks aggregators)                   |
| `jobs/job-scout.ts`            | Daily `08:30 IST` Firecrawl ATS discovery, Gemini scoring & Telegram alerts |
| `jobs/prep-kit-service.ts`     | 1-click Gemini 4 Hydrogen Tailor Resume & Interview Prep Kit generator      |
| `jobs/runner-token-service.ts` | Encrypted `JOB_RUNNER_TOKEN` storage & `timingSafeEqual` verification       |
| `public-recruiter-service.ts`  | Public `/api/public/ask` firewall (`isPublic = true` + 15/hr IP cap)        |
| `voice/interview-service.ts`   | Hands-free Commute Mock Interview turns & post-call Gemini scorecard        |
| `voice/tts-router.ts`          | Murf monthly quota, 95% Edge failover, channel-aware routing                |
| `llm-router.ts`                | **Manual mode only** — fast/reasoning tier cascade                          |
| `router-config.ts`             | Manual-tier model IDs, base URLs, locked embedding config                   |
| `circuit-breaker.ts`           | Upstash Redis cooldowns and LA midnight for Gemini dailies                  |
| `chat-service.ts`              | Proposal intercept, Auto graph vs Manual tool loop switch                   |
| `tool-orchestrator.ts`         | Manual-mode bounded tool loop and shared `dispatchTool`                     |
| `embedding.ts`                 | Locked `gemini-embedding-2` REST client (768d)                              |
| `memory-repository.ts`         | Direct cosine CRUD; hybrid path prefers `rag/hybrid-retriever.ts`           |
| `persona-repository.ts`        | Persona rollbacks and meta-prompt diffs (`BrainAgent` tool slice)           |

## Design Decisions

1. **Auto profile matrix (`router/model-factory.ts`)** — `voice`: Groq `qwen/qwen3.8-27b` (`none`) → `llama-3.1-8b-instant` → Gemini 4 `low` → Mistral → OpenRouter (`maxTokens: 180`, `3500ms`); `ops`: Groq `openai/gpt-oss-20b` (`low`/`hidden`) → Gemini 4 `low` → OpenRouter (`maxTokens: 320`; synthesizer `350`); `finance` / `brain`: Gemini 4 `high` → `gpt-oss-120b`; `research`: Gemini 4 `medium` → `gpt-oss-120b`; `strategy`: Gemini 4 `xhigh` → `gpt-oss-120b`; `planner`: Groq 20B (`maxTokens: 260`, `3500ms`). Single planned tasks bypass the synthesizer.
2. **Voice low-latency & Mock Interview (`voice-service.ts`, `interview-service.ts`)** — Client Web Speech fast JSON path vs automatic Groq Whisper rescue, `[ASR alternatives]` candidate hints, 0-Neon-query `VoiceAgent` on hot cache, off-critical-path `JarvisMessage` + Murf `INCRBY` writes in `after()`, plus `interviewMode: true` routing for `< 55`-word spoken interview rounds and Gemini 4 Hydrogen scorecards.
3. **3-Layer Continual Adaptation & Compaction** — Layer 1 `PersonaRule` detection (`after()`) invalidates `jarvis:hot:rules:v1`; Layer 2 `0.80` same-category supersede and `02:30 IST` `(category, isPublic)` cluster compaction (`>= 0.82`) eliminate stale duplicates without bleeding private facts into public docs; Layer 3 `AgentFeedback` caches recent negative corrections per agent under `jarvis:hot:feedback:<agentName>`.
4. **Public Privacy Firewall & Resume Sync Isolation** — Only Resume Sync (`resume-service.ts`) revalidates public portfolio caches (`resume`, `projects`, `skills`, `experience`, `/`). Unauthenticated routes (`/api/resume`, `/api/public/ask`) read solely `ResumeDocument`, published CMS tables, and `KnowledgeEmbedding` rows with `isPublic = true` — never private memories, finance, habits, tasks, or `PersonaRule`s.
5. **Local Browser Isolation & Encrypted Runner Bridge** — Playwright/Stagehand packages stay strictly in workspace-excluded `scripts/job-runner/`. Direct career/ATS domain filtering (`domain-policy.ts`) refuses aggregator portals, and `src/proxy.ts` passes Bearer-authenticated `/api/jarvis/jobs/runner/*` requests through to `timingSafeEqual` token validation.
6. **Manual mode (legacy tiers)** — [`router-config.ts`](router-config.ts) `TIER_ROUTES` (`Fast` vs `Reasoning`) honoring `JarvisSettings.modelPreferences` only when `orchestrationMode === "manual"`.
7. **Financial safety & Locked vector space** — `FinanceAgent` queues `JarvisProposal` only; ledger writes require `executeProposal` or explicit unambiguous approval. Embeddings stay locked to `gemini-embedding-2` (768d).

## Dependencies

- `langchain`, `@langchain/core`, `@langchain/langgraph`, `@langchain/openai`, `@langchain/google-genai` — Auto orchestration and routed chat models
- `@upstash/redis`, `@upstash/qstash` — Hot cache, cooldowns, rolling summary, feedback cache, public IP rate limits, Murf counters, 15m QStash ticks
- `mammoth` — `.docx` plain-text extraction for `/admin/brain` RAG ingestion
- `openai` — Manual-mode completions and OpenAI-compatible endpoints
- `pgvector` / `pg_trgm` — Hybrid memory retrieval & cosine indexing on Neon
- `zod` — Planner schemas, extraction payloads, prep kits, settings & tool args validation

---

## v6 Modules Added

- `storage/b2-secret-service.ts` & `storage/b2-client.ts`: Isolated AES-256-GCM Backblaze B2 credentials & private S3-compatible upload/stream/presign/delete helpers (no per-object ACLs).
- `jobs/execution-router.ts`: Central `dispatchJarvisJob()` router pairing QStash ticks with step-memoized Inngest functions and `jobs:usage:inngest:<IST YYYY-MM>` 85% failover guard.
- `rag/dossier-cache.ts`: `jarvis:hot:dossier:v1` Redis cache + Postgres `TrainingArtifact` fallback + `[COMPILED MASTER DOSSIER]` prefix formatter + financial export sanitizer.
- `rag/training-compiler.ts`: Builds `jarvis-master-dossier.md`, ChatML `jarvis-sft-dataset.jsonl`, and `jarvis-dpo-pairs.jsonl` with mandatory `redactSecrets()` pass.
