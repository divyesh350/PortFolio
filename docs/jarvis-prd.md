# JARVIS Status PRD (Baseline + v4 + v5)

Current implementation score, credential boundaries, LLM routing order, and explicit scope limits for the JARVIS subsystem inside this portfolio repository. For the v5 platform expansion specification (Resume Auto-Sync, `/admin/schedules`, `d3-force` Brain + 4-tab Ingestion + 3-layer Continual Adaptation, Career-Page Job Scout + isolated MacBook Stagehand Runner, Public Recruiter AI, and Commute Mock Interview Mode), see [jarvis-v5-prd.md](./jarvis-v5-prd.md) and [jarvis-system-design.md](./jarvis-system-design.md).

## Score against the brief

### Done in code (10 of 12 brief baseline; 11 of 12 after Mistral & Telegram Keys)

Baseline completed before this pass (10 of 12):

- **Gemini**: Reasoning primary (`gemini-3.8-flash`), fast fallback 1 (`gemini-3.5-flash-lite`), and the locked 768-dimensional embedding model (`gemini-embedding-2`) in [router-config.ts](../src/server/jarvis/router-config.ts) and [embedding.ts](../src/server/jarvis/embedding.ts).
- **Groq**: Fast primary (`openai/gpt-oss-20b`), reasoning fallback 1 (`openai/gpt-oss-120b`), and Whisper voice note transcription (`whisper-large-v3-turbo`) in [voice-service.ts](../src/server/jarvis/voice-service.ts).
- **OpenRouter**: `openrouter/free` as the last fallback (previously fallback 2; now fallback 3 after adding Mistral).
- **Telegram**: Outbound messages, Edge-TTS voice notes, inline option & proposal buttons (`callback_query` approve/skip/choice taps), chat-id allowlist lock, webhook secret header verification, and a single **Upstash QStash** tick every **15 minutes** (`POST /api/cron/jarvis`, signature-verified) that loads active **`ScheduleWindow`** rows (Asia/Kolkata) and dispatches each window at most once per calendar day — no hardcoded morning, gym, study, or Sunday clocks in code. `BriefingDispatch` rows and reminder advancements are written only after Telegram accepts the send (and skipped cleanly when chat id or bot token is missing). Vercel Hobby cannot run `*/15` in `vercel.json`; QStash replaces Vercel Cron.
- **Operator Controls & Dynamic Goals**: `JarvisProposal` (24h expiry, `(kind, payloadHash)` pending deduplication) gates `logExpense`, `logLoanPayment`, goal updates, gym habit check-ins, and cron-proposed tasks/reminders behind Approve / Skip in Center and Telegram. All personal targets (`LifeGoal`), habits (`HabitDefinition`), and schedules (`ScheduleWindow`) live in Postgres with zero compiled personal defaults; missing facts trigger structured `askUser` choice buttons.
- **Voice TTS (legacy note in baseline list)**: Superseded by Murf Falcon 2.1 + paired Edge twins and monthly quota routing (see v4 section). **Live Call** in Center uses browser mic + Groq Whisper + quota-aware TTS.
- **JARVIS Data & Encrypted Keys**: Tasks, habits, finance (paise-safe loan and expense ledger), job pipeline, pgvector knowledge memory, immutable persona versioning, and AES-256-GCM encrypted keys (`groq`, `gemini`, `openrouter`, extended in this pass with `mistral` and Telegram credentials). Settings never returns full secrets or ciphertext for masked keys.
- **Command Deck Admin UI**: Left rail with `SITE` and `SYSTEMS` groups, gold active rule, glowing arc ring (`keys n/4`), executive overview plate, login ring, and wide Center chat panel built solely on `globals.css` tokens. Public `/` mounts zero admin chrome.
- **CI & Pre-commit**: GitHub Actions ([ci.yml](../.github/workflows/ci.yml)) runs Prettier check, ESLint, TypeScript typecheck, and database-free unit tests (`pnpm test`). Husky pre-commit runs Prettier, `eslint --fix` on staged TypeScript files, and full `pnpm typecheck`. Phase 4 resolution tests use a fake Prisma client.

Added in this pass (1 of 2 remaining brief items):

- **Mistral**: Mistral Small 4 (`mistral-small-2603`) via Mistral's OpenAI-compatible endpoint (`https://api.mistral.ai/openai/v1`) as fallback 2 on both fast and reasoning tiers, immediately before OpenRouter. Uses the existing `openai` SDK with no extra provider SDK, plus encrypted key storage on `/admin/settings`.
- **Telegram on `/admin/settings`**: Bot token (`telegram_bot`), allowed chat id (`telegram_chat`), and webhook secret (`telegram_webhook`) are stored encrypted in `ProviderSecret` and added or updated exclusively on `/admin/settings` (falling back to legacy env vars only while no DB row exists).

### Not done (1 of 12 remaining; intentionally deferred)

- **Gmail integration**: Not built in this repository (no OAuth callback, no mail reading, no draft creation). This matches the brief's "you can do this later" decision and the standing rule that JARVIS never sends email autonomously. When implemented later, it will use `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REDIRECT_URI` with `gmail.readonly` and `gmail.compose` scopes restricted to your testing account; JARVIS may draft, and only you send.

> [!NOTE]
> Infrastructure differences from generic `.env` templates: this repository runs on **Neon Postgres** (not a local `jarvis` database unless Docker is started), uses **Upstash Redis REST** for distributed rate-limit cooldowns (managed on `/admin/settings` with env fallback), and **Upstash QStash** for the 15-minute JARVIS dispatcher on Vercel Hobby (also on `/admin/settings`). There is no `REDIS_URL` or BullMQ worker queue.

## JARVIS v4 orchestration (shipped)

Default **`orchestrationMode` = `auto`** (`JarvisSettings` in Postgres, edited on `/admin/preferences`).

| Mode       | Entrypoint                                                                | When to use                                      |
| ---------- | ------------------------------------------------------------------------- | ------------------------------------------------ |
| **Auto**   | [`graph/workflow.ts`](../src/server/jarvis/graph/workflow.ts) LangGraph   | Production Center, Live Call, Telegram (default) |
| **Manual** | [`llm-router.ts`](../src/server/jarvis/llm-router.ts) + `executeToolLoop` | Debugging or per-provider model overrides        |

**Auto path (summary):**

1. **Pre-router (0 tokens)** — single pending proposal + `yes`/`approve` commits in DB; voice channel → `VoiceAgent`; simple habit/task regex → `OpsAgent`.
2. **Planner** — Groq `openai/gpt-oss-20b` structured output decomposes into 1..**4** tasks (`maxParallelAgents`, clamped in Preferences); LangGraph `Send()` runs specialists in parallel.

- **Specialists** — `VoiceAgent` (non-reasoning Groq `qwen/qwen3.8-27b` with `reasoning_effort: "none"` → `llama-3.1-8b-instant` → Gemini 4 `low`, 0 Neon queries on hot-cache hit), `OpsAgent`, `FinanceAgent`, `ResearchAgent`, `BrainAgent`, `StrategyAgent` with scoped tools only. `openai/gpt-oss-*` models clamp `reasoning_effort: "low"` and `reasoning_format: "hidden"`; per-profile `maxTokens` caps (`voice: 180`, `planner: 260`, `ops: 320`, `synthesizer: 350`) and `3500ms` failover timeouts on `voice`/`planner` prevent multi-second hangs (`router/model-factory.ts`).
- **Low-Latency Hot Context & Deferred Writes** — [`hot-cache.ts`](../src/server/jarvis/hot-cache.ts) loads persona, extended profile (including batched 60-day `getTodayHabitsOverview()` + task counts + loan KPI), keys, `JarvisSettings` (`jarvis:hot:settings:v1`), `jarvis:rolling:summary:v1`, Murf monthly usage/cooldown, and all routed model cooldowns in one Singapore Redis `MGET` (with `cooldown_check` DB log spam removed). `/api/jarvis/voice-turn` passes `hotContext` straight into TTS, defers `JarvisMessage` inserts + Murf Redis `INCRBY` to `after()`, and encodes up to 1,200 chars in `X-Jarvis-Assistant-Reply` (fetching `[id]` only when `X-Jarvis-Reply-Truncated: 1`).

4. **Synthesizer** — skipped when `tasks.length === 1`; otherwise merges compact JSON agent outputs (`maxTokens: 350`).
5. **RAG** — runs only when planner sets `needsRag` or Brain/Strategy agents run: query rewriter → `NeonHybridRetriever` (pgvector + FTS/`pg_trgm` RRF, floor 0.68, `ragTopK` chunks, 450-token cap) → ingestion in `after()` with >0.88 supersede (`supersededById`).
6. **SSE** — `plan_created`, `agent_start`, `agent_done`, `rag_retrieved`, existing `tool_*`, `mutated_domains`, `done` with `routeTrace` on [`/api/jarvis/chat`](../src/app/api/jarvis/chat/route.ts).

**Voice STT & TTS (v4):** Dual-track capture in [`use-live-voice-call.ts`](../src/hooks/use-live-voice-call.ts) pairs browser Web Speech (`en-IN`, `maxAlternatives: 3`, confidence >= `0.80` / >= `0.88` high-stakes fast JSON path with `[ASR alternatives]` phonetic hints) with background `MediaRecorder` rescue to Groq `whisper-large-v3-turbo` (with domain vocabulary prompt). `VoiceAgent` & `OpsAgent` enforce the Transcript Integrity Rule alongside `JarvisProposal` gating. Outbound audio uses Murf Falcon 2.1 primary (`MURF_STREAM_URL` optional regional override); `voice/tts-router.ts` tracks `voice:usage:murf:YYYY-MM` in Redis; 80% amber on Overview/Preferences; 95% or Murf 401/429/5xx → paired Edge-TTS twin (`voice-twins.ts`). `reserveMurfForLiveCall` sends Telegram/QStash briefings to Edge while Live Call keeps Murf until quota/cooldown.

**Preferences-only settings (not env vars):** `orchestrationMode`, `maxParallelAgents` (1–4), `ragTopK`, `murfMonthlyCharCap`, `reserveMurfForLiveCall`, `pairedEdgeVoiceId`, plus existing voice provider/id and Manual-mode `modelPreferences`.

**Tests:** [`tests/jarvis-v4.test.ts`](../tests/jarvis-v4.test.ts), [`tests/jarvis-voice-turn-guards.test.ts`](../tests/jarvis-voice-turn-guards.test.ts), [`tests/jarvis-voice-timing.test.ts`](../tests/jarvis-voice-timing.test.ts), [`tests/jarvis-operator.test.ts`](../tests/jarvis-operator.test.ts) (failover, `gpt-oss` clamping, Web Speech gate, Whisper prompt, single-MGET hot cache, batched habits query, deferred persistence, RAG gate, graph fan-out, Murf quota, efficiency math).

## JARVIS v5 platform (shipped)

See [jarvis-v5-prd.md](./jarvis-v5-prd.md) for the full specification across Milestones M1–M4:

- **Resume Auto-Sync & Public Download (`M1`):** `/admin/resume` parses `<= 8 MB` PDFs via `gemini-4-hydrogen` (`thinkingLevel: "high"`), generates non-destructive CMS diffs against `Project`, `Experience`, and `SkillGroup`, runs atomic transactional sync + `/` revalidation + Brain `KnowledgeEmbedding` (`isPublic: true`) indexing, supports 1-click PDF rollback, and serves `GET /api/resume` to Hero & Contact buttons.
- **Scheduled Jobs Control Center (`M1`):** `/admin/schedules` consolidates the 15m QStash tick, Proactive Nudges, `02:30 IST` Nightly Memory Compactor, `08:30 IST` Career-Page Job Scout, `ScheduleWindow`s, and `Reminder`s with `rationale` text, live `Pause / Resume` toggles, inline edits, `Run Now`, and `CronRunLog` audit telemetry.
- **Interactive Force-Directed Brain & 3-Layer Continual Adaptation (`M2`):** `/admin/brain` renders a `d3-force`/`d3-zoom`/`d3-drag` graph with 4-tab RAG ingestion (`Files` [PDF/`mammoth` DOCX/TXT/MD <= 8 MB], `URL` Firecrawl, `GitHub`, `Text`), `isPublic` privacy toggles, Layer 1 `after()` `PersonaRule` auto-detection (`jarvis:hot:rules:v1`), Layer 2 `0.80` same-category supersede + `(category, isPublic)` `02:30 IST` Memory Compactor (`>= 0.82`), and Layer 3 `AgentFeedback` thumbs/corrections (`jarvis:hot:feedback:<agentName>`).
- **Career-Page Job Scout, MacBook Runner & Prep Kit (`M3`):** `domain-policy.ts` blocks LinkedIn/Naukri/Apna/Indeed/Glassdoor/Internshala; `job-scout.ts` scores direct ATS listings at `08:30 IST`; `/admin/jarvis/finance` shows Career KPIs, Proof modals, and 1-click Gemini **Prep Kit** generation (`/api/jarvis/jobs/[id]/prep-kit`); isolated `scripts/job-runner/` (`@browserbasehq/stagehand ^4.4.0`, `pnpm jarvis:apply`) authenticates via AES-256-GCM encrypted `job_runner_token` (`src/proxy.ts` Bearer pass-through verified with `timingSafeEqual`).
- **Public Recruiter AI & Commute Mock Interview (`M4`):** `POST /api/public/ask` serves a floating `/` drawer strictly grounded on published CMS data + `isPublic = true` vectors behind an Upstash Redis `15 req/hr` IP limiter (`jarvis:public:ratelimit:<ipHash>`), `300`-char input cap, and `250`-token output cap; Live Call adds `Operator | Mock Interviewer` cadence (`< 55` spoken words/turn) + `/api/jarvis/interview/scorecard`.
- **v5 Unit Tests:** `tests/jarvis-v5-m1.test.ts` through `tests/jarvis-v5-m4.test.ts`.

## Route order — Manual mode only

When **`orchestrationMode` = `manual`**, both tiers use the `openai` SDK with 429/503 cooldown failover (`circuit-breaker.ts`):

| Tier          | Primary (0)               | Fallback 1 (1)                 | Fallback 2 (2)               | Fallback 3 (3)               |
| ------------- | ------------------------- | ------------------------------ | ---------------------------- | ---------------------------- |
| **Fast**      | Groq `openai/gpt-oss-20b` | Gemini `gemini-3.5-flash-lite` | Mistral `mistral-small-2603` | OpenRouter `openrouter/free` |
| **Reasoning** | Gemini `gemini-3.8-flash` | Groq `openai/gpt-oss-120b`     | Mistral `mistral-small-2603` | OpenRouter `openrouter/free` |

- **Embeddings**: Locked strictly to `gemini-embedding-2` (768 dimensions) with no fallback to preserve cosine distance consistency.
- **Voice STT**: Locked to Groq (`whisper-large-v3-turbo`).
- **Voice TTS**: Murf Falcon 2.1 when key and quota allow; paired Edge-TTS neural twin otherwise (see `voice/tts-router.ts`).

## Keys and configuration boundary

Infrastructure secrets stay in `.env.local` and Vercel Project Environment Variables. AI keys (including Mistral) are managed on `/admin/settings` and fall back to environment variables when the database row is empty. **Telegram credentials and `job_runner_token` are added and updated on `/admin/settings`** (existing deployments with Telegram env vars fall back only until the first admin save, after which database rows always win).

| Variable / Setting                                    | Need                                                                                    | Where to obtain & configure                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GEMINI_API_KEY`                                      | Required. Reasoning brain and 768d embeddings.                                          | [aistudio.google.com/api-keys](https://aistudio.google.com/api-keys). Restrict key to the Gemini API. Add on `/admin/settings` (or env fallback).                                                                                                                     |
| `GROQ_API_KEY`                                        | Required. Fast tier primary, reasoning fallback 1, and Whisper STT. Starts with `gsk_`. | [console.groq.com/keys](https://console.groq.com/keys). Free plan, no card. Add on `/admin/settings` (or env fallback).                                                                                                                                               |
| `MISTRAL_API_KEY`                                     | Recommended fallback 2 on both tiers (`mistral-small-2603`).                            | [console.mistral.ai](https://console.mistral.ai) (Studio -> API keys). Free mode, phone check, no card; do **not** enable pay-as-you-go. Shown once; paste on `/admin/settings` (or env fallback).                                                                    |
| `OPENROUTER_API_KEY`                                  | Optional fallback 3 (last resort).                                                      | [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys). Leave credit limit blank. Add on `/admin/settings` (or env fallback).                                                                                                                             |
| Telegram Bot Token, Chat ID, Webhook Secret           | Required for Telegram bot & IST briefings. **Edited only on `/admin/settings`.**        | Bot token from `@BotFather` (`/newbot`). Numeric chat id from `@userinfobot`. Webhook secret is a URL-safe random string (`A-Za-z0-9_-`). Saving token or secret auto-registers Telegram `setWebhook` on public HTTPS `NEXT_PUBLIC_APP_URL` (skipped on `localhost`). |
| `job_runner_token` (`JOB_RUNNER_TOKEN`)               | Required only to run local MacBook Stagehand applications (`pnpm jarvis:apply`).        | Generated via **Keys → Integrations → MacBook Job Runner** (`/admin/settings`); stored encrypted as `job_runner_token` in `ProviderSecret` and passed locally via `JOB_RUNNER_TOKEN` env var.                                                                         |
| `job_runner_token` (`JOB_RUNNER_TOKEN`)               | Required only to run local MacBook Stagehand applications (`pnpm jarvis:apply`).        | Generated via **Keys → Integrations → MacBook Job Runner** (`/admin/settings`); stored encrypted as `job_runner_token` in `ProviderSecret` and passed locally via `JOB_RUNNER_TOKEN` env var.                                                                         |
| `CRON_SECRET`                                         | Optional manual trigger. Stays in environment.                                          | Authorizes `GET /api/cron/jarvis` with `Authorization: Bearer …`. Production ticks use QStash `POST` + signing keys from **Keys → Upstash**.                                                                                                                          |
| QStash token & signing keys                           | Required for production cron on Hobby. **Edited on `/admin/settings` → Upstash.**       | [console.upstash.com](https://console.upstash.com) → QStash: token + current/next signing keys. Saving the token on public HTTPS registers `*/15` on `/api/cron/jarvis`. Env `QSTASH_*` vars are fallback only.                                                       |
| `AUTH_SECRET`                                         | Required (32+ characters). Stays in environment.                                        | Signs admin session JWTs, derives AES-256-GCM encryption for `ProviderSecret`, and salts public Recruiter AI IP rate-limit hashes.                                                                                                                                    |
| `DATABASE_URL` & `DATABASE_URL_UNPOOLED`              | Required. Stays in environment.                                                         | Neon pooled runtime URL and direct migration URL.                                                                                                                                                                                                                     |
| `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` | Optional. Prefer **Keys → Upstash** (env fallback).                                     | [console.upstash.com](https://console.upstash.com) free Redis REST credentials for hot cache, cooldowns, feedback cache, and Recruiter AI rate limits.                                                                                                                |

### Telegram-only-on-Keys rule

- `telegram_bot`, `telegram_chat`, `telegram_webhook`, and `job_runner_token` are stored encrypted in `ProviderSecret` using AES-256-GCM (`provider-encryption.ts`).
- They are excluded from `AI_PROVIDERS` so the LLM router never treats them as model providers and the rail/overview meter remains out of 4 AI keys.
- **Masking rule**: Bot token, webhook secret, and runner token expose only `source`, `lastFour`, and `updatedAt` after save/generation; Save replaces the row, Clear/Revoke deletes it. Chat ID displays the full numeric allowlist after decryption so the operator can verify it.
- **Precedence rule**: Runtime services ([telegram-service.ts](../src/server/jarvis/telegram-service.ts), [webhook/route.ts](../src/app/api/telegram/webhook/route.ts), [briefing-dispatcher.ts](../src/server/jarvis/briefing-dispatcher.ts)) resolve database rows first, falling back to env vars only when no database row exists. Once saved on `/admin/settings`, later `.env` changes do not override the database value.
- **Webhook registration**: Saving a bot token or webhook secret triggers Telegram `setWebhook` targeting `${NEXT_PUBLIC_APP_URL}/api/telegram/webhook` with `secret_token` whenever both values exist and `NEXT_PUBLIC_APP_URL` is a public HTTPS origin. On `localhost`, credentials are saved and registration is skipped with an explicit notice.

## Not in this repo

- **Gmail integration**: No OAuth callback, no `gmail.readonly` inbox scan, no `gmail.compose` draft creation.
- **BullMQ / `REDIS_URL` queues**: Scheduled reminders, nightly memory compaction, daily job scouting, and briefings run via Upstash QStash (`POST /api/cron/jarvis` every 15 minutes), and cooldowns use Upstash REST with in-memory fallback.
- **Autonomous send / bypass**: JARVIS never sends external emails autonomously, never scrapes or submits on banned aggregator portals (LinkedIn/Naukri/Apna/Indeed/Glassdoor/Internshala), and never bypasses CAPTCHAs or login OTPs in the local Stagehand runner.
