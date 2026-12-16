# Product Requirements Document (PRD): Project JARVIS v5

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

**Resume Auto-Sync, Scheduled Jobs Hub, Interactive Force-Directed Brain, Continual Adaptation, Career-Page Job Automation & Public Recruiter AI**

> [!NOTE]
> **Implementation Status:** Milestones **M1 – M4** are implemented across the Next.js App Router codebase, the isolated `scripts/job-runner/` package, and unit suites `tests/jarvis-v5-m1.test.ts` through `tests/jarvis-v5-m4.test.ts`. Schema changes live in `prisma/schema.prisma` and `prisma/migrations/20261127000000_jarvis_v5_platform/migration.sql` (apply to production/dev databases with `prisma migrate deploy` via `DIRECT_DATABASE_URL`).
>
> **Current apply path:** Scout discovery in this PRD still blocks LinkedIn, Naukri, Apna, Indeed, Glassdoor, and Internshala. Approved browser sessions, including Naukri and LinkedIn assist, are specified in [jarvis-v9.1-addendum-a.md](./jarvis-v9.1-addendum-a.md). `pnpm jarvis:apply` remains direct-career-page only.

---

## Execution Directive & Non-Negotiable Invariants

- Implement sequentially by milestone (**M1 → M2 → M3 → M4**).
- Preserve every existing invariant in [AGENTS.md](../AGENTS.md), [src/app/globals.css](../src/app/globals.css), [src/proxy.ts](../src/proxy.ts), and `tests/jarvis-*.test.ts`.
- **Bundle Size Firewall:** Never import local browser automation packages (`@browserbasehq/stagehand`, `playwright`) into `src/app/` or `src/server/` (Vercel Hobby enforces a 250 MB uncompressed serverless bundle limit). Keep local Chrome automation isolated inside `scripts/job-runner/` (excluded from root `tsconfig.json`).

## Technical Stack & Platform Scope

| Field                    | Specification                                                                                                                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Target Repo**          | Divyesh Bakaraniya — 3D Portfolio + Admin CMS + JARVIS                                                                                                                                                                                                               |
| **Locked App Stack**     | Next.js 16.4.6 (App Router), React 19.3.0, TypeScript (strict), Tailwind CSS 4.3.3 (`@theme inline`), Prisma 7.10.1 (`@prisma/adapter-pg`)                                                                                                                           |
| **Data & Edge Infra**    | Neon PostgreSQL (`aws-ap-southeast-1`, `pgvector` 768d, `pg_trgm`), Vercel Hobby (`sin1`, `maxDuration = 60`), Upstash Redis (`ap-southeast-1`), Upstash QStash (`*/15`)                                                                                             |
| **AI / Voice / Search**  | LangGraph (`@langchain/langgraph`), `gemini-4-hydrogen`, Groq (`openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, Whisper), Mistral, OpenRouter, Murf Falcon 2.1 + Paired Edge-TTS Twins, Firecrawl Remote MCP (`https://mcp.firecrawl.dev/v2/mcp`)                           |
| **New App Packages**     | `d3-force`, `d3-zoom`, `d3-drag`, `d3-selection` (+ `@types/d3-*`), `mammoth` (for `.docx` extraction in Brain)                                                                                                                                                      |
| **Local MacBook Runner** | Isolated `scripts/job-runner/` using Stagehand 4.4+ (`@browserbasehq/stagehand ^4.4.0`, `zod`, `tsx`) + local Chrome (`localBrowser.launch`) — **Direct Company Career Pages & ATS ONLY** (LinkedIn, Naukri, Apna, Indeed, Glassdoor, Internshala strictly excluded) |

---

## 1. Unified Data Model & Schema Additions (`prisma/schema.prisma`)

Add the following models and columns in the additive migration `20261127000000_jarvis_v5_platform` without breaking existing tables.

### 1.1 New Models

```prisma
model ResumeDocument {
  id          String   @id @default(cuid())
  version     Int      @unique
  fileName    String
  mimeType    String   @default("application/pdf")
  fileSize    Int
  fileBytes   Bytes
  parsedJson  Json     // Validated ResumeExtractPayload (skills, experience, projects, summary)
  summaryText String   // Clean plain-text summary for Brain RAG & Job Scout scoring
  isActive    Boolean  @default(false)
  createdAt   DateTime @default(now())

  @@index([isActive])
}

model CronRunLog {
  id        String   @id @default(cuid())
  jobKey    String   // e.g. "system:qstash_tick", "system:memory_compactor", "system:job_scout", "window:<id>", "reminder:<id>"
  jobKind   String   // "system" | "schedule_window" | "reminder"
  status    String   // "ok" | "skipped" | "error"
  summary   String?
  latencyMs Int?
  ranAt     DateTime @default(now())

  @@index([jobKey, ranAt(sort: Desc)])
}

model PersonaRule {
  id              String   @id @default(cuid())
  ruleText        String
  scope           String   @default("global") // "global" | "ops" | "finance" | "voice" | "briefing" | "jobs"
  sourceMessageId String?
  isActive        Boolean  @default(true)
  supersededById  String?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  @@index([isActive, scope])
}

model AgentFeedback {
  id         String   @id @default(cuid())
  messageId  String
  agentName  String   // "OpsAgent" | "FinanceAgent" | "VoiceAgent" | "ResearchAgent" | "StrategyAgent"
  rating     Int      // 1 (thumbs up) | -1 (thumbs down)
  correction String?  // User's plain-English correction injected as few-shot guidance
  createdAt  DateTime @default(now())

  @@index([agentName, rating, createdAt(sort: Desc)])
}
```

### 1.2 Column Additions to Existing Tables

| Existing Table           | New Columns                                                                                                                                                                                                                                                                                                                           | Purpose                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`ScheduleWindow`**     | `rationale String?`, `isPaused Boolean @default(false)`, `lastRunAt DateTime?`, `lastRunStatus String?`                                                                                                                                                                                                                               | Plain-English reason JARVIS created the job, pause toggle without QStash edits, last run state                                                                                            |
| **`Reminder`**           | `rationale String?`, `isPaused Boolean @default(false)`                                                                                                                                                                                                                                                                               | Context shown on `/admin/schedules` plus instant pause toggle                                                                                                                             |
| **`KnowledgeEmbedding`** | `title String?`, `sourceType String @default("chat")`, `sourceRef String?`, `isPublic Boolean @default(false)`                                                                                                                                                                                                                        | Provenance (`chat \| file \| url \| github \| resume \| text`) & strict public RAG firewall                                                                                               |
| **`JobApplication`**     | `sourceUrl String?`, `urlHash String? @unique`, `atsPlatform String?`, `location String?`, `compensationText String?`, `matchScore Int?`, `jdSummary String?`, `draftAnswersJson Json?`, `prepKitJson Json?`, `applyStatus String @default("manual")`, `applyNotes String?`, `proofScreenshotBase64 String?`, `submittedAt DateTime?` | Direct career/ATS metadata, Gemini fit score, drafted answers, prep kit, runner status & JPEG proof                                                                                       |
| **`JarvisSettings`**     | `systemJobStates Json?`, `jobScoutConfig Json?`                                                                                                                                                                                                                                                                                       | System job pause flags (`memoryCompactorPaused`, `jobScoutPaused`, `proactiveNudgesPaused`) and Job Scout search settings (`targetRoles`, `locations`, `minMatchScore`, `dailyMaxQueued`) |

### 1.3 New Upstash Redis Keys (`ap-southeast-1` Singapore)

| Key Pattern                        | TTL            | Purpose                                                                                                  |
| ---------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------- |
| `jarvis:hot:rules:v1`              | `600s`         | Active `PersonaRule` rows loaded in the startup `MGET`; invalidated on rule insert, supersede, or toggle |
| `jarvis:hot:feedback:<agentName>`  | `600s`         | Recent negative `AgentFeedback` corrections per specialist agent; invalidated when feedback is submitted |
| `jarvis:public:ratelimit:<ipHash>` | `3600s` window | Per-IP hourly quota counter (`15 req/hr`) for the public `POST /api/public/ask` Recruiter AI endpoint    |

---

## 2. Milestone 1 (Phase 1): Resume Auto-Sync + Public PDF Download + Scheduled Jobs Hub

### 2.1 Resume Upload, Multimodal Parsing & Safe CMS Diff Sync

- **Admin Route:** `/admin/resume` ([src/app/admin/(dashboard)/resume/page.tsx](<../src/app/admin/(dashboard)/resume/page.tsx>)), added under `SITE` in `AdminShell` alongside Overview, Projects, Experience, and Skills.
- **Upload & Storage (`POST /api/admin/resume/upload`):**
  - Authenticated via `requireAdminSession()`. Accepts `multipart/form-data` PDF uploads up to **8 MB** (`MAX_RESUME_PDF_BYTES`).
  - Sends raw PDF base64 directly to **`gemini-4-hydrogen`** (`thinkingLevel: "high"`) via native PDF multimodal input (`inlineData: { mimeType: "application/pdf", data }`) — avoiding brittle text-only PDF scrapers.
  - Validates extraction against strict Zod `resumeExtractSchema`:
    - `summary`: concise executive bio (`summaryText`)
    - `skills`: `Array<{ name, category, level? }>` mapped into `SkillGroup` categories
    - `experience`: `Array<{ company, role, startDate, endDate, location?, highlights: string[] }>` matching `Experience`
    - `projects`: `Array<{ title, tagline, description, techStack: string[], liveUrl?, repoUrl? }>` matching `Project`
  - Saves a versioned `ResumeDocument` row (`isActive` optionally set on upload via `"Set as live PDF"`, otherwise false until confirmed) and computes a structured diff against live Neon `Project`, `Experience`, and `SkillGroup` tables (`new | updated | unchanged`).
- **Diff Preview & Transactional Sync (`POST /api/admin/resume/[id]/sync`):**
  - Displays a per-item diff table with explicit checkboxes so curated portfolio metadata (such as custom thumbnails or hand-tuned copy) is never overwritten unintentionally.
  - Clicking **Publish Resume & Sync Portfolio** runs inside `prisma.$transaction`:
    - Marks the chosen `ResumeDocument.id` as `isActive = true` (unsetting prior active versions).
    - Upserts selected `SkillGroup`, `Experience`, and `Project` records.
    - Revalidates portfolio caches (`"resume"`, `"projects"`, `"skills"`, `"experience"`, and `revalidatePath("/")`) and invalidates `jarvis:hot:profile:v1`.
  - In Next.js `after()`: embeds `summaryText` and structured resume sections into `KnowledgeEmbedding` (`category: "career"`, `sourceType: "resume"`, `isPublic: true`), superseding prior resume chunks via `supersededById`.
- **Public PDF Download on `/`:**
  - `GET /api/resume` (public, no auth) reads `await connection()` and streams active `ResumeDocument.fileBytes` with `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="Divyesh-Bakaraniya-Resume.pdf"`, and `Cache-Control: public, max-age=3600` (`404` when no active resume is published).
  - Hero and Contact sections in `src/app/(portfolio)` render an editorial `Download Resume` CTA when an active resume exists (hidden automatically otherwise).
- **1-Click Rollback:** Version history on `/admin/resume` allows activating any previously uploaded `ResumeDocument` (`POST /api/admin/resume/[id]/activate`).

### 2.2 Scheduled Jobs Control Center (`/admin/schedules`)

- **Navigation:** Added under `SYSTEMS` in `AdminShell` (`/admin/schedules`, [src/app/admin/(dashboard)/schedules/page.tsx](<../src/app/admin/(dashboard)/schedules/page.tsx>)).
- **Top Telemetry Strip (3 Cards):** `Active` (emerald count), `Paused` (amber count), and `Sends messages` (cyan count — jobs dispatching Telegram, Voice, or Web alerts).
- **Unified Job Feed:**
  - **System Automation Jobs:**
    - **15-Minute Command Tick** (`system:qstash_tick`, `/api/cron/jarvis`, `*/15 * * * * UTC`)
    - **Proactive Task & Habit Nudges** (`systemJobStates.proactiveNudgesPaused`)
    - **Nightly Memory Compactor** (`system:memory_compactor`, `02:30 IST`, pausable via `systemJobStates.memoryCompactorPaused`)
    - **Daily Career Page Job Scout** (`system:job_scout`, `08:30 IST`, pausable via `systemJobStates.jobScoutPaused`)
  - **AI & User Scheduled Jobs (`ScheduleWindow` + Recurring `Reminder` rows):**
    - Displays job title, `Active` / `Paused` pill, delivery badges (`Telegram`, `Voice`, `Web Alert`), plain-English `rationale`, human-readable IST cadence, schedule/endpoint tag, and latest run timestamp/status from `CronRunLog`.
- **Inline Controls:** `Pause / Resume` toggle (`isPaused` in DB without reconfiguring QStash), `Run Now` manual single-job execution with `CronRunLog` entry, plus `Edit` and `Delete`.
- **Tool & Dispatcher Updates:** `setScheduleWindow` and `createReminder` in `tool-definitions.ts` require a concise `rationale` string; `briefing-dispatcher.ts` skips `isPaused === true` rows, respects `proactiveNudgesPaused`, and records each execution/skip in `CronRunLog`.

---

## 3. Milestone 2 (Phase 2): Interactive Force-Directed Brain UI + Unified Ingestion + Continual Adaptation

### 3.1 Interactive Force-Directed Knowledge Graph (`/admin/brain`)

Replaces the legacy static radial SVG in `src/components/admin/brain/knowledge-graph.tsx` with a physics simulation built on `d3-force`, `d3-zoom`, `d3-drag`, and `d3-selection`:

- **Header Telemetry Strip:** `X Knowledge Docs | Y Persona Versions | Z Active Rules | N Total Nodes` + real-time topic/keyword search filter.
- **Color-Coded Node Legend (Bottom-Left):** `Knowledge`, `Prompts`, `Rules`, `Goals`, `Habits`, `Voice`, and `Channels`.
- **Physics & Interaction Behavior:**
  - `forceSimulation` combining `forceLink`, `forceManyBody`, `forceCollide` (label-aware collision radius), and soft `forceCenter`.
  - Smooth mouse-wheel zoom (`0.35x` to `3.5x`) and click-drag pan via `d3-zoom`.
  - Dragging any node stretches connected edges and pins it (`fx`, `fy`); hovering, dragging, or selecting a node highlights that node, its edges, and 1-hop neighbors at `100%` opacity while dimming unrelated nodes/edges to `15%`.
  - Double-click releases a pinned node (`fx = null, fy = null`).
  - Bottom-right controls: `+` (zoom in), `-` (zoom out), `Unpin all`, and `Reset view`.
  - Top-left hint pill: `"Tap a node to inspect. Drag to pin. Double-click to release."`
- **Node Inspector:** Displays full text, category, `sourceType` / `sourceRef`, `isPublic` firewall toggle, connected neighbors, and edit/supersede/delete controls without overlapping the toggleable `VoiceOrb`.

### 3.2 Unified Knowledge Ingestion Panel (Below Graph on `/admin/brain`)

Implements the 4-tab uploader in `src/components/admin/brain/knowledge-uploader.tsx` wired to `POST /api/admin/brain/ingest` and `src/server/jarvis/rag/brain-ingest-service.ts`:

- **Upload Files:** Drag-and-drop support for `PDF`, `DOCX`, `TXT`, and `MD` (up to **8 MB**; `PDF` parsed via Gemini 4 Hydrogen multimodal, `DOCX` via `mammoth`, UTF-8 plain text/markdown direct), chunked into ~800-character overlapping segments (120-char overlap), embedded with locked `gemini-embedding-2` (768d), and saved with `sourceType: "file"`.
- **Add URL:** Scrapes target web pages via Firecrawl Remote MCP (`scrapeUrlViaFirecrawl`), chunks, and embeds (`sourceType: "url"`).
- **Sync GitHub Repo:** Accepts `owner/repo` slugs or GitHub URLs, retrieves metadata + `README.md` via GitHub REST API (with Firecrawl fallback), chunks, and embeds (`sourceType: "github"`, optional `isPublic: true` checkbox for public recruiter/job context).
- **Enter Text:** Manual title, category (`career | finance | habit | venture | personal`), `isPublic` checkbox, and content editor (`sourceType: "text"`).
- **Knowledge Table:** Lists `TYPE`, `TITLE`, `SOURCE`, `STATUS`, `CREATED`, `PUBLIC` toggle badge, and `View` / `Delete` actions.

### 3.3 3-Layer Continual Adaptation ("Self-Training" Loop)

1. **Layer 1 — Automatic Behavioral Rule Adaptation (`PersonaRule`, `rag/rule-detector.ts`):**
   - Runs inside `after()` after chat/voice turns. Applies a fast regex heuristic (`looksLikeBehavioralRuleSignal`) first so trivial turns cost zero extra tokens, then invokes Groq `openai/gpt-oss-20b` (`reasoning_effort: "low"`) with structured Zod output.
   - When an operating rule is detected (e.g., `"always keep voice replies under 2 sentences"`, `"stop reminding me about..."`), conflicting active rules in matching scope are marked `isActive = false` (`supersededById = newRule.id`) inside `prisma.$transaction`, the new rule is inserted, and `jarvis:hot:rules:v1` + `jarvis:hot:persona:v1` are invalidated.
   - Active rules inject automatically into specialist system prompts as `[LEARNED OPERATING RULES]` and render as amber nodes in `/admin/brain` (toggle/delete/edit enabled).
2. **Layer 2 — Tighter Deduplication + Nightly Memory Compactor (`ingest-memory.ts`, `memory-compactor.ts`):**
   - Lowered `SUPERSEDE_SIMILARITY_THRESHOLD` in `src/server/jarvis/rag/ingest-memory.ts` from `0.88` to **`0.80`** constrained to the **same `category`** so rephrased updates (e.g., loan balance or income changes) replace stale rows rather than piling up duplicates.
   - Nightly Memory Compactor runs at **`02:30 IST`** via `/api/cron/jarvis` (and manually from `/admin/schedules`, pausable via `systemJobStates.memoryCompactorPaused`). Strictly partitions rows by **`(category, isPublic)`** so public and private embeddings never mix, clusters pairwise cosine `>= 0.82`, merges duplicates via `gemini-4-hydrogen` into one lossless record re-embedded with `gemini-embedding-2`, supersedes originals via `supersededById`, and writes a `CronRunLog` row.
3. **Layer 3 — Feedback-Driven Few-Shot Learning (`AgentFeedback`, `feedback-service.ts`):**
   - Message bubbles on `/admin/jarvis` (`MessageFeedbackControls`) expose `👍` / `👎` buttons and a `"Correct JARVIS"` popover that writes `AgentFeedback` rows (`POST /api/admin/feedback`) tagged with the active `agentName` from `RouteTrace`.
   - `executeSpecialistNode` fetches the top recent negative corrections for that agent (cached 10m under `jarvis:hot:feedback:<agentName>`) and appends `[RECENT USER CORRECTIONS — DO NOT REPEAT]` to its system prompt.

---

## 4. Milestone 3 (Phase 3): Career-Page-Only Job Scout + Local MacBook Stagehand Runner + Prep Kit

### 4.1 Strict Domain Policy (Career Pages Only)

- **Shared Policy (`src/server/jarvis/jobs/domain-policy.ts` + `scripts/job-runner/src/domain-guard.ts`):**
  - **Allowed:** Direct company career pages (`/careers`, `/jobs`) and clean ATS hosts (`boards.greenhouse.io`, `jobs.lever.co`, `jobs.ashbyhq.com`, `jobs.smartrecruiters.com`, `*.myworkdayjobs.com`, `wellfound.com`, `instahyre.com`, `workatastartup.com`, etc.).
  - **Hard Blocklist:** `linkedin.com`, `naukri.com`, `apna.co`, `indeed.com`, `glassdoor.com`, and `internshala.com` (including subdomains and regional variants). Both the cloud scout and the local MacBook runner refuse banned domains.
  - Normalizes canonical URLs (stripping UTM/tracking params) and computes deterministic SHA-256 `urlHash` to prevent duplicate `JobApplication` entries.

### 4.2 Part A — Cloud Job Scout (`src/server/jarvis/jobs/job-scout.ts`)

Triggered daily at **`08:30 IST`** via `/api/cron/jarvis` (and runnable on-demand from `/admin/schedules` or `/admin/jarvis/finance`, pausable via `systemJobStates.jobScoutPaused`):

1. Loads active `ResumeDocument.summaryText` and `JarvisSettings.jobScoutConfig` (`targetRoles`, `locations`, `minMatchScore`, `dailyMaxQueued`).
2. Searches direct ATS portals via Firecrawl Remote MCP (`searchWebViaFirecrawl`), filters out banned domains and already-known `urlHash` entries, and scrapes top candidate job descriptions (`scrapeUrlViaFirecrawl`).
3. Scores fit (`0..100`) and generates `jdSummary` + tailored `draftAnswersJson` via `gemini-4-hydrogen`.
4. Inserts qualifying roles (`matchScore >= minMatchScore`, up to `dailyMaxQueued`) into `JobApplication` (`status: "saved"`, `applyStatus: "queued"`).
5. Sends a crisp morning Telegram shortlist (plus Web Notification) with inline `[Queue for MacBook Apply]` / `[Skip]` buttons (`job:approve:<id>` / `job:skip:<id>`).

### 4.3 Part B — Isolated Local MacBook Browser Worker (`scripts/job-runner/`)

Executes locally on macOS Chrome over residential IP without touching the Vercel serverless bundle:

- **Package Isolation:** Standalone `scripts/job-runner/package.json` (`@browserbasehq/stagehand ^4.4.0`, `zod ^4.6.6`, `tsx ^4.19.0`) excluded from root `tsconfig.json`. Root `package.json` exposes `pnpm jarvis:apply` (`pnpm --dir scripts/job-runner start`, supporting `--dry-run` to fill without final submit).
- **Secure Auth Bridge (`job_runner_token`):**
  - Generated and managed on `/admin/settings` → Integrations (`POST/DELETE /api/admin/settings/runner-token`), stored AES-256-GCM encrypted in `ProviderSecret` under provider key `"job_runner_token"`.
  - `src/proxy.ts` bypasses cookie auth strictly for `/api/jarvis/jobs/runner/*` when an `Authorization: Bearer ...` header is present; route handlers verify the `jvr_...` token with `crypto.timingSafeEqual` (`runner-token-service.ts`).
  - `GET /api/jarvis/jobs/runner/queue` returns approved jobs (`applyStatus = "approved_to_apply"`), candidate profile data, and active resume download path/summary.
  - `POST /api/jarvis/jobs/runner/[id]/report` stores outcome (`applied_auto | needs_attention | failed`), `applyNotes`, optional `confirmationId`, `submittedAt`, and JPEG `proofScreenshotBase64`, then dispatches a Telegram confirmation alert.
- **Stagehand Execution (`scripts/job-runner/src/ats-applicator.ts`):**
  - Launches local Chrome via `localBrowser.launch({ headless: false, executablePath, userDataDir })` + `Stagehand.create(...)`, downloads active PDF via `GET /api/resume`, verifies URL against `domain-guard.ts`, checks for CAPTCHA / SMS OTP / login gates _before_ filling and _before_ submitting (never attempting bypasses — pauses with screenshot as `needs_attention`), uploads PDF onto file inputs, populates drafted screening answers, submits unless `--dry-run` is active, and captures JPEG confirmation proof.

### 4.4 Finance & Career Pipeline UI + 1-Click Interview Prep Kit (`/admin/jarvis/finance`)

- **Pipeline Upgrades (`career-pipeline-panel.tsx`):** Live KPI strip (`Queued`, `Approved for MacBook`, `Applied`, `Interviews`), match score & ATS platform badges, clickable career URLs, 1-click **Approve for Runner** action, `Run Cloud Scout Now` trigger, Proof Screenshot inspection modal, and **Prep Kit** generator.
- **1-Click Prep Kit (`POST /api/jarvis/jobs/[id]/prep-kit`, `prep-kit-service.ts`):** Compares job JD against active `ResumeDocument` via `gemini-4-hydrogen` (`thinkingLevel: "high"`), caches JSON into `JobApplication.prepKitJson`, and displays Missing Keywords, Resume Tailoring Tips, Tailored Cold DM, 3-Line Pitch, and Top 5 Interview Questions with project-anchored talking points.

---

## 5. Milestone 4 (Phase 4): Public Recruiter AI Widget + Commute Audio Interview Mode

### 5.1 Public "Ask Divyesh's AI" Recruiter Widget (`/`)

- **Strict Privacy Firewall (`POST /api/public/ask`, `public-recruiter-service.ts`):**
  - Unauthenticated public route outside `/api/jarvis/*`. Never queries `FinanceEntry`, `JarvisProposal`, `JarvisTask`, `HabitLog`, `Reminder`, `PersonaRule`, or private `KnowledgeEmbedding` rows.
  - Grounds answers strictly on published `Project`, `Experience`, `SkillGroup`, active `ResumeDocument.summaryText`, and `KnowledgeEmbedding` chunks where `isPublic = true` and `isActive = true`.
- **Abuse & Rate-Limit Protection:**
  - Upstash Redis counter (`jarvis:public:ratelimit:<ipHash>`, 15 requests/hour per hashed IP with HTTP `429` + `X-RateLimit-Remaining: 0` when exhausted; process-local fallback if Redis is down).
  - Input capped at **300 characters** (`PUBLIC_ASK_MAX_CHARS`), output capped at **250 tokens** (`PUBLIC_ASK_MAX_OUTPUT_TOKENS`) via Groq `openai/gpt-oss-20b` (`reasoning_effort: "low"`) with `gemini-4-hydrogen` fallback. Returns JSON `{ answer, provider, hasResumePdf, remaining }`.
- **UI (`src/components/portfolio/recruiter-ai-widget.tsx`):** Floating `"Ask Divyesh's AI"` button & drawer in the portfolio's obsidian/editorial styling with 3 quick-start recruiter chips, remaining-query indicator, and direct active Resume PDF download link when published.

### 5.2 Commute Audio Mock Interview Mode (Inside `LiveCallStage`)

- Adds an `Operator` | `Mock Interviewer` 2-way toggle inside `LiveCallStage` (`/admin/jarvis`) along with an optional target `JobApplication` selector.
- When `Mock Interviewer` is active, `POST /api/jarvis/voice-turn` sets `interviewMode: true`, routing cleanly through `runCommuteInterviewVoiceTurn()` (`voice/interview-service.ts` — Groq `openai/gpt-oss-20b` with Gemini 4 fallback, `< 55` spoken words/turn for crisp Murf/Edge audio cadence) grounded in the active `ResumeDocument` + optional target JD while keeping all personal ledger/habit mutations disabled.
- Clicking **End Interview** triggers `POST /api/jarvis/interview/scorecard`, generating a Gemini 4 Hydrogen scorecard (`overallScore`, `clarityScore`, `technicalDepthScore`, strengths, improvements, `summaryVerdict`) persisted as a `JarvisMessage` in Center chat.

---

## 6. Consolidated File Map (New & Updated Modules)

```plaintext
prisma/schema.prisma                                    # ResumeDocument, CronRunLog, PersonaRule, AgentFeedback + v5 columns
prisma/migrations/20261127000000_jarvis_v5_platform/    # Additive SQL migration for JARVIS v5

src/app/api/resume/route.ts                             # Public GET /api/resume (streams active PDF)
src/app/api/admin/resume/route.ts                       # GET version history list
src/app/api/admin/resume/upload/route.ts                # <= 8 MB PDF upload -> gemini-4-hydrogen extract -> CMS diff
src/app/api/admin/resume/[id]/sync/route.ts             # Transactional CMS upsert (Project/Experience/SkillGroup) + Brain RAG sync
src/app/api/admin/resume/[id]/activate/route.ts         # 1-click live PDF version rollback
src/app/api/admin/schedules/route.ts                    # Unified system/window/reminder feed, pause toggle, run-now
src/app/api/admin/brain/ingest/route.ts                 # Files (<= 8 MB PDF/DOCX/TXT/MD), URL, GitHub, Text CRUD & isPublic toggle
src/app/api/admin/feedback/route.ts                     # AgentFeedback thumbs up/down + correction storage
src/app/api/admin/jobs/scout/route.ts                   # Manual trigger & config updates for Career Page Job Scout
src/app/api/admin/settings/runner-token/route.ts        # Encrypted JOB_RUNNER_TOKEN generate/status/revoke
src/app/api/jarvis/jobs/runner/queue/route.ts           # Bearer JOB_RUNNER_TOKEN -> approved career-page jobs + resume metadata
src/app/api/jarvis/jobs/runner/[id]/report/route.ts     # Runner outcome, proof JPEG upload & Telegram confirmation
src/app/api/jarvis/jobs/[id]/prep-kit/route.ts          # 1-click JD gap, cold DM & 5 interview questions
src/app/api/jarvis/interview/scorecard/route.ts         # Post-call Commute Mock Interview Gemini scorecard
src/app/api/public/ask/route.ts                         # IP-rate-limited public portfolio AI (isPublic = true only)

src/app/admin/(dashboard)/resume/page.tsx               # Resume uploader, version history & CMS diff UI
src/app/admin/(dashboard)/schedules/page.tsx            # Scheduled Jobs Control Center (Active / Paused / Sends messages)

src/components/admin/brain/knowledge-graph.tsx          # Interactive d3-force + d3-zoom + d3-drag physics graph
src/components/admin/brain/knowledge-uploader.tsx       # 4-tab ingestion panel + Knowledge table & Rules controls
src/components/admin/resume/resume-manager.tsx          # Uploader, diff table checkboxes & rollback controls
src/components/admin/schedules/schedules-dashboard.tsx  # Telemetry strip, system jobs & schedule cards
src/components/admin/jarvis/career-pipeline-panel.tsx   # Job pipeline KPIs, proof modal & Prep Kit drawer
src/components/admin/jarvis/message-feedback-controls.tsx # Thumbs up/down & Correct JARVIS popover
src/components/admin/settings/runner-token-card.tsx     # MacBook Job Runner token & CLI instructions UI
src/components/portfolio/recruiter-ai-widget.tsx        # Floating "Ask Divyesh's AI" drawer on /

src/server/jarvis/resume/resume-service.ts              # Multimodal Gemini PDF parser, CMS diff & transactional sync
src/server/jarvis/schedules-hub-service.ts              # Unified schedule aggregation, pause state & run-now dispatcher
src/server/jarvis/cron-log-repository.ts                # CronRunLog persistence & latest-run queries
src/server/jarvis/persona-rules-repository.ts           # PersonaRule storage, scope filtering & atomic supersede
src/server/jarvis/feedback-service.ts                   # AgentFeedback persistence, Redis cache & prompt injection helper
src/server/jarvis/rag/rule-detector.ts                  # after() Groq 20B behavioral rule detector
src/server/jarvis/rag/memory-compactor.ts               # 02:30 IST lossless cluster compactor (cosine >= 0.82)
src/server/jarvis/rag/brain-ingest-service.ts           # 4-tab extractor (PDF / mammoth DOCX / Firecrawl / GitHub) + chunker
src/server/jarvis/jobs/domain-policy.ts                 # Shared career/ATS validator (blocks aggregators)
src/server/jarvis/jobs/job-scout.ts                     # Daily 08:30 IST Firecrawl ATS discovery, Gemini scoring & Telegram alerts
src/server/jarvis/jobs/prep-kit-service.ts              # JD vs Resume analysis & interview prep generator
src/server/jarvis/jobs/runner-token-service.ts          # Encrypted job_runner_token storage & timingSafeEqual verify
src/server/jarvis/public-recruiter-service.ts           # Public Recruiter AI context loader & rate limiter
src/server/jarvis/voice/interview-service.ts            # Commute Mock Interview voice turns & Gemini scorecard

scripts/job-runner/                                     # ISOLATED local MacBook worker (never bundled by Next.js)
├── package.json                                        # @browserbasehq/stagehand ^4.4.0, zod ^4.6.6, tsx ^4.19.0
├── tsconfig.json
├── README.md
└── src/
    ├── index.ts                                        # CLI entry (--dry-run support, env config)
    ├── runner-client.ts                                # Authenticated Bearer client for /api/jarvis/jobs/runner/*
    ├── ats-applicator.ts                               # Stagehand localBrowser + CAPTCHA/OTP pause + JPEG proof
    └── domain-guard.ts                                 # Strict career-page-only domain blocklist

tests/jarvis-v5-m1.test.ts                              # M1 unit suite (resume diff/parsing, schedules pause/run logging)
tests/jarvis-v5-m2.test.ts                              # M2 unit suite (chunking, rule detection, compactor, feedback)
tests/jarvis-v5-m3.test.ts                              # M3 unit suite (domain policy, prep-kit schema, runner token crypto)
tests/jarvis-v5-m4.test.ts                              # M4 unit suite (public RAG firewall, rate limits, interview cadence)
```

---

## 7. Milestone Delivery Plan & Verification Gates

| Milestone                                        | Scope                                                                                                                                                                                                                                                 | Acceptance Criteria & Verification (`pnpm test` + `pnpm typecheck` + `pnpm build`)                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1: Resume Sync & Schedules Hub**              | `ResumeDocument` + `CronRunLog` schema; `/admin/resume` multimodal parser & diff sync; `GET /api/resume` + Hero/Contact button; `/admin/schedules` UI + `rationale` on schedule/reminder tools.                                                       | Uploading a PDF extracts skills/experience/projects into a non-destructive diff preview; syncing updates `/` and `GET /api/resume` streams the active PDF; pausing a job on `/admin/schedules` causes `briefing-dispatcher.ts` to skip it and log `"skipped"` in `CronRunLog`.                                                                                                   |
| **M2: Interactive Brain & Continual Adaptation** | `d3-force`/`d3-zoom`/`d3-drag` graph upgrade; 4-tab Knowledge Uploader + GitHub Repo sync; `PersonaRule` auto-detector (`after()`); `0.80` dedup threshold + Nightly Memory Compactor; `AgentFeedback` UI + prompt injection.                         | Dragging a node pins it, illuminates 1-hop neighbors, and dims unrelated nodes; `Unpin all` and `Reset view` restore layout; uploading PDF/DOCX/URL/GitHub/Text creates chunked `KnowledgeEmbedding` rows; preference statements record `PersonaRule` rows superseding conflicts; Compactor merges `(category, isPublic)` duplicates.                                            |
| **M3: Career-Page Job Scout & MacBook Runner**   | Shared `domain-policy.ts` blocking aggregators; Cloud `job-scout.ts` cron (`08:30 IST`); `job_runner_token` in `/admin/settings`; `/api/jarvis/jobs/runner/*`; isolated `scripts/job-runner/` with Stagehand; Finance Pipeline UI + 1-click Prep Kit. | Unit tests confirm `domain-policy.ts` rejects LinkedIn/Naukri/Apna/Indeed/Glassdoor/Internshala and allows direct ATS URLs; `pnpm build` passes with zero Stagehand/Playwright imports in `.next`; `pnpm jarvis:apply` fetches approved jobs, uploads active resume, fills ATS forms in local Chrome, stops before CAPTCHAs, and reports proof; Prep Kit caches gap + DM + 5 Qs. |
| **M4: Public Recruiter AI & Interview Mode**     | `POST /api/public/ask` with strict `isPublic` firewall + Upstash IP rate limit; `/` Recruiter AI floating drawer; Live Call `Mock Interviewer` toggle + post-call scorecard.                                                                          | Tests confirm `/api/public/ask` never reads private `FinanceEntry` or `isPublic: false` memories; 16th request within 1 hour returns HTTP `429`; `Mock Interviewer` mode runs crisp `< 55`-word spoken interview rounds and saves a structured scorecard on call end.                                                                                                            |
