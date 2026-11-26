# JARVIS server module

## Overview

JARVIS is the portfolio admin **operator**: **Auto** LangGraph multi-agent orchestration (Groq `qwen/qwen3.8-27b` non-reasoning `voice` primary, clamped Groq `openai/gpt-oss-*` planner/ops, and Gemini 4 Hydrogen specialists) or **Manual** tiered `llm-router.ts`, streaming Command Deck chat with route pills, dual-track Web Speech + Groq Whisper live call with Murf/Edge twins, tasks/habits/finance/job pipeline, adaptive hybrid RAG, Firecrawl search, pgvector memory, persona versioning, Telegram (voice + inline buttons), and IST schedule dispatch via Upstash QStash. Implementation scope and credential rules: [docs/jarvis-prd.md](../../../docs/jarvis-prd.md). The root [README](../../../README.md) is the current operator guide.

Core brain capabilities include Redis cooldown failover, locked Gemini 768d embeddings, gated hybrid retrieval (`needsRag` only), conflict superseding via `supersededById`, and deferred fact extraction in `after()`.

## Responsibilities

- **Orchestration**: `orchestrationMode` **auto** runs `graph/workflow.ts` (pre-router, planner, parallel agents, conditional synthesizer); **manual** runs `llm-router.ts` fast/reasoning tiers with per-provider model overrides.
- **Multi-Provider LLM Routing**: LangChain `createRoutedChatModel()` with `.withFallbacks()` for specialist profiles; manual mode uses the OpenAI SDK cascade in `llm-router.ts`.
- **Circuit Breaker & Cooldowns**: Redis-backed cooldowns (`cooldown:<provider>:<model>`) handling HTTP 429 (per-minute vs daily quota) and HTTP 503 errors. Calculates exact seconds to midnight in `America/Los_Angeles` for Gemini daily quota resets. Fallback to process-local in-memory map if Redis is unconfigured.
- **Secret Redaction**: Regex-based redaction of API keys, bearer tokens, passwords, and OTP codes before outbound network dispatch.
- **Adaptive RAG**: Query rewriting, `NeonHybridRetriever` (pgvector + FTS/`pg_trgm` RRF, similarity floor 0.68, 450-token context cap), only when `needsRag` or Brain/Strategy agents run.
- **Knowledge Memory & Vector Search**: 768-dimensional embeddings locked strictly to `gemini-embedding-2` without fallback. Cosine search via Prisma `$queryRaw`; ingestion dedupes at >0.88 similarity and soft-deactivates superseded rows.
- **Persona Versioning & Meta-Prompting**: Immutable PersonaConfig version history with atomic rollback and LLM-assisted system prompt revisions with interactive visual diff previews.
- **Inline Fact Extraction**: Distillation of durable personal facts from test chat turns into vector knowledge memory without background workers.

## Directory Structure

```
src/server/jarvis/
├── default-persona.ts      # Immutable canonical Persona v1 constant (no hardcoded targets)
├── router-config.ts        # Centralized multi-provider routing tables & models
├── circuit-breaker.ts      # Upstash Redis & local cooldown circuit breaker
├── redaction.ts            # Outbound secret & token sanitization filter
├── hot-cache.ts            # Single Singapore Redis MGET for persona, extended profile, keys, settings, summary, & cooldowns
├── llm-router.ts           # Manual-mode tiered LLM completion & streaming executor
├── router/
│   ├── gemini-hydrogen.ts  # Pinned Gemini 4 (Hydrogen/Argon) & thinking_level mapping
│   └── model-factory.ts    # LangChain ChatModel .withFallbacks(), gpt-oss clamping, maxTokens/3500ms timeout caps & cooldownMap
├── rag/
│   ├── query-rewriter.ts   # Groq 20B standalone query rewriter with Gemini 4 fallback
│   ├── hybrid-retriever.ts # NeonHybridRetriever (pgvector cosine + pg_trgm/ts_rank RRF, <= 450t)
│   └── ingest-memory.ts    # after() durable fact extractor & >0.88 cosine supersede via supersededById
├── graph/
│   ├── state.ts            # Typed LangGraph Annotation.Root & RouteTrace contract
│   ├── rolling-summary.ts  # 4-turn ~300-token Redis rolling summary refreshed in after()
│   ├── tool-slice.ts       # Per-agent scoped LangChain tool bindings over dispatchTool
│   ├── planner.ts          # 0ms pre-router + Groq 20B structured planner (Send fan-out max 4)
│   ├── synthesizer.ts      # Multi-agent merger (bypassed on 1-task turns)
│   ├── workflow.ts         # Compiled StateGraph orchestrator
│   └── agents/             # Voice, Ops, Finance, Research, Brain & Strategy specialist nodes
├── voice/
│   ├── voice-twins.ts      # Murf Falcon 2.1 <-> Edge-TTS neural twin map & quota thresholds
│   └── tts-router.ts       # Usage-aware Murf monthly quota router (80% amber, 95% Edge failover)
├── embedding.ts            # Locked Gemini embedContent REST client (768d)
├── memory-repository.ts    # pgvector cosine distance retrieval & memory CRUD
├── persona-repository.ts   # Persona versioning, transaction rollbacks, & meta-prompting
├── fact-extraction.ts      # Deferred fact extraction entrypoint (delegates to rag/ingest-memory.ts)
├── money.ts                # Paise conversions & INR formatting
├── categories.ts           # Task tags, job statuses, finance entry types, weekdays
├── profile-repository.ts   # LifeGoal, HabitDefinition, ScheduleWindow storage
├── proposal-repository.ts  # JarvisProposal queue, 24h expiry, deduplication & atomic execution
├── tool-definitions.ts     # Dynamic tool schemas including askUser, proposal gates, void/reset, & Firecrawl
├── tool-orchestrator.ts    # Manual bounded tool loop & shared dispatchTool handler
├── mcp/firecrawl.ts        # Short-lived Streamable HTTP Firecrawl MCP client with 15m Redis cache
├── voice-service.ts        # Domain-prompted Groq Whisper STT + hot-context quota-routed Murf/Edge TTS & live call audio
├── voice-turn-guards.ts    # Web Speech confidence/clarity gate, ASR alternatives hint, & live-call VAD state machine
├── voice-settings-repository.ts # Singleton JarvisSettings storage (voice, orchestrationMode, quotas)
├── web-reminder-inbox.ts   # Redis (`jarvis:web-reminders:v1`) + memory fallback due reminder inbox
├── notification-repository.ts # Persistent JarvisNotification inbox, unread counts & Telegram delivery ledger
├── proactive-nudge-service.ts # IST daily-deduped AI nudges for due tasks & unlogged habits
├── briefing-dispatcher.ts  # 15m IST ScheduleWindow tick, due reminders & dual-channel Web + Telegram nudges
├── telegram-service.ts     # Bot API client with inline keyboards & callback answers
├── telegram-webhook.ts     # Inbound message, voice, and callback_query handler
├── usage-aggregate.ts      # Usage bucket stats & Auto-vs-Manual token efficiency math
├── usage-repository.ts     # LlmUsageLog, Redis daily request counts & Murf quota overview
├── chat-service.ts         # Proposal gate intercept + Auto LangGraph / Manual loop switcher
├── types.ts                # TypeScript interfaces and typed error contracts
└── README.md               # Module architecture & developer documentation
```

## Key Files

| File                        | Purpose                                                                 |
| --------------------------- | ----------------------------------------------------------------------- |
| `graph/workflow.ts`         | Compiled LangGraph: pre-router, planner fan-out, agents, synthesizer    |
| `router/model-factory.ts`   | `createRoutedChatModel()` profiles, fallbacks, IST daily usage counters |
| `router/gemini-hydrogen.ts` | Pinned Gemini 4 id and `thinking_level` mapping                         |
| `rag/hybrid-retriever.ts`   | Gated hybrid retrieval (vector + lexical RRF)                           |
| `rag/ingest-memory.ts`      | `after()` fact extraction and >0.88 supersede                           |
| `voice/tts-router.ts`       | Murf monthly quota, 95% Edge failover, channel-aware routing            |
| `llm-router.ts`             | **Manual mode only** — fast/reasoning tier cascade                      |
| `router-config.ts`          | Manual-tier model IDs, base URLs, locked embedding config               |
| `circuit-breaker.ts`        | Upstash Redis cooldowns and LA midnight for Gemini dailies              |
| `chat-service.ts`           | Proposal intercept, Auto graph vs Manual tool loop switch               |
| `tool-orchestrator.ts`      | Manual-mode bounded tool loop and shared `dispatchTool`                 |
| `embedding.ts`              | Locked `gemini-embedding-2` REST client (768d)                          |
| `memory-repository.ts`      | Direct cosine CRUD; hybrid path prefers `rag/hybrid-retriever.ts`       |
| `persona-repository.ts`     | Persona rollbacks and meta-prompt diffs (BrainAgent tool slice)         |

## Design Decisions

1. **Auto profile matrix (v4)** — Specialist routes in `router/model-factory.ts` (`PROFILE_ROUTES`):
   - **voice:** Groq `qwen/qwen3.8-27b` (`reasoning_effort: "none"`) → Groq `llama-3.1-8b-instant` → Gemini 4 `low` → Mistral small → OpenRouter Gemma 4 free (`maxTokens: 180`, `timeoutMs: 3500`)
   - **ops:** Groq `openai/gpt-oss-20b` (clamped `low`/`hidden`) → Gemini 4 `low` → OpenRouter free (`maxTokens: 320`; synthesizer uses `ops` with `maxTokens: 350`)
   - **finance / brain:** Gemini 4 `high` → Groq `openai/gpt-oss-120b` (`low`/`hidden`) → Mistral small → OpenRouter
   - **research:** Gemini 4 `medium` → Groq `openai/gpt-oss-120b` (`low`/`hidden`) → OpenRouter
   - **strategy:** Gemini 4 `xhigh` (maps to `HIGH` on argon) → Groq `openai/gpt-oss-120b` (`low`/`hidden`) → Mistral → Nemotron free
   - **planner:** Groq `openai/gpt-oss-20b` (`low`/`hidden`) → Gemini 4 `low` (`maxTokens: 260`, `timeoutMs: 3500`)
   - Single planned task skips the synthesizer and streams the specialist reply directly. Pre-fetched `cooldownMap` from `hot-cache.ts` skips duplicate per-candidate Redis GETs and `cooldown_check` DB log spam.
2. **Voice low-latency & anti-hallucination** — Client Web Speech fast JSON path vs automatic Groq Whisper (`whisper-large-v3-turbo` + domain prompt) rescue, `[ASR alternatives]` candidate hints, `VoiceAgent`/`OpsAgent` Transcript Integrity Rule, 0-Neon-query `VoiceAgent` on hot cache, batched 60-day `getTodayHabitsOverview()`, and off-critical-path `JarvisMessage` + Murf `INCRBY` writes in `after()`.
3. **Manual mode (legacy tiers)** — [`router-config.ts`](router-config.ts) `TIER_ROUTES`:
   - **Fast:** Groq `openai/gpt-oss-20b` → Gemini `gemini-3.5-flash-lite` → Mistral `mistral-small-2603` → OpenRouter `openrouter/free`
   - **Reasoning:** Gemini `gemini-3.8-flash` → Groq `openai/gpt-oss-120b` → Mistral `mistral-small-2603` → OpenRouter `openrouter/free`
   - Admin overrides apply per provider via `JarvisSettings.modelPreferences` only in Manual mode.
4. **Locked vector space** — Embeddings are `gemini-embedding-2` at 768d only. Re-embed before write; failed embeds do not mutate rows.
5. **Financial safety** — FinanceAgent queues `JarvisProposal` only; ledger writes require `executeProposal` (or the deterministic single-proposal `yes` intercept in `chat-service.ts`).
6. **Zero portfolio interference** — JARVIS never revalidates public portfolio caches; all routes stay behind admin auth.

## Dependencies

- `langchain`, `@langchain/core`, `@langchain/langgraph`, `@langchain/openai`, `@langchain/google-genai` — Auto orchestration and routed chat models
- `@upstash/redis` — Cooldowns, rolling summary, Murf character counter, daily provider request counts
- `openai` — Manual-mode completions and provider-compatible endpoints
- `pgvector` / `pg_trgm` — Hybrid memory retrieval on Neon
- `zod` — Planner schemas, settings validation, tool args
