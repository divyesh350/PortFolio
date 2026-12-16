# Product Requirements Document (PRD): Project JARVIS v13 — Agentic OS Command Center, Radial Artifacts Ring, Headless Skills Deck & Router-First Second Brain (ARMS Upgrade)

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Status:** **Shipped** for tenant plane (`/admin`, `api:8000`). Dual-plane HQ modes and owner-only tables are specified in **[jarvis-v14-agentic-os-prd.md](./jarvis-v14-agentic-os-prd.md)** (v14). Flagship voice/HUD/wiki extensions: **[jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md)** (v15).  
> **Implementation directive:** Save as `docs/jarvis-v13-agentic-os-prd.md`. Build strictly on top of the shipped JARVIS v12 codebase ([jarvis-v12-prd.md](./jarvis-v12-prd.md), [jarvis-system-design.md](./jarvis-system-design.md), [AGENTS.md](../AGENTS.md)). Preserve all existing v1–v12 features (Glass-Box SSE, LiveBrowserDock, Universal Approvals, LiveCallStageV2, 5-Stage Onboarding, `SAAS_MODE` PostgreSQL `FORCE ROW LEVEL SECURITY`, Obsidian `/vault`, Backblaze B2, and strictly monochrome `cd-*` Command Deck styling). Implement sequentially across Milestones **M1 → M4**.

| Field                    | Specification                                                                                                                                                                                                                                                                                             |
| :----------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Product Name**         | Project JARVIS v13 — Agentic OS Command Center                                                                                                                                                                                                                                                            |
| **Baseline Codebase**    | Shipped JARVIS v12 (Next.js 16.4.6 App Router, React 19.3.0, TypeScript strict, Tailwind CSS v4 `@theme inline`, Prisma 7.10.1, Python 3.12+ FastAPI + LangGraph + ARQ + APScheduler, PG17 pgvector 768d + `FORCE RLS`, Redis 7, Obsidian `/vault` + `obsidian_mcp`, Backblaze B2, Cloudflare Zero Trust) |
| **Primary Route**        | `/admin` (Upgraded Virtual Command Center Hub; legacy overview metrics preserved as a widget and `/admin/usage` / `/admin/saas-metrics`)                                                                                                                                                                  |
| **Visual Theme**         | Current Dark Monochrome Command Deck (`cd-*` tokens in `src/app/globals.css`) — zero raw hex codes, zero arbitrary `text-[...px]`, zero amber/gold/yellow Tailwind utilities (`tests/jarvis-v10-ui-monochrome.test.ts` must pass)                                                                         |
| **New Frontend Package** | `react-grid-layout` (^2.4.0, React 19 compatible hooks API: `useContainerWidth`, `useResponsiveLayout`)                                                                                                                                                                                                   |
| **Multi-Tenant Parity**  | Full `SAAS_MODE=true` support (`tenantId` + PostgreSQL `FORCE ROW LEVEL SECURITY` + `t:{tenantId}:` Redis + `/vault/tenants/{tenantId}/` + `tenants/{tenantId}/` B2)                                                                                                                                      |

> **Production URLs:** [two-host-production-layout.md](./two-host-production-layout.md). **Implementation note (migration ordering):** The repository already ships Alembic revisions `0006_platform_plane.py` through `0009_support_telemetry.py` for the platform-plane SaaS and Owner HQ work. The ARMS additive schema **must not overwrite `0006`**. Ship ARMS DDL as **`backend/alembic/versions/0010_jarvis_v13_agentic_os.py`** with `down_revision = "0009_support_telemetry"`, paired with Prisma migration `prisma/migrations/20261213000000_jarvis_v13_agentic_os/migration.sql`. Re-verify Alembic head before editing.

---

## 1. Executive Summary & ARMS Framework Mapping

JARVIS v12 already delivers an autonomous multi-agent backend, Live Browser Dock, Universal Approvals, Obsidian `/vault`, and multi-tenant SaaS infrastructure. However, daily operations remain split across separate navigation pages (`/admin/chat`, `/admin/brain`, `/admin/schedules`, `/admin/goals`, `/admin/career`).

Inspired by the **ARMS Framework** (**A**pps, **R**outines, **M**emory, **S**kills) and virtual command-center UX patterns, JARVIS v13 unifies the daily operator experience into a single customizable Command Center at `/admin`, backed by four architectural upgrades:

| ARMS pillar  | JARVIS v13 deliverable                                                                                                                                                                                                                                                                                                                                                                                                                        |
| :----------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Apps**     | **Virtual Command Center (`/admin`)** — Dark monochrome HUD anchored by the existing WebGL ParticleGlobe orb, encircled by a searchable **Radial Artifacts Ring**, surrounded by drag-and-resize telemetry widgets (Micro-Apps, Calendar & Multi-Timezone Clocks, Gmail Triage, Skills Deck, Routines Firing Board, Today Pulse). Legacy overview metrics remain available as a widget; `/admin/usage` and `/admin/saas-metrics` stay intact. |
| **Routines** | **Routine-to-Skill binding & Artifacts sync** — `ScheduleWindow.skillSlug` / `skillEffort` bind headless SKILL.md execution to APScheduler / ARQ (and legacy QStash / Inngest dispatchers). Firing board surfaces next IST run, engine badge, Pause / Run Now, and drops outputs into `JarvisArtifact` for the orb ring.                                                                                                                      |
| **Memory**   | **Router-First Second Brain (`JARVIS.md`)** — Lightweight hierarchical router indexes (`JARVIS.md` → domain routers like `career.md`, `finance.md`, `life-os.md`, `skills.md`) inside Obsidian `/vault` so LangGraph specialists resolve relevant context in one hop without scanning thousands of notes.                                                                                                                                     |
| **Skills**   | **Skills Deck & Headless Runner** — Folder-based SOP skills in `/vault/.../90-Skills/<slug>/` with companion templates and references, executable in one click from the dashboard with per-run **Model** and **Thinking Effort** (`low` \| `medium` \| `high` \| `xhigh`) selectors and live Glass-Box SSE progress.                                                                                                                          |

**Unified Artifacts Pipeline:** Aggregates generated HTML micro-apps, Markdown reports, Interview Prep Kits, Living Dossier snapshots, Skill run summaries, and B2 proof assets into a single `JarvisArtifact` registry surfaced directly around the centerpiece orb.

---

## 2. Design System & Monochrome Compliance Contract

All v13 UI surfaces must preserve the shipped dark monochrome Command Deck aesthetic established in v10–v12 so visual cohesion and automated UI guardrails remain intact.

### 2.1 Token, Typography & Test Guardrails

- **CSS tokens only:** Use existing `cd-*` semantic surface, border, and foreground tokens defined in `src/app/globals.css` (`@theme inline`). No hardcoded hex colors, no `text-[...px]` arbitrary font sizes, and no gold/amber/yellow utility classes (strict compliance with `tests/jarvis-v10-ui-monochrome.test.ts`).
- **Typography hierarchy:**
  - **Section titles, widget headers & KPI figures:** Big Shoulders Display (uppercase, tight tracking).
  - **Body, artifact previews & skills descriptions:** Manrope (14px–15px, relaxed line height).
  - **Clocks, countdown timers, latencies & token counts:** Monospace with `tabular-nums` so ticking timers never cause layout jitter.
- **Monochrome visual depth:** Differentiate widget hierarchy using 1px hairline borders, subtle radial vignette behind the ParticleGlobe, matte elevated panels, and monochrome status indicators (solid dot = active/running, hollow ring = paused/queued, pulsing dot = executing, crossed/outlined badge = error/attention) rather than multi-hue neon palettes.
- **Zero database IDs in UI copy:** All widget rows, artifact previews, and skill run cards pass through `outbound-formatter.ts` so raw CUIDs/UUIDs never leak into visible text.

---

## 3. Virtual Command Center UI Specification (`/admin`)

### 3.1 Page Architecture & Layout Grid

`/admin` loads the tenant's saved grid layout on the server (Next.js Server Component) and passes it to a client shell (`AgenticCommandCenter.tsx`) powered by `react-grid-layout` (^2.4.0) using `useContainerWidth()` and mounted gating to guarantee zero React 19 / Next.js 16 SSR hydration mismatches.

**Top Command Bar (fixed 48px strip):**

- **Left:** Active assistant identity (JARVIS OS) + live connection indicator (FastAPI / ARQ Worker heartbeat + PG17 health dot).
- **Center:** Global Search & Quick Capture trigger (⌘K — reuses existing `quick-capture-modal.tsx`).
- **Right:** [+ Add Widget], [Edit Layout / Lock Layout] toggle, [Reset Layout], and quick link [Open Full Chat ↗] (`/admin/chat`).

**Desktop default spatial composition (≥ 1280px, 12-column grid):**

| Region           | Grid placement                                        | Widget(s)                                                              |
| :--------------- | :---------------------------------------------------- | :--------------------------------------------------------------------- |
| **Center core**  | `x: 3, y: 0, w: 6, h: 6` (pinnable/static by default) | `CommandOrbStage` — Three.js ParticleGlobe + Radial Artifacts Ring     |
| **Left column**  | `x: 0, w: 3`                                          | `MicroAppsWidget` (top), `CalendarClockWidget` (bottom)                |
| **Right column** | `x: 9, w: 3`                                          | `InboxTriageWidget` (top), `TodayPulseWidget` (bottom)                 |
| **Lower deck**   | `y: 6`, full width split 6 + 6                        | `SkillsDeckWidget` (left 6 cols), `RoutinesBoardWidget` (right 6 cols) |

**Tablet & mobile responsive behavior (< 1024px):**

- Disables free-form drag/resize.
- Renders a clean single-column stack: compact `CommandOrbStage` header + horizontally scrollable **Artifacts Strip** (replacing radial math), followed by collapsible accordion widgets (Skills Deck, Calendar & Inbox, Routines, Today Pulse, Micro-Apps).

### 3.2 Centerpiece Orb & Radial Artifacts Ring (`CommandOrbStage.tsx`)

**Centerpiece WebGL orb:** Embeds the existing Three.js ParticleGlobe (`public/models/particles-globe.gltf`) scaled cleanly inside a circular hairline reticle.

- **Click orb center:** Navigates to `/admin/brain` (or opens an inline full-screen Second Brain drawer with the d3-force graph).

**Orb micro-actions (subtle ring controls):** [Brain Graph], [Live Voice] (opens `LiveCallStageV2` overlay), and [Quick Prompt] (mini inline command bar that streams directly into `/admin/chat` or runs a skill).

**Radial Artifacts Ring (`ArtifactsRing.tsx`):**

- Positions the 8–12 most recent `JarvisArtifact` nodes in an orbital ring around the orb using deterministic polar coordinates (`angle = (2π * i) / N`), with hover pause and tooltip card (Title, Artifact Type, Created Relative Time, Source Skill/Agent).

**Live filter pill bar (directly below orb):** Instant search input (_Filter artifacts by title, tag, or skill…_) + type filter pills (All \| HTML \| Report \| Prep Kit \| Dossier \| Vault). Typing filters the ring live and shows matching results in a compact grid drawer if more than 12 match.

**Artifact preview drawer (`ArtifactViewerModal.tsx`):** Clicking any ring node opens a full-height monochrome preview drawer:

- **`html` / `micro_app`:** Rendered inside a strictly sandboxed `<iframe sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" />` served from an isolated blob/CSP preview route (zero access to admin cookies or `localStorage`).
- **`markdown` / `report` / `dossier` / `prep_kit`:** Rendered via existing `assistant-markdown.tsx` with [Copy], [Download], [Save to Obsidian], and [Open in Chat] actions.
- **`pdf` / `image`:** Streamed via authenticated presigned Backblaze B2 proxy URL (preserving existing B2 dual-read fallback).

### 3.3 Core Command Center Widgets

| Widget ID         | Component                 | Data source (existing + new)                                                                                                      | Key interactions                                                                                                                                                                                                                                                                                                                                                         |
| :---------------- | :------------------------ | :-------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `micro_apps`      | `MicroAppsWidget.tsx`     | Static Life OS/JARVIS routes + pinned `JarvisArtifact` (`kind = "micro_app"`)                                                     | 2×4 icon tile grid linking to Chat, Brain, Goals, Workspace, Habits, Finance, Career, Schedules, Obsidian Web, plus [+ Pin Custom App] for generated HTML micro-apps                                                                                                                                                                                                     |
| `calendar_clocks` | `CalendarClockWidget.tsx` | Existing `calendar-service.ts` / Google Workspace MCP + `JarvisSettings.dashboardTimezonesJson`                                   | Live `tabular-nums` clocks (IST primary + up to 3 user-configured world zones), today's chronologically sorted events, time-until-next-event pill, [+ Quick Event]                                                                                                                                                                                                       |
| `inbox_triage`    | `InboxTriageWidget.tsx`   | Existing Read/Draft-only Gmail OAuth2 (`gmail-service.ts`) + Redis cached triage (`t:{tenantId}:jarvis:inbox:triage:v1`, 10m TTL) | Top 5 AI-prioritized threads (sender, subject, 1-line AI reason). [Draft Reply] (creates Gmail draft + opens via `gmail_open_draft` ActionChip — `gmail.send` strictly blocked), [Dismiss], [Refresh]                                                                                                                                                                    |
| `skills_deck`     | `SkillsDeckWidget.tsx`    | `JarvisSkill` + `JarvisSkillRun` (`GET /api/jarvis/skills`)                                                                       | Filterable deck: skill name & slash trigger (`/cleanup`, `/scout-digest`), Model dropdown (Auto / Gemini 4 Hydrogen / Groq 120B / Mistral Small / Fast), Effort segmented control (Low / Med / High / XHigh), last run badge, [Run] with live Glass-Box step progress                                                                                                    |
| `routines_board`  | `RoutinesBoardWidget.tsx` | Existing `ScheduleWindow`, recurring Reminder, 5 system jobs, and `CronRunLog` (`/api/jarvis/schedules`)                          | Live firing board sorted by next IST execution time. Shows job title, linked `skillSlug` pill (if any), **engine badge** (`APScheduler` \| `ARQ` \| `QStash` \| `Inngest`), monotonic countdown to next fire, last-run status dot, and per-row **[Pause] / [Resume]** and **[Run Now]** (immediate enqueue via the same dispatcher without altering the cron expression) |
| `today_pulse`     | `TodayPulseWidget.tsx`    | Existing `StateSnapshot` (`jarvis:state:v1`), `GET /api/jarvis/approvals/stream`, and `getServiceHealth()`                        | Compact monochrome HUD: top 3 tasks (checkable), today's habit toggles, pending approval badge (opens inline `ApprovalCard.tsx`), quota rotation headroom %, PG17 storage meter                                                                                                                                                                                          |

---

## 4. Additive Database Schema & Redis Keyspace

Apply identically via a single backward-compatible additive migration across:

- Prisma: `prisma/migrations/20261213000000_jarvis_v13_agentic_os/migration.sql`
- Alembic: **`backend/alembic/versions/0010_jarvis_v13_agentic_os.py`** (`down_revision = "0009_support_telemetry"`)

Every new table includes `tenantId` with PostgreSQL `FORCE ROW LEVEL SECURITY` matching v12 M4. **Do not replace** `0006_platform_plane.py` or other existing v13 platform revisions.

### 4.1 New Models

```prisma
model JarvisSkill {
  id                  String   @id @default(cuid())
  tenantId            String
  slug                String   // e.g., "workspace-cleanup", "inbox-triage", "brand-pdf"
  name                String
  description         String
  category            String   @default("ops") // "ops" | "research" | "career" | "finance" | "content" | "meta"
  vaultPath           String   // e.g., "90-Skills/workspace-cleanup/SKILL.md"
  referenceFilesJson  Json     @default("[]")  // [{ path, kind, description }]
  defaultModel        String   @default("auto") // "auto" | "gemini-4-hydrogen" | "openai/gpt-oss-120b" | "mistral-small-2603" | "fast"
  defaultEffort       String   @default("medium") // "low" | "medium" | "high" | "xhigh"
  outputKind          String   @default("markdown") // "markdown" | "html" | "json" | "micro_app"
  requiresApproval    Boolean  @default(false) // true if skill invokes mutating/external tools
  isPinnedToDeck      Boolean  @default(true)
  isSystemTemplate    Boolean  @default(false)
  lastRunAt           DateTime?
  lastRunStatus       String?  // "completed" | "failed" | "awaiting_approval"
  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt

  runs                JarvisSkillRun[]

  @@unique([tenantId, slug])
  @@index([tenantId, isPinnedToDeck])
}

model JarvisSkillRun {
  id               String   @id @default(cuid())
  tenantId         String
  skillId          String
  triggerSource    String   // "dashboard" | "routine" | "chat" | "telegram" | "api"
  modelRequested   String
  modelUsed        String?
  providerUsed     String?
  effortLevel      String   // "low" | "medium" | "high" | "xhigh"
  inputParamsJson  Json?
  status           String   @default("running") // "running" | "completed" | "failed" | "awaiting_approval"
  summaryText      String?
  executionTrace   Json?    // Matches v12 Glass-Box ExecutionTrace schema
  artifactId       String?  // Links to generated JarvisArtifact
  errorDiagnostic  Json?
  latencyMs        Int?
  totalTokens      Int?
  startedAt        DateTime @default(now())
  completedAt      DateTime?

  skill            JarvisSkill @relation(fields: [skillId], references: [id], onDelete: Cascade)

  @@index([tenantId, skillId, startedAt(sort: Desc)])
}

model JarvisArtifact {
  id             String   @id @default(cuid())
  tenantId       String
  title          String
  kind           String   // "html" | "micro_app" | "markdown" | "report" | "prep_kit" | "dossier" | "pdf" | "image"
  sourceType     String   // "skill_run" | "routine" | "chat" | "resume" | "job_scout" | "self_trainer" | "obsidian"
  sourceRefId    String?  // skillRunId, jobApplicationId, trainingArtifactId, etc.
  tagsJson       Json     @default("[]")
  summary        String?
  contentText    String?  // Inline storage for lightweight MD/HTML/JSON (<= 128 KB; larger offloaded to B2)
  b2ObjectKey    String?  // tenants/{tenantId}/artifacts/{id}.{ext}
  obsidianPath   String?  // e.g., 99-JARVIS/Artifacts/2026-12-13-inbox-triage.md
  isPinnedApp    Boolean  @default(false) // Promotes micro_app/html artifact to MicroAppsWidget
  isArchived     Boolean  @default(false)
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt

  @@index([tenantId, isArchived, createdAt(sort: Desc)])
  @@index([tenantId, isPinnedApp])
}
```

### 4.2 Additive Column Updates on Existing Tables

**`JarvisSettings`:**

| Column                    | Type                                                            | Purpose                                                                                      |
| :------------------------ | :-------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| `commandCenterLayoutJson` | `Json?`                                                         | Persisted responsive `react-grid-layout` coordinates (`{ lg, md, sm }`) + enabled widget IDs |
| `dashboardTimezonesJson`  | `Json` @default(`["Asia/Kolkata","UTC","America/Los_Angeles"]`) | World clock list for `CalendarClockWidget`                                                   |
| `pinnedMicroAppsJson`     | `Json` @default(`[]`)                                           | Custom user-pinned micro-apps (`{ id, label, href, icon, artifactId? }`)                     |
| `vaultRouterEnabled`      | `Boolean` @default(`true`)                                      | Toggles 1-hop `JARVIS.md` router-index injection in LangGraph context hydration              |

**`ScheduleWindow`:**

| Column        | Type      | Purpose                                                                                                             |
| :------------ | :-------- | :------------------------------------------------------------------------------------------------------------------ |
| `skillSlug`   | `String?` | Optional binding to `JarvisSkill.slug` for headless scheduled SKILL.md execution + auto-publish to `JarvisArtifact` |
| `skillEffort` | `String?` | Optional effort override (`low` \| `medium` \| `high` \| `xhigh`) for scheduled execution                           |

### 4.3 New Multi-Tenant Redis Keys (`t:{tenantId}:` namespaced)

| Key                                     | TTL  | Purpose                                                                                                                                           |
| :-------------------------------------- | :--- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| `t:{tenantId}:jarvis:skills:index:v1`   | 300s | Lightweight serialized list of active `JarvisSkill` metadata (`slug`, `name`, `vaultPath`, `defaultModel`, `defaultEffort`) for 0ms skill routing |
| `t:{tenantId}:jarvis:vault:router:v1`   | 900s | Cached contents of root `JARVIS.md` router file (invalidated by `vault_watcher.py` on file write)                                                 |
| `t:{tenantId}:jarvis:inbox:triage:v1`   | 600s | Cached AI-prioritized Gmail triage items (max 5 threads, secret-redacted via `redactSecrets()`)                                                   |
| `t:{tenantId}:jarvis:skill:lock:{slug}` | 120s | Idempotency / duplicate-click mutex preventing double headless execution of the same skill                                                        |

---

## 5. ARMS Backend Specifications

### 5.1 Skills Engine & Headless Runner (`backend/app/skills/`)

Models a 3-level Skills architecture on JARVIS's FastAPI + Obsidian + LangGraph stack:

**Level 1 — Folder-based `SKILL.md` spec**

- Skills live at `/vault/tenants/{tenantId}/90-Skills/<slug>/SKILL.md` (optional YAML frontmatter: `slug`, `name`, `category`, `default_model`, `default_effort`, `output_kind`, `allowed_tools`).
- `vault_watcher.py` detects creates/edits in `90-Skills/**` and upserts `JarvisSkill` + `referenceFilesJson`, invalidating `t:{tenantId}:jarvis:skills:index:v1`.

**Level 2 — Thin router `SKILL.md` + rich references**

- `SKILL.md` acts as a concise SOP router referencing sibling files (`references/brand-tokens.html`, `references/rubric.md`, `templates/report.md`).
- During execution, the Skill Runner loads `SKILL.md` first and grants scoped read access (`read_skill_reference(slug, rel_path)`), strictly path-jailed to `90-Skills/<slug>/` to prevent traversal.

**Level 3 — Headless one-shot execution (`skill_runner.py` / `runner.py`)**

Replicates headless `claude -p "/<slug>"` over JARVIS's multi-provider engine:

- Resolves `modelRequested` and `effortLevel` through `backend/app/router/model_factory.py` + `quota_rotator.py` (enforcing `WRITE_SAFE_MODELS` whenever the skill declares mutating tools).
- Emits v12 Glass-Box SSE events (`step_start`, `thinking_delta`, `step_complete`, `approval_required`, `token`, `done`, `error_diagnostic`) for `SkillsDeckWidget` + `ExecutionTraceAccordion`.
- **Universal Approval Gates** (`JarvisProposal` + `GET /api/jarvis/approvals/stream`): financial writes, calendar deletion, browser submit, or destructive operations pause in `awaiting_approval` until approved on Web or Telegram.
- Persists outputs to `JarvisArtifact` (inline if ≤ 128 KB, B2 `tenants/{tenantId}/artifacts/` if larger) and optionally mirrors Markdown to `/vault/tenants/{tenantId}/99-JARVIS/Artifacts/`.

**Seeded structural starter skills (zero hardcoded personal data):**

| Slug                | Purpose                                                                                                                                             |
| :------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skill-creator`     | Converts pasted workflow, tweet, SOP, or repeated prompt into `90-Skills/<slug>/SKILL.md` + reference folder and registers on the Skills Deck       |
| `skill-refactor`    | Audits oversized `SKILL.md` files (> 1,500 tokens) and splits reference tables/templates into `references/`                                         |
| `inbox-triage`      | Scans recent unread Gmail (read-only), ranks top items, populates `InboxTriageWidget`, generates daily triage artifact                              |
| `workspace-cleanup` | Audits stale PG17 telemetry, expired `BrowserSession` orphans, duplicate `KnowledgeEmbedding` clusters, Redis cache health → health report artifact |
| `connector-scout`   | Firecrawl MCP + web search for MCP servers/CLIs/APIs; security/maintenance checklist → integration brief artifact                                   |

### 5.2 Router-First Second Brain Memory (`backend/app/obsidian/router_index.py`)

Eliminates slow, token-heavy vault traversal as Obsidian scales to thousands of notes:

- **Root router (`JARVIS.md`):** `/vault/tenants/{tenantId}/JARVIS.md` — compact table mapping domains (Career, Finance, Life OS, Skills, Projects, Dossier) to `00-Routers/<domain>.md` and top-level rules.
- **Domain routers (`00-Routers/<domain>.md`):** Canonical `[[wikilink]]` paths, active LifeGoal / WorkspaceProject summaries, domain-scoped skills (`90-Skills/<slug>/`).
- **LangGraph context injection:** Hydrates `t:{tenantId}:jarvis:vault:router:v1` (≤ 800 tokens) into Planner and high-context specialists (StrategyAgent, BrainAgent, ResearchAgent). Specialists read target files via `obsidian_mcp` in one hop instead of broad vector scans.
- **Auto-maintenance & graph upgrade:** Nightly 02:30 IST Memory Compactor and 03:00 IST Living Self-Training Compiler refresh `JARVIS.md` and `00-Routers/*.md`. `/admin/brain` d3-force graph adds **Router Node** category (double-ring monochrome style), `JARVIS.md` at center, plus [Rebuild Routers].

### 5.3 Routine-to-Skill Binding & Artifacts Sync

Upgrading `/admin/schedules` and `RoutinesBoardWidget`:

- Users attach any registered `JarvisSkill` (`skillSlug` + `skillEffort`) to a `ScheduleWindow` (via `/admin/schedules` modal or chat).
- When APScheduler / QStash / Inngest fires on schedule, `briefing-dispatcher` delegates to `skill_runner.py`, logs in `CronRunLog` and `JarvisSkillRun`, drops report/draft into `JarvisArtifact` (visible on Artifacts Ring), and sends concise Telegram summary with deep link `/admin?artifact=<id>`.
- Docker stack (APScheduler + ARQ + shared `/vault`) with Neon DR + B2 backups runs cloud routines 24/7 when the laptop is closed; optional `infra/obsidian/syncthing-sync.md` for local MacBook `/vault` mirror via Syncthing.

---

## 6. API Routes, SSE Protocol & Security Guardrails

### 6.1 New FastAPI Endpoints & Next.js Proxies

| Method & route                                                             | Purpose                                                                                                                                                        | Auth / rate / safety guard                                                                                                                                                              |
| :------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/jarvis/command-center`                                           | Aggregated hydration (saved layout, recent 24 artifacts, pinned skills, next 8 routines, cached inbox triage, today's calendar, today pulse) in one round-trip | Admin/tenant JWT + RLS; single Redis `MGET` where cached                                                                                                                                |
| `PATCH /api/jarvis/command-center/layout`                                  | Persists `commandCenterLayoutJson`, `dashboardTimezonesJson`, `pinnedMicroAppsJson`                                                                            | Zod/Pydantic strict schema (widget IDs, `w: 2..12`, `h: 2..12`)                                                                                                                         |
| `GET` / `POST /api/jarvis/skills`                                          | List synced skills or create new `SKILL.md` folder in vault                                                                                                    | Path-jailed to `/vault/tenants/{tenantId}/90-Skills/`; slug regex `^[a-z0-9-]+$`                                                                                                        |
| `POST /api/jarvis/skills/{slug}/run`                                       | Headless skill runner streaming v12 Glass-Box SSE                                                                                                              | Redis lock `skill:lock:{slug}`; `WRITE_SAFE_MODELS` + Universal Approval Gate                                                                                                           |
| `GET /api/jarvis/artifacts`, `GET /api/jarvis/artifacts/{id}`              | List/search ring artifacts; fetch content or B2 presigned stream                                                                                               | Tenant RLS; `isPublic` never exposed; sanitizes HTML preview headers                                                                                                                    |
| `POST /api/jarvis/artifacts/{id}/pin`, `DELETE /api/jarvis/artifacts/{id}` | Pin/unpin HTML micro-apps or archive                                                                                                                           | Tenant RLS; B2 cleanup on permanent delete                                                                                                                                              |
| `GET /api/jarvis/artifacts/{id}/preview`                                   | Isolated HTML/micro-app CSP sandbox                                                                                                                            | `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: https:; frame-ancestors 'self';` + `X-Content-Type-Options: nosniff` |
| `POST /api/jarvis/vault/routers/rebuild`                                   | Rebuild `JARVIS.md` and `00-Routers/*.md` from Life OS + Skills + Obsidian index                                                                               | Tenant RLS; atomic file writes; invalidates `jarvis:vault:router:v1`                                                                                                                    |
| `GET /api/jarvis/inbox/triage`, `POST /api/jarvis/inbox/triage/refresh`    | Fetch or refresh AI-flagged Gmail threads                                                                                                                      | Read/Draft-only OAuth2; `gmail.send` hard-blocked; `redactSecrets()`                                                                                                                    |

### 6.2 Security & Isolation Invariants

- **HTML micro-app sandboxing:** AI-generated HTML in `ArtifactViewerModal` or `/admin/artifacts/[id]` renders in `<iframe sandbox="allow-scripts allow-forms">` with **no** `allow-same-origin` — generated JS cannot read admin cookies, session JWTs, or invoke `/api/admin/*`.
- **Vault path jailing:** All `SKILL.md`, `references/*`, and `JARVIS.md` I/O uses `os.path.realpath()` and asserts prefix under `/vault/tenants/{tenantId}/` before opening descriptors.
- **No regression on email & browser boundaries:** `InboxTriageWidget` summarizes threads and creates Gmail drafts (`gmail_open_draft`) only; autonomous sending remains hard-blocked across OAuth scopes and API routes.
- **Multi-tenant RLS:** `JarvisSkill`, `JarvisSkillRun`, and `JarvisArtifact` require `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` policies bound to `current_setting('app.current_tenant_id', true)` in **`0010_jarvis_v13_agentic_os.py`**.
- **Graceful TypeScript fallback:** When `FASTAPI_INTERNAL_URL` is unset, `/api/jarvis/command-center` and `/api/jarvis/artifacts` read from Prisma/Redis; `/api/jarvis/skills/{slug}/run` uses TS LangGraph fallback (`model-factory.ts`) or returns actionable `error_diagnostic` if `/vault` is unavailable.

---

## 7. New & Updated File Map

### Frontend (Next.js 16 / React 19 / Tailwind CSS v4)

| Path                                                                              | Role                                                                                                      |
| :-------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `src/app/admin/page.tsx`                                                          | Server Component loading tenant layout + Command Center snapshot into `AgenticCommandCenter`              |
| `src/app/admin/artifacts/[id]/page.tsx`                                           | Full-screen viewer for pinned HTML micro-apps and long-form reports                                       |
| `src/components/admin/command-center/AgenticCommandCenter.tsx`                    | `react-grid-layout` v2.4+ container (`useContainerWidth`, edit/lock/reset toolbar, widget catalog drawer) |
| `src/components/admin/command-center/CommandOrbStage.tsx`                         | ParticleGlobe + orb quick actions + `ArtifactsRing` integration                                           |
| `src/components/admin/command-center/ArtifactsRing.tsx`                           | Polar orbital ring (desktop) + horizontal searchable strip (mobile)                                       |
| `src/components/admin/command-center/ArtifactViewerModal.tsx`                     | Monochrome viewer (sandboxed HTML iframe, Markdown, PDF/B2 image)                                         |
| `src/components/admin/command-center/widgets/MicroAppsWidget.tsx`                 | App launcher & pinned micro-app dock                                                                      |
| `src/components/admin/command-center/widgets/CalendarClockWidget.tsx`             | Multi-timezone clocks + Google Calendar agenda                                                            |
| `src/components/admin/command-center/widgets/InboxTriageWidget.tsx`               | Flagged Gmail triage + 1-click Draft Reply                                                                |
| `src/components/admin/command-center/widgets/SkillsDeckWidget.tsx`                | Skill cards with Model/Effort + live Glass-Box SSE                                                        |
| `src/components/admin/command-center/widgets/RoutinesBoardWidget.tsx`             | Scheduled jobs firing board: countdown, **engine badges**, **Pause/Run Now**                              |
| `src/components/admin/command-center/widgets/TodayPulseWidget.tsx`                | Tasks, habits, approvals, quota & PG17 health rollup                                                      |
| `src/app/api/jarvis/command-center/route.ts` & `layout/route.ts`                  | Next.js bridge + Prisma fallback                                                                          |
| `src/app/api/jarvis/skills/route.ts` & `[slug]/run/route.ts`                      | Skills list/create + SSE headless run proxy                                                               |
| `src/app/api/jarvis/artifacts/route.ts`, `[id]/route.ts`, `[id]/preview/route.ts` | Artifacts CRUD & CSP-sandboxed HTML preview                                                               |

### Backend (Python FastAPI + ARQ + Obsidian)

| Path                                                             | Role                                                                                             |
| :--------------------------------------------------------------- | :----------------------------------------------------------------------------------------------- |
| **`backend/alembic/versions/0010_jarvis_v13_agentic_os.py`**     | Additive tables, columns, indexes, `FORCE RLS` (after `0009`, not replacing `0006`)              |
| `backend/app/db/models/skills_artifacts.py`                      | SQLAlchemy models for `JarvisSkill`, `JarvisSkillRun`, `JarvisArtifact`                          |
| `backend/app/skills/registry.py`                                 | Vault scanner, YAML frontmatter parser, path-jailed reference loader, starter skill seeder       |
| `backend/app/skills/runner.py`                                   | Headless executor: model/effort override, Glass-Box SSE, approval pause, `JarvisArtifact` writer |
| `backend/app/obsidian/router_index.py`                           | `JARVIS.md` + `00-Routers/*.md` generator & Redis hot-cache hydrator                             |
| `backend/app/api/command_center.py`, `skills.py`, `artifacts.py` | FastAPI routers registered in `backend/app/main.py`                                              |

---

## 8. Phased Rollout Plan (Milestones M1 → M4)

### Milestone M1: Schema, Unified Artifacts Pipeline & Router-First Vault (`JARVIS.md`)

- Ship Prisma + Alembic **`0010_jarvis_v13_agentic_os.py`** with full RLS policies.
- Build `JarvisArtifact` service (inline ≤ 128 KB + B2 offload + Obsidian mirror) and auto-register outputs from existing TrainingArtifact (Self-Trainer), PrepKit (Career), and ResumeDocument so the Artifacts Ring launches pre-populated.
- Implement `router_index.py` (`JARVIS.md` + `00-Routers/*.md`), wire into `vault_watcher.py`, nightly compactor, LangGraph context hydration; add Router Node rendering + [Rebuild Routers] on `/admin/brain`.

### Milestone M2: Skills Engine (`SKILL.md` + References) & Headless Runner

- Implement `backend/app/skills/{registry,runner}.py` and seed 5 structural starter skills.
- Expose `GET`/`POST /api/jarvis/skills` and SSE `POST /api/jarvis/skills/{slug}/run` with `modelOverride`, `effortLevel`, Redis idempotency locks, Universal Approval pause/resume, automatic `JarvisArtifact` creation.
- Wire `ScheduleWindow.skillSlug` into `briefing-dispatcher` and `/admin/schedules` edit modal so routines trigger skills on schedule and drop outputs into the Artifacts Ring.

### Milestone M3: Virtual Command Center UI (`/admin`) & Monochrome Widgets

- Install `react-grid-layout` (^2.4.0) and build `AgenticCommandCenter.tsx` on `/admin` using strict `cd-*` monochrome tokens.
- Ship `CommandOrbStage.tsx` (ParticleGlobe + `ArtifactsRing.tsx` + `ArtifactViewerModal.tsx` with CSP-sandboxed HTML preview).
- Ship all 6 core widgets with layout persistence (`PATCH /api/jarvis/command-center/layout`) and mobile responsive stack.

### Milestone M4: Polish, Security Hardening, Evals & CI Gate

- Add `tests/jarvis-v13-skills-artifacts.test.ts` (skill frontmatter parsing, path-jail rejection, CSP sandbox headers, B2 offload threshold, `JARVIS.md` router generation, layout payload validation).
- Add `backend/tests/test_v13_skills_and_routers.py` (headless runner model/effort routing, RLS tenant isolation, routine-to-skill dispatch, approval pause).
- Extend `tests/jarvis-v10-ui-monochrome.test.ts` to scan `src/components/admin/command-center/**`.
- Expand golden evals (`pnpm test:evals`) with **S11** scenarios: 1-hop `JARVIS.md` vault routing, headless skill execution with effort override, `skill-creator` folder generation, sandboxed artifact creation.

### Release verification gate (all must pass green)

```bash
bash scripts/verify-backend.sh --check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:evals
CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q
```
