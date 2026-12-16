Product Requirements Document (PRD): Project JARVIS v7

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

Current browser apply and Places behavior is in docs/jarvis-v9.1-addendum-a.md. This file remains the v7 Life OS spec. Career studio routes are unchanged; v9.1 adds the browser usage card and session panel on /admin/career.
Second Brain Life OS (Areas → Goals → Workspace Projects → Tasks, Habit Studio, Clean Finance & Career Split) + Universal AI Message Formatter & Zero-ID Sanitization Guard

Cursor Execution Directive: Save this file as docs/jarvis-v7-prd.md. Build strictly on top of the shipped v6 codebase (docs/jarvis-system-design.md, AGENTS.md). Do not alter or break public portfolio CMS tables (Project, Experience, SkillGroup, ResumeDocument), Backblaze B2 storage, QStash + Inngest pipelines, Living Self-Training Vault, or existing tests/jarvis-*.test.ts. Implement sequentially by Milestone (M1 → M2 → M3 → M4). Use src/app/globals.css design tokens (Big Shoulders Display + Manrope, obsidian surfaces, gold/cyan/emerald/amber accents) for a crisp Linear × Command Deck feel.

Field Specification
Baseline Stack Next.js 16.4.6 (App Router), React 19.3.0, TypeScript (strict), Tailwind CSS 4.3.3, Prisma 7.10.1, Neon PostgreSQL (aws-ap-southeast-1), Vercel sin1, Singapore Upstash Redis, Backblaze B2, Upstash QStash + Inngest (/api/inngest), LangGraph (gemini-4-hydrogen + Groq)
Core v7 Upgrades

1. Relational Second Brain Life OS (LifeArea → LifeGoal [Long/Mid/Short + Typed] → WorkspaceProject → JarvisTask + Subtasks)

2. Dedicated Pro Workspaces (/admin/goals, /admin/workspace, /admin/habits, redesigned /admin/finance, split /admin/career) + Slide-over Detail Drawers + ⌘K Quick Capture

3. Universal Outbound Formatter & Zero-ID Guard ensuring clean, structured messaging across Telegram, Center Chat, Briefings, Reminders, Nudges, Proposals, and Notifications with zero leaked database IDs

Strict Boundaries Public CMS Project stays strictly separate from private WorkspaceProject. Public / (POST /api/public/ask, GET /api/resume) has zero access to any Life OS table.

1. Universal Outbound Formatting & Zero-ID Sanitization Standard (Applies Across All Channels)
   Internal database identifiers (cmi..., clx..., UUIDs, mem_..., prop_..., (ID: ...), [#123]) and raw/broken Markdown must never appear in user-facing AI text across any surface: Center chat, Telegram text/caption messages, QStash briefings, proactive nudges, due reminders, proposal alerts, job scout shortlists, or Notification Center cards.

(Technical invariant: Telegram inline keyboard callback_data such as prop:approve:<id>, opt:<msgId>:<idx>, and job:approve:<id> continues to carry IDs invisibly under the hood; only human-visible text is scrubbed and formatted.)

1.1 Dedicated Formatter & Sanitizer Module (src/server/jarvis/formatters/outbound-formatter.ts)
Build a single shared, unit-tested formatting pipeline invoked before every outbound message leaves JARVIS:

Zero-ID Deterministic Scrubber (stripInternalIds(text: string)):

Strips parenthetical or bracketed ID tags: (ID: clx9a2...), [id: 550e8400-...], ID: cm2x..., #cmi4..., `clx...`.

Strips bare CUIDs (/\b[c][a-z0-9]{24}\b/gi), CUID2s (/\b(task|goal|proj|prop|mem|rem|win|job)_[a-z0-9]{10,}\b/gi), and UUIDv4s (/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi).

Cleans leftover punctuation artifacts (" ()", " — ", double spaces, trailing colons before empty parentheses) without touching rupee amounts (₹50,000), dates (2026-11-28), URLs (https://...), or code blocks.

Channel-Aware Formatter (formatOutboundMessage(text, channel)):

channel: "telegram" (Switch Telegram to HTML parse_mode: "HTML"):

Legacy Telegram "Markdown" fails silently and dumps raw * or _ characters whenever a task title or URL contains an underscore (e.g., next_js or log_habit).

Convert clean Markdown (**bold**, _italic_, `code`, [label](url), headings ## Title, bullet lists - item) into safe, HTML-escaped Telegram HTML (<b>, <i>, <code>, <a href="...">, crisp section headers + • bullets + clean blank-line breathing room).

Never emit raw #, ##, ###, ---, or Markdown tables to Telegram—convert tables into clean compact bullet cards.

Keep Telegram HTML fallback to clean plain text (never raw ** asterisks) if Telegram ever rejects markup.

channel: "web" (Center Chat & Brain Test Chat):

Normalizes spacing, strips internal IDs, renders clean Markdown headings, crisp bullets, bold key metrics, and clickable links via a unified Markdown renderer in CommandChat.

channel: "voice" (Live Call & Telegram Voice Notes):

Runs stripInternalIds() before sanitizeForSpeech() so JARVIS never reads an ID or markdown symbol aloud.

channel: "notification" (Web Alerts, Reminders, Briefings, Proactive Nudges):

Enforces concise scannable structure: Bold title (<= 60 chars), clean 1–2 line summary, zero IDs, zero raw markdown syntax in plain-text notification toasts/OS alerts.

Structured Telegram Card Templates (src/server/jarvis/formatters/telegram-templates.ts):
Replace ad-hoc string concatenation across telegram-webhook.ts, briefing-dispatcher.ts, proactive-nudge-service.ts, job-scout.ts, and runner/[id]/report/route.ts with clean, uniform templates:

Scheduled Briefing Card:

HTML
<b>MORNING COMMAND BRIEFING</b>
<i>Sat, 28 Nov · IST</i>

<b>Top Priorities</b>
• Complete System Design audio review <i>(Career)</i>
• Ship v7 Goals schema <i>(JARVIS OS)</i>

<b>Habits Today</b>
• Gym · Book Reading <i>(0/2 logged)</i>

<b>Next Action:</b> Knock out Priority 1 before 11:00 AM.
Pending Proposal Card: Shows action badge (EXPENSE PROPOSAL / GOAL UPDATE), clean human summary (e.g., ₹350 · Food & Diet · Lunch), impact preview, and [Approve] / [Skip] buttons — zero proposal IDs in text.

Due Reminder / Proactive Nudge Card: Clear header, rationale/context line, due time in IST, and clean action buttons.

Career Job Scout Shortlist Card: Company, Role, Match Score (88%), Location, clickable <a href="...">View Career Page</a>, and [Approve for MacBook] / [Skip] buttons.

Prompt-Level Enforcement + Tool Result Separation:

Add a mandatory rule to default-persona.ts and every specialist prompt in src/server/jarvis/graph/agents/shared.ts:

"Never print internal database IDs (taskId, goalId, projectId, proposalId, memoryId, reminderId, CUIDs, or UUIDs) in user-visible responses. Always refer to items by their human title, project, or date. Use IDs strictly inside tool-call arguments."

Wire stripInternalIds() directly inside applyOutboundReplyGuards() (chat-service.ts), sendTelegramMessage() (telegram-service.ts), createNotification() (notification-repository.ts), and sanitizeForSpeech() (voice-service.ts) as an unbreakable last line of defense.

2. Relational Second Brain Data Model (prisma/schema.prisma)
   Add a backward-compatible additive migration (20261129000000_jarvis_v7_life_os) extending your existing tables while keeping all live v6 data intact:

Code snippet
model LifeArea {
id String @id @default(cuid())
slug String @unique // e.g. "career", "wealth", "health", "ventures", "skills"
name String
icon String @default("compass") // Lucide icon key
colorToken String @default("gold") // "gold" | "cyan" | "emerald" | "amber" | "violet" | "rose"
description String?
sortOrder Int @default(0)
isArchived Boolean @default(false)
createdAt DateTime @default(now())
updatedAt DateTime @updatedAt

goals LifeGoal[]
projects WorkspaceProject[]
habits HabitDefinition[]

@@index([isArchived, sortOrder])
}

model WorkspaceProject {
id String @id @default(cuid())
title String
summary String?
status String @default("active") // "planning" | "active" | "paused" | "completed" | "archived"
priority String @default("medium") // "low" | "medium" | "high" | "urgent"
targetDate DateTime?
areaId String?
area LifeArea? @relation(fields: [areaId], references: [id], onDelete: SetNull)
goalId String?
goal LifeGoal? @relation(fields: [goalId], references: [id], onDelete: SetNull)
tasks JarvisTask[]
createdAt DateTime @default(now())
updatedAt DateTime @updatedAt

@@index([status, areaId])
@@index([goalId])
}

model TaskSubtask {
id String @id @default(cuid())
taskId String
task JarvisTask @relation(fields: [taskId], references: [id], onDelete: Cascade)
title String
isCompleted Boolean @default(false)
sortOrder Int @default(0)
createdAt DateTime @default(now())

@@index([taskId, sortOrder])
}

model FinanceBudget {
id String @id @default(cuid())
category String @unique // Matches FinanceEntry.category
monthlyLimitPaise Int
isActive Boolean @default(true)
createdAt DateTime @default(now())
updatedAt DateTime @updatedAt
}

model RecurringCommitment {
id String @id @default(cuid())
title String
category String // "Loan" | "Family" | "Rent & PG" | "Subscriptions" | "Savings"
amountPaise Int
dayOfMonth Int // 1..31
isActive Boolean @default(true)
note String?
createdAt DateTime @default(now())
updatedAt DateTime @updatedAt

@@index([isActive, dayOfMonth])
}
Additive Column Upgrades to Existing v6 Tables
LifeGoal:

horizon String @default("short") ("long" [1–5 yr Vision] | "mid" [Quarterly / 3–6 mo] | "short" [30-day Sprint])

goalType String @default("numeric") ("vision" | "milestone" | "numeric" | "financial" | "habit")

status String @default("active") ("active" | "on_track" | "at_risk" | "paused" | "completed")

targetDate DateTime?

areaId String? + relation to LifeArea

parentGoalId String? + self-relation (parentGoal / childGoals so Long-Term Visions nest Short-Term Goals cleanly)

projects WorkspaceProject[], habits HabitDefinition[], tasks JarvisTask[]

JarvisTask:

Keep projectTag String for backward compatibility, and add:

status normalized to "backlog" | "todo" | "in_progress" | "completed" (existing "pending" maps cleanly to "todo" in queries/UI)

description String?

estimatedMinutes Int?

workspaceProjectId String? + relation to WorkspaceProject

goalId String? + relation to LifeGoal

subtasks TaskSubtask[]

HabitDefinition:

cadence String @default("daily") ("daily" | "weekdays" | "custom")

scheduledDays String[] @default([]) (e.g., ["mon","wed","fri","sat"])

targetPerWeek Int @default(7)

areaId String? + relation to LifeArea

goalId String? + relation to LifeGoal

Automatic Progress Rollup Engine (src/server/jarvis/life-os/progress-engine.ts):

Pure, unit-tested rollup calculator computing live percentages with zero manual dragging:

WorkspaceProject.progressPct = completed tasks / total tasks (including subtask weighted completion when a project has 1 large task).

LifeGoal.progressPct:

financial / numeric: min(100, current / target * 100) (auto-synced with paise ledger for debt/savings goals).

milestone: average progress of linked WorkspaceProjects and direct JarvisTasks.

habit: 30-day adherence rate of linked HabitDefinitions.

vision (Long-Term parent): weighted average of child LifeGoals + linked WorkspaceProjects.

Drift Detection Metric: Flags daysSinceLastActivity per active Goal/Project (last task completion, habit log, or ledger entry).

3. Navigation Redesign & Pro Life OS UI Surfaces
   3.1 Left Rail Reorganization (src/components/admin/admin-shell.tsx)
   Replace the overloaded two-group rail with three balanced, crisp groups while keeping the existing obsidian/gold visual language:

SITE: Overview (/admin), Projects (/admin/projects), Experience (/admin/experience), Skills (/admin/skills), Resume (/admin/resume)

LIFE OS: Goals (/admin/goals), Workspace (/admin/workspace), Habits (/admin/habits), Finance (/admin/finance — redirect /admin/jarvis/finance here smoothly), Career (/admin/career)

JARVIS: Center (/admin/jarvis), Brain (/admin/brain), Schedules (/admin/schedules), Keys (/admin/settings), Settings (/admin/preferences)

Add a compact ⌘K Quick Capture trigger button right inside the sidebar header and top bar.

3.2 /admin/goals — Long-Term Vision & Typed Goal Command (GoalsDashboard)
Top Filter & Horizon Bar: Filter tabs (All, Long-Term Vision, Mid-Term, Short-Term) + dynamic Life Area pills (Career, Wealth, Health, Ventures, + New Area) + + New Goal button.

Nested Goal Hierarchy View:

Long-Term Vision cards sit as prominent obsidian plates with a circular progress ring, goalType badge (VISION, FINANCIAL, MILESTONE, HABIT), target date, drift status pill (On Track / Stalled 10d), and expandable child Short-Term Goals & linked WorkspaceProject chips.

Clicking any Goal opens a Right Slide-Over Goal Inspector showing:

Editable title, horizon, type, area, parent goal, target metric & deadline

Linked Workspace Projects, Habits, and direct Tasks

"Break Down with JARVIS" button — invokes JARVIS Goal Architect to propose child projects, tasks, and habits directly inside the drawer.

3.3 /admin/workspace — Pro Projects & Tasks Studio (WorkspaceDashboard)
Top Strip — Active Workspace Projects: Horizontal grid of crisp project cards showing linked Parent Goal badge, Life Area color dot, task progress bar (4/7 done · 57%), due date, status badge, and + New Project modal. Clicking a project filters the board below or opens the Project Slide-Over Drawer.

Pro Task Manager (3 Switchable Views):

Today Focus: Overdue + Due Today + High-Priority items grouped cleanly with 1-click check-off and estimated time total (e.g., 2h 15m planned).

Kanban Board: Four clean columns (Backlog, To Do, In Progress, Done) with drag-and-drop (or 1-click status move) and priority/project/goal badges.

Grouped List: Group by Project, Goal, Priority, or Due Date, with inline quick-add (Enter creates task under that exact group).

Task Slide-Over Detail Drawer: Click any task to inspect/edit description, priority, due date, time estimate, linked WorkspaceProject & LifeGoal, and checkable Subtasks (TaskSubtask).

3.4 /admin/habits — Habit Studio & Consistency Heatmap (HabitsDashboard)
Top KPI Strip: Today Completed (X/Y), Best Active Streak, Weekly Adherence %, and + New Habit button.

Interactive Weekly Check-In Matrix (Mon–Sun): Clean grid showing every active habit, its linked Life Area / Goal badge, current streak flame, and 7 clickable day cells so you can toggle today or backfill yesterday in one tap.

90-Day Consistency Heatmap: GitHub-style dark emerald/gold contribution grid showing daily completion intensity across the past 90 days (hover tooltip shows exact IST date + habits completed).

Habit Detail Drawer: Configure cadence (daily / weekdays / custom days like Mon/Wed/Fri/Sat), weekly target, linked Goal, and inspect full streak history.

3.5 /admin/finance (Pure Money OS) & /admin/career (Dedicated Career Hub)
Decouple the cluttered /admin/jarvis/finance screen cleanly into two focused workspaces (keeping /admin/jarvis/finance as a redirect to /admin/finance so old bookmarks never break):

/admin/finance (Clean Personal Finance OS):

Top Executive Strip (4 Clean Cards): Monthly Income, Total Spent, Net Savings, Debt Remaining (clicking any Unset baseline opens a sleek modal instead of leaving raw form fields inline).

Monthly Category Budgets: Visual horizontal budget bars (Food & Diet, Rent & PG, Family Support, Loan EMI, Personal) turning amber at >= 80% and rose at >= 100%, editable via modal (FinanceBudget).

Debt Liquidation & Savings Goals Panel: Linked directly to financial LifeGoals with payoff timeline projection.

Recurring Commitments Card: Lists monthly fixed outflows (RecurringCommitment: EMI, family support, PG rent) with upcoming due-day pills and 1-click "Log as Paid".

Searchable Ledger Table: Filter by month, type, or category; top-right + Log Transaction modal (Expense / Income / Loan Payment) replaces the bulky inline input bars; supports soft-void with reason.

/admin/career (Dedicated Career & Auto-Apply Hub):

Houses the full Career-Page Scout & Runner Pipeline (Queued, Approved for MacBook, Applied, Needs Attention, Interviews, Offers), Scout Rules modal, manual Run Scout Now, Proof Screenshot viewer (/api/admin/jobs/[id]/proof), 1-click Prep Kit drawer, and recent Commute Mock Interview Scorecards.

3.6 /admin/jarvis (Decluttered Command Center) & Global ⌘K Quick Capture
Decluttered Center Right Rail: Remove the cramped inline task form and overlapping KPI clutter. Replace with a sleek, collapsible Today Snapshot rail showing only:

Active Focus Goals (top 2–3 goals with compact progress rings → link to /admin/goals)

Today's Habits (clean pill toggles → link to /admin/habits)

Today's Top 3 Tasks (checkable, showing linked Project tag → link to /admin/workspace)

Global ⌘K Command & Quick Capture Palette (src/components/admin/quick-capture-modal.tsx): Mounted inside AdminShell. Pressing ⌘K / Ctrl+K from any admin page lets you instantly:

Jump to any page (Goals, Workspace, Habits, Finance, Career, Center, Brain, Schedules)

Quick-add a Task (auto-picking project/priority), Habit log, Expense, Goal, or Reminder in <3 seconds.

4. AI Upgrade: JARVIS Goal Architect, Auto-Linking & Drift Radar
   Upgrade your LangGraph agents (OpsAgent, StrategyAgent, FinanceAgent, and Self-Trainer) so JARVIS actively manages your Second Brain hierarchy:

Upgraded OpsAgent Tools (tool-definitions.ts + tool-slice.ts):

manageLifeArea (create/list dynamic areas — zero hardcoded tags).

saveLifeGoal / proposeGoalUpdate: extended with horizon (long | mid | short), goalType (vision | milestone | numeric | financial | habit), areaSlug, parentGoalTitle, and targetDate.

manageWorkspaceProject (create/update/list private WorkspaceProject linked to a LifeGoal and LifeArea).

createTask / completeTask: extended to auto-link workspaceProjectId / goalId by matching project/goal title and create initial subtasks[] when requested.

decomposeGoal (Goal Architect Tool): Given a Long-Term or Short-Term Goal title, uses gemini-4-hydrogen (high) to generate a structured execution blueprint (2–3 WorkspaceProjects, 3–5 concrete starter JarvisTasks, and 1–2 supporting HabitDefinitions) and queues a clean Approve Blueprint JarvisProposal card (in Center & Telegram — zero IDs in text) so 1 click populates the entire tree.

getLifeOsSnapshot: Compact structured tree of Areas → Active Goals → Active Projects → Today's Tasks & Habits (using titles & percentages only — IDs stripped before summary output).

Proactive Drift Radar (proactive-nudge-service.ts):

Extend the existing QStash/Inngest nudge pass to check active LifeGoals and WorkspaceProjects once per day (deduped via goal_drift:<goalId>:<YYYY-MM-DD>): if an active goal has 0 completed tasks/habits/ledger entries in 7+ days, JARVIS sends a cleanly formatted Telegram + Web nudge asking whether to schedule a 45-minute focus block or mark it Paused.

Living Master Dossier & Hot Cache Sync (training-compiler.ts + hot-cache.ts):

Extend jarvis:hot:profile:v1 with compact active Areas, Long/Short Goals with rollup %, and active WorkspaceProject titles so OpsAgent auto-links tasks without extra DB hops.

Update training-compiler.ts (jarvis-master-dossier.md) to include a dedicated # Life OS Hierarchy (Areas → Goals → Active Projects) section so StrategyAgent, BrainAgent, and weekly reviews operate off your full vision tree.

5. New & Updated File Map
   Plaintext
   prisma/schema.prisma # LifeArea, WorkspaceProject, TaskSubtask, FinanceBudget, RecurringCommitment + LifeGoal/JarvisTask/HabitDefinition links

src/server/jarvis/
├── formatters/
│ ├── outbound-formatter.ts # stripInternalIds(), formatOutboundMessage(text, channel), Markdown -> Telegram HTML
│ └── telegram-templates.ts # Crisp HTML templates for Briefings, Proposals, Reminders, Nudges, Job Shortlists
└── life-os/
├── life-os-repository.ts # CRUD for LifeArea, WorkspaceProject, TaskSubtask, FinanceBudget, RecurringCommitment
├── progress-engine.ts # Deterministic automatic rollup % + drift detection (daysSinceLastActivity)
└── goal-architect.ts # decomposeGoal() blueprint generator -> JarvisProposal

src/app/api/admin/
├── life-os/
│ ├── areas/route.ts # GET / POST / PATCH / DELETE LifeArea
│ ├── goals/route.ts # GET (nested tree + rollup %) / POST / PATCH / DELETE LifeGoal
│ ├── goals/[id]/decompose/route.ts # POST AI Goal Architect blueprint proposal
│ ├── projects/route.ts # GET (with progress %) / POST / PATCH / DELETE WorkspaceProject
│ ├── tasks/route.ts # GET / POST / PATCH / DELETE JarvisTask + subtasks
│ ├── habits/route.ts # GET (weekly matrix + 90-day heatmap + streaks) / POST / PATCH / DELETE
│ └── finance/
│ ├── budgets/route.ts # GET / POST / PATCH / DELETE FinanceBudget
│ └── commitments/route.ts # GET / POST / PATCH / DELETE RecurringCommitment + 1-click Log Paid

src/app/admin/
├── goals/page.tsx # Goals Command (Horizons, Areas, Nested Tree, Slide-Over Inspector)
├── workspace/page.tsx # Projects & Tasks Pro (Project Cards + Today / Kanban / List + Slide-Over)
├── habits/page.tsx # Habit Studio (Weekly Matrix + 90-Day Heatmap + Streaks)
├── finance/page.tsx # Redesigned Pure Money OS (Budgets, Debt, Commitments, Modal Ledger)
├── career/page.tsx # Dedicated Career Scout, MacBook Runner, Prep Kits & Interview Scorecards
└── jarvis/finance/page.tsx # Permanent redirect() -> /admin/finance

src/components/admin/
├── quick-capture-modal.tsx # Global Cmd+K Command & Quick Capture Palette
├── life-os/
│ ├── goals-dashboard.tsx # + goal-detail-drawer.tsx
│ ├── workspace-dashboard.tsx # + kanban-board.tsx + task-detail-drawer.tsx + project-detail-drawer.tsx
│ ├── habits-dashboard.tsx # + habit-heatmap.tsx + habit-weekly-matrix.tsx
│ └── money-os-dashboard.tsx # + log-transaction-modal.tsx + budget-bars.tsx
└── (Updated) admin-shell.tsx, jarvis/command-center.tsx, jarvis/command-chat.tsx

tests/
├── jarvis-v7-m1.test.ts # Outbound formatter, Markdown->Telegram HTML, zero-ID sanitizer (CUID/UUID/prefix/URL-safe)
├── jarvis-v7-m2.test.ts # Rollup progress engine (vision/milestone/numeric/financial/habit), drift detection
├── jarvis-v7-m3.test.ts # Habit 90-day IST heatmap aggregation, weekly matrix, budget threshold alerts
└── jarvis-v7-m4.test.ts # decomposeGoal blueprint schema, auto-linking OpsAgent tools, zero-ID end-to-end guard 6. Milestone Delivery Plan & Ready-to-Paste Cursor Prompts
Ship one milestone per PR so migrations, UI, and unit tests stay clean and easy to verify.

Cursor Prompt — Milestone 1 (Universal Formatter & Zero-ID Guard + Life OS Schema Foundation)
Plaintext
Read docs/jarvis-v7-prd.md, docs/jarvis-system-design.md, and AGENTS.md.
Implement Milestone 1 completely (do NOT break any shipped v1-v6 features, public portfolio CMS Project table, or existing tests):

1. Build src/server/jarvis/formatters/outbound-formatter.ts with stripInternalIds() (scrubbing CUIDs, UUIDs, prefixed IDs like task_/goal_/prop_/mem_, and "(ID: ...)" tags without corrupting URLs, dates, or ₹ amounts) and formatOutboundMessage(text, channel) converting Markdown cleanly to Telegram HTML (parse_mode: "HTML") for Telegram, clean Markdown for Center web, plain speech for Voice, and clean summaries for Notifications.
2. Build src/server/jarvis/formatters/telegram-templates.ts and wire outbound-formatter.ts + zero-ID sanitization into applyOutboundReplyGuards() (chat-service.ts), sendTelegramMessage() (telegram-service.ts using HTML parse mode with clean plain-text fallback), briefing-dispatcher.ts, proactive-nudge-service.ts, job-scout.ts, runner report alerts, notification-repository.ts, and sanitizeForSpeech() (voice-service.ts). Update default-persona.ts and graph/agents/shared.ts so LLMs never print internal IDs in visible replies (keeping callback_data IDs intact).
3. Create additive Prisma migration 20261129000000_jarvis_v7_life_os adding LifeArea, WorkspaceProject, TaskSubtask, FinanceBudget, RecurringCommitment, and new relational columns on LifeGoal (horizon, goalType, status, targetDate, areaId, parentGoalId), JarvisTask (description, estimatedMinutes, workspaceProjectId, goalId), and HabitDefinition (cadence, scheduledDays, targetPerWeek, areaId, goalId).
4. Build src/server/jarvis/life-os/life-os-repository.ts and progress-engine.ts (automatic rollup % across Vision/Milestone/Numeric/Financial/Habit goals + Projects + drift detection).
5. Add tests/jarvis-v7-m1.test.ts and tests/jarvis-v7-m2.test.ts. Run pnpm typecheck, pnpm lint, and pnpm test before finishing.
   Cursor Prompt — Milestone 2 (Goals Command /admin/goals + Workspace Pro /admin/workspace + Left Rail)
   Plaintext
   Read docs/jarvis-v7-prd.md and AGENTS.md.
   Implement Milestone 2 completely using src/app/globals.css design tokens (Linear x Command Deck dark obsidian/gold aesthetic):
6. Reorganize AdminShell left rail into 3 clean groups: SITE (Overview, Projects, Experience, Skills, Resume), LIFE OS (Goals, Workspace, Habits, Finance, Career), and JARVIS (Center, Brain, Schedules, Keys, Settings).
7. Build REST API routes under /api/admin/life-os/ (areas, goals, goals/[id]/decompose, projects, tasks with subtasks) protected by requireAdminSession().
8. Build /admin/goals (GoalsDashboard) with Horizon tabs (All, Long-Term Vision, Mid-Term, Short-Term), dynamic LifeArea filter pills (+ New Area modal), nested parent->child Goal cards with circular progress rings, goalType badges, linked WorkspaceProject chips, drift indicators, and a slide-over Goal Inspector drawer (with "Break Down with JARVIS" button).
9. Build /admin/workspace (WorkspaceDashboard) with top Active WorkspaceProject cards (linked to parent Goal & Area with progress bars + Project slide-over drawer) and a Pro Task Manager supporting 3 views: Today Focus, Kanban Board (Backlog / To Do / In Progress / Done), and Grouped List (by Project/Goal/Priority/Due Date), plus a Task Slide-Over Detail Drawer with checkable TaskSubtasks.
10. Run pnpm typecheck, pnpm lint, and pnpm test before finishing.
    Cursor Prompt — Milestone 3 (Habit Studio /admin/habits + Clean Finance /admin/finance & Career /admin/career Split)
    Plaintext
    Read docs/jarvis-v7-prd.md and AGENTS.md.
    Implement Milestone 3 completely:
11. Build /api/admin/life-os/habits and /admin/habits (HabitsDashboard): top KPI strip (Today Completed, Best Streak, Weekly Adherence %), interactive Mon-Sun Weekly Check-In Matrix with 1-tap toggle & linked Goal/Area badges, a 90-day GitHub-style IST consistency heatmap with date tooltips, and a Habit Detail Drawer (cadence, custom days, weekly target, linked Goal).
12. Split Career Pipeline cleanly out of Finance into dedicated /admin/career (Career-Page Scout & Runner Pipeline, Scout Rules, Run Scout Now, Proof Screenshot modal, 1-click Prep Kit drawer, and recent Commute Mock Interview Scorecards).
13. Redesign /admin/finance (MoneyOsDashboard) as a pure Personal Finance OS (and redirect /admin/jarvis/finance -> /admin/finance): 4 executive KPI cards (Income, Spent, Net Savings, Debt Remaining with clean modal setup for unset baselines), Monthly Category Budget bars (/api/admin/life-os/finance/budgets, amber >=80%, rose >=100%), Debt & Savings Goal tracker, Recurring Commitments card (/api/admin/life-os/finance/commitments with 1-click Log Paid), and a searchable transaction ledger with a clean "+ Log Transaction" modal (removing cluttered inline input bars).
14. Add tests/jarvis-v7-m3.test.ts and run pnpm typecheck, pnpm lint, and pnpm test before finishing.
    Cursor Prompt — Milestone 4 (AI Goal Architect, Drift Radar, Center Declutter & Global ⌘K Quick Capture)
    Plaintext
    Read docs/jarvis-v7-prd.md and AGENTS.md.
    Implement Milestone 4 completely:
15. Build src/server/jarvis/life-os/goal-architect.ts (decomposeGoal tool using gemini-4-hydrogen high -> queues clean Approve Blueprint JarvisProposal creating linked WorkspaceProjects, starter JarvisTasks, and HabitDefinitions).
16. Upgrade OpsAgent tools (manageLifeArea, saveLifeGoal, proposeGoalUpdate, manageWorkspaceProject, createTask with auto project/goal linking & subtasks, getLifeOsSnapshot) and extend jarvis:hot:profile:v1 + training-compiler.ts (jarvis-master-dossier.md) with the active Areas -> Goals -> Projects hierarchy.
17. Add daily Goal/Project Drift Radar (7+ days inactive) to proactive-nudge-service.ts formatted through telegram-templates.ts with zero IDs.
18. Declutter /admin/jarvis right rail into a sleek, collapsible Today Snapshot (top active goals with rings, today's habit toggles, today's top 3 tasks linking into /admin/goals, /admin/habits, /admin/workspace) and ensure CommandChat renders formatted AI messages cleanly.
19. Build global Cmd+K / Ctrl+K Quick Capture modal (src/components/admin/quick-capture-modal.tsx) mounted in AdminShell for instant navigation and quick task/habit/expense/goal/reminder entry.
20. Add tests/jarvis-v7-m4.test.ts, update README.md and docs/jarvis-system-design.md for v7, and run pnpm typecheck, pnpm lint, and pnpm test, and pnpm build before finishing.
