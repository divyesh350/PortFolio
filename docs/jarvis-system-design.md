# J.A.R.V.I.S. — Complete End-to-End System Design & Technical Specification

> **Scope:** Authoritative architectural and implementation specification for the **JARVIS** autonomous operator embedded inside the Admin Command Deck of this Next.js 16 portfolio application. Every module path, database table, Redis key, model cascade, threshold, and pipeline flow in this document reflects the live codebase.

---

## Table of Contents

1. [System Overview & Deployment Topology](#1-system-overview--deployment-topology)
2. [Technology Stack Inventory](#2-technology-stack-inventory)
3. [High-Level System Architecture](#3-high-level-system-architecture)
4. [Security, Authentication, Encryption & Redaction](#4-security-authentication-encryption--redaction)
5. [End-to-End Request & Response Pipelines](#5-end-to-end-request--response-pipelines)
   - [5.1 Website Text Chat (Streaming SSE)](#51-website-text-chat-streaming-sse)
   - [5.2 Brain Test Chat (Non-Streaming Server Action)](#52-brain-test-chat-non-streaming-server-action)
   - [5.3 Website Live Voice Call & Particle Voice Orb](#53-website-live-voice-call--particle-voice-orb)
   - [5.4 Telegram Bot (Text, Voice & Inline Keyboards)](#54-telegram-bot-text-voice--inline-keyboards)
   - [5.5 Scheduled Cron, Briefings, Reminders & Proactive Nudges](#55-scheduled-cron-briefings-reminders--proactive-nudges)
6. [Orchestration Engine Under the Hood (Auto vs. Manual)](#6-orchestration-engine-under-the-hood-auto-vs-manual)
   - [6.1 Shared Turn Preparation & Proposal Approval Intercept](#61-shared-turn-preparation--proposal-approval-intercept)
   - [6.2 Auto Mode: LangGraph Multi-Agent Workflow](#62-auto-mode-langgraph-multi-agent-workflow)
   - [6.3 Manual Mode: Legacy Tiered Tool Loop](#63-manual-mode-legacy-tiered-tool-loop)
   - [6.4 Outbound Anti-Hallucination Reply Guards](#64-outbound-anti-hallucination-reply-guards)
7. [Multi-Provider LLM Routing, Thinking Levels & Circuit Breaker](#7-multi-provider-llm-routing-thinking-levels--circuit-breaker)
8. [Memory, Embeddings & Adaptive Hybrid RAG Pipeline](#8-memory-embeddings--adaptive-hybrid-rag-pipeline)
9. [Voice Processing & Usage-Aware TTS Twin Routing](#9-voice-processing--usage-aware-tts-twin-routing)
10. [Tooling, Approval Proposals & Firecrawl MCP](#10-tooling-approval-proposals--firecrawl-mcp)
11. [Domain Subsystems, Data Model & Redis Keyspace](#11-domain-subsystems-data-model--redis-keyspace)
12. [Admin UI Surfaces, Telemetry & Observability](#12-admin-ui-surfaces-telemetry--observability)
13. [API Routes, Server Actions & Test Suite](#13-api-routes-server-actions--test-suite)

---

## 1. System Overview & Deployment Topology

JARVIS is an authenticated, multi-channel personal operations and strategic co-pilot built on top of Next.js 16 (App Router) and Neon PostgreSQL. It operates behind admin-only routes (`/admin/*`, `/api/jarvis/*`, `/api/admin/*`) plus signed external webhooks (`/api/telegram/webhook`, `/api/cron/jarvis`), guaranteeing zero interference with the public portfolio (`src/app/(portfolio)`).

### Core Design Principles

1. **Zero Hardcoded Personal Data:** `default-persona.ts` and `categories.ts` store only structural behavior and enums. Personal financial targets, habits, and schedule blocks exist only when explicitly supplied by the user (`LifeGoal`, `HabitDefinition`, `ScheduleWindow`).
2. **Financial Safety via Proposal Gating:** Financial writes (`logExpense`, `logLoanPayment`, `voidFinanceEntry`, `resetLoanPayments`) and overwrites of existing goals or schedules never write directly to domain tables. They create a deduplicated `JarvisProposal` (24h TTL) requiring explicit approval via UI buttons, Telegram inline keyboards, or an unambiguous affirmative.
3. **Dual Orchestration Architecture:** Runs either **Auto** mode (LangGraph `StateGraph` with a 0ms pre-router, Groq 20B structured planner, parallel specialist `Send()` fan-out, and conditional synthesizer bypass) or **Manual** mode (legacy fast/reasoning tiered OpenAI-compatible tool loop).
4. **Serverless Latency & Non-Blocking Telemetry:**
   - **Compute Region:** Vercel Serverless Functions pinned to Singapore (`"regions": ["sin1"]` in `vercel.json`), with `export const maxDuration = 60` on `/api/jarvis/chat`, `/api/jarvis/voice-turn`, `/api/telegram/webhook`, and `/api/cron/jarvis`.
   - **Database Region & Pooling:** Neon PostgreSQL (`aws-ap-southeast-1` Singapore) accessed through `@prisma/adapter-pg` + `pg.Pool` (`max: 5` connections on Vercel, `max: 20` locally, 10s connection timeout in `src/server/db/pg-pool.ts`).
   - **KV / Cache / Queue:** Upstash Redis (colocated in Singapore alongside `sin1` + Neon Singapore) for single-round-trip `MGET` hot context (persona, extended profile, keys, settings, rolling summary, Murf quota/cooldown, and active model cooldown keys), distributed LLM/TTS cooldowns, Firecrawl response caching, and web reminder inboxes; Upstash QStash for Hobby-safe 15-minute cron scheduling.
   - **Deferred `after()` Work:** Heavy and non-critical writes—pgvector fact extraction, rolling summary refresh, `LlmUsageLog` persistence, Redis daily provider counters, Murf monthly usage `INCRBY`, and voice-turn `JarvisMessage` inserts (when reply `<= 1,200` chars)—run inside Next.js `after()` so responses stream and return immediately.

---

## 2. Technology Stack Inventory

| Layer                         | Technologies & Versions (`package.json`)                                                                                                                                                                                                                                                                                                                                              | Exact Role in JARVIS                                                                                                                                |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Framework & UI**            | `next` (`16.4.6`), `react` (`19.3.0`), `typescript` (`^5`), `tailwindcss` (`4.3.3` via `@tailwindcss/turbopack`), `lucide-react` (`^1.78.0`), `@radix-ui/react-dialog`, `@radix-ui/react-tabs`, `@radix-ui/react-switch`, `@radix-ui/react-slot`                                                                                                                                      | App Router, Server Components, Server Actions, SSE route handlers, `after()` background execution, Admin Command Deck UI, native `<dialog>` drawers |
| **Orchestration & AI SDKs**   | `@langchain/langgraph` (`~1.7.5`), `@langchain/core` (`^1.5.1`), `langchain` (`^1.6.8`), `@langchain/google-genai` (`~2.3.7`), `@langchain/openai` (`^1.8.5`), `openai` (`^7.63.0`)                                                                                                                                                                                                   | Auto mode `StateGraph` (`Send()` parallel fan-out, `.withFallbacks()`, structured outputs, tool binding); Manual mode OpenAI SDK cascade            |
| **LLM Providers**             | **Groq** (`qwen/qwen3.8-27b` non-reasoning `voice` #1, `llama-3.1-8b-instant` `voice` #2, clamped `openai/gpt-oss-20b` & `openai/gpt-oss-120b`), **Google Gemini** (`gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`), **Mistral** (`mistral-small-2603`), **OpenRouter** (`google/gemma-4-31b-it:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`, `openrouter/free`) | Multi-provider specialist execution, query rewriting, fact extraction, conflict checking, meta-prompting, and tier failover                         |
| **Embeddings & Search**       | **Gemini Embedding REST** (`gemini-embedding-2`, 768d), **PostgreSQL** `pgvector` (HNSW cosine) + `pg_trgm` + `tsvector` (`'simple'`)                                                                                                                                                                                                                                                 | Locked 768-dimensional vector space + Hybrid Reciprocal Rank Fusion (RRF) retrieval                                                                 |
| **Voice (STT & TTS)**         | Browser Web Speech API (`SpeechRecognition`, `en-IN`, `maxAlternatives: 3`) + **Groq Whisper** (`whisper-large-v3-turbo` with domain prompt), **Murf Falcon 2.1** (`falcon-2.1`, MP3 24kHz), `msedge-tts` (`^2.1.1`)                                                                                                                                                                  | Dual-track low-latency speech recognition + confidence/clarity rescue, streaming neural voice synthesis, and keyless Edge-TTS twin failover         |
| **External Tools (MCP)**      | `@modelcontextprotocol/sdk` (`^1.32.2`) + **Firecrawl Hosted MCP** (`https://mcp.firecrawl.dev/v2/mcp`)                                                                                                                                                                                                                                                                               | Short-lived Streamable HTTP MCP client for `webSearch` (`firecrawl_search`) and `scrapeUrl` (`firecrawl_scrape`)                                    |
| **Database & ORM**            | `@prisma/client` (`7.10.1`), `@prisma/adapter-pg` (`^7.10.1`), `pg` (`^8.23.1`), Neon PostgreSQL                                                                                                                                                                                                                                                                                      | Transactional ledger, proposals, tasks, habits, goals, schedules, reminders, notifications, encrypted secrets, usage telemetry                      |
| **Cache & Cron**              | `@upstash/redis` (`^1.41.1`), `@upstash/qstash` (`^2.13.0`)                                                                                                                                                                                                                                                                                                                           | Hot context `MGET`, circuit-breaker cooldowns, rolling summary, Firecrawl cache, Murf quota counters, 15m QStash cron (`*/15 * * * *`)              |
| **Messaging**                 | **Telegram Bot API** (HTTPS REST `fetch`)                                                                                                                                                                                                                                                                                                                                             | Bidirectional text & voice bot, inline proposal/question buttons, webhook verification                                                              |
| **Auth, Crypto & Validation** | `jose` (`^6.2.18`), `node:crypto` (AES-256-GCM, SHA-256, `timingSafeEqual`), `zod` (`^4.6.7`)                                                                                                                                                                                                                                                                                         | HS256 JWT sessions, encrypted `ProviderSecret` storage, strict schema validation                                                                    |
| **3D / Audio Visuals**        | `three` (`^0.187.0`), Web Audio API (`AudioContext`, `AnalyserNode`, `MediaRecorder`, `MediaSource`)                                                                                                                                                                                                                                                                                  | Client-only Brain particle globe & VoiceOrb WebGL sphere, real-time RMS VAD & streaming MP3 playback                                                |

---

## 3. High-Level System Architecture

```mermaid
flowchart TD
    subgraph Channels["Inbound Channels & Triggers"]
        WebChat["Website Center Chat (SSE Text)"]
        LiveCall["Live Call / Voice Orb (Browser Mic Audio)"]
        BrainChat["Brain Test Chat (Server Action)"]
        TgBot["Telegram Bot (Text, Voice Note, Inline Buttons)"]
        QStash["Upstash QStash (*/15 Cron POST) / Manual GET"]
        NotifPoll["Admin Notification Center (30s Visible Poll)"]
    end

    subgraph Guard["Auth, Security & Pre-Processing"]
        Proxy["src/proxy.ts + requireAdminSession (HS256 JWT)"]
        TgVerify["X-Telegram-Bot-Api-Secret-Token + Chat ID Allowlist"]
        CronVerify["QStash Receiver JWT Verify / CRON_SECRET"]
        Whisper["Dual-Track STT: Web Speech Gate / Groq Whisper Rescue (domain prompt)"]
        Redact["redactSecrets() Filter"]
    end

    subgraph Core["JARVIS Brain Orchestrator (chat-service.ts)"]
        HotCache["loadJarvisTurnHotContext() (Single Singapore MGET: persona, ext. profile, keys, settings, summary, quotas, cooldowns)"]
        PropGate["Proposal Approval Intercept ('yes'/'approve' on 1 pending)"]
        ModeSwitch{"orchestrationMode"}
        AutoGraph["LangGraph StateGraph (workflow.ts)"]
        ManualLoop["Manual Tool Loop (tool-orchestrator.ts + llm-router.ts)"]
        ReplyGuards["applyOutboundReplyGuards()"]
    end

    subgraph GraphDetail["LangGraph Auto Engine"]
        PreRouter["preRouteTurn() (0ms Fast Paths)"]
        Planner["Groq 20B Planner -> Send() Fan-Out (1..4)"]
        Agents["VoiceAgent | OpsAgent | FinanceAgent | ResearchAgent | BrainAgent | StrategyAgent"]
        RAG["Query Rewriter + NeonHybridRetriever (pgvector + FTS/trgm RRF)"]
        Synth["Synthesizer (Skipped on 1-task turns)"]
    end

    subgraph Infra["Routing, Storage & External Services"]
        ModelFactory["createRoutedChatModel() + .withFallbacks() + CircuitBreaker"]
        TtsRouter["tts-router.ts (Murf Falcon 2.1 vs Paired Edge-TTS Twin)"]
        Firecrawl["Firecrawl Streamable HTTP MCP (15m Redis Cache)"]
        Neon[("Neon PostgreSQL (Prisma 7 + pgvector + pg_trgm)")]
        Redis[("Upstash Redis (Hot Cache, Cooldowns, Summary, Quotas)")]
        AfterHook["Next.js after() (Fact Extraction, Rolling Summary, LlmUsageLog)"]
    end

    WebChat --> Proxy --> Redact --> HotCache
    LiveCall --> Proxy --> Whisper --> HotCache
    BrainChat --> Proxy --> Redact --> HotCache
    TgBot --> TgVerify
    TgVerify -->|"Voice/Audio"| Whisper --> HotCache
    TgVerify -->|"Text / opt: callback"| HotCache
    TgVerify -->|"prop:approve/reject"| Neon

    QStash --> CronVerify -->|"briefing-dispatcher.ts"| Neon
    NotifPoll --> Proxy --> Neon

    HotCache --> PropGate
    PropGate -->|"1 Pending + Affirmative"| Neon
    PropGate -->|"Continue Turn"| ModeSwitch

    ModeSwitch -->|"auto (default)"| AutoGraph
    ModeSwitch -->|"manual"| ManualLoop

    AutoGraph --> PreRouter
    PreRouter -->|"Fast-path hit"| Agents
    PreRouter -->|"Complex / multi-domain"| Planner --> Agents
    Agents -->|"needsRag = true"| RAG --> Neon
    Agents -->|"1 task"| ReplyGuards
    Agents -->|">1 tasks"| Synth --> ReplyGuards

    Agents --> ModelFactory
    Agents --> Firecrawl
    ManualLoop --> ModelFactory
    ManualLoop --> Firecrawl

    ModelFactory --> Redis
    ReplyGuards --> Neon
    ReplyGuards --> AfterHook
    AfterHook --> Neon
    AfterHook --> Redis

    LiveCall -.->|"audio/mpeg"| TtsRouter
    TgBot -.->|"sendVoice (optional)"| TtsRouter
```

---

## 4. Security, Authentication, Encryption & Redaction

### 4.1 Admin Session & Route Protection

- **Proxy Middleware (`src/proxy.ts`):** Intercepts `/admin/:path*`, `/api/admin/:path*`, and `/api/jarvis/:path*`. Verifies the `portfolio_admin_session` HttpOnly cookie (7-day TTL, `HS256` signed via `jose` in `src/server/auth/session.ts` using `AUTH_SECRET` >= 32 chars). Unauthenticated requests to `/admin/*` redirect to `/admin/login`; unauthenticated API calls receive HTTP `401`.
- **Defense in Depth:** Every Server Action and JARVIS/Admin API route independently invokes `requireAdminSession()` before touching data.
- **Login Rate Limiting:** `src/server/auth/rate-limit.ts` provides a sliding window limiter (`5` attempts per `15` minutes per key).

### 4.2 External Webhook & Cron Authentication

- **Telegram Webhook (`src/server/jarvis/telegram-webhook.ts`):**
  1. Validates `X-Telegram-Bot-Api-Secret-Token` using `crypto.timingSafeEqual` against the stored `telegram_webhook` secret (DB encrypted secret first, `.env` fallback). Returns `401` on mismatch.
  2. Extracts `chat.id` on both `message` and `callback_query` updates and compares strictly against `telegram_chat` (`MY_TELEGRAM_CHAT_ID`). Unauthorized chats are ignored safely (`{ ok: true, ignored: "unauthorized_chat_id" }`).
- **Cron Dispatcher (`src/app/api/cron/jarvis/route.ts`):**
  - `POST` (QStash): Verifies the `upstash-signature` JWT using `@upstash/qstash` `Receiver.verify()` with `qstash_current_signing_key` and `qstash_next_signing_key` against the raw body and canonical request URL (`src/server/jarvis/qstash-verify.ts`).
  - `GET` (Manual/Legacy): Requires `Authorization: Bearer <CRON_SECRET>`.

### 4.3 Secrets at Rest (`ProviderSecret` + AES-256-GCM)

All API keys and integration tokens can be managed through `/admin/settings` and stored in `ProviderSecret`:

- **Supported Keys (`src/server/jarvis/provider-secret-service.ts`):**
  - AI Providers: `groq`, `gemini`, `mistral`, `openrouter`
  - Telegram: `telegram_bot`, `telegram_chat`, `telegram_webhook`
  - Upstash: `upstash_redis_url`, `upstash_redis_token`, `qstash_url`, `qstash_token`, `qstash_current_signing_key`, `qstash_next_signing_key`
  - Integrations: `murf`, `firecrawl`
- **Encryption (`src/server/crypto/provider-encryption.ts`):** Derives a 32-byte master key via `SHA-256(AUTH_SECRET)`, generates a fresh 12-byte random IV per encryption, encrypts with `aes-256-gcm`, and stores Base64 `ciphertext`, `iv`, `authTag`, and a non-sensitive `lastFour` display mask.
- **Resolution Order:** Database decrypted row -> Environment variable fallback -> `null`. Raw keys are never returned to client components (`chatId` allowlist number is the sole exception on Telegram settings so the admin can confirm their ID).

### 4.4 Outbound Secret Redaction (`src/server/jarvis/redaction.ts`)

Before prompts are sent to any external LLM or written into the Redis rolling summary, `redactSecrets()` / `redactMessages()` scrubs:

- `Bearer <token>` headers -> `Bearer [REDACTED_TOKEN]`
- OpenAI / OpenRouter (`sk-...`, `sk-or-v1-...`), Groq (`gsk_...`), Gemini (`AIzaSy...`), Anthropic (`sk-ant-...`), and GitHub (`ghp_...`, `github_pat_...`) keys -> `[REDACTED_API_KEY]`
- Key-value secret assignments (`api_key`, `secret_key`, `auth_token`, `access_token`, `password`) -> `$1: [REDACTED_SECRET]`
- OTP / verification codes -> `[REDACTED_OTP]`

---

## 5. End-to-End Request & Response Pipelines

### 5.1 Website Text Chat (Streaming SSE)

**Path:** `CommandChat` (`src/components/admin/jarvis/command-chat.tsx`) $\rightarrow$ `POST /api/jarvis/chat` (`src/app/api/jarvis/chat/route.ts`) $\rightarrow$ `streamChatSubmission()` (`src/server/jarvis/chat-service.ts`)

```mermaid
sequenceDiagram
    actor User
    participant UI as CommandChat (Browser)
    participant API as POST /api/jarvis/chat
    participant Prep as prepareChatTurn()
    participant Redis as Upstash Redis
    participant Graph as LangGraph / ToolLoop
    participant DB as Neon Postgres
    participant After as Next.js after()

    User->>UI: Submits message (or clicks askUser option)
    UI->>API: POST { message } (Credentials cookie)
    API->>API: requireAdminSession() + Zod + redactSecrets()
    API->>After: Register streamSettled + usagePromises collector
    API->>Prep: Parallel Round 1
    par Round 1 Context Fetch
        Prep->>DB: Last 10 JarvisMessage + Pending JarvisProposal + JarvisSettings
        Prep->>Redis: MGET persona, profile, decrypted keys (10m TTL)
    end
    alt Unanswered askUser on latest message
        Prep->>DB: markQuestionMessageAnswered()
    end
    alt 1 Pending Proposal & Clean Affirmative ("yes", "approve")
        Prep->>DB: approveProposal() atomic tx
        Prep-->>API: Intercepted response (model: "proposal-gate")
    else Normal Turn (Auto Mode)
        Prep->>Graph: runJarvisGraph() (Pre-router -> Planner -> Specialists -> Synthesizer?)
        Graph-->>API: Stream SSE (plan_created, agent_start, rag_retrieved, tool_start/done, token)
    end
    API->>DB: Save user JarvisMessage, then assistant JarvisMessage (route + question metadata)
    API-->>UI: SSE mutated_domains + done
    UI->>UI: Render RouteTraceBadges, Tool Pills, Pending Proposal Cards, Sync Side Panels
    API->>After: Resolve streamSettled
    After->>After: extractAndIngestMemoryFacts() + refreshRollingSummaryInAfter() + flush LlmUsageLog
```

**Detailed Step-by-Step Execution:**

1. **Ingress & Validation:** `POST /api/jarvis/chat` checks `requireAdminSession()`, parses `chatStreamRequestSchema` (`message` 1..4000 chars, optional `voiceMode`), and runs `redactSecrets()`.
2. **Async Collector Setup:** Registers Next.js `after(async () => ...)` before returning the `ReadableStream` so Vercel Hobby isolates stay alive until `streamSettled`, `usagePromises`, `runDeferredFactExtraction`, and `refreshRollingSummaryInAfter` finish. Wraps execution in `runWithUsageCollector(usagePromises, ...)`, using Node `AsyncLocalStorage` so every downstream LLM, embedding, MCP, or Redis telemetry write registers cleanly.
3. **Parallel Startup (`prepareChatTurn`):** Simultaneously loads:
   - Last 10 `JarvisMessage` rows (descending, then reversed chronologically).
   - Active unexpired `JarvisProposal` rows (`expiresAt > now`, expiring stale ones first).
   - Singleton `JarvisSettings` (`orchestrationMode`, `maxParallelAgents`, `ragTopK`, voice settings).
   - `loadJarvisTurnHotContext()` (`MGET` on `jarvis:hot:persona:v1`, `jarvis:hot:profile:v1`, `jarvis:hot:keys:v1`).
4. **Open Question Handling & Proposal Intercept:**
   - If the latest assistant message had an unanswered `askUser` prompt, marks `answeredAt` immediately so it isn't re-presented and skips the bare-affirmative proposal intercept.
   - Otherwise, if `isProposalApprovalAffirmative(cleanInput)` matches (e.g., `"yes"`, `"approve it"`, `"do it"`, `"confirm"` without negations or multi-intent words):
     - **1 pending proposal:** Executes `approveProposal()` atomically in Postgres, computes `financeSummary` if finance mutated, persists user & assistant messages, and returns immediately (`provider: "system"`, `model: "proposal-gate"`).
     - **>1 pending proposals:** Lists them and refuses to auto-approve.
     - **0 pending proposals + explicit approve word:** Confirms nothing was changed in the ledger.
5. **Streaming Execution:** Runs either `runAutoModeTurn` (LangGraph) or `executeToolLoop` (Manual). Streams SSE frames (`Content-Type: text/event-stream`, `X-Accel-Buffering: no`):
   - `plan_created`: `{ entry, tasks[] }`
   - `agent_start`: `{ id, agent, model, provider, thinkingLevel }`
   - `rag_retrieved`: `{ chunkCount, compressedTokens, sqlLatencyMs }`
   - `tool_start`: `{ name }`
   - `tool_done`: `{ name, latencyMs, ok }`
   - `agent_done`: `{ id, agent, model, provider, thinkingLevel, latencyMs, ok }`
   - `token`: `{ delta }`
   - `mutated_domains`: `{ domains, financeSummary }`
   - `done`: Full finalized payload (`reply`, `assistantMessageId`, `createdProposals`, `pendingProposals`, `pendingQuestion`, `mutatedDomains`, `financeSummary`, `executedTools`, `routeTrace`, `provider`, `model`, `latencyMs`).
   - `error`: `{ message }`
6. **Client Reconciliation (`CommandChat`):** Parses SSE blocks incrementally, displays live spinning route badges (`LiveStreamingRouteBadges`) and tool latency pills (`sse-tool-pill`), converts to persisted `RouteTraceBadges` on `done`, renders clickable `askUser` choice buttons, displays amber `Pending Approval` cards, refreshes affected UI panels (`finance`, `tasks`, `habits`, `goals`, `reminders`), and dispatches `jarvis:notifications-updated` when reminders/tasks/habits change.

---

### 5.2 Brain Test Chat (Non-Streaming Server Action)

**Path:** `TestChat` (`src/components/admin/brain/test-chat.tsx`) $\rightarrow$ `sendTestChatMessageAction()` (`src/server/actions/jarvis.actions.ts`) $\rightarrow$ `handleTestChatSubmission()` (`src/server/jarvis/chat-service.ts`)

- Used inside the `/admin/brain` Inspector drawer.
- Calls `requireAdminSession()`, validates with `sendChatMessageSchema`, applies `redactSecrets()`, and runs `handleTestChatSubmission()` synchronously (including `runDeferredFactExtraction()` inline before returning).
- Returns `{ result, messages, memories, proposals, mutatedDomains, finance }` so the Brain UI immediately highlights newly extracted durable facts (`⚡ Extracted N durable fact(s) to memory`) and updates the Knowledge Graph node list.

---

### 5.3 Website Live Voice Call & Particle Voice Orb

**Path:** `LiveCallStage` (`live-call-drawer.tsx`) / `VoiceOrb` (`voice-orb.tsx`) $\rightarrow$ `useLiveVoiceCall` (`src/hooks/use-live-voice-call.ts`) $\rightarrow$ `POST /api/jarvis/voice-turn` (`src/app/api/jarvis/voice-turn/route.ts`)

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> listening: Open Live Call / Click Orb
    listening --> thinking: Hysteresis VAD commit (>=400ms speech + 450ms silence or 8s max or Manual Send)
    listening --> muted: Mute button
    muted --> listening: Unmute / Click Orb
    thinking --> speaking: audio/mpeg response stream starts
    thinking --> idle: Error / Abort
    speaking --> idle: Playback ends (or Interrupt)
    idle --> listening: continuousCall auto-resume (450ms delay)
```

**Client Dual-Capture & End-of-Speech VAD (`use-live-voice-call.ts` + `voice-turn-guards.ts`):**

1. **Simultaneous Capture (`MediaRecorder` + Web Speech API):** Requests `navigator.mediaDevices.getUserMedia({ audio: true })`, opens `MediaRecorder` (`audio/webm;codecs=opus` fallback `audio/webm`, 200ms chunks) + Web Audio `AnalyserNode` (`fftSize = 512`), and concurrently runs browser `SpeechRecognition` / `webkitSpeechRecognition` (`lang = "en-IN"`, `continuous = true`, `interimResults = true`, `maxAlternatives = 3`). `LiveCallStage` renders `interimTranscript` directly below the Arc-Reactor orb as speech arrives.
2. **Pure Hysteresis Endpoint State Machine (`stepVoiceEndpoint`):** On each `requestAnimationFrame`:
   - Computes time-domain RMS amplitude and updates `--reactor-level` (for `LiveCallStage` CSS arc-reactor) or Three.js particle sphere energy (for `VoiceOrb`).
   - **Speech On / Hold Hysteresis:** Enters speech when `RMS >= 0.02`; holds speech while `RMS >= 0.012`.
   - **Gap Tolerance:** Preserves accumulated speech across gaps `< 150ms` (or `< 300ms` while accumulating before arming).
   - **Arming & Auto-Commit:** Arms once `accumulatedSpeechMs >= 400ms` (`MIN_LIVE_CALL_SPEECH_MS`). Once armed and `autoSend` is enabled, commits when `silenceAfterArmedMs >= 450ms` (`LIVE_CALL_TRAILING_SILENCE_MS`) or total clip duration hits `8000ms` (`LIVE_CALL_MAX_CLIP_MS`). Tapping the orb / `Send` commits immediately with `manualSend: true`. At stop commit, the client waits up to `120ms` (`SPEECH_FINALIZE_GRACE_MS`) only if an interim Web Speech hypothesis hasn't promoted to `isFinal`.
   - **Epoch Isolation:** `micCaptureEpochRef` increments on `stopMicCapture()` so cancelled/aborted recordings never upload stale audio.
3. **Confidence & Risk Gate (`evaluateWebSpeechTranscript`):**
   - **Fast Path (0 ms STT, zero audio upload):** Dispatches `POST /api/jarvis/voice-turn` as JSON (`{ transcript, alternatives, confidence, sttSource: "webspeech", vadMs }`) only when: (1) final transcript `>= 2` chars, (2) `confidence >= 0.80` (with Chrome `confidence === 0` rejected as uncertain), (3) no repeated single-letter fragments (e.g., `"s t p"`), and (4) high-stakes money/number/mutation commands (`rupees`, `loan`, `EMI`, `expense`, `paid`, `approve`, digits, etc.) have `confidence >= 0.88`.
   - **Automatic Groq Whisper Rescue:** If Web Speech is unsupported (Safari/Firefox), errors out, returns empty, or fails any clarity/confidence gate, automatically uploads the already-captured `MediaRecorder` blob (`multipart/form-data`).

**Server Voice-Turn Pipeline (`POST /api/jarvis/voice-turn`):**

1. **Single Hot Context Load (`loadJarvisTurnHotContext`):** Performs one Singapore Redis `MGET` retrieving persona, extended compact profile, decrypted keys (including `groq` + `murf`), `JarvisSettings`, rolling summary, Murf monthly usage/cooldown, and all routed model cooldowns (`~5–15 ms`).
2. **STT (`webspeech` JSON vs `transcribeAudioWithTiming` Whisper Rescue):**
   - Web Speech fast path uses JSON `transcript` (`stt_ms = 0`), attaching `[ASR alternatives: "alt1" | "alt2"]` via `buildAsrAlternativesHint()` whenever `alternatives.length > 1` and `confidence < 0.90` (kept ephemeral in LLM prompt context, never written to `JarvisMessage`).
   - Whisper rescue checks `speechMs >= 400` (unless `manualSend === "true"`) and sends `FormData` to Groq (`whisper-large-v3-turbo`) using `hotContext.providerKeys.groq` + `GROQ_WHISPER_DOMAIN_PROMPT` (exact project & INR vocabulary). Empty transcripts return HTTP `400`.
3. **Brain Execution (Zero Critical-Path DB Writes):** Generates `assistantMessageId = crypto.randomUUID()` upfront and runs `handleTestChatSubmission(transcript, { voiceMode: true, channel: "voice", skipFactExtraction: true, hotContext, asrAlternativesHint, assistantMessageId, deferPersistence: true })`.
   - In **Auto** mode, `channel: "voice"` allows the pre-router to send chit-chat straight to `VoiceAgent` (`qwen/qwen3.8-27b` non-reasoning primary, `0` Neon queries via hot-cached habit/task/loan KPIs, 3–4 natural spoken sentences, zero markdown) or operational voice writes straight to `OpsAgent` (2–3 spoken sentences). Both `VoiceAgent` and `OpsAgent` enforce the **Transcript Integrity Rule** (never silently guessing or mutating on misheard proper nouns or rupee figures; echoing once to confirm), while `JarvisProposal` stays hard-gated.
   - In **Manual** mode, injects `[VOICE MODE]` with the same spoken formatting and Transcript Integrity Rule.
4. **Streaming TTS Synthesis (`synthesizeSelectedLiveAudio`):** Reuses `hotContext` directly (`settings`, `providerKeys.murf`, `murfUsageChars`, `murfCoolingDown`) so zero DB or Redis awaits run before `requestMurfTtsStream()`, selecting Murf Falcon 2.1 streaming `ReadableStream` or paired Edge-TTS MP3 buffer (`<= 600` chars).
5. **Binary Audio + Metadata Headers Response:** Returns `Content-Type: audio/mpeg` with `Server-Timing` (`vad_ms`, `stt_ms`, `llm_ttft_ms`, `llm_total_ms`, `tts_ttfb_ms`) and:
   - `X-Jarvis-Stt-Source` (`webspeech` | `groq-whisper`)
   - `X-Jarvis-User-Transcript` (URI-encoded, max 300 chars)
   - `X-Jarvis-Assistant-Reply` (URI-encoded full reply up to `1,200` chars) and `X-Jarvis-Reply-Truncated` (`1` | `0`)
   - `X-Jarvis-Assistant-Message-Id`, `X-Jarvis-Mutated-Domains`, `X-Jarvis-Has-Proposals`, `X-Jarvis-Proposals-Changed`
   - `X-Jarvis-Voice-Provider`, `X-Jarvis-Voice-Id`, `X-Jarvis-Audio-Format`
6. **Deferred `after()` Work:** Inserts both user + assistant `JarvisMessage` rows (carrying complete `route`, `tts`, and `question` metadata in one create), flushes `incrementMurfMonthlyUsageInAfter` (`scheduleBackgroundTask`), runs `runDeferredFactExtraction`, `refreshRollingSummaryInAfter`, and persists `LlmUsageLog` rows inside `after()`. Only when `X-Jarvis-Reply-Truncated: 1` (`> 1,200` chars) are message inserts awaited before returning HTTP `200`.

**Client Playback & Conditional Hydration:**

- Uses `MediaSource` (`audio/mpeg` `SourceBuffer`) to begin playing audio chunks as they stream over the network, simultaneously caching bytes in `cachedMp3BufferRef` for instant `Past` replay (or uses `AudioContext.decodeAudioData` as fallback).
- Reads normal assistant replies directly from `X-Jarvis-Assistant-Reply` (skipping `/api/jarvis/messages/[id]`), fetching `GET /api/jarvis/messages/[id]` **only** when `X-Jarvis-Reply-Truncated: 1`.
- In `LiveCallStage` (`continuousCall: true`), automatically re-arms the microphone `450ms` after playback finishes unless muted.
- **JSON Replay Path:** Posting `{ messageId }` or `{ replayText }` with `Content-Type: application/json` to `/api/jarvis/voice-turn` synthesizes replay MP3 audio directly using `hotContext` without re-running the LLM.

---

### 5.4 Telegram Bot (Text, Voice & Inline Keyboards)

**Path:** Telegram Servers $\rightarrow$ `POST /api/telegram/webhook` (`src/app/api/telegram/webhook/route.ts`) $\rightarrow$ `handleTelegramWebhookRequest()` (`src/server/jarvis/telegram-webhook.ts`)

1. **Authentication:** Constant-time comparison (`crypto.timingSafeEqual`) of `X-Telegram-Bot-Api-Secret-Token` against stored `telegram_webhook` secret, plus strict chat allowlist check (`telegram_chat` / `MY_TELEGRAM_CHAT_ID`) for both `message` and `callback_query`.
2. **Inline Button Callbacks (`update.callback_query`):**
   - `prop:approve:<proposalId>`: Runs `approveProposal()`, answers callback toast (`"Approved"`), clears the message's inline keyboard (`editMessageReplyMarkup`), and sends `✅ Approved: ...`.
   - `prop:reject:<proposalId>`: Runs `rejectProposal()`, answers callback toast (`"Skipped"`), clears keyboard, and sends `⏭️ Skipped: ...`.
   - `opt:<messageId>:<optionIdx>`: Fetches the persisted `JarvisMessage`, verifies `metadata.question` is unanswered and index is valid (else answers `"This question was already answered or expired."`), calls `markQuestionMessageAnswered()`, clears keyboard, submits the chosen option label into `handleTestChatSubmission()`, and dispatches the reply back to Telegram.
3. **Inbound Messages (`update.message`):**
   - **Voice / Audio Notes (`message.voice` / `message.audio`):** Resolves file path via Telegram `getFile`, downloads binary stream (`downloadTelegramFile`), converts `.oga`/`.opus` extension to `.ogg` (`toWhisperUploadName`), and transcribes via Groq Whisper (`transcribeAudio`).
   - **Voice Reply Trigger (`wantsVoiceReply`):** Enabled automatically if the inbound message was voice/audio OR if text matches `/(voice reply|speak to me|send voice|voice note|reply (?:with|in) voice|send audio)/i`.
   - **Brain Execution:** Runs `handleTestChatSubmission(userText, { channel: isInboundVoice ? "voice" : "telegram", voiceMode: isInboundVoice })`.
4. **Outbound Dispatch (`dispatchChatResponseToTelegram`):**
   - Sends main reply via `sendTelegramMessage()` (tries `parse_mode: "Markdown"`, automatically falling back to plain text on Markdown syntax errors). If `result.pendingQuestion` exists, attaches `opt:<messageId>:<idx>` vertical inline buttons.
   - For each `createdProposal`, sends a dedicated `📝 *Pending Approval*\n<summary>` message with side-by-side `[Approve]` (`prop:approve:<id>`) and `[Skip]` (`prop:reject:<id>`) buttons.
   - If `wantsVoiceReply`, synthesizes MP3 via `synthesizeSelectedSpeech(..., { channel: "telegram" })` (sanitized to <= 350 chars) and uploads via `sendTelegramVoice()` (`jarvis_voice.mp3`) with a 180-char caption.
5. **Webhook Registration:** Triggered automatically on public HTTPS origins when saving `telegram_bot` or `telegram_webhook` in `/admin/settings`, via the Settings `Register Webhook` action, or via `pnpm telegram:set-webhook`. Skips safely on localhost/non-HTTPS.

---

### 5.5 Scheduled Cron, Briefings, Reminders & Proactive Nudges

**Path:** Upstash QStash (`*/15 * * * *`) $\rightarrow$ `POST /api/cron/jarvis` (or `GET` with `CRON_SECRET`) $\rightarrow$ `executeCronDispatcher()` (`src/server/jarvis/briefing-dispatcher.ts`)

All clock calculations use `Asia/Kolkata` (IST) via `Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata" })`:

1. **Stage 1 — User-Defined `ScheduleWindow` Evaluation:**
   - Loads active `ScheduleWindow` rows (or filters by `?windowId=` for targeted runs).
   - `getDueScheduleWindows()` selects windows whose `startTime` (`HH:MM`) fell within the last 15 minutes (`0 <= diff < 15`), including midnight-spanning windows (`23:45–23:59` wrapped to `00:00–00:14` on `previousWeekday` / `previousKolkataDateStr`).
   - **Idempotency:** Checks `BriefingDispatch` unique key `(windowId, dispatchDate)` so each window fires at most once per IST day.
   - **Habit Proposal Integration:** If `window.name` case-insensitively matches an active `HabitDefinition` that has not been completed today (`isHabitCompletedOnDate`), creates a `log_habit` `JarvisProposal` and attaches Telegram `[Yes]` / `[Not yet]` inline buttons.
   - **Multi-Modal Delivery:** Sends Markdown message to Telegram; if `window.voiceBriefing === true`, synthesizes and sends a voice briefing (`channel: "briefing"`). Creates `BriefingDispatch` row and upserts a `schedule_briefing` row into `JarvisNotification` (`telegramSentAt` marked).

2. **Stage 2 — Due `Reminder` Processing:**
   - Queries `Reminder` where `isCompleted = false` and `dueAt <= now`.
   - For each due reminder:
     1. Publishes notice to Redis Web Reminder Inbox (`jarvis:web-reminders:v1`, 6h TTL, deduplicated by `id`).
     2. Upserts `JarvisNotification` (`dedupeKey: reminder:<id>:<dueAt.toISOString()>`, `priority: "high"`).
     3. Sends `⏰ *JARVIS REMINDER*` to Telegram and calls `markTelegramDispatched()`.
     4. **Safe Advancement:** Calls `advanceOrCompleteReminder()` (`daily` $\rightarrow$ `+24h`, `weekly` $\rightarrow$ `+7d`, `once` $\rightarrow$ `isCompleted: true`) **only** if Telegram succeeded (or if no Telegram chat ID is set and the web notification persisted).

3. **Stage 3 — Proactive AI Nudges (`src/server/jarvis/proactive-nudge-service.ts`):**
   - **Task Eligibility (`isTaskEligibleForDueNudge`):** Pending tasks with `dueDate` that are overdue (`due <= now`), due within 2 hours, or due today IST when `clock.hour >= 10`.
   - **Habit Eligibility (`isHabitEligibleForNudge`):** Active habits unlogged today when `clock.hour >= 20` (evening wrap-up) or matching a schedule window, skipping habits already prompted in Stage 1.
   - **Zero-Cost Deduplication:** Checks `findNotificationByDedupeKey()` (`task_due:<task.id>:<YYYY-MM-DD>` or `habit_nudge:<habit.name>:<YYYY-MM-DD>`) **before** invoking any LLM. Idle ticks consume zero AI tokens.
   - **AI Copy Synthesis:** Batches up to 6 unseen candidates to `createRoutedChatModel("ops", { agentName: "CronNudgeAgent", maxTokens: 180, structuredSchema: aiNudgeResponseSchema })` to generate crisp titles (`<= 60` chars) and 1-sentence bodies (`<= 180` chars), with automatic deterministic template fallback if models are unavailable.
   - **Dual Delivery:** Creates `log_habit` proposal (for habit nudges), upserts `JarvisNotification`, and dispatches to Telegram with `[Yes]` / `[Not yet]` buttons for habits.

4. **Website Notification Center Sync (`GET /api/admin/notifications` & `NotificationCenterProvider`):**
   - Mounted globally across `/admin/*` in `AdminShell`. Polls `/api/admin/notifications` every `30s` (only when `document.visibilityState === "visible"`), on window focus, and on `jarvis:notifications-updated`.
   - Endpoint calls `syncDueRemindersToNotifications()` so open web tabs show due reminders immediately without waiting for the 15-minute cron tick (and without prematurely advancing `Reminder` recurrence).
   - Displays unread count badge on bell icon, native top-layer `<dialog>` drawer (`Alerts` tab with quick `Complete Task` / `Log Habit` actions + `Reminders Log` tab with inline `+ Add Reminder`), bottom-right toast stack (auto-expires after `7s`, pauses on hover/focus), and opt-in OS Browser `Notification` API alerts.

---

## 6. Orchestration Engine Under the Hood (Auto vs. Manual)

### 6.1 Shared Turn Preparation & Proposal Approval Intercept

Both orchestration modes enter through `prepareChatTurn()` in `src/server/jarvis/chat-service.ts`:

1. Loads recent 10 messages, pending proposals, `JarvisSettings`, and `loadJarvisTurnHotContext()`.
2. Marks any open `askUser` prompt on the latest assistant message as answered.
3. Runs the **deterministic proposal gate intercept** (`isProposalApprovalAffirmative`) before any LLM or graph executes—unless the user was answering an open `askUser` prompt.

### 6.2 Auto Mode: LangGraph Multi-Agent Workflow

When `JarvisSettings.orchestrationMode === "auto"` (the default), `runAutoModeTurn()` invokes `runJarvisGraph()` (`src/server/jarvis/graph/workflow.ts`).

```mermaid
flowchart TD
    Start((START)) --> LoadSummary["Load Redis Rolling Summary (jarvis:rolling:summary:v1) + Tail Injection"]
    LoadSummary --> PreRouter["pre_router (0ms Deterministic Regex & Context Router)"]

    PreRouter -->|"pre_router_voice (Voice chit-chat)"| VoiceAgent["VoiceAgent (0 tools, Groq Qwen 3.8 non-reasoning)"]
    PreRouter -->|"pre_router_ops (Habit/Task/Goal/Reminder/Offer-Yes)"| OpsAgent["OpsAgent (16 scoped tools, Groq 20B clamped)"]
    PreRouter -->|"Multi-domain / Money / Research / Strategy / Brain"| Planner["planner (Groq 20B Structured -> Gemini 4 low -> Local Splitter)"]

    Planner -->|"Send() Fan-Out (1..maxParallelAgents <= 4)"| OpsAgent
    Planner -->|"Send()"| FinanceAgent["FinanceAgent (6 ledger/proposal tools, Gemini 4 high)"]
    Planner -->|"Send()"| ResearchAgent["ResearchAgent (webSearch + scrapeUrl, Gemini 4 medium)"]
    Planner -->|"Send()"| BrainAgent["BrainAgent (proposePersonaDiff + getProfile, Gemini 4 high, RAG topK=4)"]
    Planner -->|"Send()"| StrategyAgent["StrategyAgent (0 tools, KPIs, Gemini 4 xhigh, RAG topK=5)"]

    VoiceAgent --> RouteCheck{"tasks.length <= 1 ?"}
    OpsAgent --> RouteCheck
    FinanceAgent --> RouteCheck
    ResearchAgent --> RouteCheck
    BrainAgent --> RouteCheck
    StrategyAgent --> RouteCheck

    RouteCheck -->|"Yes (Single Task: Streamed directly by Agent)"| EndNode((END))
    RouteCheck -->|"No (>1 Tasks: Merge & Stream)"| Synthesizer["synthesizer (ops profile -> deterministic merge fallback)"] --> EndNode
```

#### Key Mechanics of Auto Mode

1. **Compact Rolling Summary (`src/server/jarvis/graph/rolling-summary.ts`):**
   - Pre-hydrated via the turn's single Redis `MGET` (`hotContext.rollingSummary`) in `workflow.ts` (`skipRedis: true` when MGET already checked it, eliminating redundant Redis `GET` calls); stores `jarvis:rolling:summary:v1` (`~300` tokens / `1200` chars max, 7-day TTL), falling back to the last 4 DB messages when empty.
   - `buildEffectiveRecentSummary()` deterministically appends the latest `User:` and `JARVIS:` lines (each capped at 320 chars) if the cached summary hasn't caught up yet.
   - Refreshed asynchronously in `after()` using the `planner` profile (`Groq 20B` clamped, `maxTokens: 320`, `temperature: 0.1`), with deterministic truncation fallback.

2. **0ms Deterministic Pre-Router (`preRouteTurn` in `src/server/jarvis/graph/planner.ts`):**
   Evaluates rules in strict order before touching any planner LLM:
   - **Multi-clause check (`MULTI_CLAUSE_RE`):** Splits on `and`, `also`, `then`, non-numeric commas, `;`, `+`, `&` (stripping numeric commas and conversational fillers like `"ok jarvis,"`). Multi-clause turns skip the pre-router so the LLM planner splits domains—except on `channel === "voice"` when no domain/money/research/strategy signals exist (routed to `VoiceAgent`).
   - **Pending Proposal Approval Route (`resolvePendingProposalApprovalRoute`):** Matches explicit approval phrases (`approve`, `confirm`, `execute`) or short confirmations when proposals exist, routing cleanly to `OpsAgent` (for `update_goal`, `create_task`, `log_habit`, `create_reminder`) or `FinanceAgent` (for `log_expense`, `log_loan_payment`, `void_finance_entry`, `reset_loan_payments`).
   - **Assistant Offer Continuation (`hasLatestAssistantOffer`):** If the user replies `"yes"`, `"ok"`, `"sure"`, `"go ahead"`, etc. immediately after an assistant line offering a task/habit/reminder/schedule/target action, builds an explicit execution instruction and routes straight to `OpsAgent`.
   - **Single-clause Ops Write / Target / Habit Ping:** Goal slots (`income target`, `loan principal`, `family support`, `relocation`), contextual updates (`change it to...`), reminder commands, job application commands, task completion commands, schedule blocks, or short defined-habit pings (`wordCount <= 5` or ending in `done`/`completed`/`logged`) route to `OpsAgent` (`pre_router_ops`) when `channel === "voice"` or `wordCount <= 20`.
   - **Voice Fast-Path:** Remaining `channel === "voice"` turns without money/research/brain/strategy keywords route to `VoiceAgent` (`pre_router_voice`).
   - **Short Ops Queries:** Non-money/research/brain turns `<= 12` words mentioning tasks, habits, reminders, gym, workout, job applications, or schedules route to `OpsAgent`.

3. **Structured Planner (`planTurnTasks`):**
   - Invokes `createRoutedChatModel("planner", { structuredSchema: plannerOutputSchema })` (Groq 20B primary, Gemini 4 `low` fallback) with `temperature: 0`.
   - Decomposes the prompt into `1..maxParallelAgents` (max `4`) independent `PlannedTask` items (`id`, `agent`, `label`, `instruction`, `thinkingLevel`, `needsRag`).
   - **Normalization Guarantees:** `BrainAgent` and `StrategyAgent` always have `needsRag: true`; `ResearchAgent` and `VoiceAgent` always have `needsRag: false`.
   - **Local Fallback (`splitAndPlanLocally`):** If both planner LLMs fail or keys are missing, splits clauses deterministically by punctuation/conjunctions and classifies each clause by keyword regex.

4. **Scoped Specialist Matrix (`src/server/jarvis/graph/agents/*`):**

| Specialist Node     | Profile    | Default Thinking     | Scoped Tools (`tool-slice.ts`)                                                                                                                                                                                                                                                                       | Domain Context Loaded at Entry                                                                                                                                 | Hybrid RAG (`needsRag`)                 |
| :------------------ | :--------- | :------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------- |
| **`VoiceAgent`**    | `voice`    | `none` (LPU) / `low` | **None** (read-only KPIs)                                                                                                                                                                                                                                                                            | Loan KPI, today's habit count, & task counts served from `hotContext.compactProfile` (`0` Neon queries when fresh IST date); fallback to DB only on stale/miss | Always `false`                          |
| **`OpsAgent`**      | `ops`      | `low`                | `getProfile`, `saveLifeGoal`, `proposeGoalUpdate`, `addHabitDefinition`, `createTask`, `completeTask`, `listTasks`, `logHabit`, `getHabitStreak`, `logJobApplication`, `listJobApplications`, `createReminder`, `listReminders`, `cancelReminder`, `setScheduleWindow`, `executeProposal` (16 tools) | Current IST timestamp + next `08:00` IST, `LifeGoal`s, today's habits + streaks, up to 10 pending tasks, upcoming 10 reminders, pending proposals              | Selective (only if planner sets `true`) |
| **`FinanceAgent`**  | `finance`  | `high`               | `logExpense`, `logLoanPayment`, `resetLoanPayments`, `voidFinanceEntry`, `executeProposal`, `getFinanceSummary` (6 tools)                                                                                                                                                                            | Live loan paise totals, current month expenses & loan payments, pending proposals                                                                              | Selective (only if planner sets `true`) |
| **`ResearchAgent`** | `research` | `medium`             | `webSearch`, `scrapeUrl` (2 tools)                                                                                                                                                                                                                                                                   | Current ISO date only (strictly isolated from personal data)                                                                                                   | Always `false`                          |
| **`BrainAgent`**    | `brain`    | `high`               | `proposePersonaDiff`, `getProfile` (2 tools)                                                                                                                                                                                                                                                         | Active `PersonaConfig` version & 400-char prompt preview                                                                                                       | Always `true` (`topK: 4`)               |
| **`StrategyAgent`** | `strategy` | `xhigh`              | **None** (read-only analysis)                                                                                                                                                                                                                                                                        | Loan KPI, monthly spend, habits today, tasks summary, job pipeline funnel                                                                                      | Always `true` (`topK: 5`)               |

5. **Specialist Execution Loop (`executeSpecialistNode` in `shared.ts`):**
   - Runs `rewriteSubtaskForRag()` + `NeonHybridRetriever` only if `task.needsRag` is true.
   - Loads scoped `domainContext` and builds scoped LangChain `StructuredToolInterface[]` wrappers via `buildScopedAgentTools()` (delegating to `dispatchTool` in `tool-orchestrator.ts` except `proposePersonaDiff` which calls `generateMetaPromptProposal`).
   - **Single-Task Streaming Optimization:** If `state.tasks.length <= 1`, streams tokens (`model.stream`) directly to SSE `onToken` and skips the `synthesizer` node entirely (`routeAfterAgent -> END`). If `tasks.length > 1`, executes `model.invoke` in parallel across LangGraph `Send()` branches and merges results in `synthesizerNode`.
   - **Tool Hops:** Loops up to `MAX_TOOL_HOPS = 4`; exits early if `askUser` sets `pendingQuestion`; if hop 4 ends with tool calls, executes one final `model.invoke` wrap-up pass.

6. **Synthesizer (`src/server/jarvis/graph/synthesizer.ts`):**
   - Runs only when `tasks.length > 1`. Combines compact JSON summaries from all parallel `AgentResult` records using the `ops` profile (`temperature: 0.2`, streaming `onToken`), preserving exact numbers/URLs and emphasizing pending approval status. Falls back to concatenating `agentResults` replies if LLM invocation fails.

7. **State Reducers & `RouteTrace` (`src/server/jarvis/graph/state.ts`):**
   - Parallel `Send()` branches merge cleanly via append-only reducers for `agentResults`, `executedTools`, `createdProposals`, set-union `mutatedDomains`, OR-reduced `verifiedApprovalExecuted`, and `pendingQuestion`.
   - Produces `RouteTrace` (`mode: "auto"`, `channel`, `entry`, `plan`, `agents`, `rag`, `synthesizer`, `tts`, `sharedPrefixTokens`) persisted into `JarvisMessage.metadata.route` and rendered by `RouteTraceBadges`.

---

### 6.3 Manual Mode: Legacy Tiered Tool Loop

When `JarvisSettings.orchestrationMode === "manual"`, `chat-service.ts` bypasses LangGraph and runs the legacy pipeline:

1. **Tier Selection:** `wordCount < 6 ? "fast" : "reasoning"`.
2. **Memory Search:** Calls `searchSimilarMemory(cleanInput, 5)` directly via `pgvector` cosine distance, unless `shouldSkipMemorySearch()` returns true (bare affirmative, `< 6` words, or input references a pending proposal).
3. **Full Prompt Assembly:** Builds `LlmMessage[]` containing:
   - Full active `PersonaConfig.systemPrompt`
   - Full `[LIVE USER PROFILE & PROPOSAL QUEUE]` block (goals, loan status, habits, schedule windows, pending proposals, rules)
   - `[VOICE MODE]` system prompt (when `voiceMode: true`)
   - `[RELEVANT RETRIEVED KNOWLEDGE MEMORY]` (up to 5 chunks)
   - Last 10 `JarvisMessage` turns + current user input
4. **Execution (`executeToolLoop` in `tool-orchestrator.ts`):** Passes all 23 `getJarvisTools(definedHabitNames)` schemas to `executeLlmStream` (SSE) or `executeLlmCompletion` (sync) for up to 4 hops (`toolChoice: "auto"`), finishing with a `toolChoice: "none"` pass if all 4 hops call tools.

---

### 6.4 Outbound Anti-Hallucination Reply Guards

Before persisting or sending any assistant reply, `applyOutboundReplyGuards()` in `chat-service.ts` scans for unverified mutation claims:

- **`guardUnverifiedApprovalReply`:** Prevents the model from printing `"✅ approved"` or claiming an approval/void/reset succeeded unless `verifiedApprovalExecuted === true` (`executeProposal` returned `{ ok: true }`).
- **`guardUnverifiedTaskCreateReply` / `HabitCreate` / `ReminderCreate` / `GoalSave` / `GENERIC_CREATE_CLAIM_RE`:** Splits the reply into sentences, ignores questions or negation/offer phrases (`"would you like..."`, `"did not..."`), and replaces fabricated mutation claims if the corresponding tool (`createTask`, `addHabitDefinition`, `createReminder`, `saveLifeGoal`, `proposeGoalUpdate`, `setScheduleWindow`) did not return `{ success: true }` / `{ proposed: true }` / `{ ok: true }` in that turn.

---

## 7. Multi-Provider LLM Routing, Thinking Levels & Circuit Breaker

### 7.1 Auto Mode Profile Matrix (`src/server/jarvis/router/model-factory.ts`)

| Profile        | 1st Candidate                                        | 2nd Candidate                               | 3rd Candidate                           | 4th Candidate                                       | 5th Candidate                           | 6th Candidate                |
| :------------- | :--------------------------------------------------- | :------------------------------------------ | :-------------------------------------- | :-------------------------------------------------- | :-------------------------------------- | :--------------------------- |
| **`voice`**    | Groq `qwen/qwen3.8-27b` (`reasoning_effort: "none"`) | Groq `llama-3.1-8b-instant`                 | Gemini `gemini-4-hydrogen` (`low`)      | Mistral `mistral-small-2603`                        | OpenRouter `google/gemma-4-31b-it:free` | OpenRouter `openrouter/free` |
| **`ops`**      | Groq `openai/gpt-oss-20b` (`low` / `hidden`)         | Gemini `gemini-4-hydrogen` (`low`)          | OpenRouter `google/gemma-4-31b-it:free` | OpenRouter `openrouter/free`                        | —                                       | —                            |
| **`finance`**  | Gemini `gemini-4-hydrogen` (`high`)                  | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`            | OpenRouter `google/gemma-4-31b-it:free`             | OpenRouter `openrouter/free`            | —                            |
| **`brain`**    | Gemini `gemini-4-hydrogen` (`high`)                  | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`            | OpenRouter `google/gemma-4-31b-it:free`             | OpenRouter `openrouter/free`            | —                            |
| **`research`** | Gemini `gemini-4-hydrogen` (`medium`)                | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | OpenRouter `google/gemma-4-31b-it:free` | OpenRouter `openrouter/free`                        | —                                       | —                            |
| **`strategy`** | Gemini `gemini-4-hydrogen` (`xhigh`)                 | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`            | OpenRouter `nvidia/nemotron-3-ultra-550b-a55b:free` | OpenRouter `openrouter/free`            | —                            |
| **`planner`**  | Groq `openai/gpt-oss-20b` (`low` / `hidden`)         | Gemini `gemini-4-hydrogen` (`low`)          | —                                       | —                                                   | —                                       | —                            |

- **Gemini 4 Thinking Configuration (`src/server/jarvis/router/gemini-hydrogen.ts`):**
  - Pins `GEMINI_4_PINNED_MODEL = "gemini-4-hydrogen"` statically so live user turns never spend a round-trip probing `/models`.
  - Converts logical levels (`low | medium | high | xhigh`) to `thinkingConfig.thinkingLevel` (`LOW | MEDIUM | HIGH | XHIGH`) on `ChatGoogleGenerativeAI` (mapping `xhigh -> HIGH` if targeting `gemini-4-argon`). Never passes `reasoning_effort` to Gemini.
- **OpenAI-Compatible Models, Output Caps & Fast Failover (`buildDefaultLangChainModel`):**
  - Groq (`https://api.groq.com/openai/v1`), Mistral (`https://api.mistral.ai/openai/v1`), and OpenRouter (`https://openrouter.ai/api/v1`) instantiate `ChatOpenAI` with `maxRetries: 0`, `useResponsesApi: false`, and `streamUsage: candidate.provider !== "mistral"` (because Mistral rejects `stream_options.include_usage` with HTTP 422).
  - `resolveCandidateModelKwargs()` clamps every `openai/gpt-oss-*` candidate (`ops`, `planner`, `finance`, `brain`, `research`, `strategy`) with `modelKwargs: { reasoning_effort: "low", reasoning_format: "hidden" }`, sets `reasoning_effort: "none"` on `qwen/qwen3.8-27b`, and leaves non-reasoning models (`llama-3.1-8b-instant`) clean.
  - Default output caps (`PROFILE_DEFAULT_MAX_TOKENS`): `voice: 180`, `planner: 260`, `ops: 320` (and `synthesizer: 350`). Default hard failover timeouts (`PROFILE_DEFAULT_TIMEOUT_MS`): `3500` ms on `voice` and `planner` (enforced via both `ChatOpenAI` socket timeout and `CandidateTelemetryRunnable` `AbortController` / TTFB race).
- **Fallback Chain Construction:**
  - `createRoutedChatModel()` resolves API keys, consumes the pre-fetched `cooldownMap` from `hot-cache.ts` (+ local `isLocallyCoolingDown()` memory check) to filter cooling models in 0 extra network calls, wraps each remaining candidate in `CandidateTelemetryRunnable` (without duplicate per-invoke Redis `isCoolingDown()` hops; shares per-chain `trippedCandidates`), binds `structuredSchema` (`includeRaw: true`) or `tools`, and links them via LangChain `.withFallbacks({ fallbacks })`.

### 7.2 Manual Mode Tier Matrix (`src/server/jarvis/router-config.ts` & `llm-router.ts`)

- **Fast Tier:** Groq `openai/gpt-oss-20b` $\rightarrow$ Gemini `gemini-3.5-flash-lite` $\rightarrow$ Mistral `mistral-small-2603` $\rightarrow$ OpenRouter `openrouter/free`
- **Reasoning Tier:** Gemini `gemini-3.8-flash` $\rightarrow$ Groq `openai/gpt-oss-120b` $\rightarrow$ Mistral `mistral-small-2603` $\rightarrow$ OpenRouter `openrouter/free`
- **Admin Overrides:** `JarvisSettings.modelPreferences` allows selecting allowed fast/reasoning models per connected provider (`ALLOWED_PROVIDER_MODELS`)—applied **only** in Manual mode.
- **Stream Mid-Flight Protection (`executeLlmStream`):** If a stream fails _before_ emitting any token, `llm-router.ts` marks a cooldown and fails over silently to the next candidate. If tokens were already streamed to the UI (`emittedAnyToken === true`), failover aborts to prevent spliced replies.

### 7.3 Circuit Breaker & Daily Counters (`src/server/jarvis/circuit-breaker.ts` & `usage-log.ts`)

- **Cooldown Keys:** `cooldown:<provider>:<model>` stored in Upstash Redis (automatically falling back to a process-local `Map` if Redis is unconfigured or errors). `isCoolingDown()` executes a pure read without inserting `cooldown_check` spam into `LlmUsageLog`; only actual inference calls, circuit-breaker trips (`cooldown_set`), and errors write telemetry rows.
- **Cooldown TTL Rules (`calculateCooldownSeconds`):**
  - **HTTP 429 (Daily Quota):** Triggered only when error message matches `"per day"`, `"per-day"`, `"daily"`, or `\brpd\b`.
    - **Gemini:** Exact seconds until `00:00:00 America/Los_Angeles` (`getSecondsUntilMidnightLA()`, clamped `[60, 86400]`).
    - **Other Providers:** `3600` seconds (1 hour).
  - **HTTP 429 (Per-Minute / Generic Rate Limit):** `60` seconds.
  - **HTTP 503 (Service Unavailable):** `60` seconds.
- **Daily Provider Soft Caps & Counters:**
  - `PROVIDER_SOFT_DAILY_CAPS`: `groq: 1000`, `openrouter: 50`, `gemini: null`, `mistral: null`.
  - `usage-log.ts` increments `usage:daily:<provider>:<IST YYYY-MM-DD>` (7-day TTL) on every `provider` backend call (`groq`, `gemini`, `mistral`, `openrouter`, `murf`).

---

## 8. Memory, Embeddings & Adaptive Hybrid RAG Pipeline

### 8.1 Locked Vector Space (`src/server/jarvis/embedding.ts`)

- **Model & Dimensions:** Strictly locked to `gemini-embedding-2` with `outputDimensionality: 768` via direct REST POST (`https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent`).
- **Zero Fallback:** No alternate embedding provider or model is ever substituted, preventing vector-space mixing.
- **Fail-Safe Mutation (`memory-repository.ts`):** `addMemoryEntry()` and `updateMemoryEntry()` generate the 768d vector _before_ writing to Postgres; if embedding fails, rows remain untouched.

### 8.2 Postgres Hybrid Indexes

Applied in `20261124000000_jarvis_phase1` and `20261125120000_jarvis_v4_langgraph`:

- `idx_knowledge_embedding_hnsw`: `USING hnsw (embedding vector_cosine_ops)`
- `idx_knowledge_embedding_fts`: `USING GIN (to_tsvector('simple', "content"))`
- `idx_knowledge_embedding_trgm`: `USING GIN ("content" gin_trgm_ops)` (`pg_trgm` extension)

### 8.3 Gated Hybrid Retrieval Pipeline (`rag/query-rewriter.ts` + `rag/hybrid-retriever.ts`)

Only executes in Auto mode when `task.needsRag === true`:

1. **Query Rewriting (`rewriteSubtaskForRag`):** Calls Groq 20B (`planner` profile, Gemini 4 `low` fallback, `temperature: 0`, Zod `rewrittenQuerySchema`) to condense the subtask + rolling summary into a standalone query (`< 18` words) and optionally infer a category filter (`career | finance | habit | venture | personal | all`). Falls back to raw subtask text if LLM fails.
2. **Single Embedding:** Calls `generateGeminiEmbedding(standaloneQuery)` once.
3. **Parallel Vector + Lexical SQL (`NeonHybridRetriever.retrieveWithStats`):** Fetches `candidateLimit = max(topK * 3, 12)` rows from both queries concurrently (filtering `isActive = true`, `embeddingModel = 'gemini-embedding-2'`, optional `category`):
   - **Vector Query:** Orders by cosine distance `(embedding <=> $vec::vector) ASC`, returning `(1 - (embedding <=> $vec::vector)) AS similarity`.
   - **Lexical Query:** Matches `to_tsvector('simple', content) @@ plainto_tsquery('simple', $q) OR content % $q OR word_similarity($q, content) > 0.3`, ordering by `ts_rank(...) + GREATEST(similarity(...), word_similarity(...))` and computing cosine `similarity` alongside.
4. **Reciprocal Rank Fusion & Similarity Floor (`fuseHybridCandidates`):**
   - Drops any row where `similarity < 0.68` (`MIN_COSINE_SIMILARITY`).
   - Accumulates `score += 1 / (60 + rank)` (`RRF_K = 60`) across both lists, sorts descending by `rrfScore` then `similarity`, and slices to `topK` (default `4`, `5` for `StrategyAgent`, configurable 1–10 via `JarvisSettings.ragTopK`).
5. **Token-Budget Compression (`compressDocumentsToBullets`):** Formats results as `- [category] content` bullets capped strictly at `450` tokens (`MAX_COMPRESSED_RAG_TOKENS`, `~4` chars/token = `1800` chars).

### 8.4 Deferred Fact Extraction & Conflict Superseding (`rag/ingest-memory.ts`)

Runs inside Next.js `after()` (or inline in Brain Test Chat):

1. Skips messages `< 10` characters.
2. **Distillation:** Calls Groq 20B (`planner` profile, Gemini 4 `low` fallback) with `extractedFactsSchema` (`{ facts: [{ content, category }] }`) to extract only new, durable personal facts.
3. **Per-Fact Semantic Deduplication & Superseding (`ingestMemoryFacts`):**
   - Embeds candidate fact (`generateGeminiEmbedding`).
   - Queries `KnowledgeEmbedding` for active rows with cosine similarity `> 0.88` (`SUPERSEDE_SIMILARITY_THRESHOLD`).
   - Runs `defaultCheckConflict()` (Groq 20B structured check, falling back to `heuristicConflictCheck()` which flags differing numeric values as conflicts and `>= 0.95` identical matches as `isExactDuplicate`).
   - **Exact Duplicate:** Skipped without creating a new row.
   - **New or Conflicting Fact:** Inserts new active row (`mem_<uuid>`), and if conflicting rows were found, atomically updates them with `isActive = false` and `supersededById = newId`.

---

## 9. Voice Processing & Usage-Aware TTS Twin Routing

### 9.1 Speech-to-Text (`use-live-voice-call.ts` + `transcribeAudioWithTiming` in `voice-service.ts`)

- **Client Dual-Track Gate:** Runs browser `SpeechRecognition` (`en-IN`, `maxAlternatives: 3`) in parallel with `MediaRecorder`; final transcripts `>= 2` chars with `confidence >= 0.80` (`>= 0.88` on high-stakes currency/mutation phrases, excluding Chrome `0` confidence and letter fragments) take the 0 ms JSON fast path, while everything else rescues to Groq Whisper automatically.
- **Groq Whisper Engine:** Groq Whisper (`whisper-large-v3-turbo`) via `https://api.groq.com/openai/v1/audio/transcriptions` always attaches `GROQ_WHISPER_DOMAIN_PROMPT` (`"Divyesh, JARVIS, Mezudion, Fresh Pallet, ProInfra, Bengaluru, rupees, paise, loan, EMI, gym, habit, task, reminder, QStash, Neon, Redis, Vercel."`) and reuses `hotContext.providerKeys.groq` on `/api/jarvis/voice-turn` (0 Neon lookups).
- **Container Normalization (`toWhisperUploadName`):** Maps Telegram's `.oga` and `.opus` filenames to `.ogg` (which Groq accepts for Ogg Opus bytes) and defaults unrecognized extensions to `voice_note.ogg`.
- **Telemetry:** Records latency and HTTP status to `LlmUsageLog` (`surface: "transcription"`, `operation: "transcribe"`).

### 9.2 Text-to-Speech Dispatch (`voice-service.ts`, `tts-router.ts`, `voice-twins.ts`)

```mermaid
flowchart TD
    Start["synthesizeSelectedLiveAudio / synthesizeSelectedSpeech"] --> Clean["sanitizeForSpeech() (Strip Markdown, Cap 350c Telegram/Briefing or 600c Live)"]
    Clean --> Settings["Consume hotContext (Cached JarvisSettings, murf Key, Usage & Cooldown) or Fallback"]
    Settings --> CheckSel{"activeVoiceProvider === 'murf' ?"}
    CheckSel -->|"No (Edge)"| Edge["MsEdgeTTS (24kHz 48kbps Mono MP3)"]
    CheckSel -->|"Yes"| CheckReserve{"channel != 'live' AND reserveMurfForLiveCall ?"}
    CheckReserve -->|"Yes"| EdgeTwin["Paired Edge-TTS Twin"]
    CheckReserve -->|"No"| CheckQuota{"monthlyRatio >= 0.95 ?"}
    CheckQuota -->|"Yes (Critical)"| EdgeTwin
    CheckQuota -->|"No"| CheckCool{"murfCoolingDown OR !murfKey ?"}
    CheckCool -->|"Yes"| EdgeTwin
    CheckCool -->|"No"| Murf["POST resolveMurfStreamUrl() (global.api.murf.ai or MURF_STREAM_URL in.api.murf.ai)"]
    Murf -->|"200 OK"| IncrQuota["scheduleBackgroundTask() -> Redis INCRBY voice:usage:murf:YYYY-MM in after() (65d TTL)"]
    Murf -->|"401/402/429/5xx or Quota Error"| SetCool["Set cooldown:murf:tts (300s on 429, 3600s else)"] --> EdgeTwin
```

> **Endpoint Configurability:** `resolveMurfStreamUrl()` defaults to `https://global.api.murf.ai/v1/speech/stream` (`MURF_STREAM_URL`), overridable via `process.env.MURF_STREAM_URL` (e.g., `https://in.api.murf.ai/v1/speech/stream` `MURF_IN_STREAM_URL`) without redeployment. Note: live end-to-end `sin1` `tts_ttfb_ms` comparison requires deployment against production keys; TLS probe RTT from local test environment measured `90ms` (`in.api.murf.ai`) vs `131ms` (`global.api.murf.ai`).

- **Curated Murf & Paired Edge Twins (`MURF_EDGE_TWIN_MAP`):**
  - `Gordon` $\leftrightarrow$ `en-GB-RyanNeural` (UK Executive)
  - `Terrell` $\leftrightarrow$ `en-US-ChristopherNeural` (US Baritone — default Edge fallback)
  - `Matthew` $\leftrightarrow$ `en-IN-PrabhatNeural` (IN Steady)
  - `Natalie` $\leftrightarrow$ `en-US-AriaNeural` (US Crisp)
  - Additional curated option: `en-IN-NeerjaNeural` (IN Warm Alternate)
- **Voice Discovery Cache:** `listAvailableVoices()` queries `https://api.murf.ai/v1/speech/voices?model=falcon-2.1`, caches the list in Redis (`murf:voices:cache`) for `24` hours, and merges it with `CURATED_MURF_VOICES` and `EDGE_FALLBACK_VOICE_OPTION`. Cache invalidates automatically when the Murf API key changes.
- **Monthly Quota Thresholds:**
  - `< 80%`: `ok`
  - `80% – 94.9%`: `amber` (`MURF_AMBER_THRESHOLD = 0.8`, surfaces warning badge in Preferences)
  - `>= 95%`: `critical` (`MURF_HARD_SWITCH_THRESHOLD = 0.95`, auto-switches all TTS to the paired Edge twin)
- **Admin Preview Isolation:** `/api/admin/voice/preview` calls `synthesizeAdminVoicePreview()`, which tests the chosen provider directly without incrementing monthly production counters or failing over silently.

---

## 10. Tooling, Approval Proposals & Firecrawl MCP

### 10.1 Complete Tool Inventory (`tool-definitions.ts` + `tool-slice.ts`)

| Tool Name                 | Behavior / Side Effect                                                                      | Gate / Validation                             | Auto Agent Scope               |
| :------------------------ | :------------------------------------------------------------------------------------------ | :-------------------------------------------- | :----------------------------- |
| **`askUser`**             | Pauses loop, stores `question`, `options` (2–5), `topic` in `JarvisMessage.metadata`        | Zod `askUserArgsSchema`                       | (Manual / shared)              |
| **`getProfile`**          | Reads `LifeGoal`, `HabitDefinition`, `ScheduleWindow`, and `missingSlots`                   | Read-only                                     | `OpsAgent`, `BrainAgent`       |
| **`saveLifeGoal`**        | Writes unset `LifeGoal` kind; if kind already exists, queues `update_goal` proposal         | Requires `hasUserAnswer`; existing kind gated | `OpsAgent`                     |
| **`proposeGoalUpdate`**   | Explicitly queues `update_goal` proposal for goal, habit, or schedule                       | Approval-gated (`JarvisProposal`)             | `OpsAgent`                     |
| **`addHabitDefinition`**  | Creates a new user-defined `HabitDefinition` (if not already present)                       | Requires `hasUserAnswer`                      | `OpsAgent`                     |
| **`setScheduleWindow`**   | Creates unset `ScheduleWindow`; if name exists, queues `update_goal` proposal               | Requires `hasUserAnswer`; existing name gated | `OpsAgent`                     |
| **`createTask`**          | Creates `JarvisTask` (`career`, `mezudion`, `fresh-pallet`, `personal`; optional `dueDate`) | Immediate write                               | `OpsAgent`                     |
| **`completeTask`**        | Marks task `completed` by `taskId` or case-insensitive title match                          | Immediate write                               | `OpsAgent`                     |
| **`listTasks`**           | Lists tasks filtered by `status` and `projectTag`                                           | Read-only                                     | `OpsAgent`                     |
| **`logHabit`**            | Upserts `HabitLog` for today IST (`(habitName, logDate)`) and returns streak                | Enum-constrained to `HabitDefinition` names   | `OpsAgent`                     |
| **`getHabitStreak`**      | Computes consecutive daily completion streak                                                | Enum-constrained                              | `OpsAgent`                     |
| **`logJobApplication`**   | Creates `JobApplication` (`saved`, `applied`, `interview`, `offer`, `rejected`)             | Immediate write                               | `OpsAgent`                     |
| **`listJobApplications`** | Lists job pipeline entries filtered by status                                               | Read-only                                     | `OpsAgent`                     |
| **`createReminder`**      | Creates `Reminder` (`triggerAt`, `once \| daily \| weekly`, `source`, `category`)           | Immediate write                               | `OpsAgent`                     |
| **`listReminders`**       | Lists `pending`, `completed`, or `all` reminders                                            | Read-only                                     | `OpsAgent`                     |
| **`cancelReminder`**      | Marks a pending reminder completed by ID or query match                                     | Immediate write                               | `OpsAgent`                     |
| **`logExpense`**          | Queues `log_expense` proposal in INR                                                        | **Approval-gated** (no ledger write)          | `FinanceAgent`                 |
| **`logLoanPayment`**      | Queues `log_loan_payment` proposal in INR                                                   | **Approval-gated** (no ledger write)          | `FinanceAgent`                 |
| **`voidFinanceEntry`**    | Queues `void_finance_entry` soft-void proposal                                              | **Approval-gated**                            | `FinanceAgent`                 |
| **`resetLoanPayments`**   | Queues `reset_loan_payments` proposal to void all live loan payments                        | **Approval-gated**                            | `FinanceAgent`                 |
| **`getFinanceSummary`**   | Reads loan paise totals, monthly cashflow, goals, and recent 10 entries                     | Read-only                                     | `FinanceAgent`                 |
| **`executeProposal`**     | Atomically approves & executes a pending `JarvisProposal` by `proposalId`                   | Transactional claim-once                      | `OpsAgent`, `FinanceAgent`     |
| **`webSearch`**           | Searches live web via Firecrawl MCP `firecrawl_search` (1–10 results)                       | 15m Redis cache                               | `ResearchAgent`                |
| **`scrapeUrl`**           | Scrapes URL markdown via Firecrawl MCP `firecrawl_scrape` (capped at 6,000 chars)           | 15m Redis cache; http/https only              | `ResearchAgent`                |
| **`proposePersonaDiff`**  | Calls `generateMetaPromptProposal()` (`reasoning` tier) to preview prompt diff              | Read-only proposal (no auto-activate)         | `BrainAgent` (`tool-slice.ts`) |

### 10.2 Proposal Gate Lifecycle (`src/server/jarvis/proposal-repository.ts`)

- **Deduplication:** `computeProposalHash(kind, canonicalizeJson(payload))` computes a deterministic SHA-256 digest. A Postgres partial unique index (`idx_jarvis_proposal_pending_dedup` on `(kind, payloadHash) WHERE status = 'pending'`) ensures duplicate pending requests return the existing active proposal instead of stacking cards.
- **Expiration:** All pending proposals carry a `24`-hour TTL (`PROPOSAL_TTL_MS`). Stale proposals are automatically transitioned to `status = "expired"` before listing, creating, or approving.
- **Atomic Exactly-Once Execution (`approveProposal`):** Runs inside `prisma.$transaction`:
  1. Checks existence, `status === "pending"`, and `expiresAt > now`.
  2. Executes `updateMany({ where: { id, status: "pending", expiresAt: { gt: now } }, data: { status: "approved", resolvedAt: now } })`. Only succeeds if `claimed.count === 1`, preventing double-execution across concurrent clicks/webhooks.
  3. Runs `executeProposalPayload()` inside the same transaction, recalculates loan paise totals if finance mutated, and invalidates `jarvis:hot:profile:v1` afterwards.

### 10.3 Firecrawl Streamable HTTP MCP (`src/server/jarvis/mcp/firecrawl.ts`)

- Connects per cache-miss tool call via `@modelcontextprotocol/sdk`'s `Client` + `StreamableHTTPClientTransport` to `https://mcp.firecrawl.dev/v2/mcp`.
- Attaches `Authorization: Bearer <FIRECRAWL_API_KEY>` when configured; omits auth header when unset to allow keyless rate-limited calls.
- Caches raw MCP text under `firecrawl:cache:<sha256(remoteToolName + canonicalJson(args))>` in Redis for `15` minutes (`900s`).
- Enforces `MAX_SCRAPED_MARKDOWN_CHARS = 6000` (`[Truncated at 6,000 characters]`) so scraped web pages never blow up specialist context windows.
- Catches transport/auth/rate-limit errors cleanly and returns structured `{ ok: false, error }` results to the agent rather than crashing the chat stream.

---

## 11. Domain Subsystems, Data Model & Redis Keyspace

### 11.1 PostgreSQL Schema (`prisma/schema.prisma`)

```mermaid
erDiagram
    PersonaConfig {
        string id PK
        int version UK
        string systemPrompt
        string changeSummary
        boolean isActive
    }
    KnowledgeEmbedding {
        string id PK
        string content
        string category
        string embeddingModel
        int dimensions
        boolean isActive
        string supersededById
        vector_768 embedding
    }
    JarvisMessage {
        string id PK
        string role
        string content
        json metadata
    }
    JarvisProposal {
        string id PK
        string source
        string kind
        string summary
        json payload
        string payloadHash
        string status
        datetime expiresAt
    }
    LifeGoal {
        string id PK
        string title
        string kind
        float target
        float current
        string unit
        string note
    }
    HabitDefinition {
        string id PK
        string name UK
        int targetDays
        boolean isActive
    }
    HabitLog {
        string id PK
        string habitName
        date logDate
        boolean completed
        string notes
    }
    ScheduleWindow {
        string id PK
        string name UK
        string kind
        string_array weekdays
        string startTime
        string endTime
        boolean voiceBriefing
    }
    BriefingDispatch {
        string id PK
        string windowId
        date dispatchDate
        string payload
    }
    JarvisTask {
        string id PK
        string title
        string status
        string priority
        string projectTag
        datetime dueDate
    }
    FinanceEntry {
        string id PK
        int amountPaise
        string type
        string category
        string description
        datetime voidedAt
        string voidReason
    }
    JobApplication {
        string id PK
        string company
        string role
        string status
        datetime appliedAt
    }
    Reminder {
        string id PK
        string title
        string message
        datetime dueAt
        string recurrence
        boolean isCompleted
        string source
        string category
    }
    JarvisNotification {
        string id PK
        string dedupeKey UK
        string kind
        string title
        string body
        string priority
        datetime webReadAt
        datetime webDismissedAt
        datetime telegramSentAt
    }
    ProviderSecret {
        string id PK
        string provider UK
        string ciphertext
        string iv
        string authTag
        string lastFour
    }
    LlmUsageLog {
        string id PK
        string surface
        string operation
        string backend
        string provider
        string model
        string tier
        string agentName
        string thinkingLevel
        int totalTokens
        int latencyMs
        int statusCode
    }
    JarvisSettings {
        string id PK
        string activeVoiceProvider
        string activeVoiceId
        boolean voiceCallAutoSend
        json modelPreferences
        string orchestrationMode
        int maxParallelAgents
        int ragTopK
        int murfMonthlyCharCap
        boolean reserveMurfForLiveCall
        string pairedEdgeVoiceId
    }
```

### 11.2 Key Domain Invariants

- **Financial Ledger (`finance-repository.ts`, `money.ts`):** All currency amounts convert via `rupeesToPaise(rupees) = Math.round(rupees * 100)` into integer `amountPaise`. Corrections and loan resets use soft-voiding (`voidedAt`, `voidReason`) inside transactions rather than deleting rows or inserting negative offsets. Monthly cashflow slices calendar months in `Asia/Kolkata` (`+05:30`).
- **Habits (`habit-repository.ts`):** `normalizeDateToDay()` anchors dates to `YYYY-MM-DDT00:00:00.000Z` in `Asia/Kolkata` and enforces one row per habit per day via `@@unique([habitName, logDate])`. `getTodayHabitsOverview()` runs a single batched 60-day `habitLog.findMany` across all active habits and groups streaks in memory via shared `computeConsecutiveHabitStreak()`, eliminating the prior N+1 query loop.
- **Tasks (`task-repository.ts`):** Categorized into `career`, `mezudion`, `fresh-pallet`, `personal`. Plain `YYYY-MM-DD` due dates anchor to `12:00:00+05:30` IST so timezone offsets never shift calendar dates.
- **Persona Versioning (`persona-repository.ts`):** Partial unique index `idx_persona_single_active` ensures only one `PersonaConfig` has `isActive = true`. `saveNewPersonaVersion()` and `rollbackPersonaVersion()` swap the active flag inside atomic Prisma transactions and invalidate `jarvis:hot:persona:v1`.

### 11.3 Upstash Redis Keyspace Reference

| Redis Key Pattern                         | TTL                                               | Producer / Consumer                                                                                                             | In-Memory / DB Fallback                                                                        |
| :---------------------------------------- | :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------- |
| `jarvis:hot:persona:v1`                   | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated by `persona-repository.ts`                                                                 | Neon `PersonaConfig`                                                                           |
| `jarvis:hot:profile:v1`                   | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); includes `todayHabitsOverview`, `habitsIstDate`, `pendingTaskCounts`, `loanKpi`; invalidated on writes | Neon `LifeGoal`, `HabitDefinition`, `HabitLog`, `JarvisTask`, `ScheduleWindow`, `FinanceEntry` |
| `jarvis:hot:keys:v1`                      | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated by `provider-secret-service.ts`                                                            | Neon `ProviderSecret` + `.env`                                                                 |
| `jarvis:hot:settings:v1`                  | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated by `voice-settings-repository.ts` (`updateJarvis*`)                                        | Neon `JarvisSettings`                                                                          |
| `jarvis:rolling:summary:v1`               | `7d`                                              | `hot-cache.ts` (`MGET`) & `rolling-summary.ts` (refreshed in `after()`)                                                         | Last 4 `JarvisMessage` rows                                                                    |
| `cooldown:<provider>:<model>`             | `60s` / `3600s` / LA midnight / `300s` (Murf 429) | `hot-cache.ts` (`MGET`), `circuit-breaker.ts`, `model-factory.ts`, `voice-service.ts`                                           | Process-local `Map`                                                                            |
| `usage:daily:<provider>:<IST YYYY-MM-DD>` | `7d`                                              | `usage-log.ts` (`INCR`); read by `usage-repository.ts`                                                                          | Postgres `LlmUsageLog` count fallback                                                          |
| `voice:usage:murf:<IST YYYY-MM>`          | `65d`                                             | `hot-cache.ts` (`MGET`) & `tts-router.ts` (`INCRBY` in `after()`)                                                               | Fail-open to `0`                                                                               |
| `murf:voices:cache`                       | `24h`                                             | `voice-service.ts` (`listAvailableVoices`); invalidated on Murf key change                                                      | Curated presets + Edge fallback                                                                |
| `firecrawl:cache:<sha256>`                | `900s` (15m)                                      | `mcp/firecrawl.ts`                                                                                                              | Direct Firecrawl MCP call                                                                      |
| `jarvis:web-reminders:v1`                 | `6h`                                              | `web-reminder-inbox.ts` (`briefing-dispatcher.ts`, `notification-repository.ts`, `CommandChat`)                                 | Process-local `Map`                                                                            |

---

## 12. Admin UI Surfaces, Telemetry & Observability

| Route                       | Component(s)                                                                                                                       | Capabilities & Data Flow                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| :-------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`/admin`**                | `AdminOverviewPage`, `MetricSparkline`, `ApiUsagePlate`                                                                            | Displays 5 linked metric cards (Tasks, Habits, Debt Liquidation, Keys, API Health), range selector (`today` / `7d` / `all`), inline SVG bucket usage chart, median reply latency, degraded service alerts (`getServiceHealth()` 60s cached live probes across 10 services), IST daily provider request counts vs soft caps, Murf monthly quota meter, and Auto-mode token efficiency stats (`computeDailyEfficiencyStats` vs `2500`-token monolith baseline). |
| **`/admin/jarvis`**         | `CommandCenter`, `CommandChat`, `LiveCallStage`, `MobileTelemetryStrip`, `MetricBars`, `HabitCard`, `TaskCard`, `RouteTraceBadges` | Streaming SSE chat, live/persisted LangGraph route & tool latency pills, clickable `askUser` options, inline `Pending Approval` cards, due web reminder banner (30s visible poll), inline Live Call stage with CSS arc-reactor orb, desktop telemetry rail (`lg+`), and `<lg` horizontal swipe strip.                                                                                                                                                         |
| **`/admin/jarvis/finance`** | `FinanceDashboard`                                                                                                                 | Debt payoff progress bar, remaining months estimate, monthly cashflow breakdown (income, loan payments, family, other expenses, savings), direct expense/loan payment forms, recent ledger entries, and interactive job application pipeline funnel.                                                                                                                                                                                                          |
| **`/admin/brain`**          | `BrainDashboard`, `KnowledgeGraph`, `ParticleGlobe`, `PersonaManager`, `PromptDiff`, `MemoryInspector`, `TestChat`, `VoiceOrb`     | Inline radial SVG Knowledge Graph centered on active persona, Three.js particle globe (`public/models/particles-globe.gltf`) + particle `VoiceOrb`, Persona history with AI meta-prompt visual diff and 1-click atomic rollback, vector Memory CRUD with search/category filtering, and non-streaming Test Chat with fact-extraction badges.                                                                                                                  |
| **`/admin/settings`**       | `SettingsDashboard`, `KeysSectionTabs`                                                                                             | Tabbed management of AES-256-GCM encrypted credentials: AI Providers, Telegram (with secret generator & `Register Webhook`), Upstash Redis/QStash (via `/api/admin/settings/upstash` REST route to avoid Server Action ID drift across deploys), and Integrations (Murf & Firecrawl).                                                                                                                                                                         |
| **`/admin/preferences`**    | `PreferencesDashboard`                                                                                                             | Voice & Murf quota configuration (provider/voice dropdown, monthly cap, `reserveMurfForLiveCall` toggle, paired Edge twin selector, live audio preview via `/api/admin/voice/preview`, Live Call auto-send), Orchestration Mode toggle (`auto` vs `manual`), `maxParallelAgents` (1–4), `ragTopK` (2–8), and Manual-mode per-provider fast/reasoning model overrides.                                                                                         |
| **Global Shell**            | `AdminShell`, `NotificationCenterProvider`                                                                                         | Fixed left rail (`SITE` + `SYSTEMS`), ArcRing configured-keys indicator (`/api/admin/keys/count`), Notification Bell + unread badge + native modal `<dialog>` (`Alerts` & `Reminders Log`) + bottom-right live toast stack + opt-in OS browser notifications.                                                                                                                                                                                                 |

---

## 13. API Routes, Server Actions & Test Suite

### 13.1 JARVIS HTTP Endpoints

| Method & Route                              | Auth Mechanism                                            | Purpose                                                                                                                                                                                                                                                          |
| :------------------------------------------ | :-------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/jarvis/chat`                     | `requireAdminSession()` + `src/proxy.ts`                  | Streaming SSE chat endpoint (`plan_created`, `agent_start`, `rag_retrieved`, `tool_start/done`, `agent_done`, `token`, `mutated_domains`, `done`, `error`)                                                                                                       |
| `POST /api/jarvis/voice-turn`               | `requireAdminSession()` + `src/proxy.ts`                  | Dual-track JSON Web Speech fast path (`sttSource: "webspeech"`), multipart Groq Whisper rescue (with domain prompt), or JSON `messageId`/`replayText` replay $\rightarrow$ Brain (deferred persistence in `after()`) $\rightarrow$ Murf/Edge `audio/mpeg` stream |
| `GET /api/jarvis/messages/[id]`             | `requireAdminSession()` + `src/proxy.ts`                  | Fetches full persisted `JarvisMessage` content for Live Call when `X-Jarvis-Reply-Truncated: 1` (`> 1,200` chars)                                                                                                                                                |
| `GET / PATCH /api/jarvis/voices`            | `requireAdminSession()` + `src/proxy.ts`                  | Lists merged Murf + Edge voices (24h cached) and updates selected voice settings                                                                                                                                                                                 |
| `POST /api/admin/voice/preview`             | `requireAdminSession()` + `src/proxy.ts`                  | Synthesizes `"Jarvis online. All systems operational."` preview without counting toward quota or failing over                                                                                                                                                    |
| `GET /api/admin/notifications`              | `requireAdminSession()` + `src/proxy.ts`                  | Syncs due DB reminders into `JarvisNotification` and returns `{ unreadCount, notifications, upcomingReminders, completedReminders }`                                                                                                                             |
| `POST / DELETE /api/admin/settings/upstash` | `requireAdminSession()` + `src/proxy.ts`                  | Saves/clears encrypted Upstash Redis & QStash secrets and auto-registers 15m QStash schedule on HTTPS                                                                                                                                                            |
| `GET /api/admin/keys/count`                 | `requireAdminSession()` + `src/proxy.ts`                  | Returns `{ configuredKeysCount }` (0..4) for `AdminShell` ArcRing                                                                                                                                                                                                |
| `POST /api/telegram/webhook`                | `X-Telegram-Bot-Api-Secret-Token` + `chat.id` allowlist   | Handles Telegram text messages, voice/audio notes, and `prop:` / `opt:` inline callbacks                                                                                                                                                                         |
| `POST / GET /api/cron/jarvis`               | `POST`: QStash JWT signature; `GET`: `CRON_SECRET` Bearer | Executes 15m IST `ScheduleWindow` briefings, due reminders, and proactive AI nudges                                                                                                                                                                              |
| `GET /api/health`                           | Public                                                    | Runs `SELECT 1` against Neon Postgres (`200 ok` / `503 degraded`)                                                                                                                                                                                                |

### 13.2 Server Action Modules

- `src/server/actions/jarvis.actions.ts`: Brain initial load, meta-prompt diff generation, persona version save/rollback, memory CRUD, Brain test chat, profile snapshot, clear chat.
- `src/server/actions/jarvis-phase2.actions.ts`: Command Center loader (with initial empty-profile onboarding question), proposal approve/reject, habit/task toggles & UI creation, web reminder polling/dismissal, finance & job application actions.
- `src/server/actions/notification.actions.ts`: Notification Center snapshot, mark read/all read, dismiss, manual reminder CRUD, quick task completion & habit logging from alerts.
- `src/server/actions/settings.actions.ts`: Provider/Telegram/Integration key save & clear, Telegram webhook registration, voice/orchestration/model preference updates.

### 13.3 Automated Unit Test Suite (`pnpm test`)

Runs database-free Node test runner suites (`node --import tsx --test`):

- `tests/jarvis-phase2.test.ts`
- `tests/jarvis-phase3.test.ts`
- `tests/jarvis-phase4.test.ts`
- `tests/jarvis-operator.test.ts`
- `tests/jarvis-usage.test.ts`
- `tests/jarvis-v4.test.ts`
- `tests/jarvis-notifications.test.ts`
- `tests/jarvis-voice-turn-guards.test.ts`
- `tests/jarvis-voice-timing.test.ts`
- `tests/ist-format.test.ts`
