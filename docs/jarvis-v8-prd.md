# Product Requirements Document (PRD): Project JARVIS v8

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

**Anti-Hallucination & Tool Reliability, Fuzzy Entity Resolution, Dynamic Salutation Override, Full-Field Life OS Updates, Interactive Task & Habit Action Buttons (Web + Telegram), Smart AI Template Engine, Google Calendar & Gmail Workspace Integration, and Selective Factory Reset**

> **Shipped.** This file (`docs/jarvis-v8-prd.md`) is the only v8 PRD. Milestones M1–M4 are implemented on the v7 codebase. Selective Factory Reset keeps the existing confirmation phrase `RESET` and `SystemResetModal`; v8 adds `GET /api/admin/system/reset/preview`, protects `jarvis:google:access-token:v1`, and clears `jarvis:pending-slot:{web,telegram,voice}` when chat history is reset. Status and architecture: [jarvis-prd.md](./jarvis-prd.md), [jarvis-system-design.md](./jarvis-system-design.md). v9.1 browser apply and Places key modes: [jarvis-v9.1-addendum-a.md](./jarvis-v9.1-addendum-a.md). Places OAuth is an extra scope on the Google connect URL and is not part of the default Calendar / Gmail consent described below.

> **Cursor Execution Directive:** Save this file as `docs/jarvis-v8-prd.md`. Build **strictly on top of the shipped JARVIS v7 codebase** (`docs/jarvis-system-design.md`, `docs/jarvis-v7-prd.md`, `AGENTS.md`). Implement sequentially by Milestone (**M1 → M2 → M3 → M4**). Never break public portfolio CMS tables (`Project`, `Experience`, `SkillGroup`, `ResumeDocument`), Backblaze B2 offload, QStash + Inngest pipelines, Living Self-Training Vault, or existing `tests/jarvis-*.test.ts`. Preserve Vercel Hobby's 250 MB bundle limit, `sin1` region pinning, and zero-ID outbound sanitization (`outbound-formatter.ts`).

| Field                | Specification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| :------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Baseline Stack**   | Next.js 16.4.6 (App Router), React 19.3.0, TypeScript (strict), Tailwind CSS 4.3.3, Prisma 7.10.1, Neon PostgreSQL (`aws-ap-southeast-1`), Vercel `sin1`, Singapore Upstash Redis, Backblaze B2, Upstash QStash + Inngest (`/api/inngest`), LangGraph (`gemini-4-hydrogen` + Groq)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Core v8 Upgrades** | 1. **Zero-Hallucination Shield & Tool-Capable Voice Routing** (`gemini-4-hydrogen` primary on `ops`, programmatic tool-receipt verification, Redis `PendingActionContext` slot memory)<br>2. **Fuzzy Entity Resolution + Full-Field Patch Tools** (prevents duplicate tasks/projects/habits on partial names; AI updates every field cleanly)<br>3. **First-Class Salutation Override (`preferredAddress`)** (fixes "Call me Boss/Sir" ignoring persona rules)<br>4. **Interactive Task & Habit Action Buttons + Smart AI Template Engine** (clickable `[✅ Mark Done]` / `[⏭️ Not Marked]` buttons on both Telegram & Web Chat + AI-composed structured cards for any context)<br>5. **Google Calendar & Gmail Integration** (OAuth2 Testing mode, AES-256-GCM tokens, Calendar CRUD + `ScheduleWindow` sync, Gmail read + draft-only, never auto-send)<br>6. **Selective Factory Reset Modal** ("Start Training From Scratch" with live counts, presets, and hard-locked API keys/CMS) |
| **New Dependencies** | `googleapis` (or lightweight `google-auth-library` + REST `fetch` to keep Vercel bundle minimal — **prefer zero-bloat REST `fetch` + `jose` JWT/OAuth2** so bundle size stays < 50 KB)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

---

## 1. Additive Schema & Redis Keyspace (`prisma/schema.prisma`)

Create a single backward-compatible additive migration (`20261201000000_jarvis_v8_reliability_workspace_comms`):

```prisma
// Extend JarvisSettings
model JarvisSettings {
  // ...existing v1-v7 fields...
  preferredAddress       String?  // e.g., "Boss", "Sir", or null (defaults to personal-info name)
  googleCalendarSyncId   String?  // Secondary "JARVIS OS" Google Calendar ID for ScheduleWindow sync
  googleConnectedEmail   String?  // Connected Gmail/Calendar address for UI display
}
```

### 1.1 New Upstash Redis Keys (Singapore `ap-southeast-1`)

- `jarvis:pending-slot:<channel>` (`600s` TTL) — stores multi-turn disambiguation state (`{ toolName, partialArgs, candidateIds[], createdAt }`) when JARVIS asks _"Which task/project did you mean?"_ so a 1-word follow-up (`"Mezudion"`) completes the exact mutation.
- `jarvis:google:access-token:v1` (`3000s` TTL) — cached Google OAuth2 access token refreshed automatically from encrypted `google_refresh_token` in `ProviderSecret`.
- `jarvis:idempotency:<sha256>` (`60s` TTL) — prevents duplicate mutations from double-clicked Telegram inline buttons or network retries.

---

## 2. Milestone 1: Anti-Hallucination Shield, Dynamic Salutation, Fuzzy Resolver & Full-Field Patch Tools

### 2.1 Fixing Persona Salutation Override (`preferredAddress`)

- **Root Cause:** Hardcoded `"Divyesh"` in `default-persona.ts`, `shared.ts`, and `training-compiler.ts` overrides Layer 1 `PersonaRule` instructions at the bottom of the prompt.
- **Implementation:**
  1. Add `preferredAddress` to `JarvisSettings` + `jarvis:hot:settings:v1`, editable on `/admin/preferences` **and** automatically updated whenever `rule-detector.ts` detects a naming/addressing preference (e.g., _"call me Boss"_, _"address me as Sir"_).
  2. Replace hardcoded user name literals across `default-persona.ts`, `graph/agents/shared.ts`, `voice-agent.ts`, `interview-service.ts`, and `training-compiler.ts` with runtime variable interpolation `resolveUserSalutation(hotContext)` (`preferredAddress ?? "Divyesh"`).
  3. Move `[LEARNED OPERATING RULES]` to the **very top** of every specialist system prompt (immediately after identity) with explicit precedence: _"Active PersonaRules and User Salutation strictly override all default tone, length, or naming conventions."_

### 2.2 3-Step Fuzzy Entity Resolution (`src/server/jarvis/life-os/entity-resolver.ts`)

Eliminate duplicate creation when the user types half a task, project, goal, or habit name:

1. **Hot Profile Index (`hot-cache.ts`):** Include a compact title index (`{ id, title, status, parentTitle }`) for active `JarvisTask`, `WorkspaceProject`, `LifeGoal`, and `HabitDefinition` rows inside `jarvis:hot:profile:v1`.
2. **Fuzzy Matcher (`resolveEntityByFuzzyTitle(domain, query)`):**
   - Normalizes lowercase, strips stop words (`"my"`, `"the"`, `"task"`, `"project"`, `"habit"`), and scores candidates using PostgreSQL `pg_trgm` `similarity()` + token-subset overlap (`0..1`).
   - **Single Strong Match (`score >= 0.62`, gap `>= 0.15` over 2nd best):** Automatically binds to the existing record ID—blocking duplicate `create*` calls and routing to `update*` / `complete*` / `logHabit`.
   - **Ambiguous Top Matches (`2+` candidates `>= 0.50` within `0.15`):** Saves `PendingActionContext` in Redis (`jarvis:pending-slot:<channel>`) and triggers `askUser` with clickable buttons (zero IDs shown in labels).
   - **No Match (`< 0.50`):** Proceeds cleanly with creation if intent was `create`, or asks for clarification if intent was `update`/`complete`.

### 2.3 Full-Field Patch Tools & "When to Do What" Decision Matrix

Upgrade `OpsAgent` (`tool-definitions.ts` + `tool-slice.ts`) so JARVIS can inspect and update **every** schema field accurately:

- `updateTask(queryOrId, { title?, description?, status?, priority?, dueDate?, estimatedMinutes?, projectQuery?, goalQuery?, addSubtasks?, toggleSubtaskTitle? })`
- `updateWorkspaceProject(queryOrId, { title?, summary?, status?, priority?, targetDate?, goalQuery?, areaSlug? })`
- `updateLifeGoal(queryOrId, { title?, horizon?, goalType?, status?, targetDate?, current?, target?, unit?, areaSlug?, parentGoalQuery? })` (updates `current` and `status` immediately; routes `target` or `targetDate` changes through `JarvisProposal`).
- `updateHabitDefinition(habitQuery, { name?, cadence?, scheduledDays?, targetPerWeek?, areaSlug?, goalQuery?, isActive? })`
- **Explicit Decision Matrix in `OpsAgent` System Prompt:**
  - _Reschedule / rename / reprioritize / change status / add subtask / update progress_ → **Always call `update*`**, never `create*`.
  - _Finish / check off / done_ → **Always call `completeTask` or `logHabit`** via fuzzy lookup.
  - _Brand-new deliverable or recurring behavior with no fuzzy match_ → **Call `createTask` / `manageWorkspaceProject` / `addHabitDefinition`**.
  - _Financial mutation, deletion, or goal target overwrite_ → **Queue `JarvisProposal`**.

### 2.4 4-Layer Anti-Hallucination Shield & Tool-Capable Voice Routing

1. **Model Upgrade on `ops` (`model-factory.ts`):** Promote **`gemini-4-hydrogen` (`thinkingLevel: "low"`)** to Candidate #1 for the `ops` profile (ahead of Groq `openai/gpt-oss-20b`), with temperature `0.1` on all tool-calling specialists (`ops`, `finance`, `brain`, `research`).
2. **Tool-Capable Voice Routing (`graph/planner.ts`):** Update `preRouteTurn()` so `channel === "voice"` routes to `VoiceAgent` (0 tools) **only** for pure conversational chat/advice. Any voice turn matching action/query intents (`task`, `habit`, `goal`, `project`, `remind`, `schedule`, `expense`, `loan`, `calendar`, `email`, `gmail`, `complete`, `log`, `add`, `update`, `status`, `summary`) routes to `OpsAgent` / `FinanceAgent` with `voiceMode: true` (`< 45` spoken words, zero markdown, zero IDs).
3. **Programmatic Tool-Receipt Guard (`applyOutboundReplyGuards` in `chat-service.ts`):**
   - Cross-check every past-tense mutation claim in the LLM output (_created, updated, marked, completed, logged, scheduled, deleted, drafted, added_) against `executedTools` for the current turn.
   - If `executedTools` contains **zero** successful (`ok: true`) write tools matching that domain, strip the hallucinated confirmation and trigger a single forced-tool retry or return an honest grounded prompt asking what to update.

---

## 3. Milestone 2: Interactive Task & Habit Action Buttons + Smart AI Template Engine

### 3.1 Structured Action Chips (`ActionChip` Contract)

Extend `JarvisMessage.metadata` and outbound Telegram dispatch with a unified `actionChips` array (never exposing raw IDs in labels):

```ts
export type ActionChip =
  | { kind: "task_complete"; taskId: string; label: string } // e.g. "✅ Mark Done: System Design"
  | { kind: "task_not_done"; taskId: string; label: string } // e.g. "⏳ Not Complete"
  | { kind: "habit_mark"; habitName: string; label: string } // e.g. "✅ Mark: Gym"
  | { kind: "habit_unmark"; habitName: string; label: string } // e.g. "✕ Not Marked: Gym"
  | { kind: "proposal_approve"; proposalId: string; label: string }
  | { kind: "proposal_reject"; proposalId: string; label: string }
  | { kind: "gmail_open_draft"; draftUrl: string; label: string };
```

- **Automatic Emission:** Whenever `listTasks`, `createTask`, `logHabit`, `getHabitStreak`, `getLifeOsSnapshot`, `briefing-dispatcher.ts`, or `proactive-nudge-service.ts` mentions pending tasks or unlogged/logged habits, attach paired `[✅ Mark Done]` + `[⏳ Not Complete]` / `[✕ Not Marked]` chips automatically.
- **Telegram Inline Keyboard Wiring (`telegram-webhook.ts`):**
  - Handle `task:done:<taskId>`, `task:todo:<taskId>`, `habit:mark:<encodedHabitName>`, and `habit:unmark:<encodedHabitName>` in `callback_query`.
  - Enforce Redis idempotency (`jarvis:idempotency:<callbackId>`), execute the Postgres update, invalidate `jarvis:hot:profile:v1`, update the Telegram message markup to show the confirmed state (`✅ Completed` or `⏳ Kept Pending`), and answer the callback toast immediately.
- **Web Chat Interactive Buttons (`CommandChat` + `POST /api/jarvis/actions/quick`):**
  - Render sleek Obsidian/Emerald/Amber action pill buttons directly beneath assistant bubbles in `/admin/jarvis` whenever `metadata.actionChips` is present.
  - Clicking a pill calls `POST /api/jarvis/actions/quick`, updates the pill state optimistically (`✅ Marked Done` / `✕ Marked Not Done`), and triggers `mutated_domains` sync so the `TodaySnapshot` right rail updates immediately without reloading.

### 3.2 Smart AI Template Engine (`src/server/jarvis/formatters/smart-template-engine.ts`)

Upgrade formatting so JARVIS dynamically chooses and composes the cleanest visual template for **both** Telegram (`HTML`) and Web Chat (`Markdown`) based on the requirement of the turn:

1. **Context-Aware Template Catalog (`smart-template-engine.ts` + `telegram-templates.ts`):**
   - `DAILY_COMMAND_BRIEFING`: Structured morning/evening overview (Calendar blocks + Top Priorities + Habit Checklist + Next Action).
   - `TASK_ACTION_BOARD`: Grouped by Project/Priority with status indicators (`● In Progress`, `○ To Do`, `✓ Done`) and paired action buttons.
   - `HABIT_CHECKIN_CARD`: Streak count + weekly consistency ratio + paired `[✅ Mark]` / `[✕ Not Marked]` buttons.
   - `GOAL_PROGRESS_REPORT`: Visual Unicode progress bar (`▰▰▰▰▱▱▱▱ 50%`), target date, drift status, and linked projects.
   - `FINANCE_LEDGER_SUMMARY`: Clean tabular alignment (monospace/code block on Telegram, Markdown table on Web) for Debt Remaining, Monthly Spend vs Budget, and Proposal confirmation.
   - `COMMS_DIGEST_CARD`: Summarized Gmail threads + Calendar agenda + direct `"Open Gmail Draft"` action button.
   - `CUSTOM_ADAPTIVE_CARD`: Instructs the synthesizer/specialist to compose clean scannable sections (`<b>HEADER</b>` + `•` bullets on Telegram; `### Header` + clean bullets/tables on Web) tailored to any ad-hoc user requirement (e.g., _"give me a weekend study plan table"_ or _"format this as a quick checklist"_), always passed through `stripInternalIds()` and `formatOutboundMessage()`.

---

## 4. Milestone 3: Google Calendar & Gmail Workspace Integration (Free OAuth2 Testing Mode)

### 4.1 Zero-Cost OAuth2 Vault & Configuration (`/admin/settings`)

- **Encrypted Secrets (`ProviderSecret`):** `google_client_id`, `google_client_secret`, `google_refresh_token` (excluded from the 4-key AI `ArcRing`, managed in a dedicated **Google Workspace (Calendar & Gmail)** card on `/admin/settings`).
- **OAuth2 Routes:**
  - `GET /api/admin/settings/google/connect` — builds Google OAuth2 consent URL requesting `https://www.googleapis.com/auth/calendar` and `https://www.googleapis.com/auth/gmail.modify` (plus `userinfo.email`), with CSRF `state` signed via `AUTH_SECRET`. **Hard Guardrail:** Never request `gmail.send` or call `/messages/send`.
  - `GET /api/admin/settings/google/callback` — exchanges auth code for tokens, encrypts `google_refresh_token` in `ProviderSecret`, caches access token in Redis (`jarvis:google:access-token:v1`), and stores `googleConnectedEmail` on `JarvisSettings`.
  - `DELETE /api/admin/settings/google` — revokes/clears stored Google credentials.

### 4.2 Google Calendar & Gmail Service (`src/server/jarvis/google/`)

- `google-auth.ts`: Resolves DB credentials, refreshes access tokens via `https://oauth2.googleapis.com/token` with Redis caching, and fails gracefully with a clear `"Connect Google Workspace in Keys"` message if unconfigured.
- `calendar-service.ts`:
  - `listCalendarEvents(timeMinIso, timeMaxIso, query?)` — fetches upcoming events in `Asia/Kolkata`.
  - `createCalendarEvent({ title, startIso, endIso, description?, attendees? })` — creates event directly.
  - `updateCalendarEvent(eventId, patch)` — reschedules or renames event.
  - `deleteCalendarEvent(eventId)` — queues a `JarvisProposal` (`delete_calendar_event`) before deleting.
  - **Two-Way `ScheduleWindow` Mirror:** Optional toggle syncing active `ScheduleWindow` blocks into a secondary `"JARVIS OS"` Google Calendar (`googleCalendarSyncId`) so daily routines appear natively on iPhone/Mac Calendar.
- `gmail-service.ts` (**Read & Draft Only**):
  - `searchEmails(query, maxResults = 5)` — searches inbox (e.g., `is:unread`, recruiter invites, bills) and returns sender, subject, snippet, date, and thread metadata (never exposing raw thread IDs in user text; mapped via short session handle or direct Gmail link).
  - `readEmailThread(threadQueryOrHandle)` — extracts clean plain-text message bodies (truncated safely to 4,000 chars + `redactSecrets()`).
  - `createGmailDraft({ to, subject, body, threadId? })` — creates a draft via `POST https://gmail.googleapis.com/gmail/v1/users/me/drafts` and returns `https://mail.google.com/mail/u/0/#drafts` as a clickable `ActionChip` so you review and hit Send manually.
  - `extractEmailActionItems(threadHandle)` — parses interview/deadline emails into a `JarvisTask` + `createCalendarEvent` suggestion.
- **Morning Briefing Enrichment (`briefing-dispatcher.ts`):** When Google Workspace is connected, automatically includes today's Calendar schedule and top unread priority/recruiter emails inside the Morning Command Briefing template.

---

## 5. Milestone 4: Selective Factory Reset ("Start Training From Scratch")

### 5.1 Hard-Protected Boundary (Never Erased)

- **Protected Secrets:** `ProviderSecret` (AI keys, Telegram, Upstash, Murf, Firecrawl, Backblaze B2, Inngest, `job_runner_token`, Google OAuth tokens) and `jarvis:hot:keys:v1`.
- **Protected Auth & Quotas:** Admin login credentials, `JarvisSettings` (`jarvis:hot:settings:v1`), circuit-breaker cooldowns, and monthly quota counters.
- **Protected Portfolio CMS:** `Project`, `Experience`, and `SkillGroup` (public `/` portfolio remains 100% intact).

### 5.2 Selective Reset Modal & API (`/admin/preferences` + `/admin/brain`)

- **Endpoints:**
  - `GET /api/admin/system/reset/preview` (`requireAdminSession()`) — returns live row counts for all 12 resettable domains.
  - `POST /api/admin/system/reset` (`requireAdminSession()`) — accepts `{ categories: ResetCategory[], confirmationPhrase: "RESET JARVIS" }`, executes transactional Postgres cleanup in dependency-safe order, deletes matching Backblaze B2 prefixes (`brain-docs/*`, `training/*`, `job-proofs/*`, `resumes/*`) on best-effort basis, purges corresponding Redis hot caches, and re-seeds clean v1 `PersonaConfig` (`default-persona.ts`) when `persona` is selected.
- **UI (`SelectiveResetModal`):**
  - Accessible via **Reset JARVIS Data** button on `/admin/preferences` (Danger Zone) and `/admin/brain`.
  - Features 3 quick-select presets: **Start Training Fresh** (default — selects Chat, Persona & Rules, Brain Knowledge, Training Vault & Feedback, Life OS Goals/Projects/Tasks/Habits/Finance, Career Scout, and Schedules; keeps Resumes & Usage Logs unchecked), **AI Brain Only**, and **Clear Selection**.
  - Displays live item counts beside each checkbox, requires typing `RESET JARVIS` to unlock the destructive button, and shows a toast summary of cleared counts upon completion.

---

## 6. File Map & Automated Tests

```text
prisma/schema.prisma                                         # preferredAddress, googleCalendarSyncId, googleConnectedEmail

src/server/jarvis/
├── formatters/
│   ├── outbound-formatter.ts                                # + ActionChip attachment & preferredAddress interpolation
│   ├── smart-template-engine.ts                             # Adaptive Web/Telegram card & checklist composer
│   └── telegram-templates.ts                                # + Task & Habit inline button builders (task:done/todo, habit:mark/unmark)
├── life-os/
│   └── entity-resolver.ts                                   # Fuzzy pg_trgm + token-overlap resolver + Redis PendingActionContext
├── google/
│   ├── google-auth.ts                                       # Encrypted OAuth2 token refresh + Redis cache
│   ├── calendar-service.ts                                  # list/create/update/propose-delete events + ScheduleWindow sync
│   └── gmail-service.ts                                     # search/read/createGmailDraft (strictly no send scope)
└── system/
    └── selective-reset-service.ts                           # Live preview counts + transactional selective wipe + B2/Redis cleanup

src/app/api/
├── jarvis/actions/quick/route.ts                            # One-click Web Chat Task & Habit ActionChip executor
└── admin/
    ├── settings/google/{connect,callback,route}.ts          # Google Workspace OAuth2 flow & status
    └── system/reset/{preview,route}.ts                      # Selective Factory Reset preview & execution

src/components/admin/
├── jarvis/command-chat.tsx                                  # Interactive ActionChip buttons under assistant bubbles
├── settings/google-workspace-card.tsx                       # Connect/Disconnect Google Calendar & Gmail on /admin/settings
└── system/selective-reset-modal.tsx                         # Checkbox popup with live counts & presets

tests/
├── jarvis-v8-m1.test.ts                                     # Fuzzy entity resolver, salutation override, tool-receipt anti-hallucination guard
├── jarvis-v8-m2.test.ts                                     # Task & Habit ActionChips (Web + Telegram callbacks) & Smart Template Engine
├── jarvis-v8-m3.test.ts                                     # Google Calendar & Gmail OAuth guardrails (no gmail.send scope), draft chip, briefing merge
└── jarvis-v8-m4.test.ts                                     # Selective Factory Reset boundary protection (keys & CMS untouchable)
```

---

## 7. Ready-to-Paste Cursor Prompts (Milestone-by-Milestone)

### Cursor Prompt — Milestone 1 (Anti-Hallucination Shield, Dynamic Salutation, Fuzzy Resolver & Full-Field Patch Tools)

```text
Read docs/jarvis-v8-prd.md, docs/jarvis-system-design.md, and AGENTS.md.
Implement Milestone 1 completely without breaking any shipped v1-v7 features or tests:
1. Add additive migration 20261201000000_jarvis_v8_reliability_workspace_comms adding preferredAddress, googleCalendarSyncId, and googleConnectedEmail to JarvisSettings.
2. Update hot-cache.ts, default-persona.ts, graph/agents/shared.ts, voice-agent.ts, interview-service.ts, and training-compiler.ts to interpolate preferredAddress (e.g., "Boss" / "Sir") dynamically instead of hardcoded "Divyesh", update rule-detector.ts to persist addressing preferences onto JarvisSettings.preferredAddress, and place [LEARNED OPERATING RULES] at the top of specialist prompts with strict override precedence.
3. Build src/server/jarvis/life-os/entity-resolver.ts (fuzzy title matching using normalized token overlap + similarity scoring + Redis jarvis:pending-slot:<channel> disambiguation) and wire it into OpsAgent tools so partial names ("completed system design") update/complete the existing task, project, goal, or habit instead of creating duplicates.
4. Add full-field patch tools (updateTask, updateWorkspaceProject, updateLifeGoal, updateHabitDefinition) to tool-definitions.ts and tool-slice.ts with an explicit "When to Do What" decision matrix in OpsAgent.
5. Upgrade ops profile Candidate #1 in model-factory.ts to gemini-4-hydrogen (low thinking, temp 0.1), update preRouteTurn() in graph/planner.ts so voice turns with action/query verbs route to tool-capable OpsAgent/FinanceAgent (with voiceMode: true), and strengthen applyOutboundReplyGuards() in chat-service.ts to block any unverified mutation claim when no matching tool succeeded in executedTools.
6. Add tests/jarvis-v8-m1.test.ts and run pnpm typecheck, pnpm lint, and pnpm test.
```

### Cursor Prompt — Milestone 2 (Task & Habit Action Buttons + Smart AI Template Engine)

```text
Read docs/jarvis-v8-prd.md and AGENTS.md.
Implement Milestone 2 completely:
1. Define ActionChip types (task_complete, task_not_done, habit_mark, habit_unmark, proposal_approve, proposal_reject, gmail_open_draft) in src/server/jarvis/formatters/outbound-formatter.ts and persist them in JarvisMessage.metadata.
2. Build src/server/jarvis/formatters/smart-template-engine.ts and update telegram-templates.ts so JARVIS dynamically formats Telegram (HTML) and Web Chat (Markdown) responses cleanly for any requirement (briefings, task boards, habit check-ins, goal progress, finance tables, ad-hoc checklists) with zero internal IDs.
3. Attach paired [✅ Mark Done] / [⏳ Not Complete] buttons for tasks and [✅ Mark] / [✕ Not Marked] buttons for habits in chat responses, briefings, and proactive nudges.
4. Wire Telegram callback_query handlers (task:done:<id>, task:todo:<id>, habit:mark:<name>, habit:unmark:<name>) in telegram-webhook.ts with Redis idempotency, and build POST /api/jarvis/actions/quick + interactive ActionChip pills inside CommandChat (src/components/admin/jarvis/command-chat.tsx) that sync TodaySnapshot immediately on click.
5. Add tests/jarvis-v8-m2.test.ts and run pnpm typecheck, pnpm lint, and pnpm test.
```

### Cursor Prompt — Milestone 3 (Google Calendar & Gmail Integration)

```text
Read docs/jarvis-v8-prd.md and AGENTS.md.
Implement Milestone 3 completely:
1. Build src/server/jarvis/google/google-auth.ts, calendar-service.ts, and gmail-service.ts using lightweight fetch + encrypted ProviderSecret tokens (google_client_id, google_client_secret, google_refresh_token) and Redis access-token caching. Enforce strict scope guardrails: allow calendar + gmail.readonly + gmail.compose (or gmail.modify), NEVER send emails autonomously.
2. Create OAuth2 endpoints (/api/admin/settings/google/connect, /callback, and DELETE /api/admin/settings/google) plus GoogleWorkspaceCard on /admin/settings.
3. Expose Calendar & Gmail tools on OpsAgent (listCalendarEvents, createCalendarEvent, updateCalendarEvent, proposeDeleteCalendarEvent, searchEmails, readEmailThread, createGmailDraft returning a clickable gmail_open_draft ActionChip), add optional ScheduleWindow -> "JARVIS OS" Google Calendar sync, and enrich the Morning Briefing in briefing-dispatcher.ts with today's Calendar events & unread priority emails.
4. Add tests/jarvis-v8-m3.test.ts and run pnpm typecheck, pnpm lint, and pnpm test.
```

### Cursor Prompt — Milestone 4 (Selective Factory Reset Modal)

```text
Read docs/jarvis-v8-prd.md and AGENTS.md.
Implement Milestone 4 completely:
1. Build src/server/jarvis/system/selective-reset-service.ts with getSelectiveResetPreview() (live counts across 12 domains) and executeSelectiveReset(categories) inside a safe Postgres transaction + best-effort Backblaze B2 prefix cleanup + Redis cache invalidation, re-seeding clean v1 PersonaConfig when persona is checked. Hard-lock ProviderSecret, admin auth, JarvisSettings, quotas, and public CMS tables (Project, Experience, SkillGroup) so they can never be deleted.
2. Build GET /api/admin/system/reset/preview and POST /api/admin/system/reset protected by requireAdminSession() and requiring confirmationPhrase === "RESET JARVIS".
3. Build SelectiveResetModal (src/components/admin/system/selective-reset-modal.tsx) with presets ("Start Training Fresh", "AI Brain Only", "Clear Selection"), live row count badges, individual checkboxes, and mount it on /admin/preferences (Danger Zone) and /admin/brain.
4. Add tests/jarvis-v8-m4.test.ts, update README.md and docs/jarvis-system-design.md for v8, and run pnpm typecheck, pnpm lint, pnpm test, and pnpm build.
```
