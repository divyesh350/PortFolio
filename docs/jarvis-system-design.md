# J.A.R.V.I.S. — Complete End-to-End System Design & Technical Specification

> **Scope:** Authoritative architectural and implementation specification for **Project JARVIS (v1–v5)** inside this Next.js 16 portfolio and Admin Command Deck application—covering multi-agent LangGraph orchestration, dual-track live voice & Commute Mock Interview Mode, 3-layer continual adaptation, interactive `d3-force` Brain ingestion & privacy firewalling, automated portfolio Resume Auto-Sync, the Scheduled Jobs Control Center, Career-Page Job Scout + isolated local MacBook Stagehand runner, and the rate-limited Public Recruiter AI. Every module path, database table, Redis key, model cascade, threshold, and pipeline flow reflects the shipped codebase.

---

## Table of Contents

1. [System Overview & Deployment Topology](#1-system-overview--deployment-topology)
2. [Technology Stack Inventory](#2-technology-stack-inventory)
3. [High-Level System Architecture](#3-high-level-system-architecture)
4. [Security, Authentication, Encryption, Redaction & Firewalls](#4-security-authentication-encryption-redaction--firewalls)
5. [End-to-End Request & Response Pipelines](#5-end-to-end-request--response-pipelines)
   - [5.1 Website Text Chat (Streaming SSE)](#51-website-text-chat-streaming-sse)
   - [5.2 Brain Test Chat (Non-Streaming Server Action)](#52-brain-test-chat-non-streaming-server-action)
   - [5.3 Website Live Voice Call, Particle Voice Orb & Commute Mock Interview](#53-website-live-voice-call-particle-voice-orb--commute-mock-interview)
   - [5.4 Telegram Bot (Text, Voice & Inline Keyboards)](#54-telegram-bot-text-voice--inline-keyboards)
   - [5.5 Scheduled Cron, Briefings, Reminders, Compactor & Job Scout](#55-scheduled-cron-briefings-reminders-compactor--job-scout)
   - [5.6 Public Recruiter AI (`/api/public/ask`) & Resume PDF Download (`GET /api/resume`)](#56-public-recruiter-ai-apipublicask--resume-pdf-download-get-apiresume)
   - [5.7 Multimodal Resume Auto-Sync (`/admin/resume`)](#57-multimodal-resume-auto-sync-adminresume)
   - [5.8 Career-Page Job Scout & Isolated Local MacBook Stagehand Runner](#58-career-page-job-scout--isolated-local-macbook-stagehand-runner)
6. [Orchestration Engine Under the Hood (Auto vs. Manual)](#6-orchestration-engine-under-the-hood-auto-vs-manual)
   - [6.1 Shared Turn Preparation & Proposal Approval Intercept](#61-shared-turn-preparation--proposal-approval-intercept)
   - [6.2 Auto Mode: LangGraph Multi-Agent Workflow](#62-auto-mode-langgraph-multi-agent-workflow)
   - [6.3 Manual Mode: Legacy Tiered Tool Loop](#63-manual-mode-legacy-tiered-tool-loop)
   - [6.4 Outbound Anti-Hallucination Reply Guards](#64-outbound-anti-hallucination-reply-guards)
7. [Multi-Provider LLM Routing, Thinking Levels & Circuit Breaker](#7-multi-provider-llm-routing-thinking-levels--circuit-breaker)
8. [Memory, Embeddings, 4-Tab Ingestion & 3-Layer Continual Adaptation](#8-memory-embeddings-4-tab-ingestion--3-layer-continual-adaptation)
9. [Voice Processing & Usage-Aware TTS Twin Routing](#9-voice-processing--usage-aware-tts-twin-routing)
10. [Tooling, Approval Proposals & Firecrawl MCP](#10-tooling-approval-proposals--firecrawl-mcp)
11. [Domain Subsystems, Data Model & Redis Keyspace](#11-domain-subsystems-data-model--redis-keyspace)
12. [Admin UI Surfaces, Telemetry & Observability](#12-admin-ui-surfaces-telemetry--observability)
13. [API Routes, Server Actions & Test Suite](#13-api-routes-server-actions--test-suite)

---

## 1. System Overview & Deployment Topology

JARVIS is an authenticated personal operations, career automation, and strategic co-pilot embedded in the Admin Command Deck (`/admin/*`, `/api/jarvis/*`, `/api/admin/*`) alongside signed webhooks (`/api/telegram/webhook`, `/api/cron/jarvis`), plus two strictly sandboxed public endpoints (`GET /api/resume`, `POST /api/public/ask`) serving the public `/` portfolio.

### Core Design Principles

1. **Zero Hardcoded Personal Data:** `default-persona.ts` and `categories.ts` store only structural behavior and enums. Personal financial targets, habits, and schedule blocks exist only when explicitly supplied by the user (`LifeGoal`, `HabitDefinition`, `ScheduleWindow`).
2. **Public vs. Private Data Firewall:** Private personal memory (`isPublic: false`), financial ledger entries, habits, tasks, reminders, and `PersonaRule` items remain inaccessible to unauthenticated visitors. Public `/` endpoints (`GET /api/resume`, `POST /api/public/ask`) can read _only_ published portfolio CMS tables (`Project`, `Experience`, `SkillGroup`), active `ResumeDocument.summaryText` / `fileBytes`, and `KnowledgeEmbedding` rows explicitly tagged `isPublic = true`.
3. **Financial & Schedule Safety:** Financial mutations (`logExpense`, `logLoanPayment`, `voidFinanceEntry`, `resetLoanPayments`) and overwrites of existing goals/schedules queue a deduplicated `JarvisProposal` (24h TTL) requiring explicit user confirmation. Schedules carry plain-English `rationale` text and can be paused immediately in DB via `/admin/schedules`.
4. **Dual Orchestration Architecture:** Runs either **Auto** mode (LangGraph `StateGraph` with a 0ms pre-router, Groq 20B structured planner, parallel specialist `Send()` fan-out, and conditional synthesizer bypass) or **Manual** mode (legacy fast/reasoning tiered OpenAI-compatible tool loop).
5. **Vercel Hobby Bundle Isolation & Latency Engineering:**
   - **Compute Region:** Vercel Serverless Functions pinned to Singapore (`"regions": ["sin1"]` in `vercel.json`), with `export const maxDuration = 60` across long-running JARVIS, resume, ingest, scout, schedule, webhook, and cron endpoints.
   - **Strict Local Browser Isolation:** Local Chrome ATS automation (`@browserbasehq/stagehand ^4.4.0`) lives strictly in the standalone workspace-excluded package `scripts/job-runner/` (`tsconfig.json` excludes `"scripts/job-runner"`), preserving Vercel Hobby's 250 MB uncompressed serverless limit.
   - **Database & Cache Colocation:** Neon PostgreSQL (`aws-ap-southeast-1` Singapore) accessed via `@prisma/adapter-pg` + `pg.Pool` (`max: 5` on Vercel, `max: 20` locally in `src/server/db/pg-pool.ts`), colocated with Singapore Upstash Redis for single-`MGET` hot context (`~5–15 ms`) and Upstash QStash (`*/15`) cron ticks.
   - **Deferred `after()` Work:** Heavy non-critical writes—pgvector fact extraction, Layer 1 `PersonaRule` detection (`rule-detector.ts`), rolling summary refresh, `LlmUsageLog` persistence, Redis daily counters, Murf `INCRBY`, Brain resume re-embedding, and voice-turn `JarvisMessage` inserts (`<= 1,200` chars)—execute inside Next.js `after()`.

---

## 2. Technology Stack Inventory

| Layer                         | Technologies & Versions (`package.json`)                                                                                                                                                                                                                                                                                                                                              | Exact Role in JARVIS                                                                                                                                             |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Framework & UI**            | `next` (`16.4.6`), `react` (`19.3.0`), `typescript` (`^5`), `tailwindcss` (`4.3.3` via `@tailwindcss/turbopack`), `lucide-react` (`^1.78.0`), `@radix-ui/react-dialog`, `@radix-ui/react-tabs`, `@radix-ui/react-switch`, `@radix-ui/react-slot`                                                                                                                                      | App Router, Server Components, Server Actions, SSE route handlers, `after()`, Admin Command Deck UI, native `<dialog>` drawers                                   |
| **Knowledge Graph & Parsing** | `d3-force` (`^3.0.1`), `d3-zoom` (`^3.0.1`), `d3-drag` (`^3.0.1`), `d3-selection` (`^3.0.1`), `@types/d3-*`, `mammoth` (`^1.13.0`)                                                                                                                                                                                                                                                    | Force-directed Brain physics graph (zoom/pan, drag-to-pin, 1-hop glow, collision avoidance) and `.docx` plain-text extraction for Brain RAG ingestion            |
| **Orchestration & AI SDKs**   | `@langchain/langgraph` (`~1.7.5`), `@langchain/core` (`^1.5.1`), `langchain` (`^1.6.8`), `@langchain/google-genai` (`~2.3.7`), `@langchain/openai` (`^1.8.5`), `openai` (`^7.63.0`)                                                                                                                                                                                                   | Auto mode `StateGraph` (`Send()` parallel fan-out, `.withFallbacks()`, structured outputs, tool binding); Manual mode OpenAI SDK cascade                         |
| **LLM Providers**             | **Groq** (`qwen/qwen3.8-27b` non-reasoning `voice` #1, `llama-3.1-8b-instant` `voice` #2, clamped `openai/gpt-oss-20b` & `openai/gpt-oss-120b`), **Google Gemini** (`gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`), **Mistral** (`mistral-small-2603`), **OpenRouter** (`google/gemma-4-31b-it:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`, `openrouter/free`) | Multi-provider specialist execution, multimodal resume PDF parsing, rule detection, memory compaction, job scoring, prep kits, mock interviews & recruiter AI    |
| **Embeddings & Search**       | **Gemini Embedding REST** (`gemini-embedding-2`, 768d), **PostgreSQL** `pgvector` (HNSW cosine) + `pg_trgm` + `tsvector` (`'simple'`)                                                                                                                                                                                                                                                 | Locked 768d vector space + Hybrid Reciprocal Rank Fusion (RRF) + `isPublic` public/private partition queries                                                     |
| **Voice (STT & TTS)**         | Browser Web Speech API (`SpeechRecognition`, `en-IN`, `maxAlternatives: 3`) + **Groq Whisper** (`whisper-large-v3-turbo` with domain prompt), **Murf Falcon 2.1** (`falcon-2.1`, MP3 24kHz), `msedge-tts` (`^2.1.1`)                                                                                                                                                                  | Dual-track low-latency speech recognition + confidence/clarity rescue, streaming neural TTS, keyless Edge-TTS twin failover & Commute Mock Interview voice       |
| **External Tools (MCP)**      | `@modelcontextprotocol/sdk` (`^1.32.2`) + **Firecrawl Hosted MCP** (`https://mcp.firecrawl.dev/v2/mcp`)                                                                                                                                                                                                                                                                               | Short-lived Streamable HTTP MCP client for `webSearch` (`firecrawl_search`), `scrapeUrl` (`firecrawl_scrape`), URL ingestion & daily Job Scout discovery         |
| **Database & ORM**            | `@prisma/client` (`7.10.1`), `@prisma/adapter-pg` (`^7.10.1`), `pg` (`^8.23.1`), Neon PostgreSQL                                                                                                                                                                                                                                                                                      | Ledger, proposals, tasks, habits, goals, schedules, reminders, notifications, secrets, telemetry, `ResumeDocument`, `CronRunLog`, `PersonaRule`, `AgentFeedback` |
| **Cache & Cron**              | `@upstash/redis` (`^1.41.1`), `@upstash/qstash` (`^2.13.0`)                                                                                                                                                                                                                                                                                                                           | Hot context `MGET`, circuit-breaker cooldowns, rolling summary, feedback cache, Firecrawl cache, Murf quota, public IP rate limits, 15m QStash ticks             |
| **Messaging**                 | **Telegram Bot API** (HTTPS REST `fetch`)                                                                                                                                                                                                                                                                                                                                             | Bidirectional text & voice bot, inline proposal/choice/job-queue buttons, webhook secret verification                                                            |
| **Auth, Crypto & Validation** | `jose` (`^6.2.18`), `node:crypto` (AES-256-GCM, SHA-256, `timingSafeEqual`), `zod` (`^4.6.7`)                                                                                                                                                                                                                                                                                         | HS256 JWT admin sessions, encrypted `ProviderSecret` (`job_runner_token` included), strict schema validation                                                     |
| **3D / Audio Visuals**        | `three` (`^0.187.0`), Web Audio API (`AudioContext`, `AnalyserNode`, `MediaRecorder`, `MediaSource`)                                                                                                                                                                                                                                                                                  | Client-only Brain particle globe & VoiceOrb WebGL sphere, real-time RMS VAD & streaming MP3 playback                                                             |
| **Isolated Local Runner**     | `scripts/job-runner/`: `@browserbasehq/stagehand` (`^4.4.0`), `zod` (`^4.6.6`), `tsx` (`^4.19.0`) + Local macOS Chrome                                                                                                                                                                                                                                                                | Standalone local CLI (`pnpm jarvis:apply`) for direct ATS/career form filling, PDF upload & CAPTCHA-safe proof capture                                           |

---

## 3. High-Level System Architecture

```mermaid
flowchart TD
    subgraph PublicSurface["Public Portfolio (/) & Sandboxed Endpoints"]
        Portfolio["Hero & Contact Download Resume CTA"]
        RecruiterUi["RecruiterAiWidget (/ Floating Drawer)"]
        PubAskApi["POST /api/public/ask (15/hr IP Cap + 250t)"]
        PubResumeApi["GET /api/resume (Active PDF Stream)"]
    end

    subgraph Channels["Authenticated Admin Channels & Automated Triggers"]
        WebChat["Center Chat (SSE Text + Feedback Thumbs)"]
        LiveCall["Live Call / Voice Orb (Operator | Mock Interviewer)"]
        BrainAdmin["Brain Studio (/admin/brain: D3 Physics + 4-Tab Uploader)"]
        ResumeAdmin["Resume Studio (/admin/resume: Upload & Safe CMS Diff)"]
        SchedulesAdmin["Schedules Hub (/admin/schedules: Pause & Run Now)"]
        TgBot["Telegram Bot (Text, Voice, prop:/opt:/job: Buttons)"]
        QStash["Upstash QStash (*/15 Cron POST) / Manual GET"]
        LocalRunner["Local MacBook CLI (pnpm jarvis:apply, Stagehand Chrome)"]
    end

    subgraph Guard["Auth, Security & Pre-Processing"]
        Proxy["src/proxy.ts + requireAdminSession (Cookie JWT or Bearer Runner Pass-Through)"]
        RunnerAuth["timingSafeEqual(Bearer JOB_RUNNER_TOKEN) + domain-policy.ts"]
        TgVerify["X-Telegram-Bot-Api-Secret-Token + Chat ID Allowlist"]
        CronVerify["QStash Receiver JWT Verify / CRON_SECRET"]
        Whisper["Dual-Track STT: Web Speech Gate / Groq Whisper Rescue"]
        Redact["redactSecrets() Filter"]
    end

    subgraph Core["JARVIS Brain Orchestrator (chat-service.ts)"]
        HotCache["loadJarvisTurnHotContext() (Single Singapore MGET: persona, profile, keys, settings, rules, summary, quotas, cooldowns)"]
        PropGate["Proposal Approval Intercept ('yes'/'approve' on 1 pending)"]
        ModeSwitch{"orchestrationMode"}
        AutoGraph["LangGraph StateGraph (workflow.ts)"]
        ManualLoop["Manual Tool Loop (tool-orchestrator.ts + llm-router.ts)"]
        InterviewSvc["voice/interview-service.ts (< 55w Spoken Turns + Scorecard)"]
        ReplyGuards["applyOutboundReplyGuards()"]
    end

    subgraph GraphDetail["LangGraph Auto Engine & Adaptation"]
        PreRouter["preRouteTurn() (0ms Fast Paths)"]
        Planner["Groq 20B Planner -> Send() Fan-Out (1..4)"]
        Agents["VoiceAgent | OpsAgent | FinanceAgent | ResearchAgent | BrainAgent | StrategyAgent (Injects PersonaRule + AgentFeedback)"]
        RAG["Query Rewriter + NeonHybridRetriever (pgvector + FTS/trgm RRF)"]
        Synth["Synthesizer (Skipped on 1-task turns)"]
    end

    subgraph Infra["Routing, Storage & Background Cron Jobs"]
        ModelFactory["createRoutedChatModel() + CircuitBreaker"]
        TtsRouter["tts-router.ts (Murf Falcon 2.1 vs Paired Edge-TTS Twin)"]
        Firecrawl["Firecrawl Streamable HTTP MCP (15m Redis Cache)"]
        Neon[("Neon PostgreSQL (Prisma 7 + pgvector + pg_trgm)")]
        Redis[("Upstash Redis (Hot Cache, Feedback, Public Rate Limit, Quotas)")]
        AfterHook["Next.js after() (Fact Extraction [0.80], PersonaRule Detector, Rolling Summary, Telemetry)"]
        CronJobs["Cron Dispatch (15m Briefings/Reminders/Nudges + 02:30 IST Compactor + 08:30 IST Job Scout + CronRunLog)"]
    end

    Portfolio --> PubResumeApi --> Neon
    RecruiterUi --> PubAskApi --> Redis
    PubAskApi -->|"isPublic = true + Published CMS Only"| Neon

    WebChat --> Proxy --> Redact --> HotCache
    LiveCall -->|"Operator Mode"| Proxy --> Whisper --> HotCache
    LiveCall -->|"Mock Interviewer"| InterviewSvc --> TtsRouter
    BrainAdmin --> Proxy --> Neon
    ResumeAdmin --> Proxy --> Neon
    SchedulesAdmin --> Proxy --> Neon
    LocalRunner -->|"Bearer jvr_..."| Proxy --> RunnerAuth --> Neon

    TgBot --> TgVerify
    TgVerify -->|"Voice/Audio"| Whisper --> HotCache
    TgVerify -->|"Text / opt:"| HotCache
    TgVerify -->|"prop: / job:"| Neon

    QStash --> CronVerify --> CronJobs --> Neon

    HotCache --> PropGate
    PropGate -->|"1 Pending + Affirmative"| Neon
    PropGate -->|"Continue Turn"| ModeSwitch
    ModeSwitch -->|"auto (default)"| AutoGraph
    ModeSwitch -->|"manual"| ManualLoop

    AutoGraph --> PreRouter --> Agents
    PreRouter --> Planner --> Agents
    Agents -->|"needsRag = true"| RAG --> Neon
    Agents --> ReplyGuards
    Agents --> Synth --> ReplyGuards

    Agents --> ModelFactory --> Redis
    Agents --> Firecrawl
    ManualLoop --> ModelFactory
    ManualLoop --> Firecrawl

    ReplyGuards --> Neon
    ReplyGuards --> AfterHook
    AfterHook --> Neon
    AfterHook --> Redis
    LiveCall -.->|"audio/mpeg"| TtsRouter
    TgBot -.->|"sendVoice (optional)"| TtsRouter
```

---

## 4. Security, Authentication, Encryption, Redaction & Firewalls

### 4.1 Admin Session, Proxy & Runner Token Pass-Through (`src/proxy.ts`)

- **Proxy Middleware (`src/proxy.ts`):** Matches `/admin/:path*`, `/api/admin/:path*`, and `/api/jarvis/:path*`. Verifies the `portfolio_admin_session` HttpOnly cookie (`HS256` signed via `jose` in `src/server/auth/session.ts` with `AUTH_SECRET` >= 32 chars, 7-day TTL).
  - Unauthenticated `/admin/*` requests redirect to `/admin/login`.
  - Unauthenticated API requests return HTTP `401`, except:
    1. `/api/admin/auth/login*` (cookie sign-in).
    2. `/api/jarvis/jobs/runner/*` when an `Authorization: Bearer ...` header is present (`isRunnerBearerRoute`), allowing the local MacBook worker (`scripts/job-runner/`) to authenticate without a browser cookie while the route handler validates the token via `verifyJobRunnerBearerToken()` (`crypto.timingSafeEqual` against the decrypted `job_runner_token` secret in `ProviderSecret`).
- **Defense in Depth:** Every Admin Server Action and `/api/admin/*` or `/api/jarvis/*` handler explicitly invokes `requireAdminSession()` (or `verifyJobRunnerBearerToken()` for runner endpoints) before touching Postgres or Redis.
- **Public Exemptions:** `/`, `GET /api/resume`, `POST /api/public/ask`, `GET /api/health`, `/api/telegram/webhook`, and `/api/cron/jarvis` sit outside the proxy session wall and enforce their own route-specific authentication or rate-limit firewalls.

### 4.2 External Webhook & Cron Authentication

- **Telegram Webhook (`src/server/jarvis/telegram-webhook.ts`):** Constant-time validation (`crypto.timingSafeEqual`) of `X-Telegram-Bot-Api-Secret-Token` against stored `telegram_webhook`, plus strict `chat.id` allowlisting (`telegram_chat`). Supports `prop:approve:<id>`, `prop:reject:<id>`, `opt:<msgId>:<idx>`, and `job:approve:<id>` / `job:skip:<id>`.
- **Cron Dispatcher (`src/app/api/cron/jarvis/route.ts`):**
  - `POST` (Upstash QStash): Verifies the `upstash-signature` JWT via `@upstash/qstash` `Receiver.verify()` (`src/server/jarvis/qstash-verify.ts`).
  - `GET` (Manual): Verifies `Authorization: Bearer <CRON_SECRET>`.
  - Evaluates IST system time (`Asia/Kolkata`) on untargeted ticks to fire the Nightly Memory Compactor during `02:30–02:44 IST` and Daily Career-Page Job Scout during `08:30–08:44 IST`, logging every tick (`ok | skipped | error`) to `CronRunLog`.

### 4.3 Secrets at Rest (`ProviderSecret` + AES-256-GCM)

Managed on `/admin/settings` and stored in `ProviderSecret` via `src/server/crypto/provider-encryption.ts` (`SHA-256(AUTH_SECRET)` key, fresh 12-byte IV per write, `aes-256-gcm` ciphertext + `authTag` + `lastFour` display mask):

- **AI Providers:** `groq`, `gemini`, `mistral`, `openrouter`
- **Telegram:** `telegram_bot`, `telegram_chat`, `telegram_webhook`
- **Upstash:** `upstash_redis_url`, `upstash_redis_token`, `qstash_url`, `qstash_token`, `qstash_current_signing_key`, `qstash_next_signing_key`
- **Integrations:** `murf`, `firecrawl`
- **Local MacBook Job Runner:** `job_runner_token` (`jvr_<hex>`, managed in `src/server/jarvis/jobs/runner-token-service.ts` via `/api/admin/settings/runner-token`; intentionally isolated from `INTEGRATION_SECRET_KINDS` so `CachedProviderKeys` stays compact and typed).

### 4.4 Outbound Secret Redaction (`src/server/jarvis/redaction.ts`)

Scrubs `Bearer <token>`, `sk-...`, `sk-or-v1-...`, `gsk_...`, `AIzaSy...`, `sk-ant-...`, `ghp_...`, `github_pat_...`, secret key-value assignments, and OTP patterns before sending prompts to external LLMs or saving Redis rolling summaries.

### 4.5 Public Privacy Firewall & Job Domain Blocklist

- **Recruiter Privacy Firewall (`src/server/jarvis/public-recruiter-service.ts`):**
  - `loadStrictPublicContext()` queries _exclusively_ published CMS rows (`Project`, `Experience`, `SkillGroup` with `isPublished: true`), active `ResumeDocument.summaryText`, and `KnowledgeEmbedding` chunks filtering `WHERE "isActive" = true AND "isPublic" = true`.
  - Nightly Memory Compactor (`memory-compactor.ts`) strictly partitions clustering by `(category, isPublic)` so private facts can never merge into a public vector.
  - Per-IP sliding counter (`jarvis:public:ratelimit:<ipHash>`, hashed with `AUTH_SECRET` salt) caps visitors at **15 questions/hour**, `PUBLIC_ASK_MAX_CHARS = 300`, and `PUBLIC_ASK_MAX_OUTPUT_TOKENS = 250`.
- **Job Aggregator Blocklist (`src/server/jarvis/jobs/domain-policy.ts` + `scripts/job-runner/src/domain-guard.ts`):** Rejects all hostnames/subdomains matching `linkedin.com`, `naukri.com`, `apna.co`, `indeed.com`, `glassdoor.com`, and `internshala.com`, admitting only direct company `/careers` / `/jobs` URLs and clean ATS domains (`greenhouse`, `lever`, `ashby`, `smartrecruiters`, `workday`, `wellfound`, `instahyre`, `workatastartup`).

---

## 5. End-to-End Request & Response Pipelines

### 5.1 Website Text Chat (Streaming SSE)

**Path:** `CommandChat` (`src/components/admin/jarvis/command-chat.tsx`) → `POST /api/jarvis/chat` (`src/app/api/jarvis/chat/route.ts`) → `streamChatSubmission()` (`src/server/jarvis/chat-service.ts`)

1. `requireAdminSession()` + `chatStreamRequestSchema` + `redactSecrets()`.
2. `prepareChatTurn()` fetches last 10 `JarvisMessage` rows, pending `JarvisProposal`s, singleton `JarvisSettings`, and executes `loadJarvisTurnHotContext()` (one Singapore Redis `MGET` loading `persona`, `profile`, `keys`, `settings`, `rules`, `rollingSummary`, Murf usage/cooldown, and routed cooldown keys).
3. Executes the deterministic 1-proposal approval gate intercept (when not answering an open `askUser`) or runs `runAutoModeTurn()` / `executeToolLoop()`, streaming SSE events (`plan_created`, `agent_start`, `rag_retrieved`, `tool_start`, `tool_done`, `agent_done`, `token`, `mutated_domains`, `done`, `error`).
4. Persists `JarvisMessage` rows (`metadata.route`, `metadata.question`) and runs `after()` background tasks:
   - `runDeferredFactExtraction()` (pgvector durability check, `0.80` same-category supersede)
   - `detectAndPersistPersonaRule()` (`rule-detector.ts`, Layer 1 continual adaptation)
   - `refreshRollingSummaryInAfter()` (`jarvis:rolling:summary:v1`)
   - Telemetry flush (`LlmUsageLog`, Redis provider daily counts)
5. Assistant bubbles render `RouteTraceBadges` alongside `MessageFeedbackControls` (`👍` / `👎` + `"Correct JARVIS"` Layer 3 correction flow).

---

### 5.2 Brain Test Chat (Non-Streaming Server Action)

**Path:** `TestChat` (`src/components/admin/brain/test-chat.tsx`) → `sendTestChatMessageAction()` (`src/server/actions/jarvis.actions.ts`) → `handleTestChatSubmission()`

Runs synchronously inside `/admin/brain` with inline `runDeferredFactExtraction()` so newly extracted `KnowledgeEmbedding` nodes immediately animate into the interactive `d3-force` graph.

---

### 5.3 Website Live Voice Call, Particle Voice Orb & Commute Mock Interview

**Path:** `LiveCallStage` (`live-call-drawer.tsx`) / `VoiceOrb` (`voice-orb.tsx`) → `useLiveVoiceCall` (`src/hooks/use-live-voice-call.ts`) → `POST /api/jarvis/voice-turn` (`src/app/api/jarvis/voice-turn/route.ts`)

- **Dual-Capture + Hysteresis VAD (`stepVoiceEndpoint` & `evaluateWebSpeechTranscript`):** Runs Chrome `SpeechRecognition` (`en-IN`, `maxAlternatives: 3`, confidence `>= 0.80` / `>= 0.88` high-stakes gate for `0 ms` JSON fast path) alongside `MediaRecorder` (`audio/webm`) rescue to Groq `whisper-large-v3-turbo` with `GROQ_WHISPER_DOMAIN_PROMPT`.
- **Two Call Modes in `LiveCallStage`:**
  1. **Operator Mode (default):** Calls `handleTestChatSubmission(..., { voiceMode: true, channel: "voice", hotContext, assistantMessageId, deferPersistence: true })`, streaming Murf Falcon 2.1 (`falcon-2.1`) or paired Edge-TTS audio (`audio/mpeg`) with up to 1,200 chars encoded in `X-Jarvis-Assistant-Reply` and deferred `after()` persistence (`JarvisMessage`, Murf `INCRBY`, fact extraction, **plus** Layer 1 `detectAndPersistPersonaRule()`).
  2. **Commute Audio Mock Interview Mode (`interviewMode: true`, optional `jobId`):**
     - `LiveCallStage` provides a 2-way `Operator` | `Mock Interviewer` toggle plus target `JobApplication` selector.
     - `POST /api/jarvis/voice-turn` bypasses task/expense/habit mutations and calls `runCommuteInterviewVoiceTurn()` (`src/server/jarvis/voice/interview-service.ts`), using Groq `openai/gpt-oss-20b` (with `gemini-4-hydrogen` fallback) grounded in active `ResumeDocument.summaryText` and the optional target JD, enforcing strictly `< 55`-word spoken turns (`2–3` crisp sentences with one critique + one sharp engineering question).
     - Clicking **End Interview** dispatches `POST /api/jarvis/interview/scorecard`, invoking Gemini 4 Hydrogen (`interviewScorecardSchema`: `overallScore`, `clarityScore`, `technicalDepthScore`, `strengths`, `improvements`, `summaryVerdict`) and persisting a structured Markdown scorecard into `JarvisMessage`.

---

### 5.4 Telegram Bot (Text, Voice & Inline Keyboards)

**Path:** Telegram Servers → `POST /api/telegram/webhook` → `handleTelegramWebhookRequest()` (`src/server/jarvis/telegram-webhook.ts`)

- Supports voice/audio notes (`.oga`/`.opus` normalized to `.ogg` for Groq Whisper), text turns, `[VOICE MODE]` audio replies, `opt:<msgId>:<idx>` option callbacks, `prop:approve:<id>` / `prop:reject:<id>` proposal approvals, and **`job:approve:<id>` / `job:skip:<id>`** callbacks created by the daily Career-Page Job Scout to flip `JobApplication.applyStatus` to `"approved_to_apply"` for the MacBook runner.

---

### 5.5 Scheduled Cron, Briefings, Reminders, Compactor & Job Scout

**Path:** Upstash QStash (`*/15 * * * *`) → `POST /api/cron/jarvis` (or `GET` with `CRON_SECRET`) → `executeCronDispatcher()` + IST Time-Window Triggers

All clock math uses `Asia/Kolkata`:

1. **Stage 1 — `ScheduleWindow` Briefings (`briefing-dispatcher.ts`):** Skips rows where `isPaused === true` (recording `CronRunLog` `"skipped"`), evaluates matching windows within `[startTime, startTime + 15m)`, enforces daily idempotency via `BriefingDispatch`, updates `ScheduleWindow.lastRunAt` / `lastRunStatus`, and logs to `CronRunLog` (`window:<id>`).
2. **Stage 2 — Due `Reminder` Processing:** Skips `isPaused === true` rows, publishes to `jarvis:web-reminders:v1` + `JarvisNotification` + Telegram, advances recurring reminders _only_ on delivery confirmation, and writes `CronRunLog` (`reminder:<id>`).
3. **Stage 3 — Proactive AI Nudges (`proactive-nudge-service.ts`):** Checks `systemJobStates.proactiveNudgesPaused` first (logs `"skipped"` when paused), otherwise batches eligible pending tasks/unlogged habits through `CronNudgeAgent` (`ops` profile) and delivers Web + Telegram alerts.
4. **System Tick Log & Scheduled System Windows (`/api/cron/jarvis`):**
   - Writes `system:qstash_tick` to `CronRunLog` on every tick.
   - During **`02:30–02:44 IST`** (untargeted ticks): runs `runNightlyMemoryCompaction()` (`system:memory_compactor`) unless `systemJobStates.memoryCompactorPaused` is true.
   - During **`08:30–08:44 IST`** (untargeted ticks): runs `runCareerPageJobScout()` (`system:job_scout`) unless `systemJobStates.jobScoutPaused` is true.
5. **Schedules Hub Controls (`/admin/schedules` & `/api/admin/schedules`):** Displays telemetry (`Active`, `Paused`, `Sends messages`), all 4 system jobs + user `ScheduleWindow` and `Reminder` entries with plain-English `rationale`, last `CronRunLog` run state, `Pause / Resume` toggle, inline `Edit`/`Delete`, and 1-click `Run Now`.

---

### 5.6 Public Recruiter AI (`/api/public/ask`) & Resume PDF Download (`GET /api/resume`)

- **`GET /api/resume` (`src/app/api/resume/route.ts`):** Calls `await connection()`, loads active `ResumeDocument` (`isActive: true`), and streams `fileBytes` with `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="Divyesh-Bakaraniya-Resume.pdf"`, and `Cache-Control: public, max-age=3600` (returns `404` JSON if none uploaded). Portfolio `HeroSection` & `ContactSection` display a matching `Download Resume` CTA only when `hasActiveResumePublished()` returns true.
- **`POST /api/public/ask` (`src/app/api/public/ask/route.ts`):**
  1. Hashes client IP with `AUTH_SECRET` salt and increments `jarvis:public:ratelimit:<ipHash>` (3600s TTL; HTTP `429` on the 16th request within an hour).
  2. Validates `question` (`2..300` chars) via Zod.
  3. Runs `loadStrictPublicContext()` (published `Project`/`Experience`/`SkillGroup`, active `ResumeDocument.summaryText`, vector search over `KnowledgeEmbedding` restricted strictly to `isActive = true AND isPublic = true`).
  4. Prompts Groq `openai/gpt-oss-20b` (`reasoning_effort: "low"`, `max_tokens: 250`, falling back to `gemini-4-hydrogen`) and returns JSON `{ answer, provider, hasResumePdf, remaining }` to `RecruiterAiWidget` (`/` floating bottom-right drawer).

---

### 5.7 Multimodal Resume Auto-Sync (`/admin/resume`)

**Path:** `ResumeManager` (`src/components/admin/resume/resume-manager.tsx`) → `/api/admin/resume/*` → `src/server/jarvis/resume/resume-service.ts`

1. **`POST /api/admin/resume/upload`:** Validates PDF `<= 8 MB`, converts bytes to Base64, sends Gemini native PDF `inlineData` (`mimeType: "application/pdf"`) to **`gemini-4-hydrogen`** (`thinkingLevel: "high"`), validates structured JSON via `resumeExtractSchema` (`summary`, `skills`, `experience`, `projects`), saves a new versioned `ResumeDocument`, and computes a normalized diff (`new | updated | unchanged`) against Neon `Project`, `Experience`, and `SkillGroup`.
2. **`POST /api/admin/resume/[id]/sync`:** Accepts user-selected item indices inside `prisma.$transaction`: sets `ResumeDocument.isActive = true` (unsetting prior active versions), upserts selected `Project`, `Experience`, and `SkillGroup` records without overwriting curated thumbnails or live links unless selected, revalidates portfolio cache tags (`"resume"`, `"projects"`, `"skills"`, `"experience"`, and `revalidatePath("/")`), invalidates `jarvis:hot:profile:v1`, and in Next.js `after()` embeds `summaryText` + structured resume blocks into `KnowledgeEmbedding` (`category: "career"`, `sourceType: "resume"`, `isPublic: true`), superseding previous resume embeddings.
3. **`POST /api/admin/resume/[id]/activate`:** 1-click rollback swapping the live public downloadable PDF version.

---

### 5.8 Career-Page Job Scout & Isolated Local MacBook Stagehand Runner

1. **Cloud Discovery (`src/server/jarvis/jobs/job-scout.ts`):** Runs at `08:30 IST` (or manual trigger on `/admin/schedules` / `POST /api/admin/jobs/scout`). Queries Firecrawl (`searchWebViaFirecrawl`) across ATS portals (`greenhouse`, `lever`, `ashby`, `smartrecruiters`, `wellfound`), filters every candidate through `validateCareerPageUrl()` (`domain-policy.ts`) and deduplicates by canonical SHA-256 `urlHash`, scrapes matching JDs (`scrapeUrlViaFirecrawl`), scores fit (`0..100`) & drafts screening answers with `gemini-4-hydrogen`, queues qualifying matches (`>= minMatchScore`, up to `dailyMaxQueued`) as `JobApplication` rows (`applyStatus: "queued"`), and notifies Telegram with inline `[Approve]` / `[Skip]` buttons.
2. **Local Chrome Execution (`scripts/job-runner/`, `pnpm jarvis:apply`):**
   - Operator generates `JOB_RUNNER_TOKEN` (`jvr_...`) on `/admin/settings` (`RunnerTokenCard` -> `POST /api/admin/settings/runner-token`) and flips approved jobs to `approved_to_apply` (on Telegram or `/admin/jarvis/finance`).
   - Standalone CLI (`scripts/job-runner/src/index.ts`, supporting `--dry-run`) authenticates to `GET /api/jarvis/jobs/runner/queue`, downloads active resume PDF via `GET /api/resume`, re-verifies domain allow/blocklist via `domain-guard.ts`, launches local Chrome via Stagehand `localBrowser.launch()` + `Stagehand.create()`, inspects _before_ filling and _before_ submitting for CAPTCHAs/SMS OTP/login walls (never attempting bypasses — capturing JPEG screenshot and exiting as `needs_attention`), attaches PDF & fills answers, submits (unless `--dry-run`), and uploads outcome + JPEG proof screenshot (`<= 150 KB`) to `POST /api/jarvis/jobs/runner/[id]/report`, sending Telegram confirmation.
3. **Tailor Prep Kit (`POST /api/jarvis/jobs/[id]/prep-kit`, `prep-kit-service.ts`):** Generates & caches `prepKitJson` (missing keywords, resume tailoring tips, 3-line pitch, tailored cold DM, and top 5 stack-specific interview questions) rendered inside `/admin/jarvis/finance`.

---

## 6. Orchestration Engine Under the Hood (Auto vs. Manual)

### 6.1 Shared Turn Preparation & Proposal Approval Intercept

Both orchestration modes enter through `prepareChatTurn()` in `src/server/jarvis/chat-service.ts` (loading recent messages, pending proposals, `JarvisSettings`, and single-`MGET` `HotJarvisTurnContext` including `personaRules`), clearing open `askUser` questions, and running the deterministic `isProposalApprovalAffirmative` intercept before LLMs execute.

### 6.2 Auto Mode: LangGraph Multi-Agent Workflow

When `JarvisSettings.orchestrationMode === "auto"` (default), `runAutoModeTurn()` executes `runJarvisGraph()` (`src/server/jarvis/graph/workflow.ts`):

- **Rolling Summary (`rolling-summary.ts`):** Hydrated from the startup `MGET` (`jarvis:rolling:summary:v1`, 7-day TTL) and refreshed in `after()`.
- **0ms Deterministic Pre-Router (`preRouteTurn` in `graph/planner.ts`):** Routes voice chit-chat directly to `VoiceAgent`, unambiguous single-clause ops writes/approvals/habit pings/job tracking to `OpsAgent`, and escalates complex/money/research/strategy turns to the structured Groq 20B Planner (`1..maxParallelAgents`, max `4`).
- **Context Injection Inside Every Specialist (`executeSpecialistNode` in `graph/agents/shared.ts`):**
  - Appends Layer 1 **`[LEARNED OPERATING RULES]`** (`hotContext.personaRules` matching `global` or the active agent scope).
  - Appends Layer 3 **`[RECENT USER CORRECTIONS — DO NOT REPEAT]`** (top recent `AgentFeedback` negative corrections for that `agentName`, cached under `jarvis:hot:feedback:<agentName>`).
- **Scoped Specialist Matrix:** `VoiceAgent` (`voice`, 0 tools, 0 Neon queries on fresh hot cache), `OpsAgent` (`ops`, 16 tools — now including required `rationale` on `setScheduleWindow` and `createReminder`), `FinanceAgent` (`finance`, 6 proposal/ledger tools), `ResearchAgent` (`research`, `webSearch` + `scrapeUrl`), `BrainAgent` (`brain`, `proposePersonaDiff` + `getProfile`, RAG `topK: 4`), and `StrategyAgent` (`strategy`, 0 tools, KPIs + RAG `topK: 5`).
- **Conditional Synthesizer Bypass:** 1-task turns stream directly from specialist to SSE; `> 1`-task turns merge via `synthesizer.ts`.

### 6.3 Manual Mode: Legacy Tiered Tool Loop

When `orchestrationMode === "manual"`, `llm-router.ts` + `executeToolLoop()` runs the legacy fast (`< 6` words) vs reasoning cascade with all `getJarvisTools(definedHabitNames)` schemas for up to 4 tool hops.

### 6.4 Outbound Anti-Hallucination Reply Guards

`applyOutboundReplyGuards()` in `chat-service.ts` verifies that claims of proposal approval (`✅ approved`) or task/habit/reminder/goal/schedule creation match actual verified tool outcomes in that turn.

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

- Direct Gemini 4 Hydrogen REST callers in v5 (`resume-service.ts`, `memory-compactor.ts`, `job-scout.ts`, `prep-kit-service.ts`, `interview-service.ts`, `brain-ingest-service.ts`, `public-recruiter-service.ts`) import `GEMINI_4_HYDROGEN_MODEL` (`src/server/jarvis/router/gemini-hydrogen.ts`) with explicit `thinkingLevel` (`medium`/`high`) or Groq `openai/gpt-oss-20b` fast-path fallbacks.
- `PROFILE_DEFAULT_MAX_TOKENS` (`voice: 180`, `planner: 260`, `ops: 320`, `synthesizer: 350`) and `3500ms` failover timeouts on `voice`/`planner` prevent multi-second hangs.

### 7.2 Manual Mode Tier Matrix & 7.3 Circuit Breaker

- **Manual Tiers (`router-config.ts`):** Fast (`openai/gpt-oss-20b` → `gemini-3.5-flash-lite` → `mistral-small-2603` → `openrouter/free`) & Reasoning (`gemini-3.8-flash` → `openai/gpt-oss-120b` → `mistral-small-2603` → `openrouter/free`), honoring `JarvisSettings.modelPreferences` only in Manual mode.
- **Circuit Breaker (`circuit-breaker.ts`):** Redis cooldown keys `cooldown:<provider>:<model>` (`60s` 503/minute-429, `3600s` generic daily-429, exact seconds to `00:00 America/Los_Angeles` for Gemini daily quota); soft daily caps tracked under `usage:daily:<provider>:<IST YYYY-MM-DD>`.

---

## 8. Memory, Embeddings, 4-Tab Ingestion & 3-Layer Continual Adaptation

### 8.1 Locked Vector Space & Hybrid Retrieval

- **Locked Embeddings (`embedding.ts`):** Strictly `gemini-embedding-2` (768d) via direct REST (`outputDimensionality: 768`).
- **Postgres Indexes:** `idx_knowledge_embedding_hnsw` (cosine), `idx_knowledge_embedding_fts` (`to_tsvector('simple', content)`), `idx_knowledge_embedding_trgm` (`pg_trgm`).
- **Adaptive Retrieval (`rag/query-rewriter.ts` + `rag/hybrid-retriever.ts`):** Runs only when `task.needsRag === true`. Rewrites subtask (< 18 words), runs concurrent vector + lexical SQL, fuses via RRF (`K = 60`, cosine floor `0.68`, configurable `ragTopK`), and caps compressed bullets at `450` tokens.

### 8.2 Unified 4-Tab Brain Knowledge Ingestion (`rag/brain-ingest-service.ts`)

Invoked from `POST /api/admin/brain/ingest` (`<= 8 MB` file limit) for the 4-tab uploader below `/admin/brain`:

1. **Upload Files:** PDF (native Gemini 4 Hydrogen extraction), `.docx` (`mammoth.extractRawText`), and `.txt` / `.md` (`UTF-8`).
2. **Add URL:** Scrapes target web URLs cleanly via `scrapeUrlViaFirecrawl()`.
3. **Sync GitHub Repo:** Resolves `owner/repo` metadata + `README.md` via GitHub REST API (or Firecrawl fallback).
4. **Enter Text:** Direct Markdown/plain-text notes.

Each source is split by `chunkTextForRag()` into **`~800`-character** chunks with **`120`-character overlap**, embedded via `gemini-embedding-2` (768d), tagged with `title`, `sourceType` (`chat | file | url | github | resume | text`), `sourceRef`, and explicit **`isPublic`** boolean (default `false`; toggleable in Brain UI).

### 8.3 3-Layer Continual Adaptation

1. **Layer 1 — Dynamic Behavioral Rule Detection (`PersonaRule`, `rag/rule-detector.ts`):** Runs inside `after()` after chat/voice turns. Cheap regex filter (`looksLikeBehavioralRuleSignal`) skips trivial chatter; matching instructions invoke Groq `openai/gpt-oss-20b` (`reasoning_effort: "low"`) with `ruleDetectionSchema`, atomically superseding conflicting active rules (`isActive: false`, `supersededById: newId`) inside `prisma.$transaction`, and invalidating `jarvis:hot:rules:v1` + `jarvis:hot:persona:v1`.
2. **Layer 2 — Tighter Fact Superseding & Nightly Memory Compactor (`ingest-memory.ts`, `memory-compactor.ts`):**
   - `SUPERSEDE_SIMILARITY_THRESHOLD = 0.80` (lowered from `0.88`, scoped to matching `category`) ensures rephrased updates replace old numbers/states instead of duplicating Brain nodes (`DUPLICATE_SIMILARITY_THRESHOLD = 0.95` skips exact duplicates).
   - Nightly Memory Compactor (`02:30 IST`, manually runnable on `/admin/schedules`) partitions active `KnowledgeEmbedding` rows strictly by **`(category, isPublic)`**, computes pairwise vector cosine similarity, clusters connected components at `>= 0.82` (`COMPACTOR_COSINE_THRESHOLD`, max `10` clusters/run), merges each cluster losslessly via `gemini-4-hydrogen`, re-embeds via `gemini-embedding-2`, inserts the canonical record, marks cluster members `isActive = false` (`supersededById`), and logs to `CronRunLog`.
3. **Layer 3 — Explicit Agent Feedback Few-Shot Injection (`AgentFeedback`, `feedback-service.ts`):**
   - `MessageFeedbackControls` renders `👍` / `👎` + `"Correct JARVIS"` popover on assistant turns in Center, persisting `AgentFeedback` (`POST /api/admin/feedback`) tagged with the active specialist `agentName` and invalidating `jarvis:hot:feedback:<agentName>`.
   - Top recent negative corrections per `agentName` are cached (600s TTL) and prepended into that specialist's system prompt under `[RECENT USER CORRECTIONS — DO NOT REPEAT]`.

---

## 9. Voice Processing & Usage-Aware TTS Twin Routing

- **Dual-Track STT (`use-live-voice-call.ts`, `voice-service.ts`):** Chrome Web Speech API (`en-IN`, `maxAlternatives: 3`, confidence `>= 0.80` / `>= 0.88` high-stakes gate) provides `0 ms` JSON fast path; all unsupported browsers or low-clarity turns rescue seamlessly to Groq `whisper-large-v3-turbo` with `GROQ_WHISPER_DOMAIN_PROMPT`.
- **TTS Routing (`voice/tts-router.ts`, `voice/voice-twins.ts`):** Murf Falcon 2.1 (`Gordon`, `Terrell`, `Matthew`, `Natalie`, custom voices via `murf:voices:cache`) paired 1:1 with neural Edge-TTS twins (`en-GB-RyanNeural`, `en-US-ChristopherNeural`, `en-IN-PrabhatNeural`, `en-US-AriaNeural`, `en-IN-NeerjaNeural`). Enforces monthly char caps (`80%` amber, `95%` auto Edge failover), `reserveMurfForLiveCall` briefing diversion, and `300s`/`3600s` Murf cooldown circuit breaking.
- **Streaming & Off-Path Persistence:** Returns MP3 chunks (`audio/mpeg`), `Server-Timing`, and `X-Jarvis-Assistant-Reply` (up to `1,200` chars) immediately; `after()` inserts `JarvisMessage`, runs Murf Redis `INCRBY`, fact extraction, Layer 1 rule detection, and rolling summary refresh.

---

## 10. Tooling, Approval Proposals & Firecrawl MCP

### 10.1 Tool Contracts (`tool-definitions.ts`, `tool-slice.ts`)

- Preserves all 25 core JARVIS tools across `OpsAgent`, `FinanceAgent`, `ResearchAgent`, `BrainAgent`, and shared `askUser`.
- **v5 Tool Updates:** Both `setScheduleWindow` and `createReminder` require a concise **`rationale`** field explaining _why_ JARVIS created the job so `/admin/schedules` displays clear context. `briefing-dispatcher.ts` honors `isPaused` and writes `CronRunLog`.

### 10.2 Proposal Gate & Firecrawl MCP

- **Proposal Lifecycle (`proposal-repository.ts`):** SHA-256 `(kind, payloadHash)` deduplication partial index, 24h expiry, atomic single-claim `prisma.$transaction`.
- **Firecrawl Hosted MCP (`mcp/firecrawl.ts`):** Connects per cache miss (`15m` Redis `firecrawl:cache:<sha256>`) to `https://mcp.firecrawl.dev/v2/mcp`, serving `ResearchAgent`, `/admin/brain` URL ingestion, and the `08:30 IST` Career-Page Job Scout (`6,000`-char cap).

---

## 11. Domain Subsystems, Data Model & Redis Keyspace

### 11.1 PostgreSQL Schema (`prisma/schema.prisma`)

Key JARVIS + CMS tables (migrations through `20261127000000_jarvis_v5_platform`):

```mermaid
erDiagram
    ResumeDocument {
        string id PK
        int version UK
        string fileName
        string mimeType
        int fileSize
        bytes fileBytes
        json parsedJson
        string summaryText
        boolean isActive
    }
    CronRunLog {
        string id PK
        string jobKey
        string jobKind
        string status
        string summary
        int latencyMs
        datetime ranAt
    }
    PersonaConfig {
        string id PK
        int version UK
        string systemPrompt
        string changeSummary
        boolean isActive
    }
    PersonaRule {
        string id PK
        string ruleText
        string scope
        string sourceMessageId
        boolean isActive
        string supersededById
    }
    AgentFeedback {
        string id PK
        string messageId
        string agentName
        int rating
        string correction
    }
    KnowledgeEmbedding {
        string id PK
        string title
        string content
        string category
        string sourceType
        string sourceRef
        boolean isPublic
        string embeddingModel
        int dimensions
        boolean isActive
        string supersededById
        vector_768 embedding
    }
    ScheduleWindow {
        string id PK
        string name UK
        string kind
        string_array weekdays
        string startTime
        string endTime
        boolean voiceBriefing
        string rationale
        boolean isPaused
        datetime lastRunAt
        string lastRunStatus
    }
    Reminder {
        string id PK
        string title
        string message
        datetime dueAt
        string recurrence
        boolean isCompleted
        string rationale
        boolean isPaused
    }
    JobApplication {
        string id PK
        string company
        string role
        string status
        string sourceUrl
        string urlHash UK
        string atsPlatform
        string location
        string compensationText
        int matchScore
        string jdSummary
        json draftAnswersJson
        json prepKitJson
        string applyStatus
        string applyNotes
        string proofScreenshotBase64
        datetime submittedAt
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
        json systemJobStates
        json jobScoutConfig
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
        datetime voidedAt
    }
    JarvisNotification {
        string id PK
        string dedupeKey UK
        string kind
        string title
        string priority
        datetime webReadAt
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
        string provider
        string model
        int totalTokens
        int latencyMs
        int statusCode
    }
```

### 11.2 Key Domain Invariants

- **Financial Ledger (`finance-repository.ts`, `money.ts`):** All rupee figures convert to integer `amountPaise` via `Math.round(rupees * 100)`; soft-voids replace deletions; IST (`+05:30`) month boundaries.
- **Habits (`habit-repository.ts`):** Normalized IST date anchor + batched 60-day `getTodayHabitsOverview()`.
- **Tasks (`task-repository.ts`):** Categorized into `career`, `mezudion`, `fresh-pallet`, `personal`.
- **Portfolio CMS Sync (`resume-service.ts`):** Skills map into `SkillGroup` (`title`, `items`) alongside `Project` and `Experience` without blind overwrites of curated thumbnails or live links.

### 11.3 Upstash Redis Keyspace Reference

| Redis Key Pattern                         | TTL                                               | Producer / Consumer                                                                             | Fallback                                                                  |
| :---------------------------------------- | :------------------------------------------------ | :---------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ |
| `jarvis:hot:persona:v1`                   | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated by `persona-repository.ts` & `rule-detector.ts`            | Neon `PersonaConfig`                                                      |
| `jarvis:hot:profile:v1`                   | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated on profile/task/habit/finance/resume writes                | Neon `LifeGoal`, `Habit*`, `JarvisTask`, `ScheduleWindow`, `FinanceEntry` |
| `jarvis:hot:keys:v1`                      | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated by `provider-secret-service.ts`                            | Neon `ProviderSecret` + `.env`                                            |
| `jarvis:hot:settings:v1`                  | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated by `voice-settings-repository.ts`                          | Neon `JarvisSettings`                                                     |
| `jarvis:hot:rules:v1`                     | `600s` (10m)                                      | `hot-cache.ts` (`MGET`); invalidated by `persona-rules-repository.ts` / `rule-detector.ts`      | Neon `PersonaRule` (`isActive: true`)                                     |
| `jarvis:hot:feedback:<agentName>`         | `600s` (10m)                                      | `feedback-service.ts` (`shared.ts` specialist entry); invalidated on `POST /api/admin/feedback` | Neon `AgentFeedback` (`rating: -1`)                                       |
| `jarvis:public:ratelimit:<ipHash>`        | `3600s` (1h)                                      | `public-recruiter-service.ts` (`POST /api/public/ask`, max 15 req/hr)                           | Process-local sliding counter `Map`                                       |
| `jarvis:rolling:summary:v1`               | `7d`                                              | `hot-cache.ts` (`MGET`) & `rolling-summary.ts` (refreshed in `after()`)                         | Last 4 `JarvisMessage` rows                                               |
| `cooldown:<provider>:<model>`             | `60s` / `3600s` / LA midnight / `300s` (Murf 429) | `hot-cache.ts` (`MGET`), `circuit-breaker.ts`, `model-factory.ts`, `voice-service.ts`           | Process-local `Map`                                                       |
| `usage:daily:<provider>:<IST YYYY-MM-DD>` | `7d`                                              | `usage-log.ts` (`INCR`); read by `usage-repository.ts`                                          | Postgres `LlmUsageLog` fallback                                           |
| `voice:usage:murf:<IST YYYY-MM>`          | `65d`                                             | `hot-cache.ts` (`MGET`) & `tts-router.ts` (`INCRBY` in `after()`)                               | Fail-open to `0`                                                          |
| `murf:voices:cache`                       | `24h`                                             | `voice-service.ts` (`listAvailableVoices`); invalidated on Murf key change                      | Curated presets + Edge fallback                                           |
| `firecrawl:cache:<sha256>`                | `900s` (15m)                                      | `mcp/firecrawl.ts`                                                                              | Direct Firecrawl MCP call                                                 |
| `jarvis:web-reminders:v1`                 | `6h`                                              | `web-reminder-inbox.ts` (`briefing-dispatcher.ts`, `notification-repository.ts`, `CommandChat`) | Process-local `Map`                                                       |

---

## 12. Admin UI Surfaces, Telemetry & Observability

| Route                       | Component(s)                                                                                                                          | Capabilities & Data Flow                                                                                                                                                                                                                                       |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`/admin`**                | `AdminOverviewPage`, `MetricSparkline`, `ApiUsagePlate`                                                                               | 5 linked metric cards (Tasks, Habits, Debt Liquidation, Keys, API Health), range selector (`today`/`7d`/`all`), live probes (`getServiceHealth`), IST daily provider counts, Murf quota meter, Auto-mode efficiency card.                                      |
| **`/admin/resume`**         | `ResumeManager`                                                                                                                       | Drag-and-drop PDF upload (`<= 8 MB`), Gemini 4 Hydrogen extraction preview, per-item checkbox CMS diff sync (`Project`, `Experience`, `SkillGroup`), version history list, and 1-click PDF rollback.                                                           |
| **`/admin/jarvis`**         | `CommandCenter`, `CommandChat`, `LiveCallStage`, `MessageFeedbackControls`, `MobileTelemetryStrip`, `RouteTraceBadges`                | Streaming SSE chat, live/persisted LangGraph route & tool latency pills, `👍`/`👎` + `"Correct JARVIS"` feedback popover, inline `Pending Approval` cards, and Live Call drawer with **Operator \| Mock Interviewer** toggle & End Interview scorecard.        |
| **`/admin/jarvis/finance`** | `FinanceDashboard`, `CareerPipelinePanel`                                                                                             | Debt payoff progress bar, paise ledger, plus v5 Career Pipeline KPIs (`Queued`, `Approved`, `Applied`, `Interviews`), manual **Run Cloud Scout** trigger, Approve for Runner toggle, Proof Screenshot modal, and 1-click **Prep Kit** drawer.                  |
| **`/admin/brain`**          | `BrainDashboard`, `KnowledgeGraph`, `KnowledgeUploader`, `ParticleGlobe`, `PersonaManager`, `MemoryInspector`, `TestChat`, `VoiceOrb` | Interactive `d3-force`/`d3-zoom`/`d3-drag` physics graph (search, 1-hop glow, pin/unpin, slide-over node inspector), 4-tab uploader (Files/URL/GitHub/Text), Knowledge table with `isPublic` toggles, learned `PersonaRule` toggles, and Test Chat.            |
| **`/admin/schedules`**      | `SchedulesDashboard`                                                                                                                  | Telemetry strip (`Active`, `Paused`, `Sends messages`), 4 system automation cards (`QStash Tick`, `Proactive Nudges`, `02:30 IST Memory Compactor`, `08:30 IST Job Scout`), user `ScheduleWindow` + `Reminder` feed with `Pause`, `Run Now`, `Edit`, `Delete`. |
| **`/admin/settings`**       | `SettingsDashboard`, `KeysSectionTabs`, `RunnerTokenCard`                                                                             | AES-256-GCM credential tabs (AI Providers, Telegram, Upstash Redis/QStash, Integrations) plus 1-click **MacBook Job Runner** token generator & CLI setup panel (`job_runner_token`).                                                                           |
| **`/admin/preferences`**    | `PreferencesDashboard`                                                                                                                | Voice & Murf quota settings, Orchestration Mode (`auto`/`manual`), `maxParallelAgents` (1–4), `ragTopK`, Manual model overrides.                                                                                                                               |
| **`/` (Public)**            | `HeroSection`, `ContactSection`, `RecruiterAiWidget`                                                                                  | Editorial `Download Resume` CTA (`GET /api/resume`) and bottom-right `"Ask Divyesh's AI"` grounded recruiter drawer (`POST /api/public/ask`).                                                                                                                  |
| **Global Admin Shell**      | `AdminShell` (`SITE`: Overview, Projects, Experience, Skills, Resume; `SYSTEMS`: Center, Finance, Brain, Schedules, Keys, Settings)   | Fixed left rail, mobile switcher, ArcRing AI key meter (`/api/admin/keys/count`), and global Notification Center (`NotificationCenterProvider`).                                                                                                               |

---

## 13. API Routes, Server Actions & Test Suite

### 13.1 HTTP Endpoints

| Method & Route                                         | Auth Mechanism                                          | Purpose                                                                                                                                             |
| :----------------------------------------------------- | :------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/resume`                                      | Public                                                  | Streams active `ResumeDocument.fileBytes` PDF (`Cache-Control: public, max-age=3600`; `404` when unset)                                             |
| `POST /api/public/ask`                                 | Public + `15/hr` IP Redis rate limit                    | Grounded Recruiter AI (`300`-char input, `250`-token output, `isPublic = true` + published CMS only)                                                |
| `POST /api/jarvis/chat`                                | `requireAdminSession()` + `src/proxy.ts`                | Streaming SSE chat (`plan_created`, `agent_start`, `rag_retrieved`, `tool_*`, `token`, `mutated_domains`, `done`)                                   |
| `POST /api/jarvis/voice-turn`                          | `requireAdminSession()` + `src/proxy.ts`                | Web Speech JSON, Whisper rescue, Replay, or `interviewMode` -> Brain / Interview Engine -> Murf/Edge `audio/mpeg` stream                            |
| `POST /api/jarvis/interview/scorecard`                 | `requireAdminSession()` + `src/proxy.ts`                | Generates Gemini 4 Hydrogen Commute Mock Interview scorecard & persists Markdown report into `JarvisMessage`                                        |
| `GET /api/jarvis/messages/[id]`                        | `requireAdminSession()` + `src/proxy.ts`                | Fetches full `JarvisMessage` content when `X-Jarvis-Reply-Truncated: 1` (`> 1,200` chars)                                                           |
| `GET / PATCH /api/jarvis/voices`                       | `requireAdminSession()` + `src/proxy.ts`                | Lists merged Murf + Edge voices (24h cached) and updates selected voice settings                                                                    |
| `POST /api/jarvis/jobs/[id]/prep-kit`                  | `requireAdminSession()` + `src/proxy.ts`                | Generates & caches JD gaps, tailoring tips, cold DM, pitch & 5 technical Qs in `JobApplication.prepKitJson`                                         |
| `GET /api/jarvis/jobs/runner/queue`                    | `Bearer <JOB_RUNNER_TOKEN>` (`timingSafeEqual`)         | Returns `approved_to_apply` direct-career jobs, domain-filtered rejections & active resume summary/download path                                    |
| `POST /api/jarvis/jobs/runner/[id]/report`             | `Bearer <JOB_RUNNER_TOKEN>` (`timingSafeEqual`)         | Persists Stagehand outcome (`applied_auto \| needs_attention \| failed`), proof JPEG screenshot & fires Telegram alert                              |
| `GET /api/admin/resume`                                | `requireAdminSession()` + `src/proxy.ts`                | Lists uploaded `ResumeDocument` versions & active metadata                                                                                          |
| `POST /api/admin/resume/upload`                        | `requireAdminSession()` + `src/proxy.ts`                | Parses `<= 8 MB` PDF with Gemini 4 Hydrogen multimodal input & returns CMS diff preview                                                             |
| `POST /api/admin/resume/[id]/sync`                     | `requireAdminSession()` + `src/proxy.ts`                | Transactionally activates PDF, upserts selected `Project`/`Experience`/`SkillGroup`, revalidates `/` & re-embeds resume to Brain (`isPublic: true`) |
| `POST /api/admin/resume/[id]/activate`                 | `requireAdminSession()` + `src/proxy.ts`                | 1-click rollback activating a stored `ResumeDocument` version                                                                                       |
| `GET / POST / PATCH / DELETE /api/admin/schedules`     | `requireAdminSession()` + `src/proxy.ts`                | Loads telemetry/jobs/logs, creates schedules/reminders, toggles `isPaused`, edits/deletes items, and manually triggers `Run Now`                    |
| `GET / POST / PATCH / DELETE /api/admin/brain/ingest`  | `requireAdminSession()` + `src/proxy.ts`                | 4-tab RAG ingestion (Files `<= 8 MB`, URL, GitHub, Text), `isPublic` firewall toggle, `PersonaRule` toggles & chunk inspection                      |
| `POST /api/admin/feedback`                             | `requireAdminSession()` + `src/proxy.ts`                | Stores thumbs up/down + plain-English correction (`AgentFeedback`) and invalidates Redis correction cache                                           |
| `GET / POST /api/admin/jobs/scout`                     | `requireAdminSession()` + `src/proxy.ts`                | Reads/updates `jobScoutConfig` & triggers manual Career-Page Job Scout discovery run                                                                |
| `GET / POST / DELETE /api/admin/settings/runner-token` | `requireAdminSession()` + `src/proxy.ts`                | Generates, checks status of, or revokes encrypted `job_runner_token` (`jvr_...`)                                                                    |
| `POST /api/admin/voice/preview`                        | `requireAdminSession()` + `src/proxy.ts`                | Isolated preview synthesis without touching production Murf quota counters                                                                          |
| `GET /api/admin/notifications`                         | `requireAdminSession()` + `src/proxy.ts`                | Syncs due DB reminders & returns unread alerts / reminder logs                                                                                      |
| `POST / DELETE /api/admin/settings/upstash`            | `requireAdminSession()` + `src/proxy.ts`                | Saves/clears Upstash Redis/QStash secrets and registers 15m QStash webhook on HTTPS                                                                 |
| `GET /api/admin/keys/count`                            | `requireAdminSession()` + `src/proxy.ts`                | Returns `{ configuredKeysCount }` (0..4) for `AdminShell` ArcRing                                                                                   |
| `POST /api/telegram/webhook`                           | `X-Telegram-Bot-Api-Secret-Token` + `chat.id` allowlist | Handles Telegram text, voice/audio notes, and `prop:` / `opt:` / `job:` inline callbacks                                                            |
| `POST / GET /api/cron/jarvis`                          | `POST`: QStash JWT; `GET`: `CRON_SECRET` Bearer         | Evaluates 15m briefings/reminders/nudges plus `02:30 IST` Memory Compactor and `08:30 IST` Job Scout (`CronRunLog`)                                 |
| `GET /api/health`                                      | Public                                                  | Runs `SELECT 1` against Neon Postgres (`200 ok` / `503 degraded`)                                                                                   |

### 13.2 Server Action Modules

- `src/server/actions/jarvis.actions.ts`: Brain initial load, meta-prompt diff generation, persona version save/rollback, memory CRUD, Brain test chat, profile snapshot, clear chat.
- `src/server/actions/jarvis-phase2.actions.ts`: Command Center loader, proposal approve/reject, habit/task toggles & UI creation, web reminder polling/dismissal, finance & job application actions.
- `src/server/actions/notification.actions.ts`: Notification Center snapshot, mark read/all read, dismiss, manual reminder CRUD, quick task completion & habit logging.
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
- `tests/jarvis-v5-m1.test.ts` (Resume multimodal schema/diff normalization, Schedules hub & pause skips)
- `tests/jarvis-v5-m2.test.ts` (Chunking, `rule-detector`, `0.80` supersede + `(category, isPublic)` compactor, `AgentFeedback`)
- `tests/jarvis-v5-m3.test.ts` (Domain allow/block policy, canonical URL hash, Prep Kit schema, `jvr_` runner token HMAC/constant-time verification)
- `tests/jarvis-v5-m4.test.ts` (Public Recruiter AI privacy firewall, prompt-injection safety, IP rate limiter 16th-request 429, Commute Mock Interview `< 55`w cadence & scorecard schema)

---

## JARVIS v6 Extension: Backblaze B2 Storage, Inngest Single-Deploy & Living Self-Training Vault

- **Storage Offload:** `src/server/jarvis/storage/b2-secret-service.ts` + `b2-client.ts` offload heavy binary blobs (`resumes/v{N}/`, `brain-docs/{docGroupId}/`, `job-proofs/{jobId}/`, `training/snapshots/v{N}/` & `latest/`) to private Backblaze B2 S3 storage with zero per-object ACL overrides and seamless Neon fallback (`fileBytes`, `proofScreenshotBase64`).
- **2-Engine Execution Router:** `src/server/jarvis/jobs/execution-router.ts` keeps Upstash QStash (`*/15`) for lightweight ticks/briefings/reminders and routes multi-step workflows (`src/inngest/functions/*` served via `/api/inngest`) to Inngest with `jobs:usage:inngest:<IST YYYY-MM>` monthly step tracking and automatic failover at `42,500` steps (85%).
- **Living Self-Training Vault:** `src/server/jarvis/rag/training-compiler.ts` + `dossier-cache.ts` compile `jarvis-master-dossier.md` (`jarvis:hot:dossier:v1`, `1800s` TTL), ChatML SFT, and DPO JSONL datasets with `redactSecrets()` enforcement and optional external financial sanitization (`sanitizeDossierForExternalExport`).
