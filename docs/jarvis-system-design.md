# J.A.R.V.I.S. — Complete End-to-End System Design & Technical Specification

> **Current system (16 Dec 2026):** [§22](#22-current-product-how-every-feature-works) is how the running product works. Sections 1–21 are the design lineage through v15. When they disagree with §22, §22 wins.
>
> **Lineage covered below:** Next.js 16 portfolio plus the JARVIS generations through v15 (Glass-Box browser, approvals, SaaS RLS, two-host trust split, ARMS Command Center, Tier-1 reads, Gemini Live, Kokoro, wiki compiler, Obsidian plugin, HQ terminal). Those generations are historical snapshots. The live stack is one FastAPI process on `api:8000`, the Neural Core orchestrator, and the JARVIS routes under `src/app/(jarvis)`. Production host map: [two-host-production-layout.md](./two-host-production-layout.md).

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
   - [5.5 Scheduled Cron, 2-Engine Router (`QStash + Inngest`), Compactor, Self-Trainer & Job Scout](#55-scheduled-cron-2-engine-router-qstash--inngest-compactor-self-trainer--job-scout)
   - [5.6 Public Recruiter AI (`/api/public/ask`) & Resume PDF Download (`GET /api/resume`)](#56-public-recruiter-ai-apipublicask--resume-pdf-download-get-apiresume)
   - [5.7 Multimodal Resume Auto-Sync (`/admin/resume`) & B2 Offload](#57-multimodal-resume-auto-sync-adminresume--b2-offload)
   - [5.8 Career-Page Job Scout & Isolated Local MacBook Stagehand Runner](#58-career-page-job-scout--isolated-local-macbook-stagehand-runner)
   - [5.9 Living Self-Training Vault & Dossier Injection](#59-living-self-training-vault--dossier-injection)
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
12. [Admin UI Surfaces, `/admin/chat` & `/admin/usage` Observability](#12-admin-ui-surfaces-telemetry--observability)
13. [API Routes, Server Actions & Test Suite](#13-api-routes-server-actions--test-suite)
14. [JARVIS v9.1 Addendum A](#14-jarvis-v91-addendum-a)
15. [JARVIS v11 Sovereign Self-Hosted Architecture (`0001_jarvis_v11_additive`)](#16-jarvis-v11-sovereign-self-hosted-architecture-0001_jarvis_v11_additive)
16. [JARVIS v11.1 Google SSO Gate, AI Onboarding & UI/API Contract Parity](#17-jarvis-v111-google-sso-gate-ai-onboarding--uiapi-contract-parity)
17. [JARVIS v12 Commercial SaaS, Glass-Box & Live Browser OS (M1–M5)](#18-jarvis-v12-commercial-saas-glass-box--live-browser-os-m1m5)
18. [JARVIS v13 Three-Plane Isolation, Owner HQ & Multi-Tenant Telegram](#19-jarvis-v13-three-plane-isolation-owner-hq--multi-tenant-telegram)
19. [JARVIS v14 Dual-Plane ARMS Command Center](#20-jarvis-v14-dual-plane-arms-command-center)
20. [JARVIS v15 Flagship Agentic OS](#21-jarvis-v15-flagship-agentic-os)
21. [Current product: how every feature works](#22-current-product-how-every-feature-works)

---

## 1. System Overview & Deployment Topology

JARVIS is an authenticated personal operations, career automation, and strategic co-pilot embedded in the Admin Command Deck (`/admin/*`, `/api/jarvis/*`, `/api/admin/*`) alongside signed webhooks (`/api/telegram/webhook`, `/api/cron/jarvis`, `/api/inngest`), plus two strictly sandboxed public endpoints (`GET /api/resume`, `POST /api/public/ask`) serving the public `/` portfolio.

### Core Design Principles

1. **Zero Hardcoded Personal Data:** `default-persona.ts` and `categories.ts` store only structural behavior and enums. Personal financial targets, habits, and schedule blocks exist only when explicitly supplied by the user (`LifeGoal`, `HabitDefinition`, `ScheduleWindow`).
2. **Public vs. Private Data Firewall:** Private personal memory (`isPublic: false`), financial ledger entries, habits, tasks, reminders, compiled Dossier/SFT/DPO training datasets, and `PersonaRule` items remain inaccessible to unauthenticated visitors. Public `/` endpoints (`GET /api/resume`, `POST /api/public/ask`) can read _only_ published portfolio CMS tables (`Project`, `Experience`, `SkillGroup`), active `ResumeDocument.summaryText` / PDF stream (Backblaze B2 or `fileBytes`), and `KnowledgeEmbedding` rows explicitly tagged `isPublic = true`.
3. **Financial & Schedule Safety:** Financial mutations (`logExpense`, `logLoanPayment`, `voidFinanceEntry`, `resetLoanPayments`) and overwrites of existing goals/schedules queue a deduplicated `JarvisProposal` (24h TTL) requiring explicit user confirmation. Schedules carry plain-English `rationale` text and can be paused immediately in DB via `/admin/schedules`.
4. **Dual Orchestration Architecture & 2-Engine Background Pipelines:** Conversational turns run either **Auto** mode (LangGraph `StateGraph` with a 0ms pre-router, Groq 20B structured planner, parallel specialist `Send()` fan-out, conditional synthesizer bypass, and `[COMPILED MASTER DOSSIER]` prefix injection for high-context agents) or **Manual** mode. Background pipelines pair **Upstash QStash** (`*/15` `/api/cron/jarvis`) with single-deploy **Inngest** (`/api/inngest`) through `dispatchJarvisJob()`, failing over inline at `>= 85%` (`42,500 / 50,000` steps).
5. **Vercel Hobby Bundle Isolation, Binary Offload & Latency Engineering:**
   - **Compute Region:** Vercel Serverless Functions pinned to Singapore (`"regions": ["sin1"]` in `vercel.json`), with `export const maxDuration = 60` across long-running JARVIS, Inngest, resume, ingest, scout, schedule, webhook, and cron endpoints.
   - **Strict Local Browser Isolation:** Local Chrome ATS automation (`@browserbasehq/stagehand ^4.4.0`) lives strictly in the standalone workspace-excluded package `scripts/job-runner/` (`tsconfig.json` excludes `"scripts/job-runner"`), preserving Vercel Hobby's 250 MB uncompressed serverless limit.
   - **Private Object Storage & Dual-Read Fallback:** Backblaze B2 S3 storage (`src/server/jarvis/storage/`) offloads heavy binaries (`resumes/v{N}/`, `brain-docs/{docGroupId}/`, `job-proofs/{jobId}/`, `training/`) with zero per-object ACL headers and seamless Neon `fileBytes` / `proofScreenshotBase64` fallback.
   - **Database & Cache Colocation:** Neon PostgreSQL (`aws-ap-southeast-1` Singapore) accessed via `@prisma/adapter-pg` + `pg.Pool` (`max: 5` on Vercel, `max: 20` locally in `src/server/db/pg-pool.ts`), colocated with Singapore Upstash Redis for single-`MGET` hot context (`~5–15 ms`) and `jarvis:hot:dossier:v1`.
   - **Deferred `after()` Work:** Heavy non-critical writes—pgvector fact extraction, Layer 1 `PersonaRule` detection (`rule-detector.ts`), rolling summary refresh, `LlmUsageLog` persistence, Redis daily counters, Murf `INCRBY`, Brain resume re-embedding, and voice-turn `JarvisMessage` inserts (`<= 1,200` chars)—execute inside Next.js `after()`.

---

## 2. Technology Stack Inventory

| Layer                          | Technologies & Versions (`package.json`)                                                                                                                                                                                                                                                                                                                                                                                           | Exact Role in JARVIS                                                                                                                                                                                                                                                                                                                                                                  |
| :----------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Framework & UI**             | `next` (`16.4.6`), `react` (`19.3.0`), `typescript` (`^5`), `tailwindcss` (`4.3.3` via `@tailwindcss/turbopack`), `lucide-react` (`^1.78.0`), `@radix-ui/react-dialog`, `@radix-ui/react-tabs`, `@radix-ui/react-switch`, `@radix-ui/react-slot`                                                                                                                                                                                   | App Router, Server Components, Server Actions, SSE route handlers, `after()`, Admin Command Deck UI, native `<dialog>` drawers                                                                                                                                                                                                                                                        |
| **Knowledge Graph & Parsing**  | `d3-force` (`^3.0.1`), `d3-zoom` (`^3.0.1`), `d3-drag` (`^3.0.1`), `d3-selection` (`^3.0.1`), `@types/d3-*`, `mammoth` (`^1.13.0`)                                                                                                                                                                                                                                                                                                 | Force-directed Brain physics graph (zoom/pan, drag-to-pin, 1-hop glow, collision avoidance) and `.docx` plain-text extraction for Brain RAG ingestion                                                                                                                                                                                                                                 |
| **Orchestration & AI SDKs**    | `@langchain/langgraph` (`~1.7.5`), `@langchain/core` (`^1.5.1`), `langchain` (`^1.6.8`), `@langchain/google-genai` (`~2.3.7`), `@langchain/openai` (`^1.8.5`), `openai` (`^7.63.0`)                                                                                                                                                                                                                                                | Auto mode `StateGraph` (`Send()` parallel fan-out, `.withFallbacks()`, structured outputs, tool binding); Manual mode OpenAI SDK cascade                                                                                                                                                                                                                                              |
| **LLM Providers**              | **Groq** (`qwen/qwen3.8-27b` non-reasoning `voice` #1, `llama-3.1-8b-instant` `voice` #2, clamped `openai/gpt-oss-20b` & `openai/gpt-oss-120b`), **Google Gemini** (`gemini-4-hydrogen`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`), **Mistral** (`mistral-small-2603`), **OpenRouter** (`google/gemma-4-31b-it:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`, `openrouter/free`) | Multi-provider specialist execution with `RoutedFallbackRunnable` streaming failover, 85% quota rotation & `rankBalancedCandidates()` load balancing, `WRITE_SAFE_MODELS` gating, non-strict OpenAI-compat schema normalization (`strict: false`), multimodal resume PDF parsing, rule detection, memory compaction, training compiler (`xhigh`), job scoring, prep kits & interviews |
| **Embeddings & Search**        | **Gemini Embedding REST** (`gemini-embedding-2`, 768d), **PostgreSQL** `pgvector` (HNSW cosine) + `pg_trgm` + `tsvector` (`'simple'`)                                                                                                                                                                                                                                                                                              | Locked 768d vector space + Hybrid Reciprocal Rank Fusion (RRF) + `isPublic` public/private partition queries                                                                                                                                                                                                                                                                          |
| **Voice (STT & TTS)**          | Browser Web Speech API (`SpeechRecognition`, `en-IN`, `maxAlternatives: 3`) + **Groq Whisper** (`whisper-large-v3-turbo` with domain prompt), **Murf Falcon 2.1** (`falcon-2.1`, MP3 24kHz), `msedge-tts` (`^2.1.1`)                                                                                                                                                                                                               | Dual-track low-latency speech recognition + confidence/clarity rescue, streaming neural TTS, keyless Edge-TTS twin failover & Commute Mock Interview voice                                                                                                                                                                                                                            |
| **External Tools (MCP)**       | `@modelcontextprotocol/sdk` (`^1.32.2`) + **Firecrawl Hosted MCP** (`https://mcp.firecrawl.dev/v2/mcp`)                                                                                                                                                                                                                                                                                                                            | Short-lived Streamable HTTP MCP client for `webSearch` (`firecrawl_search`), `scrapeUrl` (`firecrawl_scrape`), URL ingestion & daily Job Scout discovery                                                                                                                                                                                                                              |
| **Database & ORM**             | `@prisma/client` (`7.10.1`), `@prisma/adapter-pg` (`^7.10.1`), `pg` (`^8.23.1`), Neon PostgreSQL                                                                                                                                                                                                                                                                                                                                   | Ledger, proposals, tasks, habits, goals, schedules, reminders, notifications, secrets, telemetry, `ResumeDocument`, `CronRunLog`, `PersonaRule`, `AgentFeedback`, `TrainingArtifact`                                                                                                                                                                                                  |
| **Object Storage (S3)**        | `@aws-sdk/client-s3` (`^3.1178.0`), `@aws-sdk/s3-request-presigner` (`^3.1178.0`) — **Backblaze B2** S3 API                                                                                                                                                                                                                                                                                                                        | Private bucket offload for resumes, Brain source uploads, runner confirmation JPEGs, and Self-Training snapshots (zero ACL headers; Neon dual-read fallback)                                                                                                                                                                                                                          |
| **Cache, Cron & Durable Jobs** | `@upstash/redis` (`^1.41.1`), `@upstash/qstash` (`^2.13.0`), `inngest` (`^4.27.0`)                                                                                                                                                                                                                                                                                                                                                 | Hot context `MGET`, `jarvis:hot:dossier:v1`, circuit-breaker cooldowns, Inngest 50k/mo step counter, 15m QStash ticks, single-deploy step-memoized pipelines                                                                                                                                                                                                                          |
| **Messaging**                  | **Telegram Bot API** (HTTPS REST `fetch`)                                                                                                                                                                                                                                                                                                                                                                                          | Bidirectional text & voice bot, inline proposal/choice/job-queue buttons, webhook secret verification                                                                                                                                                                                                                                                                                 |
| **Auth, Crypto & Validation**  | `jose` (`^6.2.18`), `node:crypto` (AES-256-GCM, SHA-256, `timingSafeEqual`), `zod` (`^4.6.7`)                                                                                                                                                                                                                                                                                                                                      | HS256 JWT admin sessions, encrypted `ProviderSecret` (AI, Telegram, Upstash, Integrations, Runner, B2, Inngest), strict schema validation                                                                                                                                                                                                                                             |
| **3D / Audio Visuals**         | `three` (`^0.187.0`), Web Audio API (`AudioContext`, `AnalyserNode`, `MediaRecorder`, `MediaSource`)                                                                                                                                                                                                                                                                                                                               | Client-only Brain particle globe & VoiceOrb WebGL sphere, real-time RMS VAD & streaming MP3 playback                                                                                                                                                                                                                                                                                  |
| **Isolated Local Runner**      | `scripts/job-runner/`: `@browserbasehq/stagehand` (`^4.4.0`), `zod` (`^4.6.6`), `tsx` (`^4.19.0`) + Local macOS Chrome                                                                                                                                                                                                                                                                                                             | Standalone local CLI (`pnpm jarvis:apply`) for direct ATS/career form filling, PDF upload & CAPTCHA-safe proof capture                                                                                                                                                                                                                                                                |

---

## 3. High-Level System Architecture

```mermaid
flowchart TD
    subgraph PublicSurface["Public Portfolio (/) & Sandboxed Endpoints"]
        Portfolio["Hero & Contact Download Resume CTA"]
        RecruiterUi["RecruiterAiWidget (/ Floating Drawer)"]
        PubAskApi["POST /api/public/ask (15/hr IP Cap + 250t)"]
        PubResumeApi["GET /api/resume (B2 Stream or Neon Fallback)"]
    end

    subgraph Channels["Authenticated Admin Channels & Automated Triggers"]
        WebChat["CommandChatV9 (/admin/chat: Monochrome SSE + Inline Retry; /admin/jarvis redirects)"]
        UsageAdmin["Usage & Errors (/admin/usage: AI vs Infra + Quotas + TurnFailure)"]
        LiveCall["Live Call / Voice Orb (Operator | Mock Interviewer)"]
        BrainAdmin["Brain Studio (/admin/brain: Training Vault, Failures Inbox, D3 Graph, 4-Tab Uploader)"]
        ResumeAdmin["Resume Studio (/admin/resume: B2 Upload & Safe CMS Diff)"]
        SchedulesAdmin["Schedules Hub (/admin/schedules: Engine Meter, System Jobs, Run Now)"]
        SettingsAdmin["Keys & Logins (/admin/settings + /admin/settings/browser-logins 24h Session Vault)"]
        TgBot["Telegram Bot (Text, Voice, prop:/opt:/job: Buttons)"]
        QStash["Upstash QStash (*/15 Cron POST) / Manual GET"]
        LocalRunner["Local MacBook CLI (pnpm jarvis:apply, Stagehand Chrome)"]
    end

    subgraph Guard["Auth, Security & Pre-Processing"]
        Proxy["src/proxy.ts + requireAdminSession (Cookie JWT or Bearer Runner Pass-Through)"]
        RunnerAuth["timingSafeEqual(Bearer JOB_RUNNER_TOKEN) + domain-policy.ts"]
        TgVerify["X-Telegram-Bot-Api-Secret-Token + Chat ID Allowlist"]
        CronVerify["QStash Receiver JWT Verify / CRON_SECRET"]
        InngestServe["POST/GET/PUT /api/inngest (Signing Key Verify + DB Hydration)"]
        Whisper["Dual-Track STT: Web Speech Gate / Groq Whisper Rescue"]
        Redact["redactSecrets() Filter"]
    end

    subgraph Core["JARVIS Brain Orchestrator (chat-service.ts)"]
        HotCache["loadJarvisTurnHotContext() + getCachedMasterDossier()"]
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
        Agents["VoiceAgent | OpsAgent | FinanceAgent | ResearchAgent | BrainAgent | StrategyAgent"]
        RAG["Query Rewriter + NeonHybridRetriever (pgvector + FTS/trgm RRF)"]
        Synth["Synthesizer (Skipped on 1-task turns)"]
    end

    subgraph Infra["Routing, Storage & 2-Engine Background Pipelines"]
        ModelFactory["RoutedFallbackRunnable + quota-rotator (85%) + WRITE_SAFE_MODELS + CircuitBreaker"]
        TtsRouter["tts-router.ts (Murf Falcon 2.1 vs Paired Edge-TTS Twin)"]
        Firecrawl["Firecrawl Streamable HTTP MCP (15m Redis Cache)"]
        ExecRouter["dispatchJarvisJob() (QStash 15m | Inngest >=85% Inline Failover)"]
        InngestFns["Inngest Steps (job-scout | memory-compactor | brain-ingest | self-trainer | browser-apply | login-health)"]
        B2[("Backblaze B2 Private S3 (Resumes, Brain Docs, Proofs, Training)")]
        Neon[("Neon PostgreSQL (Prisma 7 + pgvector + pg_trgm + TrainingArtifact + TurnFailure + SessionVault)")]
        Redis[("Upstash Redis (Hot Cache, StateSnapshot, Dossier, LiveURL, Quotas)")]
        AfterHook["Next.js after() (Fact Extraction [0.80], PersonaRule Detector, Rolling Summary)"]
    end

    Portfolio --> PubResumeApi --> B2
    PubResumeApi -.->|"Legacy Fallback"| Neon
    RecruiterUi --> PubAskApi --> Redis
    PubAskApi -->|"isPublic = true + Published CMS Only"| Neon

    WebChat --> Proxy --> Redact --> HotCache
    LiveCall -->|"Operator Mode"| Proxy --> Whisper --> HotCache
    LiveCall -->|"Mock Interviewer"| InterviewSvc --> TtsRouter
    BrainAdmin --> Proxy --> Neon
    BrainAdmin -->|"Async File Archive/Ingest"| ExecRouter
    ResumeAdmin --> Proxy --> B2
    ResumeAdmin -->|"Post-Sync Self-Trainer"| ExecRouter
    SchedulesAdmin --> Proxy --> ExecRouter
    SettingsAdmin --> Proxy --> Neon
    LocalRunner -->|"Bearer jvr_..."| Proxy --> RunnerAuth --> Neon
    RunnerAuth -->|"Proof JPEG"| B2

    TgBot --> TgVerify
    TgVerify -->|"Voice/Audio"| Whisper --> HotCache
    TgVerify -->|"Text / opt:"| HotCache
    TgVerify -->|"prop: / job:"| Neon

    QStash --> CronVerify --> ExecRouter
    ExecRouter -->|"02:30 / 03:00 / 08:30 / Ingest"| InngestServe --> InngestFns
    InngestFns --> Neon
    InngestFns --> B2
    InngestFns --> Redis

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
    2. `/api/jarvis/jobs/runner/*` and `/api/jarvis/browser/worker/*` when an `Authorization: Bearer ...` header is present, allowing `scripts/job-runner/` (`pnpm jarvis:apply` and `pnpm jarvis:worker`) to authenticate without a browser cookie. The route handler validates the token via `verifyJobRunnerBearerToken()` (`crypto.timingSafeEqual` against the decrypted `job_runner_token` secret in `ProviderSecret`).
- **Defense in Depth:** Every Admin Server Action and `/api/admin/*` or `/api/jarvis/*` handler explicitly invokes `requireAdminSession()` (or `verifyJobRunnerBearerToken()` for runner endpoints) before touching Postgres, B2, or Redis.
- **Public & Native-Signature Exemptions:** `/`, `GET /api/resume`, `POST /api/public/ask`, `GET /api/health`, `/api/telegram/webhook`, `/api/cron/jarvis`, and **`/api/inngest`** sit strictly outside the proxy session wall and enforce their own route-specific authentication, cryptographic signature verification, or rate-limit firewalls.

### 4.2 External Webhook, Inngest & Cron Authentication

- **Telegram Webhook (`src/server/jarvis/telegram-webhook.ts`):** Constant-time validation (`crypto.timingSafeEqual`) of `X-Telegram-Bot-Api-Secret-Token` against stored `telegram_webhook`, plus strict `chat.id` allowlisting (`telegram_chat`). Supports `prop:approve:<id>`, `prop:reject:<id>`, `opt:<msgId>:<idx>`, and `job:approve:<id>` / `job:skip:<id>`.
- **Inngest Webhook (`src/app/api/inngest/route.ts`):** Native Inngest SDK signature verification (`INNGEST_SIGNING_KEY` and optional `INNGEST_SIGNING_KEY_FALLBACK`). Hydrated lazily per request via `resolveInngestConfigCached()` (`inngest-secret-service.ts`), syncing `inngest.setEnvVars()` and runtime `client.options` with fingerprint-cached `serve()` handlers so database secrets always take precedence over stale `.env` values.
- **Cron Dispatcher (`src/app/api/cron/jarvis/route.ts`):**
  - `POST` (Upstash QStash): Verifies the `upstash-signature` JWT via `@upstash/qstash` `Receiver.verify()` (`src/server/jarvis/qstash-verify.ts`).
  - `GET` (Manual): Verifies `Authorization: Bearer <CRON_SECRET>`.
  - Evaluates IST system time (`Asia/Kolkata`) on untargeted ticks to dispatch `02:30–02:44 IST` Nightly Memory Compactor, `03:00–03:14 IST` Living Self-Training Compiler, and `08:30–08:44 IST` Daily Career-Page Job Scout via `dispatchJarvisJob()`, logging every tick (`ok | skipped | error`) and engine (`qstash | inngest | manual`) to `CronRunLog`.

### 4.3 Secrets at Rest (`ProviderSecret` + AES-256-GCM)

Managed on `/admin/settings` and stored in `ProviderSecret` via `src/server/crypto/provider-encryption.ts` (`SHA-256(AUTH_SECRET)` key, fresh 12-byte IV per write, `aes-256-gcm` ciphertext + `authTag` + `lastFour` display mask). Isolated services keep hot LLM keys compact:

- **AI Providers (`CachedProviderKeys`):** `groq`, `gemini`, `mistral`, `openrouter`
- **Telegram (`ProviderSecret`):** `telegram_bot`, `telegram_chat`, `telegram_webhook`
- **Upstash (`ProviderSecret`):** `upstash_redis_url`, `upstash_redis_token`, `qstash_url`, `qstash_token`, `qstash_current_signing_key`, `qstash_next_signing_key`
- **Integrations (`CachedProviderKeys`):** `murf`, `firecrawl`
- **Local MacBook Job Runner (`runner-token-service.ts`):** `job_runner_token` (`jvr_<hex>`, `/api/admin/settings/runner-token`)
- **Backblaze B2 Object Storage (`b2-secret-service.ts`):** `b2_endpoint`, `b2_region`, `b2_bucket`, `b2_key_id`, `b2_app_key` (`/api/admin/settings/b2`, DB > `.env` fallback)
- **Inngest Durable Pipelines (`inngest-secret-service.ts`):** `inngest_event_key`, `inngest_signing_key`, `inngest_signing_key_fallback`, `inngest_dev` (`/api/admin/settings/inngest`, DB > `.env` fallback, 60s cache + invalidation)
- **Browserless (`browserless-secret-service.ts`):** `browserless_token`, `browserless_proxy` (`/api/admin/settings/browserless`, DB > `BROWSERLESS_TOKEN` / `BROWSERLESS_PROXY_URL`). Excluded from `AI_PROVIDERS` and `CachedProviderKeys`.
- **Google Places (`places-secret-service.ts`):** `google_places_api_key` (`/api/admin/settings/places`, DB > `GOOGLE_PLACES_API_KEY`). Same exclusion. OAuth reuses the Google refresh token and is not a second secret row.

### 4.4 Outbound Secret Redaction (`redaction.ts` & `training-compiler.ts`)

Scrubs `Bearer <token>`, `sk-...`, `sk-or-v1-...`, `gsk_...`, `AIzaSy...`, `sk-ant-...`, `ghp_...`, `github_pat_...`, Postgres/Redis connection URIs (`postgres://...`, `postgresql://...`, `rediss?://...`), secret key-value assignments, OTP patterns, and any `browserless.io` URL (replaced with `[REDACTED_LIVE_URL]`) before sending prompts to external LLMs, saving Redis rolling summaries, or writing `TrainingArtifact` Dossier/SFT/DPO datasets. Browser session field summaries pass through `omitBrowserSecrets()` before they are stored.

### 4.5 Public Privacy Firewall & Job Domain Blocklist

- **Recruiter Privacy Firewall (`src/server/jarvis/public-recruiter-service.ts`):**
  - `loadStrictPublicContext()` queries _exclusively_ published CMS rows (`Project`, `Experience`, `SkillGroup` with `isPublished: true`), active `ResumeDocument.summaryText`, and `KnowledgeEmbedding` chunks filtering `WHERE "isActive" = true AND "isPublic" = true`.
  - Nightly Memory Compactor (`memory-compactor.ts`) strictly partitions clustering by `(category, isPublic)` so private facts can never merge into a public vector.
  - Compiled Dossier (`TrainingArtifact`) and raw JSONL exports stay strictly behind admin auth; optional `?sanitized=1` downloads additionally scrub ₹ / INR / paise / salary / loan figures via `sanitizeDossierForExternalExport()`.
  - Per-IP sliding counter (`jarvis:public:ratelimit:<ipHash>`, hashed with `AUTH_SECRET` salt) caps visitors at **15 questions/hour**, `PUBLIC_ASK_MAX_CHARS = 300`, and `PUBLIC_ASK_MAX_OUTPUT_TOKENS = 250`.
- **Job Aggregator Blocklist (`src/server/jarvis/jobs/domain-policy.ts` + `scripts/job-runner/src/domain-guard.ts`):** Rejects all hostnames/subdomains matching `linkedin.com`, `naukri.com`, `apna.co`, `indeed.com`, `glassdoor.com`, and `internshala.com`, admitting only direct company `/careers` / `/jobs` URLs and clean ATS domains (`greenhouse`, `lever`, `ashby`, `smartrecruiters`, `workday`, `wellfound`, `instahyre`, `workatastartup`).

---

## 5. End-to-End Request & Response Pipelines

### 5.1 Website Text Chat (Streaming SSE)

**Path:** `CommandChatV9` (`src/components/admin/chat/CommandChatV9.tsx` mounted at `/admin/chat`; `/admin/jarvis` redirects here) → `POST /api/jarvis/chat` (`src/app/api/jarvis/chat/route.ts`, `ROUTE_DEADLINE_MS = 52_000`) → `streamChatSubmission()` (`src/server/jarvis/chat-service.ts`)

1. `requireAdminSession()` + `chatStreamRequestSchema` + `redactSecrets()`.
2. `prepareChatTurn()` fetches last 10 `JarvisMessage` rows, pending `JarvisProposal`s, singleton `JarvisSettings`, `StateSnapshot` (`jarvis:state:v1`), and executes `loadJarvisTurnHotContext()` (one Singapore Redis `MGET` loading `persona`, `profile`, `keys`, `settings`, `rules`, `rollingSummary`, Murf usage/cooldown, and routed cooldown keys).
3. Executes the deterministic 1-proposal approval gate intercept (when not answering an open `askUser`) or runs `runAutoModeTurn()` / `executeToolLoop()`, streaming SSE events (`plan_created`, `agent_start`, `rag_retrieved`, `tool_start`, `tool_done`, `agent_done`, `token`, `mutated_domains`, `done`, `error`). Enforces a `52_000ms` route abort deadline and a bounded (`2000ms`) `usagePromises` flush before closing SSE alongside `after()`, logging route-level and pre-candidate router failures (`NoWriteSafeModelError`, `LlmRouterError`) into `LlmUsageLog` and `TurnFailure`.
4. Persists `JarvisMessage` rows (`metadata.route`, `metadata.question`) and runs `after()` background tasks:
   - `runDeferredFactExtraction()` (pgvector durability check, `hasTypedStateHome` hygiene filter, `0.80` same-category supersede)
   - `detectAndPersistPersonaRule()` (`rule-detector.ts`, Layer 1 continual adaptation)
   - `refreshRollingSummaryInAfter()` (`jarvis:rolling:summary:v1`)
   - Telemetry flush (`LlmUsageLog`, Redis provider daily counts, `quota-rotator` counters)
5. Assistant bubbles render monochrome `RouteTraceBadges` alongside `MessageFeedbackControls` (`👍` / `👎` + `"Correct JARVIS"` Layer 3 correction flow); dropped/empty/failed streams render an inline assistant error/fallback card with a clickable `retry_turn` (`Retry`) chip.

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

### 5.5 Scheduled Cron, 2-Engine Router (`QStash + Inngest`), Compactor, Self-Trainer & Job Scout

**Path:** Upstash QStash (`*/15 * * * *`) → `POST /api/cron/jarvis` (or `GET` with `CRON_SECRET`) → `executeCronDispatcher()` + `dispatchJarvisJob()` (`src/server/jarvis/jobs/execution-router.ts`) → Inngest (`/api/inngest`) or inline failover

All clock math uses `Asia/Kolkata`:

1. **Stage 1 — `ScheduleWindow` Briefings (`briefing-dispatcher.ts`):** Skips rows where `isPaused === true` (recording `CronRunLog` `"skipped"`), evaluates matching windows within `[startTime, startTime + 15m)`, enforces daily idempotency via `BriefingDispatch`, updates `ScheduleWindow.lastRunAt` / `lastRunStatus`, and logs to `CronRunLog` (`window:<id>`, `engine: "qstash"`).
2. **Stage 2 — Due `Reminder` Processing:** Skips `isPaused === true` rows, publishes to `jarvis:web-reminders:v1` + `JarvisNotification` + Telegram, advances recurring reminders _only_ on delivery confirmation, and writes `CronRunLog` (`reminder:<id>`).
3. **Stage 3 — Proactive AI Nudges (`proactive-nudge-service.ts`):** Checks `systemJobStates.proactiveNudgesPaused` first (logs `"skipped"` when paused), otherwise batches eligible pending tasks/unlogged habits through `CronNudgeAgent` (`ops` profile) and delivers Web + Telegram alerts.
4. **System Tick Log & Scheduled Inngest Triggers (`/api/cron/jarvis` + `execution-router.ts`):**
   - Writes `system:qstash_tick` (`engine: "qstash"`) to `CronRunLog` on every tick (`qstash_tick` never leaves QStash).
   - Evaluates IST windows (`02:30–02:44` `memory_compactor`, `03:00–03:14` `self_trainer`, `08:30–08:44` `job_scout`), honors `systemJobStates.*Paused`, and dispatches via `dispatchJarvisJob()` in `<50 ms` so `/api/cron/jarvis` returns `200 OK` without Vercel 60s timeout risk.
   - `dispatchJarvisJob()` hydrates Inngest keys from DB (`resolveInngestConfigCached()`) + increments monthly steps in `jobs:usage:inngest:<IST YYYY-MM>` (`65d` TTL). If Inngest is unconfigured, send fails, or usage reaches `>= 85%` (`42,500 / 50,000`), it automatically fails over to a bounded inline run (`engine: "qstash" | "manual"`).
   - Step-memoized functions in `src/inngest/functions/*`: `job-scout.ts` (`jarvis/jobs.scout`, step-per-candidate JD scoring), `memory-compactor.ts` (`jarvis/brain.compact`, step-per-cluster compaction), `brain-ingest.ts` (`jarvis/brain.ingest`, batched chunk embedding from B2/URL/GitHub), and `self-trainer.ts` (`jarvis/training.compile`).
5. **Schedules Hub Controls (`/admin/schedules` & `/api/admin/schedules`):** Displays telemetry (`Active`, `Paused`, `Sends messages`), **Execution Engines Meter** (QStash pulse count + Inngest monthly step progress bar), engine badges (`QStash | Inngest | Manual`), all **5 system jobs** (`QStash Tick`, `Proactive Nudges`, `02:30 IST Memory Compactor`, `03:00 IST Living Self-Training Compiler`, `08:30 IST Job Scout`) plus user `ScheduleWindow` and `Reminder` entries with plain-English `rationale`, `Pause / Resume`, inline `Edit`/`Delete`, and 1-click `Run Now`.

---

### 5.6 Public Recruiter AI (`/api/public/ask`) & Resume PDF Download (`GET /api/resume`)

- **`GET /api/resume` (`src/app/api/resume/route.ts`):** Calls `await connection()`, loads active `ResumeDocument` (`isActive: true`), streams PDF from Backblaze B2 (`b2ObjectKey` via `getB2ObjectBytes()`, falling back seamlessly to Neon `fileBytes`) with `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="Divyesh-Bakaraniya-Resume.pdf"`, and `Cache-Control: public, s-maxage=3600` (returns `404` JSON if none uploaded). Portfolio `HeroSection` & `ContactSection` display a matching `Download Resume` CTA only when `hasActiveResumePublished()` returns true.
- **`POST /api/public/ask` (`src/app/api/public/ask/route.ts`):**
  1. Hashes client IP with `AUTH_SECRET` salt and increments `jarvis:public:ratelimit:<ipHash>` (3600s TTL; HTTP `429` on the 16th request within an hour).
  2. Validates `question` (`2..300` chars) via Zod.
  3. Runs `loadStrictPublicContext()` (published `Project`/`Experience`/`SkillGroup`, active `ResumeDocument.summaryText`, vector search over `KnowledgeEmbedding` restricted strictly to `isActive = true AND isPublic = true`).
  4. Prompts Groq `openai/gpt-oss-20b` (`reasoning_effort: "low"`, `max_tokens: 250`, falling back to `gemini-4-hydrogen`) and returns JSON `{ answer, provider, hasResumePdf, remaining }` to `RecruiterAiWidget` (`/` floating bottom-right drawer).

---

### 5.7 Multimodal Resume Auto-Sync (`/admin/resume`) & B2 Offload

**Path:** `ResumeManager` (`src/components/admin/resume/resume-manager.tsx`) → `/api/admin/resume/*` → `src/server/jarvis/resume/resume-service.ts`

1. **`POST /api/admin/resume/upload`:** Validates PDF `<= 8 MB`, converts bytes to Base64, sends Gemini native PDF `inlineData` (`mimeType: "application/pdf"`) to **`gemini-4-hydrogen`** (`thinkingLevel: "high"`), validates structured JSON via `resumeExtractSchema` (`summary`, `skills`, `experience`, `projects`), uploads PDF to Backblaze B2 (`resumes/v{N}/Divyesh-Bakaraniya-Resume.pdf`, storing `b2ObjectKey` with `fileBytes: null`; falls back to Neon `fileBytes` if B2 is unconfigured), and computes a normalized diff (`new | updated | unchanged`) against Neon `Project`, `Experience`, and `SkillGroup`.
2. **`POST /api/admin/resume/[id]/sync`:** Accepts user-selected item indices inside `prisma.$transaction`: sets `ResumeDocument.isActive = true` (unsetting prior active versions), upserts selected `Project`, `Experience`, and `SkillGroup` records without overwriting curated thumbnails or live links unless selected, revalidates portfolio cache tags (`"resume"`, `"projects"`, `"skills"`, `"experience"`, and `revalidatePath("/")`), invalidates `jarvis:hot:profile:v1`, and in Next.js `after()` embeds `summaryText` + structured resume blocks into `KnowledgeEmbedding` (`category: "career"`, `sourceType: "resume"`, `isPublic: true`) **and** dispatches `self_trainer` (`dispatchJarvisJob("self_trainer", ...)`) so the compiled dossier stays current.
3. **`POST /api/admin/resume/[id]/activate`:** 1-click rollback swapping the live public downloadable PDF version.

---

### 5.8 Career-Page Job Scout & Isolated Local MacBook Stagehand Runner

1. **Cloud Discovery (`src/server/jarvis/jobs/job-scout.ts`, Inngest step-per-JD):** Runs at `08:30 IST` via `dispatchJarvisJob("job_scout")` (or manual trigger on `/admin/schedules` / `POST /api/admin/jobs/scout`). Queries Firecrawl (`searchWebViaFirecrawl`) across ATS portals (`greenhouse`, `lever`, `ashby`, `smartrecruiters`, `wellfound`), filters every candidate through `validateCareerPageUrl()` (`domain-policy.ts`) and deduplicates by canonical SHA-256 `urlHash`, scrapes matching JDs (`scrapeUrlViaFirecrawl`), scores fit (`0..100`) & drafts screening answers with `gemini-4-hydrogen` (injected with cached Master Dossier), queues qualifying matches (`>= minMatchScore`, up to `dailyMaxQueued`) as `JobApplication` rows (`applyStatus: "queued"`), and notifies Telegram with inline `[Approve]` / `[Skip]` buttons.
2. **Local Chrome Execution (`scripts/job-runner/`, `pnpm jarvis:apply`):**
   - Operator generates `JOB_RUNNER_TOKEN` (`jvr_...`) on `/admin/settings` (`RunnerTokenCard` -> `POST /api/admin/settings/runner-token`) and flips approved jobs to `approved_to_apply` (on Telegram or `/admin/jarvis/finance`).
   - Standalone CLI (`scripts/job-runner/src/index.ts`, supporting `--dry-run`) authenticates to `GET /api/jarvis/jobs/runner/queue`, downloads active resume PDF via `GET /api/resume`, re-verifies domain allow/blocklist via `domain-guard.ts`, launches local Chrome via Stagehand `localBrowser.launch()` + `Stagehand.create()`, inspects _before_ filling and _before_ submitting for CAPTCHAs/SMS OTP/login walls (never attempting bypasses — capturing JPEG screenshot and exiting as `needs_attention`), attaches PDF & fills answers, submits (unless `--dry-run`), and uploads outcome + JPEG proof screenshot (`<= 150 KB`) to `POST /api/jarvis/jobs/runner/[id]/report` (stored in B2 at `job-proofs/{jobId}/confirmation.jpg` with `proofB2Key` when configured, falling back to `proofScreenshotBase64`, and viewed cleanly via `GET /api/admin/jobs/[id]/proof`), sending Telegram confirmation.
3. **Tailor Prep Kit (`POST /api/jarvis/jobs/[id]/prep-kit`, `prep-kit-service.ts`):** Generates & caches `prepKitJson` (missing keywords, resume tailoring tips, 3-line pitch, tailored cold DM, and top 5 stack-specific interview questions) rendered inside `/admin/jarvis/finance`.
4. **Approved browser apply (v9.1)** is a separate pipeline. Scout and `pnpm jarvis:apply` still refuse aggregators. See [section 14](#14-jarvis-v91-addendum-a).

---

### 5.9 Living Self-Training Vault & Dossier Injection

**Path:** `runSelfTrainingCompilation()` (`src/server/jarvis/rag/training-compiler.ts`) + `getCachedMasterDossier()` (`src/server/jarvis/rag/dossier-cache.ts`) + `TrainingVaultCard` (`/admin/brain`)

1. **Trigger & Execution:** Runs nightly at `03:00 IST`, in `after()` following `POST /api/admin/resume/[id]/sync`, or manually via **Recompile Now** (`POST /api/admin/brain/training`) through `dispatchJarvisJob("self_trainer")` / Inngest `jarvis/training.compile`.
2. **Compilation & Security Pass:** Gathers active `PersonaConfig` + `PersonaRule`s, active `ResumeDocument`, top active `KnowledgeEmbedding` facts across categories, and positive/corrected `AgentFeedback` + `JarvisMessage` pairs. Uses `gemini-4-hydrogen` (`thinkingLevel: "xhigh"`) to compile `jarvis-master-dossier.md` (`1,500–2,500` tokens across 5 canonical sections), assembles ChatML `jarvis-sft-dataset.jsonl` (verified `👍` turns, `gemini-4-hydrogen` golden rewrites of corrected `👎` turns, and `2` synthetic instruction pairs per active `PersonaRule`), and produces `jarvis-dpo-pairs.jsonl` (`prompt`, `chosen`, `rejected`). All artifacts pass `redactSecrets()` + DB/Redis URI scrubbing (`redactTrainingText()`).
3. **Storage & Hot Prefix Cache:** Persists `TrainingArtifact` (`isLatest: true`), mirrors snapshots + `latest/` files to Backblaze B2 (`training/...`, zero ACLs), and refreshes Singapore Redis `jarvis:hot:dossier:v1` (`1800s` TTL).
4. **Live LLM Consumption & Sanitized Exports:** Injects `[COMPILED MASTER DOSSIER]` into `StrategyAgent`, `BrainAgent`, Commute Mock Interviewer (`interview-service.ts`), and Job Scout (`job-scout.ts`) to leverage Gemini Implicit Context Caching while keeping `VoiceAgent` and `OpsAgent` lean (with on-demand `readSelfDossier` tool access on `OpsAgent`, `FinanceAgent`, and `BrainAgent`). `/admin/brain` provides preview and streaming download endpoints (`/api/admin/brain/training/download`) with an optional `?sanitized=1` toggle stripping rupee/paise/salary/loan figures via `sanitizeDossierForExternalExport()`.

---

## 6. Orchestration Engine Under the Hood (Auto vs. Manual)

### 6.1 Shared Turn Preparation & Proposal Approval Intercept

Both orchestration modes enter through `prepareChatTurn()` in `src/server/jarvis/chat-service.ts` (loading recent messages, pending proposals, `JarvisSettings`, and single-`MGET` `HotJarvisTurnContext` including `personaRules`), clearing open `askUser` questions, and running the deterministic `isProposalApprovalAffirmative` intercept before LLMs execute.

### 6.2 Auto Mode: LangGraph Multi-Agent Workflow

When `JarvisSettings.orchestrationMode === "auto"` (default), `runAutoModeTurn()` executes `runJarvisGraph()` (`src/server/jarvis/graph/workflow.ts`):

- **Rolling Summary (`rolling-summary.ts`):** Hydrated from the startup `MGET` (`jarvis:rolling:summary:v1`, 7-day TTL) and refreshed in `after()`.
- **0ms Deterministic Pre-Router (`preRouteTurn` in `graph/planner.ts`):** Routes pure voice chit-chat to `VoiceAgent` (0 tools). Voice or text turns that match action or query intents (`task`, `habit`, `goal`, `project`, `remind`, `schedule`, `expense`, `loan`, `calendar`, `email`, `gmail`, `complete`, `log`, `add`, `update`, `status`, `summary`) route to tool-capable `OpsAgent` or `FinanceAgent` with `voiceMode` (under 45 spoken words, zero markdown, zero IDs). Unambiguous single-clause ops writes, approvals, habit pings, and job tracking stay on `OpsAgent`. Complex multi-clause turns escalate to the structured Groq 20B Planner (`1..maxParallelAgents`, max `4`).
- **Context, Constitution, Per-Hop Routing & Dossier Injection Inside Specialists (`executeSpecialistNode` in `graph/agents/shared.ts`):**
  - Places **`[USER SALUTATION]`** (`JarvisSettings.preferredAddress`, else `Divyesh`), the **8-rule Operating Constitution** (`training/constitution.ts`), top-3 domain exemplars (`training/exemplar-retriever.ts`), canonical **`StateSnapshot`**, and Layer 1 **`[LEARNED OPERATING RULES]`** above the specialist base prompt, with explicit precedence over default tone and naming.
  - Appends Layer 3 **`[RECENT USER CORRECTIONS — DO NOT REPEAT]`** (top recent `AgentFeedback` negative corrections for that `agentName`, cached under `jarvis:hot:feedback:<agentName>`).
  - Prepends **`[COMPILED MASTER DOSSIER]`** (`jarvis:hot:dossier:v1` / `TrainingArtifact`) for high-context specialists (`StrategyAgent`, `BrainAgent`) while omitting the 2,000-token prefix on `VoiceAgent`/`OpsAgent` turns to keep fast paths lean.
  - On multi-step tool turns (`hop > 0`), re-evaluates the routed model per hop excluding `attemptedEmptyCandidates`, downgrades `requireWriteSafe` to `false` on prose/wrapUp turns so read-only fallback models can summarize cleanly, and records pre-candidate router errors (`NoWriteSafeModelError` / `LlmRouterError`) into `LlmUsageLog`.
- **Scoped Specialist Matrix:** `VoiceAgent` (`voice`, 0 tools, 0 Neon queries on fresh hot cache), `OpsAgent` (`ops` profile candidate #1 is `gemini-4-hydrogen` at thinking `low` and temperature `0.1`, failing over to Groq `openai/gpt-oss-120b` then Mistral `mistral-small-2603` inside `WRITE_SAFE_MODELS`; fuzzy resolver, sliced `<= 2.2k`-token tool set, full-field patch tools, Calendar/Gmail tools, `readSelfDossier`), `FinanceAgent` (`finance`, temperature `0.1`, proposal/ledger tools + `readSelfDossier`), `ResearchAgent` (`research`, `webSearch` + `scrapeUrl` + `placesSearch`), `BrainAgent` (`brain`, `proposePersonaDiff` + `getProfile` + `readSelfDossier`, RAG `topK: 4`), and `StrategyAgent` (`strategy`, 0 tools, KPIs + Dossier + RAG `topK: 5`).
- **Conditional Synthesizer Bypass:** 1-task turns stream directly from specialist to SSE; `> 1`-task turns merge via `synthesizer.ts`.

### 6.3 Manual Mode: Legacy Tiered Tool Loop

When `orchestrationMode === "manual"`, `llm-router.ts` + `executeToolLoop()` runs the fast (`< 6` words) vs reasoning cascade with `prepareRoutedCandidates()` (`quota-rotator.ts` filtering & load-balancing), `STREAM_CANDIDATE_TIMEOUT_MS = 20_000`, `EmptyCandidateOutputError` recovery + `recordManualCandidateFailure()`, and estimated token logging when a `200 OK` OpenAI-compat/Mistral response omits usage metadata across up to 4 tool hops.

### 6.4 Outbound Anti-Hallucination Reply Guards

`applyOutboundReplyGuards()` in `chat-service.ts` verifies that claims of proposal approval (`✅ approved`) and past-tense mutations (`created`, `updated`, `marked`, `completed`, `logged`, `scheduled`, `deleted`, `drafted`, `added`) match a successful tool in `executedTools` for that domain. Auto mode may run one forced-tool retry before replacing an unverified claim with an honest grounded prompt.

---

## 7. Multi-Provider LLM Routing, Quota Rotation, Failover & Circuit Breaker

### 7.1 Auto Mode Profile Matrix (`src/server/jarvis/router/model-factory.ts`)

| Profile        | 1st Candidate                                        | 2nd Candidate                               | 3rd Candidate                      | 4th Candidate                                       | 5th Candidate                           | 6th Candidate                |
| :------------- | :--------------------------------------------------- | :------------------------------------------ | :--------------------------------- | :-------------------------------------------------- | :-------------------------------------- | :--------------------------- |
| **`voice`**    | Groq `qwen/qwen3.8-27b` (`reasoning_effort: "none"`) | Groq `llama-3.1-8b-instant`                 | Gemini `gemini-4-hydrogen` (`low`) | Mistral `mistral-small-2603`                        | OpenRouter `google/gemma-4-31b-it:free` | OpenRouter `openrouter/free` |
| **`ops`**      | Gemini `gemini-4-hydrogen` (`low`, temp `0.1`)       | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`       | —                                                   | —                                       | —                            |
| **`finance`**  | Gemini `gemini-4-hydrogen` (`high`, temp `0.1`)      | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`       | —                                                   | —                                       | —                            |
| **`brain`**    | Gemini `gemini-4-hydrogen` (`high`, temp `0.1`)      | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`       | OpenRouter `google/gemma-4-31b-it:free`             | OpenRouter `openrouter/free`            | —                            |
| **`research`** | Gemini `gemini-4-hydrogen` (`medium`, temp `0.1`)    | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`       | OpenRouter `google/gemma-4-31b-it:free`             | OpenRouter `openrouter/free`            | —                            |
| **`strategy`** | Gemini `gemini-4-hydrogen` (`xhigh`)                 | Groq `openai/gpt-oss-120b` (`low`/`hidden`) | Mistral `mistral-small-2603`       | OpenRouter `nvidia/nemotron-3-ultra-550b-a55b:free` | OpenRouter `openrouter/free`            | —                            |
| **`planner`**  | Groq `openai/gpt-oss-20b` (`low` / `hidden`)         | Gemini `gemini-4-hydrogen` (`low`)          | Mistral `mistral-small-2603`       | Gemini `gemini-2.5-flash-lite`                      | OpenRouter `openrouter/free`            | —                            |

- **`WRITE_SAFE_MODELS` & `READ_ONLY_STABLE_FALLBACKS`:** Tool-calling turns (`requireWriteSafe: true`) are gated strictly to `WRITE_SAFE_MODELS` (`gemini-4-hydrogen`, `openai/gpt-oss-120b`, `mistral-small-2603`). When `requireWriteSafe === false` (prose/wrapUp/chat-only turns), `READ_ONLY_STABLE_FALLBACKS` (`gemini-2.5-flash`, `gemini-2.5-flash-lite`, `mistral-small-2603`, `openai/gpt-oss-20b`, `openrouter/free`) append automatically as durable fallbacks.
- **Timeouts & Output Headroom:** `PROFILE_DEFAULT_MAX_TOKENS` sets `voice: 180`, `planner: 260`, `ops: 320` (`synthesizer: 350`), while `buildDefaultLangChainModel()` allocates internal token headroom for reasoning models (`gemini-4-hydrogen`, `gemini-2.5-flash*`, `openai/gpt-oss-*`, `mistral-small-2603`) so thinking tokens do not truncate final prose. `PROFILE_DEFAULT_TIMEOUT_MS` enforces `voice: 3500`, `planner: 3500`, `ops: 12000`, `finance: 15000`, `brain: 15000`, `research: 15000`, `strategy: 18000`.
- **`RoutedFallbackRunnable` & Non-Strict Schema Binding (`model-factory.ts`):** Wraps candidate lists with buffer-before-yield streaming (holding empty/keepalive chunks until real text or a tool call arrives), initial-payload + per-chunk idle timeouts, `EmptyCandidateOutputError` (`30s` Redis cooldown) when an upstream 200 response produces zero text and zero tool calls, non-strict `strict: false` structured outputs on OpenAI-compat providers, and fallback token estimation when `200 OK` responses omit `usage_metadata`.
- **Proactive Quota Rotation & Multi-Provider Load Balancing (`router/quota-rotator.ts`):** `evaluateCandidateQuota()` rotates candidates at `>= 85%` of TPM/RPM/RPD/TPD across tracked models (`gemini-4-hydrogen`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`, Groq `openai/gpt-oss-120b`/`20b`/`qwen/qwen3.8-27b`/`llama-3.1-8b-instant`, Mistral `mistral-small-2603`, OpenRouter free models). `rankBalancedCandidates()` distributes turns across healthy providers (`rotationReason: "load_balance"`), promotes lightweight models on eligible read-only turns (`"token_save"`), and demotes repeated empty candidates (`"empty_output"`).
- Direct Gemini 4 Hydrogen REST callers (`resume-service.ts`, `memory-compactor.ts`, `training-compiler.ts`, `job-scout.ts`, `prep-kit-service.ts`, `interview-service.ts`, `brain-ingest-service.ts`, `public-recruiter-service.ts`) import `GEMINI_4_HYDROGEN_MODEL` (`src/server/jarvis/router/gemini-hydrogen.ts`) with explicit `thinkingLevel` (`medium`/`high`/`xhigh`) or Groq `openai/gpt-oss-20b` fast-path fallbacks.

### 7.2 Manual Mode Tier Matrix & 7.3 Circuit Breaker

- **Manual Tiers (`router-config.ts`, `llm-router.ts`):** Fast (`openai/gpt-oss-20b` → `gemini-3.5-flash-lite` → `mistral-small-2603` → `openrouter/free`) & Reasoning (`gemini-3.8-flash` → `openai/gpt-oss-120b` → `mistral-small-2603` → `openrouter/free`), honoring `JarvisSettings.modelPreferences` in Manual mode while applying `prepareRoutedCandidates()` quota filtering + load balancing, `STREAM_CANDIDATE_TIMEOUT_MS = 20_000`, `EmptyCandidateOutputError` failover, and stream token estimation.
- **Circuit Breaker (`circuit-breaker.ts`):** Redis cooldown keys `cooldown:<provider>:<model>` (`30s` empty output, `60s` 503/minute-429, `3600s` generic daily-429, exact seconds to `00:00 America/Los_Angeles` for Gemini daily quota) plus deployment-scoped `schema_invalid` circuit breakers; soft daily caps tracked under `usage:daily:<provider>:<IST YYYY-MM-DD>`.

---

## 8. Memory, Embeddings, 4-Tab Ingestion & 3-Layer Continual Adaptation

### 8.1 Locked Vector Space & Hybrid Retrieval

- **Locked Embeddings (`embedding.ts`):** Strictly `gemini-embedding-2` (768d) via direct REST (`outputDimensionality: 768`).
- **Postgres Indexes:** `idx_knowledge_embedding_hnsw` (cosine), `idx_knowledge_embedding_fts` (`to_tsvector('simple', content)`), `idx_knowledge_embedding_trgm` (`pg_trgm`).
- **Adaptive Retrieval (`rag/query-rewriter.ts` + `rag/hybrid-retriever.ts`):** Runs only when `task.needsRag === true`. Rewrites subtask (< 18 words), runs concurrent vector + lexical SQL, fuses via RRF (`K = 60`, cosine floor `0.68`, configurable `ragTopK`), and caps compressed bullets at `450` tokens.

### 8.2 Unified 4-Tab Brain Knowledge Ingestion (`rag/brain-ingest-service.ts`)

Invoked from `POST /api/admin/brain/ingest` (`<= 8 MB` file limit) for the 4-tab uploader below `/admin/brain`, dispatching heavy workloads asynchronously through `dispatchJarvisJob("brain_ingest", ...)` (Inngest `jarvis/brain.ingest` or inline fallback):

1. **Upload Files:** Archives original `PDF` / `DOCX` / `TXT` / `MD` uploads to private Backblaze B2 (`brain-docs/{docGroupId}/{sanitizedFileName}`, stored on `KnowledgeEmbedding.b2ObjectKey`) and parses text via native Gemini 4 Hydrogen PDF input, `mammoth.extractRawText`, or `UTF-8`. Deleting all chunks referencing a `b2ObjectKey` triggers orphan B2 cleanup.
2. **Add URL:** Scrapes target web URLs cleanly via `scrapeUrlViaFirecrawl()`.
3. **Sync GitHub Repo:** Resolves `owner/repo` metadata + `README.md` via GitHub REST API (or Firecrawl fallback).
4. **Enter Text:** Direct Markdown/plain-text notes.

Each source is split by `chunkTextForRag()` into **`~800`-character** chunks with **`120`-character overlap**, embedded via `gemini-embedding-2` (768d), tagged with `title`, `sourceType` (`chat | file | url | github | resume | text`), `sourceRef`, `b2ObjectKey`, `ingestStatus` (`processing | ready | error`), and explicit **`isPublic`** boolean (default `false`; toggleable in Brain UI).

### 8.3 3-Layer Continual Adaptation

1. **Layer 1 — Dynamic Behavioral Rule Detection (`PersonaRule`, `rag/rule-detector.ts`):** Runs inside `after()` after chat/voice turns. Cheap regex filter (`looksLikeBehavioralRuleSignal`) skips trivial chatter; matching instructions invoke Groq `openai/gpt-oss-20b` (`reasoning_effort: "low"`) with `ruleDetectionSchema`, atomically superseding conflicting active rules (`isActive: false`, `supersededById: newId`) inside `prisma.$transaction`, and invalidating `jarvis:hot:rules:v1` + `jarvis:hot:persona:v1`.
2. **Layer 2 — Tighter Fact Superseding & Nightly Memory Compactor (`ingest-memory.ts`, `memory-compactor.ts`):**
   - `SUPERSEDE_SIMILARITY_THRESHOLD = 0.80` (lowered from `0.88`, scoped to matching `category`) ensures rephrased updates replace old numbers/states instead of duplicating Brain nodes (`DUPLICATE_SIMILARITY_THRESHOLD = 0.95` skips exact duplicates).
   - Nightly Memory Compactor (`02:30 IST` via Inngest `jarvis/brain.compact` or inline fallback) partitions active `KnowledgeEmbedding` rows strictly by **`(category, isPublic)`**, computes pairwise vector cosine similarity, clusters connected components at `>= 0.82` (`COMPACTOR_COSINE_THRESHOLD`, max `10` clusters/run), merges each cluster losslessly via `gemini-4-hydrogen`, re-embeds via `gemini-embedding-2`, inserts the canonical record, marks cluster members `isActive = false` (`supersededById`), and logs to `CronRunLog`.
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

- Preserves core JARVIS tools across `OpsAgent`, `FinanceAgent`, `ResearchAgent`, `BrainAgent`, and shared `askUser`, plus v5 `rationale` on `setScheduleWindow` / `createReminder` and v6 read-only **`readSelfDossier`** (`OpsAgent`, `FinanceAgent`, `BrainAgent`) fetching `getCachedMasterDossier()` on demand. `briefing-dispatcher.ts` honors `isPaused` and writes `CronRunLog`.

### 10.2 Proposal Gate & Firecrawl MCP

- **Proposal Lifecycle (`proposal-repository.ts`):** SHA-256 `(kind, payloadHash)` deduplication partial index, 24h expiry, atomic single-claim `prisma.$transaction`.
- **Firecrawl Hosted MCP (`mcp/firecrawl.ts`):** Connects per cache miss (`15m` Redis `firecrawl:cache:<sha256>`) to `https://mcp.firecrawl.dev/v2/mcp`, serving `ResearchAgent`, `/admin/brain` URL ingestion, and the `08:30 IST` Career-Page Job Scout (`6,000`-char cap).

---

## 11. Domain Subsystems, Data Model & Redis Keyspace

### 11.1 PostgreSQL Schema (`prisma/schema.prisma`)

Key JARVIS + CMS tables (migrations through `20261204000000_jarvis_v10_architecture`, including v9.1/v10 tables `BrowserSession`, `BrowserSiteConfig`, `BrowserProviderConfig`, `SiteConnection`, `SessionVaultEntry`, and `TurnFailure`):

```mermaid
erDiagram
    TrainingArtifact {
        string id PK
        int version UK
        string dossierB2Key
        string sftB2Key
        string dpoB2Key
        int dossierTokenCount
        int sftExampleCount
        int dpoPairCount
        string dossierText
        boolean isLatest
    }
    ResumeDocument {
        string id PK
        int version UK
        string fileName
        string mimeType
        int fileSize
        bytes fileBytes
        string b2ObjectKey UK
        json parsedJson
        string summaryText
        boolean isActive
    }
    CronRunLog {
        string id PK
        string jobKey
        string jobKind
        string engine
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
        string b2ObjectKey
        string ingestStatus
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
        string proofB2Key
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
| `jarvis:hot:dossier:v1`                   | `1800s` (30m)                                     | `dossier-cache.ts`; invalidated by `training-compiler.ts` on new `TrainingArtifact`             | Neon `TrainingArtifact.dossierText` (`isLatest: true`)                    |
| `jobs:usage:inngest:<IST YYYY-MM>`        | `65d`                                             | `execution-router.ts` & Inngest step wrappers (`>= 42,500` / 85% triggers inline failover)      | Process-local `Map`                                                       |
| `jarvis:public:ratelimit:<ipHash>`        | `3600s` (1h)                                      | `public-recruiter-service.ts` (`POST /api/public/ask`, max 15 req/hr)                           | Process-local sliding counter `Map`                                       |
| `jarvis:rolling:summary:v1`               | `7d`                                              | `hot-cache.ts` (`MGET`) & `rolling-summary.ts` (refreshed in `after()`)                         | Last 4 `JarvisMessage` rows                                               |
| `cooldown:<provider>:<model>`             | `60s` / `3600s` / LA midnight / `300s` (Murf 429) | `hot-cache.ts` (`MGET`), `circuit-breaker.ts`, `model-factory.ts`, `voice-service.ts`           | Process-local `Map`                                                       |
| `usage:daily:<provider>:<IST YYYY-MM-DD>` | `7d`                                              | `usage-log.ts` (`INCR`); read by `usage-repository.ts`                                          | Postgres `LlmUsageLog` fallback                                           |
| `voice:usage:murf:<IST YYYY-MM>`          | `65d`                                             | `hot-cache.ts` (`MGET`) & `tts-router.ts` (`INCRBY` in `after()`)                               | Fail-open to `0`                                                          |
| `murf:voices:cache`                       | `24h`                                             | `voice-service.ts` (`listAvailableVoices`); invalidated on Murf key change                      | Curated presets + Edge fallback                                           |
| `firecrawl:cache:<sha256>`                | `900s` (15m)                                      | `mcp/firecrawl.ts`                                                                              | Direct Firecrawl MCP call                                                 |
| `jarvis:web-reminders:v1`                 | `6h`                                              | `web-reminder-inbox.ts` (`briefing-dispatcher.ts`, `notification-repository.ts`, `CommandChat`) | Process-local `Map`                                                       |
| `jarvis:pending-slot:<channel>`           | `600s`                                            | `entity-resolver.ts` / `chat-service.ts` (fuzzy disambiguation follow-up)                       | Ask again; no mutation until the user picks a title                       |
| `jarvis:google:access-token:v1`           | `3000s`                                           | `google-auth.ts` (refreshed from encrypted `google_refresh_token`)                              | Live token refresh; protected from selective reset                        |
| `jarvis:browser:live-url:{sessionId}`     | Session timeout (`30–3600s`)                      | `browser/live-url.ts` (admin session panel only)                                                | None. Never copied to Postgres, logs, or Telegram                         |
| `jarvis:browser:cmd:{sessionId}`          | `3600s`                                           | Admin commands and submit approval; consumed by the worker poll                                 | Empty command list                                                        |
| `jarvis:places:q:{sha256}`                | `600s`                                            | `places/places-service.ts` full Text Search result                                              | Live Places request                                                       |
| `jarvis:idempotency:<sha256>`             | `60s`                                             | `quick-action-service.ts`, `telegram-webhook.ts` (ActionChip double-taps)                       | Second tap returns the prior result                                       |
| `jarvis:state:v1`                         | Invalidation / short TTL                          | `state-snapshot-service.ts` (`state-selectors.ts` ground truth across UI & chat)                | Live Neon query recomputation                                             |

---

## 12. Admin UI Surfaces, Telemetry & Observability

| Route                                | Component(s)                                                                                                                                                                      | Capabilities & Data Flow                                                                                                                                                                                                                                                                                                                                   |
| :----------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`/admin`**                         | `AdminOverviewPage`, `MetricSparkline`, `ApiUsagePlate`                                                                                                                           | 5 linked metric cards (Tasks, Habits, Debt Liquidation, Keys, API Health), range selector (`today`/`7d`/`all`), live probes (`getServiceHealth`), IST daily provider counts, Murf quota meter, Auto-mode efficiency card.                                                                                                                                  |
| **`/admin/usage`**                   | `UsageObservabilityDashboard` (`g u` shortcut)                                                                                                                                    | AI-vs-infra separation (`AI_USAGE_SURFACES` `chat`/`embedding`/`transcription` vs infra), **AI Models Used in Window** table, live TPM/RPM/RPD/TPD rotation & breakers (w/ Postgres fallback hydration via `mergeModelQuotaSnapshotsFromDb()` + manual cooldown reset), sanitized error & unmatched `TurnFailure` drilldowns, and 3rd-party APIs.          |
| **`/admin/resume`**                  | `ResumeManager`                                                                                                                                                                   | Drag-and-drop PDF upload (`<= 8 MB`, stored in B2 when configured), Gemini 4 Hydrogen extraction preview, per-item checkbox CMS diff sync, auto Self-Trainer trigger, version history list, and 1-click PDF rollback.                                                                                                                                      |
| **`/admin/chat`** (`/admin/jarvis`)  | `CommandChatV9`, `LiveCallStage`, `MessageFeedbackControls`, `MobileTelemetryStrip`, `RouteTraceBadges`, `TodaySnapshot` (`/admin/jarvis` redirects to `/admin/chat`)             | Monochrome streaming SSE chat (`52_000ms` deadline guard), ActionChip pills (`POST /api/jarvis/actions/quick`), inline assistant error/fallback messages with clickable `retry_turn`, LangGraph route & tool latency pills, `👍`/`👎` + `"Correct JARVIS"` feedback popover, inline `Pending Approval` cards, Today Snapshot rail, & Live Call drawer.     |
| **`/admin/jarvis/finance`**          | `FinanceDashboard`, `CareerPipelinePanel`                                                                                                                                         | Debt payoff progress bar, paise ledger, plus Career Pipeline KPIs (`Queued`, `Approved`, `Applied`, `Interviews`), manual **Run Cloud Scout** trigger, Approve for Runner toggle, B2/legacy Proof Screenshot modal (`/api/admin/jobs/[id]/proof`), and **Prep Kit** drawer.                                                                                |
| **`/admin/brain`**                   | `BrainDashboard`, `TrainingVaultCard`, `KnowledgeGraph`, `KnowledgeUploader`, `ParticleGlobe`, `PersonaManager`, `MemoryInspector`, `TestChat`, `VoiceOrb`                        | Living Self-Training Vault (`vN` stats, **Recompile Now**, Preview modal, `?sanitized=1` Dossier/SFT/DPO downloads), Failures Inbox (`TurnFailure` filters & redacted JSONL export), interactive `d3-force` physics graph, 4-tab uploader (B2-backed Files/URL/GitHub/Text), `isPublic` toggles, `PersonaRule` toggles & Test Chat.                        |
| **`/admin/schedules`**               | `SchedulesDashboard`                                                                                                                                                              | Telemetry strip (`Active`, `Paused`, `Sends messages`), **Execution Engines Meter** (QStash + Inngest steps), engine badges, system automation cards (`QStash Tick`, `Proactive Nudges`, `02:30 IST Compactor`, `03:00 IST Self-Trainer`, `08:30 IST Job Scout`, `06:30 IST Browser Login Health`), user windows & reminders (`Pause`, `Run Now`, `Edit`). |
| **`/admin/settings`**                | `SettingsDashboard`, `KeysSectionTabs`, `GoogleWorkspaceCard`, `InngestKeysCard`, `B2StorageCard`, `RunnerTokenCard`, `KernelCard`, `AnchorCard`, `BrowserlessCard`, `PlacesCard` | AES-256-GCM credential tabs (AI Providers, Telegram, Upstash, Integrations, **Browser**): Google Workspace, Inngest, Backblaze B2, MacBook Job Runner, Kernel, Anchor, Browserless, and Places. Those integration secrets stay outside the 4-key AI `ArcRing`.                                                                                             |
| **`/admin/settings/browser-logins`** | `BrowserLoginsVaultPanel`                                                                                                                                                         | Interactive human login capture & AES-256-GCM 24h Session Vault (`SiteConnection` + `SessionVaultEntry`, password re-auth gated, daily health check).                                                                                                                                                                                                      |
| **`/admin/preferences`**             | `PreferencesDashboard`, `BrowserPolicyCard`, `SystemResetModal`                                                                                                                   | `preferredAddress`, voice & Murf quota, Orchestration Mode, `browserProviderStrategy` + browser site policy (`ats`, `naukri`, `instahyre`, `hirist`, `linkedin`), and selective reset.                                                                                                                                                                     |
| **`/admin/career`**                  | `CareerDashboard`, `BrowserUsageCard`, `BrowserSessionPanel`                                                                                                                      | Career studio plus IST browser usage and the live session panel (kill switch, sandboxed live view, proof JPEG, pause / takeover / submit).                                                                                                                                                                                                                 |
| **`/` (Public)**                     | `HeroSection`, `ContactSection`, `RecruiterAiWidget`                                                                                                                              | Editorial `Download Resume` CTA (`GET /api/resume`) and bottom-right `"Ask Divyesh's AI"` grounded recruiter drawer (`POST /api/public/ask`).                                                                                                                                                                                                              |
| **Global Admin Shell**               | `AdminShell` (strict monochrome tokens across all `/admin/**` views; `SITE`, `LIFE OS`, `JARVIS`: Chat, Usage, Brain, Schedules, Keys, Preferences)                               | Fixed left rail, mobile switcher, `StatusChip` -> `/admin/usage` (`g u`), ArcRing AI key meter (`/api/admin/keys/count`), and global Notification Center (`NotificationCenterProvider`).                                                                                                                                                                   |

---

## 13. API Routes, Server Actions & Test Suite

### 13.1 HTTP Endpoints

| Method & Route                                         | Auth Mechanism                                          | Purpose                                                                                                                                                                                     |
| :----------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/resume`                                      | Public                                                  | Streams active `ResumeDocument` PDF from B2 `b2ObjectKey` or Neon `fileBytes` (`Cache-Control: public, s-maxage=3600`; `404` when unset)                                                    |
| `POST /api/public/ask`                                 | Public + `15/hr` IP Redis rate limit                    | Grounded Recruiter AI (`300`-char input, `250`-token output, `isPublic = true` + published CMS only)                                                                                        |
| `GET / POST / PUT /api/inngest`                        | Native Inngest Signing Key Verification                 | Single-deploy `serve()` endpoint (`maxDuration = 60`, outside `src/proxy.ts`) hydrated lazily with DB-first Inngest credentials                                                             |
| `POST /api/jarvis/chat`                                | `requireAdminSession()` + `src/proxy.ts`                | Streaming SSE chat (`52_000ms` deadline + `usagePromises` flush, inline retry/error emission, `plan_created`, `agent_start`, `rag_retrieved`, `tool_*`, `token`, `mutated_domains`, `done`) |
| `POST /api/jarvis/voice-turn`                          | `requireAdminSession()` + `src/proxy.ts`                | Web Speech JSON, Whisper rescue, Replay, or `interviewMode` -> Brain / Interview Engine -> Murf/Edge `audio/mpeg` stream                                                                    |
| `POST /api/jarvis/interview/scorecard`                 | `requireAdminSession()` + `src/proxy.ts`                | Generates Gemini 4 Hydrogen Commute Mock Interview scorecard & persists Markdown report into `JarvisMessage`                                                                                |
| `GET /api/jarvis/messages/[id]`                        | `requireAdminSession()` + `src/proxy.ts`                | Fetches full `JarvisMessage` content when `X-Jarvis-Reply-Truncated: 1` (`> 1,200` chars)                                                                                                   |
| `GET / PATCH /api/jarvis/voices`                       | `requireAdminSession()` + `src/proxy.ts`                | Lists merged Murf + Edge voices (24h cached) and updates selected voice settings                                                                                                            |
| `POST /api/jarvis/jobs/[id]/prep-kit`                  | `requireAdminSession()` + `src/proxy.ts`                | Generates & caches JD gaps, tailoring tips, cold DM, pitch & 5 technical Qs in `JobApplication.prepKitJson`                                                                                 |
| `GET /api/jarvis/jobs/runner/queue`                    | `Bearer <JOB_RUNNER_TOKEN>` (`timingSafeEqual`)         | Returns `approved_to_apply` direct-career jobs, domain-filtered rejections & active resume summary/download path                                                                            |
| `POST /api/jarvis/jobs/runner/[id]/report`             | `Bearer <JOB_RUNNER_TOKEN>` (`timingSafeEqual`)         | Persists Stagehand outcome, stores JPEG confirmation proof in B2 (`proofB2Key`) or Neon fallback & fires Telegram alert                                                                     |
| `GET /api/admin/jobs/[id]/proof`                       | `requireAdminSession()` + `src/proxy.ts`                | Streams confirmation proof JPEG from B2 `proofB2Key` or legacy `proofScreenshotBase64`                                                                                                      |
| `GET /api/admin/resume`                                | `requireAdminSession()` + `src/proxy.ts`                | Lists uploaded `ResumeDocument` versions & active metadata                                                                                                                                  |
| `POST /api/admin/resume/upload`                        | `requireAdminSession()` + `src/proxy.ts`                | Parses `<= 8 MB` PDF with Gemini 4 Hydrogen, uploads to B2 (`fileBytes: null` when configured), & returns CMS diff preview                                                                  |
| `POST /api/admin/resume/[id]/sync`                     | `requireAdminSession()` + `src/proxy.ts`                | Activates PDF, upserts selected `Project`/`Experience`/`SkillGroup`, revalidates `/`, re-embeds Brain (`isPublic: true`) & dispatches `self_trainer`                                        |
| `POST /api/admin/resume/[id]/activate`                 | `requireAdminSession()` + `src/proxy.ts`                | 1-click rollback activating a stored `ResumeDocument` version                                                                                                                               |
| `GET / POST / PATCH / DELETE /api/admin/schedules`     | `requireAdminSession()` + `src/proxy.ts`                | Loads telemetry/engine meter/jobs/logs, creates schedules/reminders, toggles `isPaused`, edits/deletes items, & dispatches `Run Now`                                                        |
| `GET / POST / PATCH / DELETE /api/admin/brain/ingest`  | `requireAdminSession()` + `src/proxy.ts`                | 4-tab RAG ingestion (B2 file archive + async Inngest/inline chunking), `isPublic` firewall toggle, `PersonaRule` toggles & orphan B2 cleanup                                                |
| `GET / POST /api/admin/brain/training`                 | `requireAdminSession()` + `src/proxy.ts`                | Fetches latest `TrainingArtifact` metadata/preview or manually triggers Self-Trainer recompilation                                                                                          |
| `GET /api/admin/brain/training/download`               | `requireAdminSession()` + `src/proxy.ts`                | Downloads `dossier`, `sft`, or `dpo` from B2/Neon with optional `?sanitized=1` rupee/salary stripping                                                                                       |
| `POST /api/admin/feedback`                             | `requireAdminSession()` + `src/proxy.ts`                | Stores thumbs up/down + plain-English correction (`AgentFeedback`) and invalidates Redis correction cache                                                                                   |
| `GET / POST /api/admin/jobs/scout`                     | `requireAdminSession()` + `src/proxy.ts`                | Reads/updates `jobScoutConfig` & triggers manual Career-Page Job Scout discovery run via `dispatchJarvisJob`                                                                                |
| `GET / POST / DELETE /api/admin/settings/inngest`      | `requireAdminSession()` + `src/proxy.ts`                | Saves, tests live (`jarvis/health.ping`), checks masked status, or clears encrypted DB Inngest secrets (`INNGEST_*`)                                                                        |
| `GET / POST / DELETE /api/admin/settings/b2`           | `requireAdminSession()` + `src/proxy.ts`                | Saves, tests (`HeadBucketCommand`), checks masked status, or clears encrypted DB Backblaze B2 secrets (`B2_*`)                                                                              |
| `POST /api/admin/settings/b2/migrate`                  | `requireAdminSession()` + `src/proxy.ts`                | Backfills legacy Neon `ResumeDocument.fileBytes` & `JobApplication.proofScreenshotBase64` rows into private Backblaze B2                                                                    |
| `GET / POST / DELETE /api/admin/settings/runner-token` | `requireAdminSession()` + `src/proxy.ts`                | Generates, checks status of, or revokes encrypted `job_runner_token` (`jvr_...`)                                                                                                            |
| `POST /api/admin/voice/preview`                        | `requireAdminSession()` + `src/proxy.ts`                | Isolated preview synthesis without touching production Murf quota counters                                                                                                                  |
| `GET /api/admin/notifications`                         | `requireAdminSession()` + `src/proxy.ts`                | Syncs due DB reminders & returns unread alerts / reminder logs                                                                                                                              |
| `POST / DELETE /api/admin/settings/upstash`            | `requireAdminSession()` + `src/proxy.ts`                | Saves/clears Upstash Redis/QStash secrets and registers 15m QStash webhook on HTTPS                                                                                                         |
| `GET /api/admin/keys/count`                            | `requireAdminSession()` + `src/proxy.ts`                | Returns `{ configuredKeysCount }` (0..4) for `AdminShell` ArcRing                                                                                                                           |
| `POST /api/jarvis/actions/quick`                       | `requireAdminSession()` + `src/proxy.ts`                | Executes one Web ActionChip (task done/todo, habit mark/unmark) with Redis idempotency and `mutatedDomains`                                                                                 |
| `GET / POST / DELETE /api/admin/settings/google`       | `requireAdminSession()` + `src/proxy.ts`                | Google Workspace status, client credentials, and disconnect (never requests `gmail.send`)                                                                                                   |
| `GET /api/admin/settings/google/connect`               | `requireAdminSession()` + `src/proxy.ts`                | Redirects to the Google OAuth consent screen (`calendar`, `gmail.modify`, `userinfo.email`)                                                                                                 |
| `GET /api/admin/settings/google/callback`              | `requireAdminSession()` + signed `state`                | Exchanges the auth code, encrypts `google_refresh_token`, caches the access token, stores `googleConnectedEmail`                                                                            |
| `GET /api/admin/system/reset`                          | `requireAdminSession()` + `src/proxy.ts`                | Selective reset preview (live row counts)                                                                                                                                                   |
| `GET /api/admin/system/reset/preview`                  | `requireAdminSession()` + `src/proxy.ts`                | Same preview payload as `GET /api/admin/system/reset`                                                                                                                                       |
| `POST /api/admin/system/reset`                         | `requireAdminSession()` + confirmation `RESET`          | Transactional category wipe; `ProviderSecret`, `JarvisSettings`, admin auth, and public CMS stay locked                                                                                     |
| `POST /api/telegram/webhook`                           | `X-Telegram-Bot-Api-Secret-Token` + `chat.id` allowlist | Handles Telegram text, voice/audio notes, and `prop:` / `opt:` / `job:` / `task:` / `habit:` inline callbacks                                                                               |
| `POST / GET /api/cron/jarvis`                          | `POST`: QStash JWT; `GET`: `CRON_SECRET` Bearer         | Evaluates 15m briefings/reminders/nudges plus `02:30 IST` Compactor, `03:00 IST` Self-Trainer & `08:30 IST` Job Scout (`CronRunLog`)                                                        |
| `GET / POST / DELETE /api/admin/settings/browserless`  | `requireAdminSession()` + `src/proxy.ts`                | Browserless token or proxy (masked), region, session minutes, monthly unit cap, and the REST `/content` token test                                                                          |
| `GET / POST / DELETE /api/admin/settings/places`       | `requireAdminSession()` + `src/proxy.ts`                | Places API key (masked), auth mode (`api_key` / `oauth` / `auto`), Cloud project id, and key test                                                                                           |
| `GET / POST /api/admin/settings/browser-sites`         | `requireAdminSession()` + `src/proxy.ts`                | Per-site mode, daily cap, provider, risk ack, and clear auto-pause                                                                                                                          |
| `GET /api/jarvis/browser/sessions`                     | `requireAdminSession()` + `src/proxy.ts`                | Active browser sessions. Live URL is read from Redis for this response only                                                                                                                 |
| `POST /api/jarvis/browser/sessions/[id]`               | `requireAdminSession()` + `src/proxy.ts`                | `stop`, `pause`, `resume`, `takeover`, `human_done`, `assist_done`, or `submit` (submit approves `browser_apply_submit`)                                                                    |
| `GET /api/jarvis/browser/sessions/[id]/screenshot`     | `requireAdminSession()` + `src/proxy.ts`                | JPEG proof from B2                                                                                                                                                                          |
| `GET /api/admin/browser/usage`                         | `requireAdminSession()` + `src/proxy.ts`                | IST month session counts, units, cap, and kill-switch flag                                                                                                                                  |
| `POST /api/admin/browser/kill-switch`                  | `requireAdminSession()` + `src/proxy.ts`                | Sets `browserKillSwitch` and cancels open sessions immediately                                                                                                                              |
| `POST /api/jarvis/places/actions`                      | `requireAdminSession()` + `src/proxy.ts`                | Save a Places row to Brain, create contact tasks, or export CSV                                                                                                                             |
| `GET /api/jarvis/browser/worker/poll`                  | Bearer `job_runner_token`                               | Worker poll. Returns assignments and commands. Does not return the Browserless token                                                                                                        |
| `GET /api/jarvis/browser/worker/config`                | Bearer `job_runner_token`                               | One-session Browserless token for a non-terminal session. Not logged                                                                                                                        |
| `POST /api/jarvis/browser/worker/events`               | Bearer `job_runner_token`                               | Status transition, JPEG, and live URL (stored in Redis only)                                                                                                                                |
| `GET /api/health`                                      | Public                                                  | Runs `SELECT 1` against Neon Postgres (`200 ok` / `503 degraded`)                                                                                                                           |
| `GET /api/admin/usage/overview`                        | `requireAdminSession()` + `src/proxy.ts`                | AI-vs-infra call/token totals (`today`/`7d`/`all`), AI Models Used in Window, Postgres-hydrated quota limits (`rpd`/`tpd`/`rpm`/`tpm`), breakers, 3rd-party probes                          |
| `GET /api/admin/usage/errors`                          | `requireAdminSession()` + `src/proxy.ts`                | Grouped error counts by provider/kind + sanitized AI/SSE errors + unmatched `TurnFailure` rows                                                                                              |
| `POST /api/admin/usage/cooldowns/reset`                | `requireAdminSession()` + `src/proxy.ts`                | Manual operator reset for Redis & local cooldown/schema circuit breakers                                                                                                                    |
| `GET /api/admin/failures`                              | `requireAdminSession()` + `src/proxy.ts`                | Lists captured `TurnFailure` rows for Brain Failures Inbox                                                                                                                                  |
| `GET /api/admin/failures/export`                       | `requireAdminSession()` + `src/proxy.ts`                | Downloads redacted `TurnFailure` JSONL dataset                                                                                                                                              |
| `GET / POST / DELETE /api/admin/settings/kernel`       | `requireAdminSession()` + `src/proxy.ts`                | Saves (AES-256-GCM `kernel_api_key`), tests, checks masked status, or clears Kernel provider key                                                                                            |
| `GET / POST / DELETE /api/admin/settings/anchor`       | `requireAdminSession()` + `src/proxy.ts`                | Saves (AES-256-GCM `anchor_api_key`), tests, checks masked status, or clears Anchor Browser provider key                                                                                    |
| `GET / POST /api/admin/browser/providers`              | `requireAdminSession()` + `src/proxy.ts`                | Reads/updates Smart Browser Provider Router budgets & priority configuration (`BrowserProviderConfig`)                                                                                      |
| `GET / POST /api/admin/browser/logins`                 | `requireAdminSession()` + `src/proxy.ts`                | Lists site connection vault statuses and stores AES-256-GCM 24h cookies (admin password re-auth required)                                                                                   |
| `POST / DELETE /api/admin/browser/logins/[site]`       | `requireAdminSession()` + `src/proxy.ts`                | Triggers interactive capture / health verify (`login-health-service.ts`) or clears saved vault cookies for a site                                                                           |
| `GET /api/admin/state/snapshot`                        | `requireAdminSession()` + `src/proxy.ts`                | Returns canonical `StateSnapshot` (`state-snapshot-service.ts` / `jarvis:state:v1`)                                                                                                         |
| `GET /api/admin/state/summary`                         | `requireAdminSession()` + `src/proxy.ts`                | Returns lightweight Life OS / Money / Career summary counters from canonical selectors                                                                                                      |

### 13.2 Server Action Modules

- `src/server/actions/jarvis.actions.ts`: Brain initial load, meta-prompt diff generation, persona version save/rollback, memory CRUD, Brain test chat, profile snapshot, clear chat.
- `src/server/actions/jarvis-phase2.actions.ts`: Command Center loader, proposal approve/reject, habit/task toggles & UI creation, web reminder polling/dismissal, finance & job application actions.
- `src/server/actions/notification.actions.ts`: Notification Center snapshot, mark read/all read, dismiss, manual reminder CRUD, quick task completion & habit logging.
- `src/server/actions/settings.actions.ts`: Provider/Telegram/Integration key save & clear, Telegram webhook registration, voice/orchestration/model preference updates, and `preferredAddress`.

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
- `tests/jarvis-v6-m1.test.ts` (Deterministic B2 key generation, zero-ACL `PutObjectCommand` guard, dual-read resume & proof fallback, Brain orphan B2 cleanup)
- `tests/jarvis-v6-m2.test.ts` (`/api/inngest` `src/proxy.ts` bypass, IST step quota key & 65d TTL, 85% / error inline failover, 5-job Schedules telemetry)
- `tests/jarvis-v6-m3.test.ts` (Master Dossier + ChatML SFT + DPO compiler, secret/DB URI redaction, financial export sanitization, `jarvis:hot:dossier:v1` prefix injection & `readSelfDossier` wiring)
- `tests/jarvis-inngest-keys.test.ts` (DB-over-`.env` Inngest credentials, `INNGEST_DEV` validation, masked status, `client.options` sync, 60s cache invalidation, and `jarvis/health.ping` probe)
- `tests/jarvis-v7-m1.test.ts` through `tests/jarvis-v7-m4.test.ts` (outbound formatter id scrubbing, Life OS schema/progress engine, Goals & Workspace APIs, Habits/Finance/Career studios, Goal Architect blueprint Zod, title auto-link ambiguity guard, snapshot text scrubbing, and 7-day drift eligibility)
- `tests/jarvis-v8-m1.test.ts` (salutation override, learned-rule precedence, fuzzy resolver + pending slot, full-field patch tools, `ops` Gemini primary, tool-capable voice routing, mutation-claim guards)
- `tests/jarvis-v8-m2.test.ts` (ActionChips, Smart Template Engine, Telegram `task:`/`habit:` callbacks, quick-action idempotency)
- `tests/jarvis-v8-m3.test.ts` (Google OAuth scope guardrails, token cache, Calendar CRUD, draft-only Gmail, briefing merge)
- `tests/jarvis-v8-m4.test.ts` (selective reset keeps Google token cache, secrets, and CMS; clears pending-slot keys)
- `tests/jarvis-reset.test.ts` (category allowlist, `RESET` confirmation, persona re-seed, protected delegates)
- `tests/jarvis-v9-addendum-a.test.ts` (masked Browserless token, failed token test, plan does not open a browser, live-URL redaction, Places auth modes and no-website label, session expiry, write-safe answers, two-block auto-pause, usage summary)
- `tests/jarvis-v9-phase0.test.ts` & `tests/security-hardening.test.ts` (v9 foundation & security boundary regression guards)
- `tests/jarvis-v10-schema-contract.test.ts` (per-provider schema normalization & `<= 2.2k` `OpsAgent` tool slicing)
- `tests/jarvis-v10-quota-rotation.test.ts` (85% TPM/RPM/RPD/TPD rotation, `rankBalancedCandidates()` load balancing & token saving, `EmptyCandidateOutputError` failover, `RoutedFallbackRunnable` streaming buffer & timeouts, non-strict OpenAI-compat schemas, manual rotation & fallback token estimation)
- `tests/jarvis-v10-state-parity.test.ts` (canonical `StateSnapshot` selectors, `WriteResult<T>` idempotency, assertion/daily-plan routing, `hasTypedStateHome` memory hygiene)
- `tests/jarvis-v10-usage-overview.test.ts` (`AI_USAGE_SURFACES` vs infra separation, bounded AI/error queries, `mergeModelQuotaSnapshotsFromDb()` Postgres quota fallback, unmatched `TurnFailure` drilldown, `modelBreakdown`)
- `tests/jarvis-v10-training-failures.test.ts` (8-rule Constitution, playbooks, top-3 exemplars, `TurnFailure` capture & redacted export)
- `tests/jarvis-v10-browser-router.test.ts` & `tests/jarvis-v10-session-vault.test.ts` (Smart Provider Router Kernel/Anchor/Browserless/local routing + 24h AES-256-GCM Session Vault & daily health checks)
- `tests/jarvis-v10-ui-monochrome.test.ts` (enforces zero yellow/gold/amber styling across `/admin/**` and verifies `/admin/jarvis` redirect + Command Deck centralization)
- `pnpm test:evals`: `tests/evals/jarvis-v9-evals.test.ts` & `tests/evals/jarvis-v10-eval-runner.test.ts` (deterministic promptfoo-free `S1–S9` golden JSONL eval suites)
- `pnpm test:e2e`: `tests/e2e/jarvis-v10-e2e.test.ts` (headless Chromium Playwright E2E suite)

### 13.4 JARVIS v7 Life OS (Milestone 4 supplement)

| Component           | Path                                                                                   | Role                                                                                       |
| :------------------ | :------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| Outbound formatter  | `src/server/jarvis/formatters/outbound-formatter.ts`                                   | Deterministic CUID/id stripping for chat, Telegram, voice, notifications                   |
| Telegram templates  | `src/server/jarvis/formatters/telegram-templates.ts`                                   | Cards for proposals, nudges (`drift`, `task_due`, `habit_nudge`), briefings                |
| Life OS persistence | `src/server/jarvis/life-os/*`                                                          | Areas, goals, workspace projects, tasks, habits, finance helpers                           |
| Goal Architect      | `src/server/jarvis/life-os/goal-architect.ts`                                          | Gemini 4 Hydrogen `high` thinking → validated `goal_blueprint` proposal (no direct writes) |
| Drift radar         | `src/server/jarvis/life-os/drift-radar.ts` + `proactive-nudge-service.ts`              | One web + Telegram nudge per IST day when goals/projects are inactive ≥ 7 days             |
| Center UX           | `today-snapshot.tsx`, `assistant-markdown.tsx`, `quick-capture-modal.tsx`              | Decluttered rail, Markdown assistant bubbles, `⌘K` palette                                 |
| Admin studios       | `/admin/goals`, `/admin/workspace`, `/admin/habits`, `/admin/finance`, `/admin/career` | LIFE OS group in `admin-nav.ts`                                                            |

### 13.5 JARVIS v8 Architecture Upgrades (Milestones 1–4)

| Subsystem                                    | Key Files / Tables / Routes / Redis Keys                                                                                                                                                                                                                            | Behavior & Guarantees                                                                                                                                                                                                                                                                                                                                                                                                                |
| :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reliability & Voice Routing                  | `model-factory.ts`, `planner.ts`, `chat-service.ts`, `applyOutboundReplyGuards()`                                                                                                                                                                                   | Promotes `gemini-4-hydrogen` (`thinkingLevel: "low"`, temp `0.1`) as `OpsAgent` #1; routes actionable voice intents to tool-capable `OpsAgent`; blocks unverified past-tense mutation claims across all domains and triggers single forced-tool retry in Auto mode.                                                                                                                                                                  |
| Salutation & Rule Precedence                 | `JarvisSettings.preferredAddress`, `default-persona.ts`, `rule-detector.ts`, `feedback-service.ts`, `shared.ts`, `/admin/preferences`                                                                                                                               | Persists user-requested addressing (`"call me Boss"`) and injects `[USER SALUTATION]` + `[LEARNED OPERATING RULES]` directly above specialist base instructions.                                                                                                                                                                                                                                                                     |
| Fuzzy Entity Resolver & Patch Tools          | `src/server/jarvis/life-os/entity-resolver.ts`, `ops-patch-tools.ts`, `hot-cache.ts` (`entityIndex`), `jarvis:pending-slot:<channel>` (600s TTL)                                                                                                                    | Hybrid trigram + token-subset fuzzy matcher auto-binds strong single matches (`>= 0.62`, margin `>= 0.15`), queues Redis pending-slot disambiguation on ambiguity (`2+` >= `0.50`) with human-only labels, deduplicates `createTask`, and exposes full-field `updateTask`, `updateWorkspaceProject`, `updateLifeGoal` (proposal-gated target edits), and `updateHabitDefinition`.                                                    |
| ActionChips, Smart Templates & Quick Actions | `outbound-formatter.ts`, `smart-template-engine.ts`, `telegram-templates.ts`, `telegram-webhook.ts`, `quick-action-service.ts`, `POST /api/jarvis/actions/quick`, `command-chat.tsx`                                                                                | 7 structured template archetypes (`DAILY_COMMAND_BRIEFING`..`CUSTOM_ADAPTIVE_CARD`); ID-free `ActionChip` emission persisted in `JarvisMessage.metadata` & `JarvisNotification.metadata`; 64-byte UTF-8 safe Telegram callbacks (`task:done:`, `task:todo:`, `habit:mark:`, `habit:unmark:`) and Web quick-action pills with Redis `jarvis:idempotency:<sha256>` (60s TTL) and `TodaySnapshot` sync.                                 |
| Google Calendar & Read/Draft Gmail           | `src/server/jarvis/google/{google-auth,calendar-service,gmail-service}.ts`, `/api/admin/settings/google/{route,connect,callback}`, `GoogleWorkspaceCard`, `JarvisSettings.{googleCalendarSyncId,googleConnectedEmail}`, `jarvis:google:access-token:v1` (3000s TTL) | Native `fetch` + `jose` OAuth2 (zero heavy `googleapis` bloat; excluded from 4-key `AI_PROVIDERS`). Hard-blocks `gmail.send` scope and `/messages/send`. Calendar CRUD (`Asia/Kolkata`), approval-gated delete (`delete_calendar_event` proposal), secondary `"JARVIS OS"` calendar `ScheduleWindow` sync, Gmail read/thread (`<= 4,000` chars + `redactSecrets()`), `gmail_open_draft` ActionChip, and Morning Briefing enrichment. |
| Selective Reset v8 Hardening                 | `system-reset-service.ts`, `/api/admin/system/reset`, `/api/admin/system/reset/preview`, `SystemResetModal`                                                                                                                                                         | Protects `jarvis:google:access-token:v1`, `ProviderSecret`, `JarvisSettings`, `BrowserSiteConfig`, `AdminUser`, and Portfolio CMS; clears `jarvis:pending-slot:{web,telegram,voice}` when `chat_proposals` is reset. `career_pipeline` also deletes `BrowserSession` rows and their proof objects. Verified in `tests/jarvis-v8-m1..m4.test.ts` + `tests/jarvis-reset.test.ts`.                                                      |

## 14. JARVIS v9.1 Addendum A

Spec: [jarvis-v9.1-addendum-a.md](./jarvis-v9.1-addendum-a.md). Migration `20261203000000_jarvis_v9_1_addendum_a_browser_places`.

| Subsystem   | Key files                                                                  | Behavior                                                                                                                                                                                                                                                                   |
| :---------- | :------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site policy | `src/server/jarvis/browser/site-policy.ts`, `BrowserSiteConfig`            | Modes default `off`. LinkedIn cannot save `auto_with_review`. Naukri and LinkedIn need `riskAckAt`. Daily caps use IST midnight. Monthly units are `ceil(minutes * 2)` against `browserMonthlyUnitCap` (default 15,000).                                                   |
| Sessions    | `session-machine.ts`, `session-service.ts`, `BrowserSession`               | Statuses run `queued` → `connecting` → `logging_in` / `needs_human` / `filling` → `review` → `submitting` → `submitted`, or `failed` / `cancelled` / `expired`. `review` cannot become `submitted` directly.                                                               |
| Proposals   | `apply-proposal.ts`, `proposal-repository.ts`                              | `browser_apply_plan` queues the session inside the approval transaction. `browser_apply_submit` is created at `review` except for LinkedIn.                                                                                                                                |
| Live view   | `live-url.ts`, `BrowserSessionPanel`                                       | `Browserless.liveURL` is stored at `jarvis:browser:live-url:{sessionId}`. Telegram receives `buildBrowserWatchNotice` with Approve / Skip and no URL. Admin iframe `frame-src` allows the three Browserless production hosts.                                              |
| Worker      | `scripts/job-runner/src/worker.ts`, `src/playbooks/`, `src/providers/`     | `playwright-core` `connectOverCDP` for Browserless, or local Chromium. Playbooks: ATS, Naukri (login handoff, then ATS), LinkedIn assist (never clicks Apply or Submit). Token is fetched per session from `/api/jarvis/browser/worker/config` and is not written to disk. |
| Places      | `src/server/jarvis/places/places-service.ts`, ResearchAgent `placesSearch` | `POST https://places.googleapis.com/v1/places:searchText`. Modes `api_key`, `oauth`, `auto`. Field mask required. No-website is a post-filter. Labels are "No website on Google" and "Website on Google".                                                                  |
| Reset       | `system-reset-service.ts`                                                  | `browserSiteConfig` is a protected delegate. Browser sessions leave with `career_pipeline`.                                                                                                                                                                                |

## 15. JARVIS v10 Architecture (`20261204000000_jarvis_v10_architecture`)

| Subsystem                                                      | Key Files / Tables / Routes                                                                                                                                                                                                    | Behavior & Guarantees                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| :------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema Normalization, Multi-Provider Failover & Quota Rotation | `tool-schema-normalizer.ts`, `tool-slice.ts`, `model-factory.ts`, `quota-rotator.ts`, `llm-router.ts`, `circuit-breaker.ts`, `router-config.ts`, `outbound-formatter.ts`, `chat/route.ts`, `CommandChatV9.tsx`                 | Strips unsupported JSON Schema keywords across Gemini/Groq/Mistral/OpenRouter (with Groq numeric relaxation & non-strict `strict: false` OpenAI-compat binding); slices `OpsAgent` tools to `<= 2.2k` tokens/turn; enforces `WRITE_SAFE_MODELS` on tool calls while appending `READ_ONLY_STABLE_FALLBACKS` (`gemini-2.5-flash*`, `mistral-small-2603`, `gpt-oss-20b`, `openrouter/free`) on prose turns; runs `RoutedFallbackRunnable` buffer-before-yield streaming failover with initial/per-chunk timeouts + `EmptyCandidateOutputError` (`30s` cooldown) + per-hop candidate re-evaluation; rotates proactively at 85% TPM/RPM/RPD/TPD & load-balances/saves tokens via `rankBalancedCandidates()`; enforces `52_000ms` SSE deadline guard + `usagePromises` flush & inline `retry_turn` error chips. |
| Canonical StateSnapshot & Idempotency                          | `state-selectors.ts`, `state-snapshot-service.ts` (`jarvis:state:v1`), `write-result.ts`, `turn-state-service.ts`, `planner.ts`, `memory-hygiene.ts`                                                                           | Single-source loan/goal/recurring selectors across Money, Goals, and `StateSnapshot` (e.g., 15% on 10k/66k); `WriteResult<T>` (`changed`/`noop`/`conflict`/`proposal`) on patch tools; assertion & daily-plan interpreter routing; `hasTypedStateHome` episodic memory hygiene.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Complete Observability (`/admin/usage`)                        | `usage-aggregate.ts`, `usage-repository.ts`, `UsageObservabilityDashboard.tsx`, `/api/admin/usage/{overview,errors,cooldowns/reset}`, `src/app/admin/(dashboard)/usage/page.tsx`                                               | Unified hub (`g u`, linked from sidebar `StatusChip`) cleanly separating `AI_USAGE_SURFACES` (`chat`, `embedding`, `transcription`) from infra telemetry (`qstash`, `redis`, `b2`, `google`, `browser`) via parallel bounded queries; hydrates `rpd`/`tpd`/`rpm`/`tpm` from Postgres (`mergeModelQuotaSnapshotsFromDb()`); estimates missing tokens on `200 OK` streams; displays AI Models Used in Window, live rotation breakers (w/ manual reset), sanitized AI/SSE/`TurnFailure` error drilldowns, and third-party APIs.                                                                                                                                                                                                                                                                              |
| Agent Training & Failures Inbox                                | `src/server/jarvis/training/*`, `TurnFailure`, `/api/admin/failures`, `/admin/brain`, `tests/evals/golden/*.jsonl`, `tests/evals/jarvis-v10-eval-runner.test.ts`                                                               | 8-rule Operating Constitution, versioned specialist playbooks, top-3 exemplar retriever, `>= 95%` golden eval release gate (`S1–S9`), and multi-channel (`web`/`telegram`/`voice`/thumbs-down) `TurnFailure` capture + Brain Failures Inbox & redacted exports.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Hybrid Browser Router & 24h Session Vault                      | `browser/providers/*`, `browser/provider-router.ts`, `src/inngest/functions/browser-{apply,login-health}.ts`, `session-vault-service.ts`, `site-login-service.ts`, `login-health-service.ts`, `/admin/settings/browser-logins` | Kernel `remote_exec` primary via Inngest step runs + optional Anchor/Browserless/local CDP fallback; smart provider router (`smart` default, 85% budget guard, 15m breaker); 5 portals (`ats`, `naukri`, `instahyre`, `hirist`, `linkedin` assist-only); AES-256-GCM 24h Session Vault with admin password re-auth and `06:30 IST` health sweeps.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Monochrome Command Deck & Guards                               | `src/app/globals.css`, `tests/jarvis-v10-ui-monochrome.test.ts`, `tests/e2e/jarvis-v10-e2e.test.ts`                                                                                                                            | Strictly black-and-white monochrome UI across all `/admin/**` views matching Today & Chat while keeping public `/` Iron Man portfolio tokens untouched; verified via CI monochrome & centralization guard and headless Chrome Playwright E2E suite (`pnpm test:e2e`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## 16. JARVIS v11 Sovereign Self-Hosted Architecture (`0001_jarvis_v11_additive`)

Spec: [jarvis-v11-prd.md](./jarvis-v11-prd.md) and [backend/README.md](../backend/README.md). Additive Alembic migration `backend/alembic/versions/0001_jarvis_v11_additive.py` (with matching Prisma models in `prisma/schema.prisma`) adds `CandidateApplyProfile`, `ObsidianNoteIndex`, `LlmUsageDailySummary`, `JarvisTask` Google Tasks sync metadata, and `BrowserSession.mode` / `providerUsed` / `obsidianNotePath`.

| Subsystem                                           | Key Files / Services                                                                                                                                   | Behavior & Guarantees                                                                                                                                                                                                                                                                                                              |
| :-------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker Stack & Zero Trust Ingress (`M1`)            | `docker-compose.yml`, `infra/caddy/Caddyfile`, `infra/web/Dockerfile`, `infra/cloudflare/setup.md`, `scripts/init-vault.sh`                            | Zero host-bound ports; outbound `cloudflared` tunnel on `https://divyesh.mezudion.com` behind Cloudflare Access (`/admin*`, `/api/admin*`, `/api/jarvis*`, `/ws/browser*`, `/obsidian*`), routing `/api/*` + `/ws/*` to FastAPI `:8000`, `/obsidian/*` to `:3001`, and `/*` to Next `:3000`.                                       |
| Local PG17 (`<= 1 GB`) + Neon DR (`M1`)             | `backend/app/core/storage_guard.py`, `backend/app/db/{neon_sync,session}.py`, `backend/app/services/b2_storage.py`                                     | Enforces 1,024 MB cap (`02:15 IST` guard: 70% warn, 85% archive/prune + Telegram, 95% shed telemetry + Neon DR failover); compressed `pg_dump` to B2 (`03:30 IST`, `14` daily + `4` weekly); 6h Neon Singapore mirror sync; zero binary blobs stored in PG17.                                                                      |
| FastAPI + ARQ Unified Backend & Thin UI (`M2`)      | `backend/app/{main,api/*,core/utils}.py`, `backend/app/jobs/worker.py`, `src/lib/fastapi-bridge.ts`, `src/server/jarvis/life-os/api-helpers.ts`        | Persistent FastAPI + APScheduler (`AsyncIOScheduler` IST) + ARQ worker (`on_worker_startup` persistent Redis); shared fail-open Redis/settings/ARQ helpers (`core/utils.py`); thin Next.js server bridge (`fetchFastApiJson`, `proxyLifeOsToFastApi`).                                                                             |
| Expanded Multi-Provider Router & Token Saver (`M3`) | `backend/app/router/{model_factory,quota_rotator,circuit_breaker,schema_normalizer,semantic_cache}.py`                                                 | Proactive 85% TPM/RPM/RPD/TPD rotation & balancing across Gemini, Groq, Mistral, OpenRouter, NVIDIA NIM, Cloudflare Workers AI, Kilo Code Gateway, and opt-in `--profile local-llm`; `WRITE_SAFE_MODELS` lock; 768d `gemini-embedding-2` lock.                                                                                     |
| Obsidian Shared `/vault` & Internal MCP (`M4`)      | `backend/app/obsidian/{vault_service,vault_watcher,mcp_server}.py`, `backend/app/rag/{hybrid_retriever,memory_compactor,training_compiler}.py`         | Real-time `watchdog` indexer (offloaded `asyncio.to_thread` directory walk, `sha256` `ObsidianNoteIndex` dedupe, `isPublic` firewall), `obsidian_mcp` FastMCP server, `[[wikilink]]` Markdown capture, and nightly `03:00 IST` Master Dossier / SFT / DPO sync to `99-JARVIS/Dossier/`.                                            |
| Google Workspace MCP & Tasks Two-Way Sync (`M5`)    | `backend/app/google_workspace/{auth,mcp_client,tasks_sync}.py`, `backend/app/api/google_workspace.py`                                                  | Official Python `mcp` Streamable HTTP client targeting `/mcp/v1self` (Gmail drafts only — `gmail.send` hard-blocked; Calendar, Drive, Docs, Sheets, Slides, Contacts) + LWW bidirectional Google Tasks REST sync with Redis tombstones (`*/5` scheduler + instant ARQ push).                                                       |
| Candidate Apply Profile & CDP Live View (`M6`)      | `backend/app/services/candidate_profile.py`, `backend/app/browser/{provider_router,local_runner,session_manager}.py`, `BrowserSessionPanel.tsx`        | Resume auto-hydration + interactive AI Q&A (`0–100%` Readiness Meter); `local_indian_ip` Playwright Chromium primary (`< 80%` RAM, 1 concurrent session) streaming CDP `Page.startScreencast` over Redis pub/sub -> `/ws/browser/{session_id}` with inline `Pause` / `Take Over` / `Approve Submit` / `Save to Obsidian` / `Kill`. |
| Quality, Pre-commit & CI Parity                     | `backend/pyproject.toml`, `backend/tests/fakes.py`, `scripts/verify-backend.sh`, `.lintstagedrc.json`, `.husky/pre-commit`, `.github/workflows/ci.yml` | Strict Ruff (`E,F,I,UP,B,SIM,PIE,RUF,ASYNC`) + Prettier + ESLint (`--max-warnings=0`) + TypeScript + `pytest` (`35` backend tests) + `pnpm test:evals` (`41` evals) + `pnpm test` (`327` unit tests / `82` suites) + `docker compose config -q`.                                                                                   |

## 17. JARVIS v11.1 Google SSO Gate, AI Onboarding & UI/API Contract Parity

Spec: [jarvis-v11.1-google-sso-onboarding-prd.md](./jarvis-v11.1-google-sso-onboarding-prd.md). Migrations: `prisma/migrations/20261208000000_google_sso_user_onboarding/` and `backend/alembic/versions/0002_jarvis_assistant_name.py`.

| Subsystem                                           | Key Files / Routes / Services                                                                                                                                                                         | Behavior & Guarantees                                                                                                                                                                                                                                                                                                                                                                                            |
| :-------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google OAuth SSO & `.env` Gate                      | `src/app/api/auth/google/{login,callback}/route.ts`, `src/server/auth/user-service.ts`, `src/app/api/auth/waitlist/confirm/route.ts`, `SaasComingSoonDialog.tsx`                                      | Unified PKCE Google OAuth 2.0 login + Workspace consent (strictly excludes `gmail.send`), enforces `.env` `ADMIN_EMAIL` gate when `SAAS_MODE !== "true"`, captures non-admin Google sign-ins as `User` (`role: "waitlist"`) without issuing `portfolio_admin_session`, and redirects owners without `onboardingCompletedAt` to `/admin/onboarding`.                                                              |
| 3-Step AI Onboarding & Drive Import                 | `src/app/admin/onboarding/page.tsx`, `OnboardingWizard.tsx`, `GoogleDriveResumePicker`, `src/app/api/admin/onboarding/{resume,interview,complete}/route.ts`, `src/context/assistant-name-context.tsx` | Step 1 supports PDF upload or Google Drive import (`GET /api/admin/google/drive/resumes`, `POST /api/admin/resume/from-drive`); Step 2 runs adaptive Q&A with customizable `assistantName` (`1–24` chars); Step 3 commits `PersonaRule`, `LifeGoal`, `ScheduleWindow`, `JarvisSettings`, re-signs JWT (`onboardingComplete: true`), and dispatches `self_trainer` before redirecting to `/admin/chat?welcome=1`. |
| Docker Migration, Cgroup & Caddy Routing            | `docker-compose.yml` (`migrate`, `migrate-backend`), `infra/systemd/jarvis.slice`, `infra/caddy/Caddyfile`                                                                                            | Dedicated `migrate` (Prisma) and `migrate-backend` (Alembic) init services block `web`/`api`/`worker` startup until schema migrations succeed; services run under `jarvis.slice`; Caddy routes `/api/auth/google/*`, `/api/auth/waitlist/*`, and `/api/admin/onboarding/*` to `web:3000` while proxying `/api/*` and `/ws/*` to `api:8000`.                                                                      |
| FastAPI `StateSummaryPayload` & Quick Action Parity | `backend/app/services/state_snapshot.py` (`get_ui_state_summary()`), `backend/app/api/life_os.py`, `ChatContextDrawer.tsx`, `TodayClient.tsx`, `StatusChip.tsx`, `CommandChatV9.tsx`                  | `GET /api/admin/state/summary` returns the exact `StateSummaryPayload` contract (`dateLabel`, `istDateKey`, `greeting`, `salutation`, `goals`, `tasks`, `habits`, `money`, `schedules`, `services`, `setup`) honoring `includeHealth` and `includeSetup`; `POST /api/jarvis/actions/quick` returns `"ok": True`; frontend drawers/status widgets enforce defensive array/property guards.                        |

## 18. JARVIS v12 Commercial SaaS, Glass-Box & Live Browser OS (M1–M5)

Spec: [jarvis-v12-prd.md](./jarvis-v12-prd.md). Migrations: `backend/alembic/versions/0003_jarvis_v12_m1_browser_glassbox.py`, `0004_jarvis_v12_m3_onboarding_preferences.py`, and `0005_jarvis_v12_m4_multitenant_rls.py` (with matching Prisma models in `prisma/schema.prisma`).

| Subsystem                                         | Key Files / Routes / Services                                                                                                                                                               | Behavior & Guarantees                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Glass-Box Trace & Smart Browser (`M1`)            | `ExecutionTraceAccordion.tsx`, `LiveBrowserDock.tsx`, `CommandChatV9.tsx`, `backend/app/browser/{intent_router,local_runner,session_manager}.py`                                            | Streams typed SSE events (`step_start`, `thinking_delta`, `step_complete`, `browser_session_event`, `approval_required`, `error_diagnostic`) with 15s keepalive heartbeats; disambiguates DRM/media URLs (External Tab vs. Docker Chromium); embeds `<canvas>` CDP WebSocket dock with `Pause`, `Take Over` mutex, `Kill`, SSRF `page.route()` blocklist, and 10-minute idle reaper.                                                    |
| Universal Approval Engine & Live Voice (`M2`)     | `backend/app/services/approval_engine.py`, `POST /api/jarvis/approvals/{id}/decide`, `GET /api/jarvis/approvals/stream`, `use-approval-sync.ts`, `ApprovalCard.tsx`, `live-call-drawer.tsx` | Idempotent 60s Redis-locked approval executor across all proposal kinds with pre-commit lock release on error and Redis pub/sub SSE sync across Chat, Live Call, Browser Dock, and Telegram; `LiveCallStageV2` streams interim transcripts, inline step pills, `via Voice` badges, and enforces the 1-pending-proposal voice guard.                                                                                                     |
| 5-Stage Onboarding & Behavior Matrix (`M3`)       | `OnboardingDraft`, `backend/app/api/onboarding.py`, `OnboardingWizard.tsx`, `BehaviorPreferencesMatrix.tsx`, `/admin/preferences`, `/api/onboarding/*`                                      | Compulsory Google SSO onboarding covering live-verified BYOK/Browser keys with micro-guides, 7-row behavior dropdown matrix, PDF + Drive resume hydration, Job Platform/CTC/Notice readiness, full Life/Schedule/Habits/Loans setup, and Live Voice Co-Pilot.                                                                                                                                                                           |
| Multi-Tenant SaaS Isolation & Billing (`M4`)      | `Tenant`, `0005_jarvis_v12_m4_multitenant_rls.py`, `security.py` (`derive_tenant_dek`), `entitlements.py`, `billing.py`, `BillingPanel.tsx`, `/api/billing/*`                               | `SAAS_MODE` tenant provisioning, composite `(tenantId, ...)` unique indexes + PostgreSQL `FORCE ROW LEVEL SECURITY` (`set_config('app.current_tenant_id', ...)`), HKDF-SHA256 per-tenant encryption, `t:{tenantId}:` Redis / `/vault/tenants/{tenantId}` / `tenants/{tenantId}/` B2 isolation, Starter/Pro/Ultra entitlements & metering, and Stripe + Razorpay checkout/raw-body HMAC webhooks (7d Redis dedupe + downgrade handling). |
| Founder Analytics, `/u/[username]` & Evals (`M5`) | `/admin/saas-metrics`, `SaasMetricsDashboard.tsx`, `GET /api/admin/saas-metrics`, `src/app/u/[username]/page.tsx`, `tests/evals/golden/s10-v12-capabilities.jsonl`                          | Monochrome Founder MRR, tier mix & 5-stage onboarding funnel dashboard; shareable `/u/[username]` public Recruiter AI page with `"Powered by JARVIS OS"` badge & reserved-slug protection; S10 v12 golden evals (`>= 95%` release gate).                                                                                                                                                                                                |

## 19. JARVIS v13 Three-Plane Isolation, Owner HQ & Multi-Tenant Telegram

Spec: [JARVIS v13 — Three-Plane SaaS, Owner HQ & Multi-Tenant Telegram (PRD + System De.md)](./JARVIS%20v13%20—%20Three-Plane%20SaaS,%20Owner%20HQ%20&%20Multi-Tenant%20Telegram%20(PRD%20+%20System%20De.md). Migrations: `0006_platform_plane.py` through `0010_jarvis_v13_agentic_os.py`.

| Subsystem         | Key paths                                                                                                 | Behavior                                                                                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two public hosts  | [two-host-production-layout.md](./two-host-production-layout.md), `infra/caddy/Caddyfile`, `src/proxy.ts` | `PUBLIC_HOST` (= `HQ_HOST`): portfolio + owner `/admin` + `/hq` + `/api/owner/*` → `owner_api:8001`. `APP_HOST`: tenants only; `/api/owner/*` → **404**. |
| Sessions          | `__Host-jv_t`, `__Host-jv_o`, `backend/app/core/security.py`                                              | Separate tenant vs owner JWT cookies and signing roots.                                                                                                  |
| Owner HQ API      | `backend/app/owner_main.py`, `backend/app/api/owner_hq.py`                                                | Platform secrets, tenant telemetry inspector, audit chain — no tenant content tables on owner role.                                                      |
| Tenant ARMS (v13) | `0010_jarvis_v13_agentic_os.py`, `app/skills/*`, `app/api/command_center.py`                              | `JarvisSkill`, `JarvisArtifact`, `/admin` Command Center hydration, headless skill SSE runner.                                                           |
| Telegram MT       | `app/api/telegram_mt.py`, `app/services/telegram_mt.py`, `app/jobs/worker.py` (`tg_update_job`)           | Official bot webhook; per-tenant pairing; owner read-mostly `/hq` telemetry commands.                                                                    |

## 20. JARVIS v14 Dual-Plane ARMS Command Center

Spec: [jarvis-v14-agentic-os-prd.md](./jarvis-v14-agentic-os-prd.md). Migration: **`0011_jarvis_v14_agentic_os.py`** + Prisma `20261214000000_jarvis_v14_agentic_os`.

| Subsystem       | Key paths                                                                                       | Behavior                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared UI shell | `src/components/admin/command-center/AgenticCommandCenter.tsx`, `react-grid-layout`             | `plane: tenant \| owner_personal \| owner_hq`; independent layout persistence (tenant settings vs `OwnerDashboardConfig.ownerHqLayoutJson`). |
| Tenant plane    | `jarvis.mezudion.com` `/admin`, `GET /api/jarvis/command-center`                                | Widgets: Micro-Apps, Calendar, Inbox, Skills Deck, Routines, Today Pulse; Vault editor drawer (no `/obsidian/`).                             |
| Owner Personal  | `divyesh.mezudion.com` `/admin` + `/hq?mode=personal`, `GET /api/owner/personal/command-center` | Personal bridge on `owner_api:8001`; owner also uses `/api/jarvis/*` on same host for default tenant.                                        |
| Owner SaaS HQ   | `/hq?mode=hq`, `GET /api/owner/command-center`, `app/owner/*`                                   | Platform pulse, browser fleet, tenant funnel, owner ops skills; artifacts in `OwnerOpsArtifact`.                                             |
| Entitlements    | `app/services/arms_entitlements.py`                                                             | Skill count, effort caps, scheduled skills, artifact bytes, pinned micro-apps by Starter/Pro/Ultra.                                          |
| Security        | `ArtifactViewerModal.tsx`, `preview_security_headers()`                                         | iframe `sandbox="allow-scripts allow-forms"` **without** `allow-same-origin`; CSP `default-src 'none'` on preview routes.                    |

## 21. JARVIS v15 Flagship Agentic OS

Spec: [jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md). Migration: **`0012_jarvis_v15_flagship_os.py`** + Prisma `20261215000000_jarvis_v15_flagship_os`.

| Subsystem           | Key paths                                                                                                                                 | Behavior                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Tier-1 fast reads   | `app/router/tier1_fast_read.py`, LangGraph `pre_router_node`                                                                              | 0-LLM Redis/StateSnapshot reads after approval gate; bail-out on analytics, mutations, multi-clause turns. |
| HUD `ui_command`    | `CommandCenterUiBus.tsx`, SSE `ui_command`, `ui_command_allowlist.py`                                                                     | Allowlisted open artifact / route / schedule while voice stays live.                                       |
| Job orbs            | `job_orb_events.py`, `GET /api/jarvis/jobs/stream`, `OrbJobNodes.tsx`, `ActiveJobsDock.tsx`                                               | Pub/sub lifecycle for skills, browser, miners; max four orb nodes.                                         |
| Voice v15           | `app/api/v15_flagship.py` (`live-token`, `live-tool`, `live-sync`), `LiveCallStageV3`, `use-gemini-live-voice.ts`, `kokoro-tts.worker.ts` | Classic default; opt-in Gemini Live ephemeral tokens; local Kokoro worker isolated from SSR bundles.       |
| Skill mining & wiki | `app/skills/miner.py`, `app/obsidian/wiki_compiler.py`, `SkillDiscoveryModal.tsx`                                                         | Log miner + graduation fields on `JarvisSkill`; incremental `10-Raw/` → `20-Wiki/` + `AGENTS.md`.          |
| Power-user doors    | `JarvisApiToken`, `packages/jarvis-obsidian-plugin/`, `app/owner/terminal.py`, `OwnerTerminalDrawer.tsx`, `jarvis-agent-sandbox`          | `jvp_…` PATs; HQ-only `@xterm/xterm` + `OwnerTerminalSession` (tenant role revoked).                       |

---

## 22. Current product: how every feature works

This section describes the tree as it runs on 26 Dec 2026. Alembic head is **`0029_task_review_graph`** (after `0028_editable_approvals`). Prisma matches that revision (`20261226120000_task_review_graph`).

Editable approvals keep `JarvisProposal` as the authoritative record. Manual, chat, and voice edits PATCH the current revision. Approve stays disabled until the editor is clean. Destination links use `/life-os?tab=&id=`. `LANGCHAIN_DRAFT_EDITS`, `LANGGRAPH_TASK_REVIEW`, and `OBSCURA_ENABLED` default off. Task-create reviews may pause on a LangGraph interrupt when the graph flag is on; a checkpoint cannot grant permission. Obscura is an optional Compose profile (`--profile obscura`) reachable only from the worker.

### 22.1 Deployment

`docker-compose.yml` runs one application API, not a separate Owner HQ process.

| Service    | Role                                                                                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caddy`    | Internal reverse proxy. `PUBLIC_HOST` (`divyesh.mezudion.com`) and `JARVIS_HOST` (`jarvis.mezudion.com`) both send `/api/*` and `/ws/*` to `api:8000` and everything else to `web:3000`.              |
| `web`      | Next.js 16 standalone UI.                                                                                                                                                                             |
| `api`      | `app.main:app` on port 8000. Portfolio CMS, JARVIS, voice, browser, Life OS, Obsidian, Telegram, recruiter.                                                                                           |
| `worker`   | `arq app.browser.worker.WorkerSettings` with Playwright installed. Jobs: browser sessions, skill suggestions, turn-memory distillation, `run_swarm`. `max_jobs` is 4, so one swarm occupies one slot. |
| `migrate`  | One-shot Prisma migrate before `api` and `worker` start.                                                                                                                                              |
| `postgres` | `pgvector/pgvector:0.8.7-pg17` (`jarvis-postgres`) on network `jarvis-network`. `storage_guard` enforces the 1 GB cap.                                                                                |
| `redis`    | Sessions, cooldowns, voice usage, live event pub/sub, ARQ.                                                                                                                                            |

`./data/obsidian-vault` is mounted at `/vault` on `api` and `worker`. There is no Obsidian desktop container and no `owner_api` service in this compose file. `backend/app/owner_main.py` is a health-only stub (`GET /api/owner/health`) and is not started by Compose. `src/server/jarvis/`, `scripts/job-runner/`, and `packages/jarvis-obsidian-plugin/` are not in this tree. `pnpm jarvis:apply` and `pnpm jarvis:worker` exit immediately.

Scheduled work inside the API process (`Asia/Kolkata`):

| Job              | When             | What it does                                                                |
| ---------------- | ---------------- | --------------------------------------------------------------------------- |
| Storage guard    | 02:15            | Measures Postgres, prunes at the high-water marks, emits a Neural Core run. |
| Memory compactor | 02:30            | Merges near-duplicate memory clusters (cosine ≥ 0.82).                      |
| B2 backup        | 03:30            | Compressed `pg_dump` upload through `neon_sync.run_nightly_b2_backup`.      |
| Gmail monitor    | Every 15 minutes | Runs only when `JarvisSettings.gmailMonitorEnabled` is true.                |

Neon mirror (`python -m app.db.neon_sync sync-neon`) and the one-time import (`import-neon`) are operator CLIs. They are not registered on the API scheduler.

### 22.2 Two hosts and what each page does

`src/proxy.ts` is the host gate. Sessions are `portfolio_admin_session` or `__Host-jv_t`, both HS256 JWTs signed with `AUTH_SECRET`.

| Host                   | What a visitor gets                                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `divyesh.mezudion.com` | Public portfolio at `/`. Signed-in CMS at `/admin` (projects, experience, skills, resume). JARVIS routes (`/today`, `/chat`, …) also work here after login at `/login` or `/admin/login`. |
| `jarvis.mezudion.com`  | `/` redirects to `/today` when signed in and `/login` otherwise. `/admin` redirects into that same JARVIS home. Portfolio CMS stays on the public host.                                   |

Password login checks `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Google OAuth is `GET /api/auth/google/login` → callback, and `GET /api/auth/google/connect-workspace` links Gmail for the monitor.

JARVIS navigation (`src/components/jarvis/jarvis-hud-nav.tsx`):

| Route        | What it is                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `/today`     | Spatial Neural Core. Live tool orbits, running jobs, and jumps into Brain, Life OS, Obsidian, and Browser.                             |
| `/chat`      | Multi-session chat, agent and model pickers, execution trace, voice stage, approval cards, save-to-Obsidian.                           |
| `/brain`     | Memory graph over retrieved knowledge.                                                                                                 |
| `/life-os`   | Goals, projects, habits, tasks, and the finance ledger.                                                                                |
| `/obsidian`  | Vault browser: read, write, wikilinks, sync, project linking, wiki compile.                                                            |
| `/skills`    | Create, pin, run, and stop `JarvisSkill` rows.                                                                                         |
| `/artifacts` | Browse, preview, pin, and archive `JarvisArtifact` rows.                                                                               |
| `/browser`   | Live browser dock, copilot threads, cookie vault, candidate apply profile.                                                             |
| `/settings`  | Assistant name, LLM rotation, per-agent model overrides, Gmail monitor, browser default, voice providers, encrypted API keys.          |
| `/recruiter` | Signed-in recruiter Q&A grounded on published portfolio rows, plus a voice panel. Not in the main pill; it is still a protected route. |

Public portfolio pages stay in `src/app/(portfolio)` (Three.js, GSAP, Lenis). `GET /api/resume` streams the active resume. `/u/[username]` is a public profile built from published CMS content. Recruiter answers require a session (`POST /api/recruiter/ask`).

Next.js does not run the agent. Catch-all routes under `src/app/api/**` proxy to FastAPI with `fetchFastApiJson()` (`src/lib/fastapi-bridge.ts`). CMS writes that stay in Next live under `src/app/api/admin/cms/**`.

### 22.3 One chat turn (Neural Core)

`POST /api/jarvis/turn` and the voice turn routes call `run_neural_turn()` in `backend/app/services/orchestrator.py`.

```mermaid
flowchart TD
    user["Chat or voice utterance"] --> route["route_prompt_to_agents"]
    route --> run["JarvisExecutionRun + pre_route event"]
    run --> fast{"High-confidence intent?"}
    fast -->|yes| tool["Execute one tool, deterministic reply"]
    fast -->|no| rag{"Skip RAG?"}
    rag -->|short greeting or single mutation| llm["LLM with sliced tools"]
    rag -->|otherwise| recall["Session memory + global embeddings + vault search"]
    recall --> llm
    llm --> calls{"Tool calls?"}
    calls -->|yes| batch["Execute tools, then synthesize"]
    calls -->|no| reply["Stream reply tokens"]
    tool --> reply
    batch --> reply
    reply --> save["Save JarvisMessage, enqueue memory distill"]
    save --> skill{"Long or multi-step turn?"}
    skill -->|yes| suggest["ARQ suggest_skill_from_turn_job"]
    skill -->|no| done["SSE done"]
    suggest --> done
```

1. **Routing.** `agent_id` `auto` keyword-matches up to four specialists. A named agent (`life_os`, `research`, `obsidian`, `browser`, `gmail`, `skills`, `strategy`) is used as-is. Default when nothing matches: `obsidian` and `life_os`.
2. **Telemetry.** `start_run()` writes `JarvisExecutionRun`. Every step is a `JarvisToolCallEvent` and a Redis publish on `jarvis:live:events`. `/today` and the chat trace read `GET /api/jarvis/events/stream`. `POST /api/jarvis/runs/{id}/cancel` and `POST /api/jarvis/runs/cancel-active` stop the turn.
3. **Fast path.** `_match_high_confidence_intent()` runs one tool with no planner LLM (read Life OS, open a URL, and similar unambiguous commands). Calendar questions such as `What events are on 24 Dec 2026?` read the asked day. Create/update/delete/reschedule/cancel wording skips that read preroute. Ambiguous browser launches return a clarification card instead of guessing a provider.
4. **Recall.** Otherwise the turn loads the latest persona, the last eight messages in the same chat session, and — unless the prompt is a short greeting or a single-entity mutation — session chunks, global embeddings, and up to three Obsidian hits.
5. **Tools.** `get_tool_names_for_agents()` keeps at most six tools. The tool-selection hop sets `prefer_fast_non_reasoning` so `llm_router` tries the fast tool-capable models first (`_FAST_TOOL_MODEL_IDS` in `llm_router.py`).
6. **Writes wait.** `propose_crud`, `workspace_propose`, `gmail_propose_send`, and `browser_open_or_apply` queue a `JarvisProposal`. Calendar mutations read the asked day first, then queue one `workspace_propose` per eligible private timed event. Recurring, guest, all-day, or shared events stay on Google Calendar. `propose_crud` is Life OS and finance only. If a model prints `propose_crud` or `workspace_propose` JSON as chat text, the turn recovers that payload into a real proposal or asks for a clearer change. Tool JSON is never the user-facing reply. `decide_approval()` (`POST /api/jarvis/proposals/{id}/decide`, also batch) takes a 60-second Redis lock and applies the side effect once. Approval requires the current `revision`, server `payloadHash`, and an idempotency key. Incomplete drafts stay in status `draft` until required fields are present. `GET/PATCH /api/jarvis/proposals/{id}` and `POST .../suggest` edit the same revisioned draft from Chat, Today, and Approvals. Approve sends the revision and `payloadHash` the editor reviewed; a newer server revision returns 409 instead of saving unseen edits. On viewports under 640px the shared editor portals to `document.body` as a full-height sheet so chat `content-visibility` cannot clip it. Money writes use `finance_amounts.py`; missing amounts never become 1 paisa. Planning-only budget prompts pin `Planning only · No ledger transactions` on the chat session. `JarvisSettings.requireApprovalForCrud` defaults to true. `editableApprovalsEnabled` turns on the shared editor.
7. **After the reply.** The assistant message stores run id, agents, model, proposals, browser cards, and saved notes. `distill_turn_memory_job` writes session memory off the request path. If the prompt is at least 18 characters and the turn used two or more agents or a substantial tool result, `suggest_skill_from_turn_job` asks the Skill Architect and, when it finds a repeatable workflow, attaches `skillSuggestion` to that message and publishes a `skill_suggestion` frame.
8. **Swarm (optional).** After background-task routing, `maybe_start_swarm()` may queue a durable swarm. Default Swarm mode is **off**; `/swarm` still forces one. Voice turns never swarm. The lead writes 2–5 read-only steps onto `DurableTaskRun` / `DurableTaskStep`, the decision API assigns a free model per step, workers run at most 3 at a time with one retry, and the lead writes one final answer. Invalid plans fall back to the single-agent flow. Chat and Today show the shared swarm panel. Workers publish `swarm_update` SSE frames and do not write into the chat run’s numbered event sequence. Cancel: `POST /api/jarvis/swarms/{id}/cancel`. Retry a failed step: `POST /api/jarvis/swarms/{id}/steps/{stepKey}/retry`.

### 22.4 Agents and the tools they can call

Defined in `backend/app/services/agent_registry.py`.

| Agent       | Job                                       | Tools                                                                                                                                       |
| ----------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto`      | Picks specialists.                        | The union of the matched agents, capped at eight. Fallback set: Life OS read, propose CRUD, research, save note, Gmail check, browser open. |
| `life_os`   | Tasks, habits, goals, budgets, reminders. | `life_os_read`, `propose_crud`                                                                                                              |
| `research`  | Web research, lead discovery, papers.     | `research`, `obsidian_save_note`                                                                                                            |
| `obsidian`  | Notes, canvases, project links, wiki.     | `obsidian_read_note`, `obsidian_search_vault`, `obsidian_save_note`, `obsidian_create_canvas`, `obsidian_link_project`                      |
| `browser`   | Live browser and job apply.               | `browser_open_or_apply`                                                                                                                     |
| `gmail`     | Inbox attention and draft replies.        | `gmail_check_attention`, `gmail_propose_send`                                                                                               |
| `workspace` | Calendar, Drive, and Sheets reads.        | `workspace_read`, `workspace_propose`                                                                                                       |
| `skills`    | Build and run reusable workflows.         | `life_os_read`, `workspace_read`, `gmail_check_attention`, `research`, `obsidian_search_vault`, `obsidian_save_note`                        |
| `strategy`  | Resume, interviews, career decisions.     | `life_os_read`, `research`, `obsidian_save_note`                                                                                            |

`research()` in `research_router.py` picks Firecrawl, Google Places, or Tavily from the question and whichever keys are stored. If the prompt or skill names Firecrawl, Firecrawl runs first and Tavily is only a fallback. Chat injects today's date and timezone, emits a receipt for every tool, and rewrites replies that claim a Calendar, Places, or vault read without that receipt. Swarm workers keep `workspace`, `life_os`, `gmail`, and `obsidian` agent IDs and execute the matching read-only tool before the worker model runs.

`GET /api/jarvis/tools` is the HUD catalog (Obsidian, Brain, Life OS, finance, browser, Google, Telegram, skills, model providers, backup). That catalog describes orbits on `/today`. The callable tools above are what a turn is allowed to invoke.

### 22.5 Model routing

`backend/app/services/llm_router.py` only considers providers that have a key in the vault. `JarvisSettings.llmRotationPolicy` is `free_first_best` (default) or `best_quality`.

- **free_first_best** rotates free-tier models with quality ≥ 85, then weaker free models, then paid models.
- **best_quality** sorts by the catalog quality score.
- A per-agent override in `agentModelOverrides`, or a picker choice on `/chat`, pins provider and model for that turn.
- Models that recently returned 429 sit behind Redis cooldown keys `jarvis:llm:cooldown:*`. Healthy models are preferred; cooled models are the fallback.
- Tool hops drop reasoning-only models. Write tools require `write_safe` on the `ModelSpec`.
- Planning and synthesis use longer timeouts (`plan`, `synth`, `swarm_worker`). `list_eligible_models()` hides providers over their per-minute token cap so parallel workers do not all land on Groq’s 8K TPM budget.
- Gemini stays blocked until `GEMINI_BILLING_CONFIRMED=true`.

Catalog providers: Gemini, Groq, OpenRouter, Mistral, NVIDIA NIM, and, when those keys exist, OpenAI, Anthropic, and DeepSeek. Embeddings for Brain recall stay on the existing 768-d Gemini embedding path in `app/rag/`.

### 22.6 Voice

Two HTTP surfaces share one provider registry (`backend/app/services/voice/`).

| Surface       | Routes                                                                                                                                                                   | Used by                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| JARVIS voice  | `POST /api/jarvis/voice/transcribe`, `/speak`, `/live-token`, `/turn`, `/audio-turn`                                                                                     | Today orb and Chat voice stage. `/turn` and `/audio-turn` run a Neural Core turn and can speak the reply. |
| Unified voice | `POST /api/voice/tts`, `/stream`, `WS /api/voice/realtime/ws`, `GET /voices`, `POST /clone`, `/agent`, `/agent/session`, `POST /transcribe`, `GET /health`, `GET /usage` | Settings voice picker, cloning, hosted voice agents.                                                      |

TTS fallback order: Fish Audio → Murf → ElevenLabs → OpenAI → Azure → Google → Edge TTS. Free policies force Fish Audio `s2.1-pro-free` (saved `s3-pro-free` is aliased) and keep Murf/ElevenLabs behind `JARVIS_CONFIRMED_FREE_TTS`. A Fish Audio 402 retries once with the free model named in the error, then the chain continues to Edge TTS. Live-call playback falls through to `/api/voice/stream` and browser speech if websocket TTS fails. Voice-agent sessions only use Fish Audio and ElevenLabs. A provider that fails three times opens a two-minute circuit. Monthly usage and error counters live in Redis.

STT default order: ElevenLabs → Fish Audio → Groq Whisper → Gemini. **Hinglish** (`speechLocale` `hinglish` or `hi`) uses Groq → Gemini → Fish Audio → ElevenLabs. Browser captions stay on `en-IN`. Whisper is prompted in English so Indian English is not pulled into Hindi. If a Hinglish transcript comes back in Devanagari for an English utterance, or in Arabic script, the service tries the next provider. `speechLocale` defaults to `en-IN` inside `JarvisSettings.modelPreferences.voice`.

Hands-free turns use server VAD (`silenceDurationMs` 700, `prefixPaddingMs` 300). Kokoro and the browser speech synthesizer are in `excludedProviders`; spoken replies come from the provider chain above. Settings lists Fish Audio and ElevenLabs voices from `GET /api/voice/voices` and can clone a voice with `POST /api/voice/clone`.

### 22.7 Chat sessions

`JarvisChatSession` (`0015`) has title, `agentId`, pinned, archived, and `lastMessageAt`. `JarvisMessage.sessionId` scopes history. `/chat` lists, creates, renames, pins, and deletes sessions through `/api/jarvis/chat/sessions`. The first user message renames a "New Chat" session from the prompt (56 characters). Recall and the voice turn both filter messages to the active session.

### 22.8 Today, Brain, and Obsidian

`/today` renders `TodayHudClient` from `GET /api/jarvis/today` plus the live event stream. Each orbit in `tool_registry.py` reports status from real configuration (keys present, browser sessions running, Gmail linked, skills count). Active swarms appear in the same overview panel as background tasks, and the planner region pulses on `swarm_update`. Live agent and tool tags sit on the brain from running SSE events, skill runs, and swarm workers; the header chip mirrors that live label instead of staying on `Thinking · routing turn` once a tool event exists. Clicking a tag opens the inspector on that event. Skill output opens a centered document overlay over the dimmed deck, including chat prompts that run a pinned skill by name. Calendar chat reads keep event titles and times in the tool projection, treat `workspace_read_N` receipts as Calendar evidence, and answer dated questions such as `events on 24 Dec 2026` from the asked day's bounds. Calendar deletes, including `except` title filters, queue approval cards instead of printing tool JSON.

`/brain` reads `GET /api/brain/graph` and node detail. `POST /api/brain/retrieve` and `POST /api/brain/memories` are the manual memory API. Nightly compaction is the 02:30 job.

`/obsidian` talks to `/api/obsidian/*`: list and read notes, create and update Markdown, search, backlinks, suggest a title, link a note to a `WorkspaceProject` (`obsidianPath` from migration `0014`), sync the vault index, and compile `10-Raw/` into `20-Wiki/`. The watcher in `vault_watcher.py` indexes `/vault` while the API is up. Narrative notes stay in Markdown. Tasks, money, habits, and goals stay in Postgres.

### 22.9 Life OS

`/life-os` and `/api/life-os/*` cover areas, goals, projects, tasks, subtasks, habits and habit logs, budgets, ledger entries, commitments, schedules (including run-now), reminders, and notifications. Chat mutations go through `propose_crud` when approval is required. Direct REST writes from the Life OS page are the explicit user action. Creates stamp `tenantId` and `ownerId`. Lists, updates, and deletes use `owned()`. Uncaught SQL errors return JSON instead of a bare 500. Danger Zone preview and delete also count leftover rows that `owned()` hides. Paused habits stay listed so Resume and Delete remain available. The page refetches on remount and when the tab becomes visible.

### 22.10 Skills and artifacts

`/skills` and `/api/jarvis/skills` create, edit, delete, and run skills. Lists use `owned()` with the signed-in account scope. A run calls `execute_skill_run()` and streams telemetry on the same event bus. Today shows that Markdown in the centered skill document overlay. If the skill names Firecrawl, research tools try Firecrawl first, while Tech News still searches with the skill's news query rather than the provider name. Daily Brief forces Calendar, Gmail, and Life OS reads when the instructions mention those sources, computes free windows on the server from Calendar events and active schedules, drops paused or future reminders, appends a Gmail section when the model omits one, drops news outside the skill date window, and does not count a skipped required source toward `proven`. Swarm worker cards include `sources` such as `life_os_read` and `workspace_read:N`. Count-style Life OS and Calendar swarm steps write a deterministic sourced answer. The Skill Architect (`skill_architect.py`) proposes a reusable skill after a substantial turn and, once approved, writes `JarvisSkill` plus `90-Skills/<slug>/SKILL.md` in the vault.

`/artifacts` and `/api/jarvis/artifacts` list, open, pin, edit, and archive generated files. The page is a split pane with a Markdown preview.

### 22.11 Browser

`/browser` and `/api/browser/*` manage sessions, site policies, providers, connections, and the cookie vault.

- Providers in `browser/providers.py`: Docker Chromium in the worker, Browserless, Anchor, and Kernel.
- `JarvisSettings.defaultBrowserProvider` defaults to `ask`, so a chat command can return a choice card before a session starts.
- Launch goes through `browser_open_or_apply` or `POST /api/browser/launch`, then ARQ `execute_browser_session_job`.
- The dock plays CDP screencast frames (`GET /api/browser/sessions/{id}/stream` and `/frame`) and the muxed live video at `GET /api/browser/sessions/{id}/video`. The video subscriber stays up while the Redis lease is held and chunks keep arriving; a stall longer than about 15 seconds ends that subscriber. The UI shows Reconnecting until retries are exhausted. Take Over, pause, and kill are session commands.
- Cookies are encrypted (AES-256-GCM) in the session vault. Capture is `POST /sessions/{id}/capture-cookies`. Import and delete are `/api/browser/vault`.
- Copilot threads are `/api/browser/chats` plus `POST /api/browser/copilot`.
- `CandidateApplyProfile` (`GET`/`PUT /api/browser/candidate-profile`) holds the apply answers (notice, salary, links, custom Q&A). Job-board discovery stays assist-only; submit still needs a proposal.

### 22.12 Gmail

`gmail_monitor.py` stores OAuth tokens in `GoogleOAuthCredential` (encrypted access and refresh tokens). The poll reads message metadata, classifies urgency with the LLM router, and stores `GmailTriageItem` (sender, subject, snippet, urgency, suggested action). It does not store full message bodies as the system of record.

Scopes are readonly Gmail, compose, calendar readonly, and tasks. Sending is `gmail_propose_send`: a `JarvisProposal` the user approves in chat. `GET /api/jarvis/gmail/attention`, `POST /api/jarvis/gmail/sync`, and dismiss live next to the chat inbox strip. The monitor stays off until Settings enables it.

`approval_engine.py` still imports `app.google_workspace`, and that package is not in the tree. Inbox triage that is actually wired is the Gmail monitor above, not a Google MCP client.

### 22.13 Settings and secrets

`/settings` and `/api/settings` plus `/api/jarvis/settings` edit assistant name, rotation policy, agent model overrides, Gmail polling, CRUD approval, and the default browser provider.

`ProviderSecret` (`0014`) is keyed by `keyName` with `category`, `label`, `encryptedValue`, `iv`, `authTag`, `lastFour`, and last test status. The older `provider` / `ciphertext` columns were migrated in place. Categories in the UI: AI / LLM, Research & Search, Browser Cloud, Voice, Google OAuth, Telegram, Backblaze B2. `PUT /api/settings/secrets/{key}` writes a value; `POST .../test` probes it (Fish Audio synthesizes with `s2.1-pro-free`; ElevenLabs probes a voice the key can use; Murf lists voices with `model=GEN2`). Gemini 401 is reported as a rejected key. Browserless probes `/meta` first and falls back to `/pressure`. ElevenLabs HTTP 0 is reported as a network error. Google Tasks HTTP 403 is distinguished from Gmail/Calendar OK. Values are not returned to the client after save.

Private model access stays deny-by-default. Settings shows **Blocked** until `JARVIS_TRUSTED_PRIVATE_PROVIDERS` lists the saved providers. Gemini also needs `GEMINI_BILLING_CONFIRMED=true`. Changing Strict Free in the UI cannot override that allowlist.

The signed-in owner can delete personal JARVIS data from the Settings danger zone. `GET /api/settings/data/preview` returns live counts. `POST /api/settings/data/delete` requires `{ categories, confirmationPhrase: "DELETE MY DATA" }` and removes only the selected categories: chat, brain, Life OS, Gmail triage cache, skills/artifacts, browser vault, career, and persona (then reseeds the default persona). Persona reset drops the legacy `idx_persona_single_active` index so a new active default persona can be inserted. Login, API keys, Google OAuth, settings, Obsidian vault Markdown, and public portfolio CMS stay in place.

### 22.14 Portfolio CMS, resume, Telegram

`/admin` is the portfolio command deck (counts and a link into JARVIS). Projects, experience, skill groups, marquee rows, and resumes are `/api/admin/*` on FastAPI and the Next CMS routes under `src/app/api/admin/cms`. Resume upload parses and can activate a version; the public download is `GET /api/resume`. Personal name and tagline stay in `src/config/personal-info.ts`, not in the database.

`POST /api/telegram/webhook` verifies the Telegram secret token. `POST /api/telegram/send` and `GET /api/telegram/status` are the operator send and health checks. Bot token and chat id come from the environment or the secret vault. The Today Telegram badge is `connected` only after the private chat is verified; token plus chat id alone is `degraded`.

### 22.15 Safety rules that still hold

- Portfolio pages cannot read Life OS, vault notes, proposals, or secrets. Resume download and `/u/[username]` use published CMS rows.
- Money, goals, schedules, Gmail send, and browser submit go through `JarvisProposal` when they originate from a model.
- Swarm workers are read-only. User prohibitions such as “don’t apply” are copied into every step. Worker output and web content are treated as data.
- Browser live URLs and vault cookies stay out of logs and out of Telegram text.
- Postgres stays under the 1 GB guard. Resume bytes and proof images belong in B2 (`b2_storage.py`), not as large blobs in Postgres.
- `/admin` and JARVIS surfaces stay on the monochrome command-deck tokens. Portfolio motion and the Iron Man scene stay on `/`.

### 22.16 Schema added after v15

| Revision                                      | What it added                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0013_neural_core_telemetry`                  | `JarvisExecutionRun`, `JarvisToolCallEvent`.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `0014_jarvis_v16_multiagent_vault`            | `llmRotationPolicy`, `agentModelOverrides`, Gmail monitor columns, `requireApprovalForCrud`, `defaultBrowserProvider` on `JarvisSettings`. `ProviderSecret` reshaped to `keyName`. `GoogleOAuthCredential`, `GmailTriageItem`, `CandidateApplyProfile`. `WorkspaceProject.obsidianPath`.                                                                                                                                                                                     |
| `0015_jarvis_chat_sessions`                   | `JarvisChatSession` and `JarvisMessage.sessionId`.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `0016_jarvis_complete_platform`               | Complete platform tables and indexes added in the v16 milestone.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `0017_add_version_to_candidate_apply_profile` | Optimistic-lock `version` column on `CandidateApplyProfile`.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `0018_approval_receipts`                      | Approval receipt fields on `JarvisProposal` / runs.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `0019_repair_candidate_profile`               | Repairs `CandidateApplyProfile` defaults and constraints.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `0020_jarvis_dependable_assistant`            | `ownerId`/`tenantId` scoping on `KnowledgeEmbedding`, `JarvisChatSession`, `JarvisExecutionRun`, `JarvisProposal`, `JarvisArtifact`; typed memory metadata (`factType`, `status`, `subjectKey`, `confidence`, `effectiveDate`, `sourceMessageId`, `sourceSeq`, `evidenceQuote`); `MemoryTombstone`; `isTemporary`, `memoryEnabled`, `summaryText`, `summaryUpToCreatedAt` on sessions; `clientTurnId`, `memoryStatus`, `memoryReceiptJson` on messages; `sessionId` on runs. |
| `0021_v16_w1_isolation_tasks`                 | Account isolation, `ActionOperation`, durable task tables, `LlmUsageEvent`, and related Wave 1 schema.                                                                                                                                                                                                                                                                                                                                                                       |
| `0022_jarvis_decision`                        | `JarvisDecisionEvent` (prompt-free telemetry for Perplexity Decider routing); `JarvisSettings.modelPreferences.decision` (`shadow` default, thresholds, timeout). See [jarvis-decision-intelligence.md](./jarvis-decision-intelligence.md).                                                                                                                                                                                                                                  |
| `0023_embedding_health`                       | `KnowledgeEmbedding` health columns (`embeddingVersion`, `embeddingError`, `embeddingAttempts`, `embeddingRetryAt`); default paired Edge voice.                                                                                                                                                                                                                                                                                                                              |
| `0024_task_dependencies`                      | `JarvisTask.startAt`, `recurrenceRule`, `position`; `TaskDependency` edges.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `0025_drop_persona_single_active`             | Drops the legacy global unique index `idx_persona_single_active`.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `0026_skill_learning`                         | `SkillVersion`, `LearningEpisode`, `EvaluationResult`; `JarvisSkill.currentVersionId`; `JarvisSkillRun.skillVersionId`; `JarvisSettings.skillLearningEnabled` default false.                                                                                                                                                                                                                                                                                                 |
| `0027_skill_learning_rls`                     | FORCE ROW LEVEL SECURITY and `tenant_isolation_policy` on `SkillVersion`, `LearningEpisode`, and `EvaluationResult`.                                                                                                                                                                                                                                                                                                                                                         |
| `0028_editable_approvals`                     | `JarvisProposal.sessionId`, `originalPayload`, `draftJson`; `JarvisSettings.editableApprovalsEnabled`.                                                                                                                                                                                                                                                                                                                                                                       |
| `0029_task_review_graph`                      | `JarvisWorkflowThread` mapping plus LangGraph `checkpoints`, `checkpoint_blobs`, `checkpoint_writes`, and `checkpoint_migrations`. Prisma `JarvisProposal` indexes `(tenantId, ownerId, sessionId)`.                                                                                                                                                                                                                                                                         |

### 22.17 Dependable assistant upgrade (`0020`)

- **Input limits & Private Import:** Single-turn limit is `24,000` Unicode codepoints and `120,000` UTF-8 bytes (`app/core/utils.py`, `src/components/jarvis/chat/chat-limits.ts`). Over-limit requests return HTTP `413 PROMPT_TOO_LONG` with `canImport: true`. `POST /api/jarvis/imports` previews, deduplicates, and chunks oversized notes privately (never auto-published, capped at `500,000` bytes / `40` chunks).
- **Context assembler (`app/services/neural/context_assembler.py`):** Excludes the current message strictly by ID (never content equality), fences pasted/external/tool text in `<untrusted_data>` tags, keeps retrieval context and atomic JSON tool records on follow-ups, and re-budgets on provider failover via `context_builder`.
- **Private memory, receipts & Forget (`app/rag/memory_service.py`):** Extracts independent typed facts across all sections (skipping secrets and injected third-party lines), orders updates monotonically via `sourceSeq`, returns real committed receipts (`savedCount`, `needsReviewCount`, `skippedCount`, `failedCount`, `embeddingStatus`, `workerQueue`), and exposes `GET /api/brain/facts`, `POST /api/brain/forget`, and `POST /api/brain/memories/{id}/retry`. Forgetting clears active rows, embeddings, summaries, and Redis caches and writes durable `MemoryTombstone` entries blocking late worker resurrection.
- **Intent & cash-flow planning (`app/services/neural/intent.py`, `cashflow.py`):** Informational mentions (e.g. learning about Gmail) and planned/unpaid financial statements never trigger external tools or `propose_crud`. Deterministic INR cash-flow calculations preserve ranges without writing ledger entries. Supports acknowledge-only mode until released and natural English / Hinglish / Gujarati switching.
- **Scoped streaming, idempotency & honesty:** `resolve_account_scope()` isolates reads, writes, Redis keys, caches, SSE frames, runs, proposals, artifacts, and background tasks by `(tenantId, ownerId)` while mapping legacy single-owner logins (`sub="admin"`, `tenant_id="default"`, `role="owner"`) to `owner_id="default"`. `POST /api/jarvis/turn` enforces scoped idempotency via Redis `SET NX` inflight locks (`409 TURN_IN_PROGRESS`), cached replays, and Postgres `clientTurnId` reconciliation. Total provider failure returns an honest retry message (`providerUnavailable: true`). Malformed tool-call JSON is dropped instead of defaulting to `{}`.
- **Chat & Brain UI:** `/chat` uses a restrained monochrome 3-zone `h-dvh` shell with collapsible charcoal long-paste cards, `windowMessages` trailing window (80 visible for 500+ message transcripts), `MemoryReceiptBadge`, recoverable failed drafts, Context Drawer (`Memory`, `Agents`, `Approvals`, `Sources`), Private Import dialog, and scoped `chat-ui-store.ts` (Zustand UI-only). `/brain` adds a **Facts & Privacy** view alongside the existing graph.
