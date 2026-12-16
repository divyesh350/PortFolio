# Product Requirements Document (PRD): Project JARVIS v12 — Commercial SaaS & Autonomous Life/Career OS

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Status:** Implemented (Milestones M1–M5 Complete). Successor releases: **v13** host isolation + tenant ARMS ([jarvis-v13-agentic-os-prd.md](./jarvis-v13-agentic-os-prd.md)), **v14** dual-plane Command Center ([jarvis-v14-agentic-os-prd.md](./jarvis-v14-agentic-os-prd.md)), **v15** flagship OS ([jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md)). Production URLs: [two-host-production-layout.md](./two-host-production-layout.md). Builds on [jarvis-v11.1-google-sso-onboarding-prd.md](./jarvis-v11.1-google-sso-onboarding-prd.md) and [jarvis-v11-prd.md](./jarvis-v11-prd.md). See [jarvis-system-design.md](./jarvis-system-design.md) and [jarvis-prd.md](./jarvis-prd.md).

| Field                 | Specification                                                                                                                                                                                                                                                                                                                                       |
| :-------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Product Name**      | JARVIS OS (White-Label / Custom-Named AI Operator — e.g., JARVIS, FRIDAY, ATLAS)                                                                                                                                                                                                                                                                    |
| **Release Version**   | v12.0 — Commercial SaaS, Compulsory BYOK Onboarding, Glass-Box Agent & Live Browser OS                                                                                                                                                                                                                                                              |
| **Target Stack**      | Next.js 16 (App Router, React 19, TypeScript, Tailwind CSS v4) · Python 3.12+ FastAPI + LangGraph + ARQ · PostgreSQL 17 (pgvector + Row-Level Security) · Redis 7 · Dockerized Playwright Chromium + Obsidian `/vault` · Backblaze B2 · Cloudflare Tunnel & Zero Trust                                                                              |
| **Commercial Model**  | Multi-Tenant SaaS (`SAAS_MODE=true`) — Hybrid BYOK Pro (High-Margin Subscription) + Managed Ultra (Metered AI & Cloud Browser Credits)                                                                                                                                                                                                              |
| **Primary Objective** | Transform the single-owner v11.1 sovereign OS into a monetizable, category-defining premium SaaS that onboards a user's entire life in 5 minutes, eliminates black-box AI failures, delivers real-time Glass-Box reasoning + interactive Live Browser sessions, and enforces universal human-in-the-loop approvals across voice, chat, and browser. |

---

## 1. Executive Vision & SaaS Commercial Strategy

Most AI productivity tools fail to retain paying users for two reasons: **cold-start emptiness** (users must manually configure dozens of screens before the AI is useful) and **black-box fragility** (when an agent fails or acts unexpectedly, the user sees a generic error message and loses trust).

JARVIS v12 solves both by packaging your battle-tested v11 Life OS, Money OS, Second Brain, Google Workspace MCP, and Playwright Browser Agent into a premium multi-tenant SaaS built around three monetizable moats:

1. **Zero-to-OS 5-Minute Onboarding:** Immediately after Google SSO login, a compulsory, voice-assisted setup configures API keys, AI personality, resume parsing, job search preferences, daily schedules, habits, projects, loans, and financial goals in one unified flow.
2. **Glass-Box Agentic Execution:** Users watch the AI think, route specialists, query memory, execute tools, and operate an embedded live Docker browser in real time—with zero unexplained errors.
3. **Sovereign Control & Universal Approvals:** Every high-impact action (financial mutations, browser submits, schedule overwrites, onboarding commits) surfaces a consistent, human-readable Approval Card across Chat, Live Voice, Browser, and Telegram.

### 1.1 SaaS Packaging, Pricing & Unit Economics

To maximize gross margin (>80% on BYOK tiers, >65% on Managed tiers) while keeping customer acquisition friction low, launch with three tiers (billed via Stripe globally and Razorpay for India UPI/cards):

| Tier                            | Target Persona                               | Monthly Price (Global / India)       | AI & Browser Keys                                  | Core Entitlements & Limits                                                                                                                                                                                                                       | Target Gross Margin                                |
| :------------------------------ | :------------------------------------------- | :----------------------------------- | :------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------- |
| **Starter (BYOK Trial / Free)** | Indie builders, students testing the OS      | $0 (14-day full trial, then limited) | Compulsory BYOK (User brings Gemini + Groq keys)   | Life OS (Tasks, Habits, Goals, Finance), Text Chat, Glass-Box Trace, 1 Resume Sync, No Docker Browser (External Browser Launch only), 500 Brain chunks                                                                                           | ~95% (Near-zero LLM COGS)                          |
| **Pro (BYOK Power User)**       | Engineers, founders, active job switchers    | $19/mo (₹999/mo)                     | Compulsory BYOK (AI + Optional Cloud Browser keys) | Unlimited Life OS + Money OS, Full Google Workspace MCP + 2-Way Tasks, Embedded Docker Browser (30 mins/day fair use), Job Scout + Apply Profile, Live Voice Call (BYOK Murf/Groq + Edge-TTS), Obsidian Sync, Telegram Bot                       | ~84% (Infra ~$2.50/user/mo)                        |
| **Ultra (Managed Sovereign)**   | Busy executives, non-technical professionals | $49/mo (₹2,999/mo)                   | Zero-Key Managed Pool (or optional BYOK override)  | Everything in Pro + Managed Multi-Provider AI Credits (Gemini/Groq/Mistral auto-routed), 180 mins/mo Managed Cloud/Docker Browser, Dedicated Isolated Obsidian Web Vault, Priority Commute Mock Interviewer, Daily Self-Training Vault (SFT/DPO) | ~68% (Hard per-tenant token & browser minute caps) |

### 1.2 Monetization & Expansion Levers

- **Upgrade Triggers Inside the Product:**
  - Asking the AI to run an autonomous browser workflow on the Starter tier displays an inline preview card: _"Launch in your own browser for free, or upgrade to Pro to run inside your live isolated Docker browser."_
  - Hitting BYOK free-tier rate limits surfaces a 1-click **"Enable Managed AI Overflow ($9 top-up)"** toggle so workflows never stall mid-task.
- **Viral Growth Loop:** Every Pro/Ultra user gets an optional public `/u/{username}` portfolio + Grounded Public Recruiter AI Widget with a subtle `"Powered by JARVIS OS"` badge driving high-intent signups from recruiters and peers.

---

## 2. Root Cause Analysis of Current System Gaps

Evaluating the current v11.1 codebase alongside live Chat telemetry reveals four critical product gaps that block SaaS readiness:

| Gap Observed                                                | Current Behavior                                                                                                                                                                                                                   | Root Cause in v11/v11.1 Architecture                                                                                                                                                                                                                       | v12 Resolution                                                                                                                                                                                                                                                                                    |
| :---------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. General Browser Command Crashes**                      | Asking `"open the browser then open spotify and play lofi music"` returns `FRIDAY encountered an error.` three times in a row with no explanation.                                                                                 | Browser tooling is narrowly coupled to `proposeBrowserApplication` / `JobApplication` portals; OpsAgent/Planner lacks a general-purpose `BrowserAgent` and intent disambiguator, and worker/provider failures collapse into a generic SSE fallback string. | Build a general-purpose `BrowserIntentRouter` + `BrowserAgent` that first distinguishes External Native Launch (deep-link / new browser tab for DRM media like Spotify/YouTube) vs. Isolated Docker Chromium Session, and returns structured diagnostic errors if a worker or key is unavailable. |
| **2. Missing Live Browser Session UI in Chat**              | No live viewport appears inside `/admin/chat` when browser tasks are requested.                                                                                                                                                    | `BrowserSessionPanel` is isolated primarily to `/admin/career`, and `/ws/browser/{session_id}` screencast drawers do not auto-open on general chat browser turns.                                                                                          | Embed a collapsible, resizable **Live Browser Dock** directly inside `/admin/chat` (split-pane on desktop, full sheet on mobile) that opens automatically whenever a browser session starts.                                                                                                      |
| **3. Black-Box Thinking & Silent Steps**                    | Users see nothing between sending a prompt and receiving a final reply (or an error).                                                                                                                                              | SSE emits raw `plan_created` / `tool_start` pills, but lacks a cohesive step-by-step Thinking & Execution Timeline showing reasoning, memory lookups, browser actions, and failure causes.                                                                 | Implement a **Glass-Box Execution Accordion** streaming structured `thinking_summary`, `routing`, `memory_read`, `tool_call`, `browser_step`, and `diagnostic` events in real time.                                                                                                               |
| **4. Fragmented Onboarding, Preferences & Voice Approvals** | v11.1 onboarding only covers Resume + basic Q&A + Assistant Name; no compulsory BYOK/Browser key setup, no structured behavior dropdowns, no full life/finance capture, and Live Call lacks live transcript + on-screen approvals. | Onboarding was designed for single-owner setup assuming `.env` keys already existed, and approval cards were scoped mainly to text chat & Telegram.                                                                                                        | Ship a **5-Stage Compulsory SaaS Onboarding Wizard** with embedded key-acquisition guides, reference-style Behavior Dropdowns, one-go Life/Job/Finance capture, an Onboarding Live Voice Co-Pilot, live voice transcripts, and a **Universal `ApprovalCard`** across all surfaces.                |

---

## 3. Multi-Tenant SaaS Foundation (Architectural Prerequisites)

Before enabling public SaaS signups (`SAAS_MODE=true`), migrate single-tenant assumptions to strict tenant isolation:

- **Tenant & Subscription Model:**
  - Introduce `Tenant` (`id`, `slug`, `planTier`: `starter | pro | ultra`, `billingStatus`, `stripeCustomerId`, `razorpayCustomerId`, `aiKeyMode`: `byok | managed`, `browserMinutesUsed`, `browserMinutesCap`, `onboardingStage`: `0..5`, `onboardingCompletedAt`).
  - Bind every operational table (`JarvisMessage`, `JarvisProposal`, `JarvisTask`, `LifeArea`, `LifeGoal`, `WorkspaceProject`, `HabitDefinition`, `HabitLog`, `FinanceEntry`, `ScheduleWindow`, `Reminder`, `JobApplication`, `CandidateApplyProfile`, `ResumeDocument`, `KnowledgeEmbedding`, `PersonaConfig`, `PersonaRule`, `AgentFeedback`, `ProviderSecret`, `BrowserSession`, `BrowserSiteConfig`, `ObsidianNoteIndex`, `LlmUsageLog`, `TurnFailure`) to a non-nullable `tenantId` indexed composite key + PostgreSQL Row-Level Security (RLS) policy (`SET LOCAL app.current_tenant_id = :tenant_id`).
- **Scoped Infrastructure Namespaces:**
  - **Redis Keys:** Prefix all keys with `t:{tenantId}:` (e.g., `t:{tenantId}:jarvis:hot:keys:v1`, `t:{tenantId}:jarvis:state:v1`, `t:{tenantId}:browser:frames:{sessionId}`).
  - **Obsidian Vaults & B2 Storage:** Isolate files to `/vault/tenants/{tenantId}/...` and Backblaze B2 prefixes `tenants/{tenantId}/resumes/...`.
  - **Docker Browser Pool:** Run Playwright Chromium contexts with per-tenant isolated `BrowserContext` directories, hard memory limits (`--max-old-space-size`, 1 active session per Pro user, 2 per Ultra user), and automatic idle reaping after 10 minutes.
- **Encrypted BYOK Vault Isolation:**
  - Keep per-tenant AES-256-GCM encryption in `ProviderSecret` using envelope encryption: `DEK = HKDF(AUTH_SECRET, tenantId)` so one tenant's ciphertext can never be decrypted under another tenant context.

---

## 4. Module 1: 5-Stage Compulsory SaaS Onboarding Engine

Immediately after successful Google OAuth SSO login (requesting Workspace read/draft scopes while strictly excluding `gmail.send`), any user with `onboardingCompletedAt === null` is routed to `/onboarding` (middleware-enforced; cannot access `/admin/chat` until Stage 1 minimum requirements and Stage 5 commit are complete).

### 4.1 Onboarding Architecture & Persistent Progress

- **Stepper Header:** 5 clear stages with real-time progress bar, estimated time remaining (~4 min), and a persistent **"Talk to AI Setup Co-Pilot"** floating button (enabling Live Voice Onboarding at Stages 2–5).
- **State Persistence:** Every stage auto-saves draft payloads to `OnboardingDraft` (Postgres + Redis) so refreshing or switching tabs never loses progress.

#### Stage 1: Compulsory BYOK AI & Browser Keys Gate (First Screen Post-Login)

- **Rule:** On BYOK plans (`Starter` / `Pro`), users must configure and pass live verification for required AI keys and choose/configure their Browser Execution mode before clicking **Continue**. On `Ultra` (Managed), users see a prominent toggle: **Use Managed JARVIS Credits (Instant Start)** vs. **Connect My Own Keys (BYOK)**.

**Required vs. Optional Key Matrix:**

| Category                | Key / Credential                                                                  | Requirement (BYOK)                                  | Purpose                                                                                                                                                                                                                                                                                                                                                                     | Live Validation Check                                 |
| :---------------------- | :-------------------------------------------------------------------------------- | :-------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------- |
| **Core AI Brain**       | Google Gemini API Key (`AIza...`)                                                 | **Compulsory**                                      | Primary reasoning (`gemini-4-hydrogen`), Resume PDF multimodal parsing, locked 768d embeddings (`gemini-embedding-2`)                                                                                                                                                                                                                                                       | `GET /v1beta/models` + 1-token embedding sanity probe |
| **Fast AI & Voice STT** | Groq API Key (`gsk_...`)                                                          | **Compulsory**                                      | Ultra-low-latency planner, voice chat (`qwen/qwen3.8-27b`), Whisper STT (`whisper-large-v3-turbo`)                                                                                                                                                                                                                                                                          | `GET /openai/v1/models` auth check                    |
| **Failover AI Pool**    | Mistral API Key / OpenRouter Key / NVIDIA NIM                                     | Recommended (Collapsible `"Zero-Downtime Backup"`)  | Proactive 85% quota rotation & write-safe failover                                                                                                                                                                                                                                                                                                                          | Provider `/models` ping                               |
| **Browser Execution**   | Browser Engine Selection + Keys                                                   | **Compulsory Choice**                               | User must select default execution mode:<br>1. **Built-in Isolated Docker Browser** (Pro/Ultra — zero external key needed; health-checked live)<br>2. **Cloud Browser BYOK** (Kernel API Key, Anchor API Key, or Browserless Token — compulsory if Cloud mode selected)<br>3. **External Native Browser Only** (Starter free tier — opens tabs/deep-links on user's device) | Docker worker `PING` or Cloud Provider `/health` test |
| **Optional Power Keys** | Firecrawl API Key, Murf AI Key (Voice TTS), Google Places Key, Telegram Bot Token | Optional (Can add now or skip to `/admin/settings`) | Web research/Job Scout, premium Indian-accent streaming TTS (`Edge-TTS` free fallback enabled automatically), local business search, mobile bot                                                                                                                                                                                                                             | Service-specific lightweight ping                     |

**Embedded "How to Get This Key" Micro-Guides (UX Requirement):**

Every single key field includes a `? How to get` interactive popover/drawer directly beside the input:

- **Direct Deep-Link Button:** Opens the exact provider key console in a new tab (e.g., [aistudio.google.com/api-keys](https://aistudio.google.com/api-keys), [console.groq.com/keys](https://console.groq.com/keys), `console.mistral.ai`, `kernel.sh`, `browserless.io`).
- **3-Bullet Micro-Steps:** Exact clicks (e.g., _"1. Sign in with Google (Free tier, no credit card). 2. Click 'Create API Key'. 3. Paste key starting with `AIza...` below."_).
- **Cost & Privacy Badge:** Displays `"Free Tier Available"` / `"AES-256-GCM Encrypted — Never shared"` and instant prefix format validation + green `Verified (142ms)` pill upon testing.

#### Stage 2: Assistant Identity & Default Behavior Preferences

Directly modeled on the clean, high-trust preference layout in the reference design:

- **Assistant Naming & Salutation:**
  - **Assistant Name** (e.g., `JARVIS`, `FRIDAY`, `NOVA` — dynamically updates sidebar, chat header, and voice prompts).
  - **What should `{assistantName}` call you?** (e.g., `Divyesh`, `Boss`, `Captain`).
- **Default Behavior & Style Dropdown Matrix** (Clean horizontal rows: Title + 1-line description on left, rounded pill dropdown on right):

| Preference Field           | Helper Subtext                                                                      | Dropdown Options                                                                                               | System Prompt Compilation Impact                        |
| :------------------------- | :---------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------ |
| **Base style and tone**    | Choose the overall tone of replies                                                  | `Efficient` (Default) · `Professional` · `Candid & Direct` · `Strict Coach` · `Friendly` · `Technical / Nerdy` | Sets base persona voice & directness in `PersonaConfig` |
| **Warmth**                 | Choose how friendly replies sound                                                   | `Default` · `More` · `Less`                                                                                    | Controls empathy vs. crisp operational brevity          |
| **Enthusiasm**             | Choose how upbeat replies sound                                                     | `Default` · `More` · `Less`                                                                                    | Controls motivational framing on streaks/wins           |
| **Emoji**                  | Choose how often replies use emoji                                                  | `Default` · `More` · `Less` · `None`                                                                           | Enforces strict emoji budget in `outbound-formatter`    |
| **Visual answers**         | Choose between standard replies and replies with more visual or interactive content | `Default` · `More (Cards, Tables & ActionChips)` · `Minimal (Plain Text)`                                      | Tunes Smart Template Engine density & card triggers     |
| **Headers and lists**      | Choose how often replies use headers and lists                                      | `Default` · `Structured (Bullet-First)` · `Conversational Prose`                                               | Formats long analytical vs. quick chat outputs          |
| **Browser Launch Default** | Choose how `{assistantName}` opens websites & apps                                  | `Ask me every time (Smart)` (Default) · `Built-in Docker Browser` · `My Own Browser / App`                     | Governs `BrowserIntentRouter` default behavior          |

- **Live Preview Card:** Changing any dropdown updates a 3-line sample reply on the right in real time so the user feels the exact tone immediately.
- **Post-Onboarding Sync:** The identical component (`BehaviorPreferencesMatrix.tsx`) is mounted inside `/admin/preferences` so users can tweak any dropdown anytime.

#### Stage 3: Resume Import & Profile Hydration

- **Dual Import Options:**
  - Drag-and-Drop PDF Upload (`<= 8 MB`, archived to tenant B2 prefix).
  - Pick from Google Drive (reusing v11.1 `GoogleDriveResumePicker` via connected Google OAuth).
  - (Optional) `"I'm not job searching right now — Skip Resume"` (gracefully skips Stage 4 job questions or collapses them).
- **Live Extraction Feedback:** Uses the user's verified Gemini key (`gemini-4-hydrogen` multimodal PDF) with a visible step indicator (_"Reading PDF -> Extracting Skills -> Mapping Experience & Projects -> Pre-filling Apply Profile"_).
- **Quick Verification Table:** Shows extracted Title, Years of Experience, Top Skills, Projects, and Contact links for 1-click confirmation.

#### Stage 4: Job Search Platforms & Candidate Apply Profile

Only required if the user toggles **"Enable Career & Job Automation"** (default ON when a resume is uploaded):

- **Target Platform Selector (Multi-Select Cards with Safety Badges):**
  - **Direct Company Career Pages & ATS** (Greenhouse, Lever, Ashby, Workday, SmartRecruiters) — Badge: `Autonomous Scout + Auto-Apply Ready`
  - **Startup & Tech Boards** (Wellfound, Instahyre, Hirist, Y Combinator / Work at a Startup) — Badge: `Approved Browser Apply`
  - **Major Portals (Assist / Review Mode)** (Naukri, LinkedIn Assist) — Requires inline 1-click **Safety Risk Acknowledgement** checkbox; LinkedIn remains strictly **Assist-Only** (human clicks Submit) to protect user accounts.
- **Structured Candidate Apply Questions (Zero-Friction Card Form):**
  - **Target Roles & Seniority** (chips auto-suggested from resume, e.g., Full-Stack Engineer, AI Engineer)
  - **Current CTC** (currency selector `INR / USD / EUR` + fixed/variable) & **Expected CTC** (min target & ideal)
  - **Notice Period** (`Immediate` · `15 Days` · `30 Days` · `60 Days` · `90 Days` · `Serving Notice — Last Working Day picker`)
  - **Preferred Work Mode & Locations** (`Bengaluru`, `Remote`, `Hybrid`, `Relocation Open?`)
  - **Key Links** (`Portfolio URL`, `GitHub`, `LinkedIn`) + **Auto-Apply Guardrail** (_Always pause for my approval before final submit_ — locked ON by default).
  - Writes directly to `CandidateApplyProfile` with a live `0–100%` Apply Readiness Meter.

#### Stage 5: Complete Life OS Setup ("Everything in One Go")

Instead of forcing users to fill out 6 separate admin pages later, Stage 5 captures the user's complete operating context in a single guided flow (selectable as **Interactive Structured Cards** OR **Live Voice Interview**):

1. **Daily Life Schedule (`ScheduleWindows`):** Wake time, Deep Work / Office hours, Commute window, Gym / Workout window, Night Study / Side-Project block, Sleep time, and Preferred Daily Briefing time (timezone auto-detected, e.g., `Asia/Kolkata`).
2. **Current Job & Active Projects (`WorkspaceProjects`):** Current company/role (pre-filled from Resume) + active side ventures/projects (e.g., Mezudion, SaaS Launch, Interview Prep) with priority tags.
3. **Day-to-Day Habits (`HabitDefinitions`):** Quick-toggle presets + custom inputs (e.g., `Gym (Mon/Wed/Fri/Sat)`, `90m Study Block`, `Protein Target`, `Spoken English / Reading`) with target days/week.
4. **Future Goals (`LifeArea` + `LifeGoals`):** Career, Health, Wealth, Personal Growth milestones with target dates and measurable metrics (e.g., _"Switch to ₹50k+/mo AI Engineer role by Q2"_).
5. **Loans, Income & Financial Goals (`FinanceGoal` / MoneyOS):** Monthly Take-Home Income, Fixed Monthly Expenses/Commitments (rent, family), Active Loans/Debts (Name, Total Balance, Monthly EMI/Payoff Target, e.g., `Education Loan ₹66,000 @ ₹15,000/mo`), and Savings Goals (e.g., `Emergency Fund / PG Relocation`).
6. **Final Blueprint Approval & Atomic Provisioning:**
   - Before writing to Postgres/Obsidian, the AI presents a crisp **Life OS Setup Blueprint** with an explicit **`[Approve & Launch My OS]`** button (using the Universal Approval Card).
   - On approval, a single backend transaction creates all `LifeArea`, `LifeGoal`, `WorkspaceProject`, `HabitDefinition`, `ScheduleWindow`, `CandidateApplyProfile`, `PersonaConfig`, and initial `FinanceEntry` / Debt records, seeds the tenant's Obsidian `/vault` folders, triggers the initial Master Dossier Compilation (`jarvis-master-dossier.md`), signs the updated JWT (`onboardingComplete: true`), and lands the user in `/admin/chat?welcome=1` with a personalized Day-1 Command Briefing.

### 4.2 Onboarding Live Voice Co-Pilot (Speak Directly During Setup)

At any point from Stage 2 through Stage 5, the user can click **`Talk to {assistantName}`** to open the split-pane **Onboarding Voice Co-Pilot**.

- **How It Works:**
  - Uses the dual-track STT (Chrome Web Speech + Groq Whisper rescue) and TTS (Murf Falcon 2.1 or Edge-TTS twin) configured in Stage 1.
  - The AI conducts a brisk, structured voice interview (e.g., _"Hey Divyesh, I've read your resume. Tell me your current CTC, expected CTC, notice period, and what a normal weekday looks like for you."_).
  - **Live Form Hydration:** As the user speaks, a structured extractor updates the onboarding form fields live on screen in real time, highlighting newly filled fields with a subtle pulse.
  - **Live Transcript & Approval:** Displays real-time scrolling user + AI transcripts and renders an on-screen **`[Approve Extracted Details]`** card before committing each section.

---

## 5. Module 2: Glass-Box Agent UI — Real-Time Thinking & Step-by-Step Trace

Users must never stare at a frozen spinner or receive an unexplained `"FRIDAY encountered an error."`. Every turn in `/admin/chat` (and Live Voice Call) streams a transparent, real-time Execution Timeline.

### 5.1 Standardized SSE Streaming Protocol (`POST /api/jarvis/chat`)

Upgrade the FastAPI & Next.js SSE stream to emit typed, ordered lifecycle events:

| SSE Event Type          | Payload Schema                                                                                                 | UI Representation                                                                                                                                                                           |
| :---------------------- | :------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `step_start`            | `{ stepId, phase: "thinking" \| "routing" \| "memory" \| "tool" \| "browser" \| "synthesis", title, detail? }` | Adds active row with monochrome pulse dot to the Thinking & Steps Accordion                                                                                                                 |
| `thinking_delta`        | `{ stepId, summaryChunk }`                                                                                     | Streams concise, human-readable reasoning summary (redacted of raw system prompts/secrets; respects provider hidden-thought policies by streaming planner rationale & decision checkpoints) |
| `step_complete`         | `{ stepId, status: "ok" \| "warning" \| "error", latencyMs, summary, metadata? }`                              | Turns pulse dot into checkmark (`✓ 180ms`) or warning/error icon with expandable details                                                                                                    |
| `browser_session_event` | `{ sessionId, status, url, stepTitle, targetMode: "docker" \| "external" \| "cloud" }`                         | Automatically opens/updates the inline Live Browser Dock in `/admin/chat`                                                                                                                   |
| `approval_required`     | `{ approvalId, kind, title, description, payloadPreview, actions: [{ id, label, style }] }`                    | Renders the Universal Approval Card inline in chat AND in Live Call overlay                                                                                                                 |
| `token`                 | `{ text }`                                                                                                     | Streams final assistant Markdown reply                                                                                                                                                      |
| `error_diagnostic`      | `{ code, title, explanation, remediationAction?: { label, type, routeOrPayload } }`                            | Replaces generic `"encountered an error"` with an actionable recovery card (e.g., _"Docker browser worker is offline — Retry or Open in your own browser"_)                                 |

### 5.2 Glass-Box UI Component (`ExecutionTraceAccordion.tsx`)

- **While Streaming:** Expanded by default showing live step rows:

```text
▾ Working on your request (1.4s)
  ✓ Understood intent: Open Spotify & play lofi music (120ms)
  ✓ Checked browser preferences: Smart Ask Mode active (15ms)
  ● Preparing launch options (Native App/Tab vs. Docker Browser)...
```

- **After Completion:** Auto-collapses into a sleek single-line summary pill above the assistant message: `▸ Completed 4 steps · OpsAgent + BrowserRouter · 1.8s` (clickable anytime to inspect exact thinking summary, RAG notes retrieved, tool inputs/outputs, and latencies).
- **Persistence:** Stored in `JarvisMessage.metadata.executionTrace` so reload/history preserves the full audit trail.

---

## 6. Module 3: Smart Browser Orchestrator & Inline Live Browser Session UI

This directly fixes the general browser command crash (`"open the browser then open spotify and play lofi music"`) and turns browser automation into a flagship Pro/Ultra SaaS differentiator.

### 6.1 Smart Target Disambiguation (`BrowserIntentRouter`)

When a user asks to open a website, play media, search, or interact with a web app, the AI never crashes or blindly spawns a headless job-apply runner. Instead, `BrowserIntentRouter` classifies the request into three intents:

1. **Personal Media / DRM / Local-Audio / Quick Navigation (e.g., Spotify, Netflix, YouTube Music, personal logged-in SaaS):**
   - Recognizes that Docker headless Chromium lacks host audio output and DRM Widevine playback, whereas the user's local browser/app plays audio instantly.
   - Unless the user's preference is locked to a specific mode, the AI immediately responds with a **Smart Disambiguation Card**:
     - _"Where should I open Spotify (Lofi Beats)? Playing audio works best directly in your own browser or Spotify app, while the isolated Docker browser lets me automate clicks and browse visually inside this workspace (muted/sandboxed)."_
     - Actions: **`[ ↗ Open in My Browser / Spotify ]`** · **`[ 🖥 Open in Docker Browser (Live View) ]`**
   - Clicking `Open in My Browser / Spotify` opens [https://open.spotify.com/search/lofi%20music](https://open.spotify.com/search/lofi%20music) (or deep-link) directly in a new tab on the user's device and confirms cleanly in chat.
   - Clicking `Open in Docker Browser (Live View)` spawns a general-purpose Playwright CDP session inside `jarvis-worker` and opens the **Inline Live Browser Dock** right inside `/admin/chat`.
2. **Autonomous Web Research / Interactive Browsing / Form Filling (e.g., _"Compare pricing on these 3 sites"_, _"Fill this career application"_, _"Open GitHub and check PRs"_):**
   - Uses the user's configured browser engine (`Docker Chromium` primary -> `Kernel / Anchor / Browserless` cloud fallback if configured).
   - Streams every Playwright action (`navigate`, `click`, `type`, `scroll`, `screenshot`) to the Glass-Box Timeline and renders live frames in `/admin/chat`.
3. **Missing Worker / Missing Key Graceful Recovery (Zero Generic Errors):**
   - Before starting a Docker/Cloud session, FastAPI runs a 500ms pre-flight health check (`worker_heartbeat` in Redis + browser key verification).
   - If `jarvis-worker` is down or user is on Starter tier without cloud browser keys, the AI never outputs `"encountered an error"`. It outputs:
     - _"Your Docker browser worker isn't responding right now. Would you like me to open this link in your own browser instead, or inspect Browser Settings?"_ with buttons **`[ ↗ Open in My Browser ]`** and **`[ ⚙ Check Browser Settings ]`**.

### 6.2 General-Purpose `BrowserAgent` (Beyond Job Apply)

Decouple browser sessions from `JobApplication` by introducing `BrowserSession.sessionKind`: `"general" | "research" | "job_apply" | "login_capture"`.

Tools exposed to `BrowserAgent`:

- `openExternalUrl(url, label, reason)` — Emits an instant clickable/auto-open external browser launch card on the client.
- `startLiveBrowserSession(url, objective, providerPreference)` — Queues a Playwright CDP session on `jarvis-worker` (or Cloud provider) and returns `sessionId` + WebSocket token.
- `browserAct(sessionId, action, targetDescription)` — Executes bounded, step-logged Playwright actions (`click`, `fill`, `press`, `scroll`, `wait`, `extract_text`).
- `requestBrowserApproval(sessionId, actionSummary, screenshotB2Key)` — Pauses automation at any sensitive action (checkout, form submit, account login, CAPTCHA/OTP) and triggers a Universal Approval Card.

### 6.3 Inline Live Browser Viewport UI Inside `/admin/chat`

Build `LiveBrowserDock.tsx` directly inside the `/admin/chat` layout (monochrome Command Deck styling matching `globals.css`):

- **Layout:**
  - **Desktop:** Automatically slides open as a resizable **Right Split-Pane (45% width)** beside the Chat thread (with a 1-click `[Expand Fullscreen]` and `[Collapse to Pill]` toggle).
  - **Mobile:** Floating live status bar (`● Live Browser: spotify.com — Tap to Watch`) that expands into a full-screen interactive modal.
- **Top Chrome Bar:**
  - Live status indicator (`Connecting · AI Driving · Paused · You Have Control · Waiting for Approval · Ended`)
  - Provider pill (`Docker Chromium` / `Kernel` / `Browserless`) + Read-only/Editable Address Bar
  - Action Controls:
    - **`[Pause / Resume]`** — Freezes AI Playwright commands immediately.
    - **`[Take Over]`** — Binds `<canvas>` pointer clicks, scroll wheel, and keyboard input directly over `/ws/browser/{session_id}` to Playwright CDP (`Input.dispatchMouseEvent` / `Input.dispatchKeyEvent`) so the user can solve CAPTCHAs, log in, or click manually.
    - **`[↗ Open in My Browser]`** — Pops the current live URL into the user's native browser tab anytime.
    - **`[Save to Brain]`** — Captures page Markdown + screenshot into Obsidian `/vault` & `KnowledgeEmbedding`.
    - **`[Kill]`** — Immediately terminates the Chromium context and frees container RAM.
- **Bottom Step Feed & Approval Strip:**
  - Shows the last 3 browser actions in real time (e.g., `Step 3: Typed "lofi beats" into search box`).
  - When `status === "waiting_approval"`, highlights an inline Universal Approval Bar right below the `<canvas>` (`[Approve & Submit]` / `[Take Over Instead]` / `[Cancel]`).

---

## 7. Module 4: Upgraded Live Voice Chat — Live Transcript & Universal Approval System

### 7.1 Live Voice Chat with Real-Time Transcript (`LiveCallStageV2.tsx`)

Available in three places: **Onboarding Co-Pilot (Stages 2–5)**, **`/admin/chat` header (`Live call`)**, and the **Mobile Quick-Action Dock**.

- **Split Interface:**
  - **Top / Left Panel:** Compact interactive WebGL Voice Orb (`Listening / Thinking / Speaking` states), Mute/Mic button, Mode Switcher (`Operator | Onboarding | Mock Interviewer`), and Provider indicator (`Murf Falcon 2.1` or `Edge-TTS`).
  - **Bottom / Right Panel — Live Scrolling Transcript:**
    - **User Interim Speech:** Renders live grey italic text word-by-word as Chrome Web Speech detects audio, locking into crisp white text once finalized or upgraded by Groq Whisper rescue.
    - **Inline Glass-Box Step Pills:** While JARVIS thinks or calls a tool during a call, compact live status chips appear directly inside the transcript (_"Checking Google Calendar..."_, _"Opening Docker Browser..."_).
    - **Assistant Streaming Transcript:** Streams the assistant's reply text simultaneously with `audio/mpeg` playback so users can read numbers, URLs, or plans while listening.
    - **Persistence:** All voice call transcripts persist seamlessly into the unified `JarvisMessage` timeline with a `via Voice` badge.

### 7.2 Universal Approval System Across ALL Areas (`ApprovalCard.tsx`)

Replace ad-hoc proposal buttons with one unified, cryptographically idempotent Approval Engine (`POST /api/jarvis/approvals/{id}/decide`) rendered consistently across every surface:

| Surface                                      | Trigger Examples                                                                                                                               | Interactive UI Behavior                                                                                                                                                                                                                                            |
| :------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Text Chat (`/admin/chat`)**             | Logging expenses/loan payments, deleting calendar events, modifying goal targets, choosing Docker vs. Native browser, approving browser submit | Embedded monochrome card with Clear Message Title, Structured Diff/Details Preview, Risk Tag, and `[Approve]` / `[Reject]` / `[Modify]` buttons (locked after decision with timestamp).                                                                            |
| **2. Live Voice Call Drawer**                | Any action triggered by voice (_"Pay ₹15,000 toward my education loan"_, _"Submit this job application"_, _"Save my onboarding schedule"_)     | **Dual Confirmation:** Pops a prominent interactive Approval Card directly inside the Live Transcript stream! User can either tap `[Approve]` on screen OR say _"Yes, approve"_ aloud (which resolves the same approval ID and animates the card to `✓ Approved`). |
| **3. Onboarding Wizard**                     | Final Life OS Blueprint commit, Resume CMS sync diff, Voice-extracted profile changes                                                          | Reviewable summary card with checkboxes + `[Approve & Create All]` button before writing to Postgres/Obsidian.                                                                                                                                                     |
| **4. Live Browser Dock**                     | Submitting an ATS job form, entering credentials, confirming external navigation                                                               | Sticky bottom action bar inside `LiveBrowserDock` paired with a live screenshot preview of the exact page state before clicking Submit.                                                                                                                            |
| **5. Global Notification Center & Telegram** | Scheduled cron proposals, Job Scout matches, background browser pauses                                                                         | Identical approval payload synced via Redis pub/sub—approving in Telegram immediately updates the card state in Web Chat and Live Call (zero double-execution via 60s idempotency lock).                                                                           |

---

## 8. Data Model, API & WebSocket Specification

### 8.1 Additive Database Schema (`prisma/schema.prisma` + Alembic `0003_jarvis_v12_saas_onboarding_browser.py`)

```prisma
model Tenant {
  id                     String    @id @default(cuid())
  slug                   String    @unique
  planTier               String    @default("starter") // "starter" | "pro" | "ultra"
  billingStatus          String    @default("trialing") // "trialing" | "active" | "past_due" | "canceled"
  stripeCustomerId       String?   @unique
  razorpayCustomerId     String?   @unique
  aiKeyMode              String    @default("byok") // "byok" | "managed"
  browserMinutesUsed     Int       @default(0)
  browserMinutesCap      Int       @default(30)
  onboardingStage        Int       @default(1) // 1..5
  onboardingCompletedAt  DateTime?
  createdAt              DateTime  @default(now())
  updatedAt              DateTime  @updatedAt
}

model OnboardingDraft {
  id                String   @id @default(cuid())
  tenantId          String   @unique
  keysVerifiedJson  Json     @default("{}") // { gemini: true, groq: true, browserMode: "docker" }
  behaviorPrefsJson Json     @default("{}") // 6 dropdown preferences + browserDefault
  jobPrefsJson      Json     @default("{}") // platforms, ctc, noticePeriod, locations
  lifeSetupJson     Json     @default("{}") // schedule, job, projects, habits, goals, loans, finance
  updatedAt         DateTime @updatedAt
}

// Additive columns on JarvisSettings:
// tenantId               String   @unique
// behaviorStyleTone      String   @default("efficient")
// behaviorWarmth         String   @default("default")
// behaviorEnthusiasm     String   @default("default")
// behaviorEmoji          String   @default("default")
// behaviorVisualAnswers  String   @default("default")
// behaviorHeadersLists   String   @default("default")
// browserLaunchDefault   String   @default("ask") // "ask" | "docker" | "external"

// Additive columns on BrowserSession:
// tenantId               String
// sessionKind            String   @default("general") // "general" | "research" | "job_apply" | "login_capture"
// targetUrl              String?
// stepLogJson            Json     @default("[]")
```

### 8.2 New & Upgraded API Endpoints

| Method & Route                                             | Owner             | Purpose                                                                                                                                                                   |
| :--------------------------------------------------------- | :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/onboarding/keys/verify`                         | FastAPI           | Encrypts & tests AI/Browser keys live; returns `{ valid, latencyMs, errorHint }`                                                                                          |
| `GET / PUT /api/onboarding/draft`                          | FastAPI           | Loads/saves multi-stage onboarding progress (Stages 1–5)                                                                                                                  |
| `POST /api/onboarding/voice-extract`                       | FastAPI           | Extracts structured JSON form updates from Live Voice Onboarding transcript turns                                                                                         |
| `POST /api/onboarding/commit`                              | FastAPI           | Atomic transaction committing Keys, Behavior Prefs, Resume, Apply Profile, Schedule, Projects, Habits, Goals, Loans & Financial targets + triggers Master Dossier compile |
| `PATCH /api/admin/preferences/behavior`                    | FastAPI           | Updates the 6 AI Style/Tone dropdowns + Browser launch default and invalidates `jarvis:hot:persona:v1`                                                                    |
| `POST /api/jarvis/browser/sessions`                        | FastAPI           | Starts a general-purpose or job-apply browser session (docker / cloud / external disambiguation)                                                                          |
| `WS /ws/browser/{session_id}`                              | FastAPI           | Bidirectional CDP live frame stream (`Page.startScreencast`) + mouse/keyboard Take Over relay + step status feed                                                          |
| `POST /api/jarvis/approvals/{id}/decide`                   | FastAPI           | Universal idempotent approval endpoint (`approve / reject / modify`) broadcasting state sync over Redis pub/sub to Chat, Live Call, Browser Dock, and Telegram            |
| `POST /api/billing/checkout` & `POST /api/billing/webhook` | Next.js / FastAPI | Stripe & Razorpay subscription checkout, plan upgrades, and metered credit top-ups                                                                                        |

---

## 9. SaaS Operational Guardrails, Security & Observability

- **Strict Zero-Leakage Multi-Tenancy:** Automated CI security test suite spins up two synthetic tenants (`Tenant A` and `Tenant B`) and asserts that `GET /api/admin/state/summary`, `pgvector` RAG search, Obsidian vault indexing, Redis hot cache, and `/ws/browser/{session_id}` return `403`/`404` and zero cross-tenant bytes.
- **Browser Abuse & Cost Protection:**
  - Block internal RFC1918/Docker network SSRF targets (`127.0.0.1`, `169.254.169.254`, `http://api:8000`, `http://postgres:5432`, `http://redis:6379`) inside Playwright `page.route()` interceptor before every navigation.
  - Enforce per-tenant concurrent browser cap and monthly minute metering with 80% warning and clean auto-pause at 100%.
- **Onboarding Funnel Analytics:** Track drop-off timestamps per stage (`stage_1_keys`, `stage_2_prefs`, `stage_3_resume`, `stage_4_jobs`, `stage_5_life`, `voice_copilot_used`) in an internal founder metrics dashboard (`/admin/saas-metrics`) so you can optimize conversion rates like a real SaaS operator.
- **Honest Error UX Guarantee:** Global CI/unit invariant ensuring `POST /api/jarvis/chat` never emits an uncontextualized generic error string without a structured `error_diagnostic` code and a concrete recovery action button.

---

## 10. Phased Milestone Roadmap & Acceptance Criteria

Execute sequentially in clean PRs (`M1 -> M5`), preserving all existing v1–v11.1 tests (`pnpm test`, `pnpm test:evals`, `verify-backend.sh`):

| Milestone                                                           | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Ship Criteria & Verification Gates                                                                                                                                                                                                                                                                                                                                    |
| :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1: Glass-Box Trace & Smart Browser Fix (Immediate Pain Relief)** | Upgraded SSE protocol (`step_start`, `thinking_delta`, `step_complete`, `error_diagnostic`); `ExecutionTraceAccordion` in `/admin/chat`; `BrowserIntentRouter` (External App/Tab vs. Docker Chromium disambiguation); general-purpose `BrowserAgent`; inline `LiveBrowserDock` (`<canvas>` CDP WebSocket + Take Over + Pause + Kill) inside `/admin/chat`.                                                                                                   | Asking `"open the browser then open spotify and play lofi music"` shows live step-by-step thinking, asks whether to open in user's browser or Docker Chromium, launches cleanly in either mode with zero `"encountered an error"` crashes, and displays live interactive video frames inside `/admin/chat` when Docker mode is chosen.                                |
| **M2: Universal Approval Engine & Live Voice Transcript**           | Unified `ApprovalCard` component + `POST /api/jarvis/approvals/{id}/decide` + Redis cross-surface sync; `LiveCallStageV2` with real-time user/AI scrolling transcript, live step pills, and interactive on-screen + voice-synced approval cards.                                                                                                                                                                                                             | Triggering a loan payment or browser submit via Live Voice renders the live transcript + interactive `[Approve]`/`[Reject]` card inside the call drawer; tapping Approve or saying `"Approve"` commits exactly once and updates Chat, Today Snapshot, and Telegram synchronously.                                                                                     |
| **M3: AI Behavior Preferences & Compulsory 5-Stage Onboarding**     | `OnboardingDraft` + behavior dropdown columns on `JarvisSettings`; `BehaviorPreferencesMatrix` (6 dropdowns matching reference UI + Browser Default) in Onboarding & `/admin/preferences`; Stage 1 Compulsory BYOK/Browser Key Gate with embedded `"How to Get This Key"` micro-guides & live verification; Stages 3–5 Resume, Job Platforms/CTC/Notice, and Full Life/Schedule/Habits/Projects/Loans/Finance one-go setup + Onboarding Live Voice Co-Pilot. | A fresh Google SSO user cannot enter `/admin/chat` until required AI + Browser config passes live verification; changing tone/warmth/emoji/visual/headers dropdowns visibly alters assistant output; completing Stage 5 (via form or Live Voice Co-Pilot) populates Goals, Tasks, Habits, Schedules, Loans, Apply Profile, and Obsidian Dossier in one atomic commit. |
| **M4: Multi-Tenant SaaS Isolation & Billing**                       | `Tenant` model, `tenantId` + Postgres RLS policies across all tables, `t:{tenantId}:` Redis & B2 & `/vault/tenants/{tenantId}` isolation, SSRF-hardened Playwright context pool, Stripe + Razorpay checkout/webhooks, `SAAS_MODE=true` feature flag & tier entitlement guards (Starter / Pro / Ultra).                                                                                                                                                       | Cross-tenant isolation tests pass 100%; Starter users cannot spin up Docker browsers without upgrading; Pro/Ultra subscriptions unlock metered quotas via Stripe/Razorpay webhooks; SSRF test confirms Playwright blocks `http://api:8000` and metadata IPs.                                                                                                          |
| **M5: Launch Polish, Founder Analytics & Eval Gate**                | Founder SaaS Funnel & MRR dashboard (`/admin/saas-metrics`), public `/u/{username}` Recruiter AI share link with viral badge, v12 golden evals covering browser disambiguation, approval gating, behavior dropdown adherence, and onboarding extraction (`>= 95%` pass rate) + Playwright E2E suite.                                                                                                                                                         | All CI gates (`pnpm test`, `pnpm test:evals`, `pnpm test:e2e`, `verify-backend.sh`) green; funnel dashboard tracks conversion across Stages 1–5; public `/u/{username}` share page routes visitors cleanly with `"Powered by JARVIS OS"` badge.                                                                                                                       |
