# JARVIS server module

## Overview

JARVIS is the portfolio admin **operator**: multi-provider LLM routing, streaming Command Deck chat, Murf live call with Edge-TTS fallback, tasks/habits/finance/job pipeline, Firecrawl search, pgvector memory, persona versioning, Telegram (voice + inline buttons), and IST schedule dispatch via Upstash QStash. Implementation scope and credential rules: [docs/jarvis-prd.md](../../../docs/jarvis-prd.md). The root [README](../../../README.md) is the current operator guide.

Core brain capabilities include silent cooldown failover via Upstash Redis, locked Gemini 768d embeddings with PostgreSQL `pgvector`, persona rollbacks, and inline fact extraction.

## Responsibilities

- **Multi-Provider LLM Routing**: Tiered dispatch across Groq, Google Gemini, Mistral, and OpenRouter with silent failover and OpenAI SDK compatibility.
- **Circuit Breaker & Cooldowns**: Redis-backed cooldowns (`cooldown:<provider>:<model>`) handling HTTP 429 (per-minute vs daily quota) and HTTP 503 errors. Calculates exact seconds to midnight in `America/Los_Angeles` for Gemini daily quota resets. Fallback to process-local in-memory map if Redis is unconfigured.
- **Secret Redaction**: Regex-based redaction of API keys, bearer tokens, passwords, and OTP codes before outbound network dispatch.
- **Knowledge Memory & Vector Search**: 768-dimensional embeddings locked strictly to `gemini-embedding-2` without fallback. Similarity search via pgvector cosine distance (`<=>`) using Prisma `$queryRaw`.
- **Persona Versioning & Meta-Prompting**: Immutable PersonaConfig version history with atomic rollback and LLM-assisted system prompt revisions with interactive visual diff previews.
- **Inline Fact Extraction**: Distillation of durable personal facts from test chat turns into vector knowledge memory without background workers.

## Directory Structure

```
src/server/jarvis/
├── default-persona.ts      # Immutable canonical Persona v1 constant (no hardcoded targets)
├── router-config.ts        # Centralized multi-provider routing tables & models
├── circuit-breaker.ts      # Upstash Redis & local cooldown circuit breaker
├── redaction.ts            # Outbound secret & token sanitization filter
├── hot-cache.ts            # Upstash Redis MGET hot cache for persona, profile, & decrypted keys
├── llm-router.ts           # Tiered LLM completion & streaming executor + after() usage telemetry
├── embedding.ts            # Locked Gemini embedContent REST client (768d)
├── memory-repository.ts    # pgvector cosine distance retrieval & memory CRUD
├── persona-repository.ts   # Persona versioning, transaction rollbacks, & meta-prompting
├── fact-extraction.ts      # Inline fact extraction pipeline
├── money.ts                # Paise conversions & INR formatting
├── categories.ts           # Task tags, job statuses, finance entry types, weekdays
├── profile-repository.ts   # LifeGoal, HabitDefinition, ScheduleWindow storage
├── proposal-repository.ts  # JarvisProposal queue, 24h expiry, deduplication & atomic execution
├── tool-definitions.ts     # Dynamic tool schemas including askUser, proposal gates, void/reset, & Firecrawl
├── tool-orchestrator.ts    # Bounded 4-hop tool loop with askUser, proposal queueing & mutatedDomains
├── mcp/firecrawl.ts        # Short-lived Streamable HTTP Firecrawl MCP client with 15m Redis cache
├── voice-service.ts        # Groq Whisper STT + Murf Falcon 2.1 TTS with Edge fallback & cooldowns
├── voice-settings-repository.ts # Singleton JarvisSettings storage for active voice & call preferences
├── briefing-dispatcher.ts  # 15m IST ScheduleWindow tick, voice briefings, habit check-ins & reminders
├── telegram-service.ts     # Bot API client with inline keyboards & callback answers
├── telegram-webhook.ts     # Inbound message, voice, and callback_query handler
├── chat-service.ts         # Chat orchestration, bare-affirmative proposal intercept, & anti-hallucination guard
├── types.ts                # TypeScript interfaces and typed error contracts
└── README.md               # Module architecture & developer documentation
```

## Key Files

| File                    | Purpose                                                                       |
| ----------------------- | ----------------------------------------------------------------------------- |
| `router-config.ts`      | Single source of truth for all free model IDs, base URLs, and tiers           |
| `circuit-breaker.ts`    | Upstash Redis cooldown tracking and LA midnight calculation                   |
| `llm-router.ts`         | Resilient cascading execution across candidates with usage logging            |
| `embedding.ts`          | Direct REST client for `gemini-embedding-2` with no fallback                  |
| `memory-repository.ts`  | Cosine similarity query (`<=>`) and zero-drift memory mutations               |
| `persona-repository.ts` | Persona history transactions, atomic rollback, and meta-prompt diff synthesis |
| `chat-service.ts`       | Context assembly with top-5 memory prepend and 10-message window              |

## Design Decisions

1. **Model ID Corrections (Nov 2026)**:
   - Fast tier: Groq `openai/gpt-oss-20b` -> Gemini `gemini-3.5-flash-lite` -> Mistral `mistral-small-2603` -> OpenRouter `openrouter/free`.
   - Reasoning tier: Gemini `gemini-3.8-flash` -> Groq `openai/gpt-oss-120b` -> Mistral `mistral-small-2603` -> OpenRouter `openrouter/free`.
   - Llama 3.1 8b and Llama 3.3 70b retired on Groq in August 2026. Mistral Small 4 (`mistral-small-2603`) is pinned as fallback 2 on both tiers via Mistral's OpenAI-compatible endpoint (`https://api.mistral.ai/openai/v1`).
2. **Locked Vector Space**:
   - Embeddings are strictly generated by `gemini-embedding-2` at 768 dimensions. No fallback is allowed, preventing mixed vector spaces in cosine distance comparisons.
   - Re-embedding occurs before write; if embedding fails, records are left untouched to prevent content/vector drift.
3. **Stable System Prompt Prefix**:
   - Persona system prompt is maintained as a stable prefix message, allowing Gemini to leverage its free tier context caching without fragile secondary SDK objects.
4. **Zero Portfolio Interference**:
   - JARVIS actions and mutations never call `revalidateTag` or touch public portfolio data. Admin session authentication is verified on all operations.

## Dependencies

- `@upstash/redis` - Serverless Redis client for cooldown states
- `openai` - Official client targeting provider OpenAI-compatible endpoints
- `pgvector` - PostgreSQL vector extension for similarity search
- `zod` - Runtime schema validation
