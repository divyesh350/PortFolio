# Product Requirements Document (PRD): Google OAuth SSO Gate, SaaS Early-Access Capture & AI-Guided Onboarding (v11.1)

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

| Field              | Specification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document Status    | Implemented (v11.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Target Repository  | Divyesh Bakaraniya — 3D Portfolio + Admin + JARVIS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Core Stack         | Next.js 16 (`16.4.6` App Router), React 19 (`19.3.0`), TypeScript (strict), Tailwind CSS v4, Prisma 7.10.1, FastAPI + Alembic (`backend/`), Local PostgreSQL 17 (`pgvector` 768d) + Neon Singapore DR, Redis 7, Backblaze B2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Primary Objectives | 1. Replace static password login on `/admin/login` with unified Google OAuth 2.0 SSO that requests Workspace scopes during sign-in.<br>2. Enforce a strict `.env` `ADMIN_EMAIL` gate while `SAAS_MODE` is off.<br>3. For non-admin Google sign-ins, display a polished "JARVIS SaaS Launching Soon" notice/modal and optionally save their Google profile into `User` (`status: "waitlist"`) without issuing an admin session.<br>4. Route first-time authorized users (`onboardingCompletedAt == null`) through a 3-step AI-guided onboarding wizard (Resume upload + Gemini extraction + 5–7 adaptive personality & operating questions) that compiles `PersonaRule`, `LifeGoal`, `ScheduleWindow`, and `jarvis-master-dossier.md`. |
| Explicit Non-Goals | Stripe/subscription billing UI, public self-serve tenant provisioning while `SAAS_MODE !== "true"`, or requesting `gmail.send` / `/messages/send` OAuth scopes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

---

## 1. Strategic Context & Architecture Principles

- **Single-Step Auth + Workspace Consent:** Currently, `/admin/login` uses a static password JWT (`portfolio_admin_session`) while Google Workspace requires a second OAuth connection inside `/admin/settings`. Unifying them allows the operator to authenticate and grant Workspace permissions (`openid`, `email`, `profile`, plus optional Workspace scopes) in a single Google consent screen.
- **Zero-Friction SaaS Foundation:** Introducing a tenant-ready `User` table and embedding `{ userId, email, role, status, onboardingComplete }` in the signed HS256 JWT (`portfolio_admin_session`) establishes multi-tenant data ownership now. When `SAAS_MODE=true` is enabled in the future, external users can sign in with Google, complete onboarding, and operate in isolated user scopes without rewriting auth.
- **Graceful Waitlist Capture Instead of Cold Rejection:** Anyone outside `ADMIN_EMAIL` who attempts Google sign-in receives a clean, transparent "Coming Soon" UI on `/admin/login` explaining that JARVIS is currently in private single-owner mode and will launch as a public SaaS soon—with a one-click option to store their verified Google info (`email`, `name`, `avatarUrl`, `googleSub`) in `User` (`role: "waitlist"`) for launch access, while strictly blocking `/admin/*` access.

---

## 2. Environment Variables & Configuration

Add or verify the following variables in `.env.example` and runtime configuration:

```env
# --- Google OAuth SSO & Admin Gate ---
ADMIN_EMAIL="divyesh@example.com"          # Required when SAAS_MODE is not "true" (supports comma-separated backup emails if needed)
SAAS_MODE="false"                          # "false" = single-owner gate + waitlist UI; "true" = open multi-tenant onboarding
ENABLE_LEGACY_PASSWORD_LOGIN="false"       # Optional emergency fallback during cutover only

# Google OAuth Client (falls back to encrypted ProviderSecret google_client_id / google_client_secret if set in DB)
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
```

### Credential Resolution Precedence

- `ADMIN_EMAIL` and `SAAS_MODE` are always read from `process.env` (never mutable from UI) so the owner gate cannot be bypassed at runtime.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` resolve from `ProviderSecret` (AES-256-GCM decrypted) first, falling back to `process.env.GOOGLE_CLIENT_ID` and `process.env.GOOGLE_CLIENT_SECRET` so fresh deployments work immediately on first boot before `/admin/settings` is ever opened.

---

## 3. Data Model Changes (Additive Prisma Migration)

Create an additive migration (`20261208000000_google_sso_user_onboarding`) introducing the `User` model and nullable `userId` foreign keys on core single-tenant models (backfilled to the owner `User` row):

```prisma
model User {
  id                    String    @id @default(cuid())
  email                 String    @unique
  name                  String?
  avatarUrl             String?
  googleSub             String?   @unique
  role                  String    @default("waitlist") // "owner" | "member" | "waitlist"
  status                String    @default("waitlist") // "active" | "waitlist" | "suspended"
  onboardingStep        Int       @default(1)          // 1: Resume, 2: Personality Q&A, 3: Complete
  onboardingCompletedAt DateTime?
  onboardingAnswersJson Json?     // Structured transcript of AI onboarding questions & answers
  saasWaitlistOptInAt   DateTime? // Populated when non-admin user opts into SaaS launch notification
  lastLoginAt           DateTime?
  createdAt             DateTime  @default(now())
  updatedAt             DateTime  @updatedAt

  settings              JarvisSettings?
  resumes               ResumeDocument[]
  personaRules          PersonaRule[]
  goals                 LifeGoal[]
  tasks                 JarvisTask[]

  @@index([role, status])
}
```

### Additive Foreign Keys on Existing Models

Add `userId String?` with `@relation(fields: [userId], references: [id], onDelete: SetNull)` and `@@index([userId])` to:

- `JarvisSettings` (`userId String? @unique`)
- `ResumeDocument`
- `PersonaRule`
- `LifeGoal`
- `JarvisTask`

**Backward Compatibility Invariant:** Keep `userId` nullable (`String?`) so all existing server services, tests, and single-tenant queries continue functioning seamlessly without breaking existing data. An idempotent seed/backfill helper (`ensureOwnerUserAndBackfill()`) links orphaned rows to the `ADMIN_EMAIL` `User` upon first owner login.

---

## 4. End-to-End Authentication, Gate & Waitlist Flows

### 4.1 Flow A: Initiate Google Login (`GET /api/auth/google/login`)

- Accepts optional query params:
  - `?includeWorkspace=1` (default `true` on `/admin/login` so Workspace permissions are requested in one consent screen).
  - `?prompt=select_account` (used when clicking "Switch Google Account" from the Coming Soon modal).
- Generates:
  - Cryptographically random `state` (32 bytes hex) and PKCE `code_verifier` + `code_challenge` (S256).
  - Stores `{ state, codeVerifier, includeWorkspace, createdAt }` inside an encrypted/signed short-lived HttpOnly cookie (`jarvis_oauth_state`, `maxAge: 600`, `sameSite: "lax"`).
- Builds Google OAuth 2.0 authorization URL (`https://accounts.google.com/o/oauth2/v2/auth`):
  - `client_id`, `redirect_uri` (`${origin}/api/auth/google/callback`), `response_type=code`, `access_type=offline`.
  - `prompt`: `"consent"` if no encrypted `google_refresh_token` exists yet (ensuring Google issues a refresh token), otherwise `"select_account"`.
  - Scopes:
    - Always: `openid email profile`
    - When `includeWorkspace=1`: `https://www.googleapis.com/auth/calendar`, `https://www.googleapis.com/auth/gmail.modify`, `https://www.googleapis.com/auth/tasks`, `https://www.googleapis.com/auth/drive.file`
  - **Hard Security Guard:** Assert `!scopes.includes("gmail.send")` before redirecting.

### 4.2 Flow B: OAuth Callback & `.env` Email Gate (`GET /api/auth/google/callback`)

1. **Validate State & PKCE:** Verify `query.state` matches `jarvis_oauth_state` cookie (`timingSafeEqual`) and clear `jarvis_oauth_state`. On mismatch or Google `error` param, redirect to `/admin/login?error=oauth_cancelled`.
2. **Exchange Code & Verify Identity:**
   - Exchange `code` + `code_verifier` at `https://oauth2.googleapis.com/token`.
   - Decode & verify `id_token` (or call `https://openidconnect.googleapis.com/v1/userinfo`) and confirm `email_verified === true`.
3. **Evaluate the `.env` Gate (`isAuthorizedAdminEmail(email)`):**
   - Normalize `email.trim().toLowerCase()`.
   - Parse `process.env.ADMIN_EMAIL` (supports single email or comma-separated list) normalized to lowercase.
   - **Case 1 — Authorized Admin (`isOwner === true`) OR `process.env.SAAS_MODE === "true"`:**
     - Upsert `User` (`email`, `name`, `avatarUrl`, `googleSub`, `role: isOwner ? "owner" : "member"`, `status: "active"`, `lastLoginAt: new Date()`).
     - If `isOwner`, run `ensureOwnerUserAndBackfill(user.id)` in `after()` to bind any legacy rows to `user.id`.
     - If `tokens.refresh_token` is returned, encrypt with AES-256-GCM and persist as `google_refresh_token` in `ProviderSecret` (and store `google_connected_email`), then prime Redis access token cache (`jarvis:google:access-token:v1`).
     - Issue 7-day HttpOnly HS256 JWT cookie `portfolio_admin_session` containing `{ userId: user.id, email: user.email, role: user.role, onboardingComplete: Boolean(user.onboardingCompletedAt) }`.
     - Redirect:
       - If `!user.onboardingCompletedAt` → `302 /admin/onboarding`
       - Else → `302 /admin/chat`
   - **Case 2 — Unauthorized Email (`isOwner === false` AND `SAAS_MODE !== "true"`):**
     - **CRITICAL:** Do NOT issue `portfolio_admin_session`. Clear any stale admin session cookie.
     - Upsert a non-privileged `User` record (`role: "waitlist"`, `status: "waitlist"`, `email`, `name`, `avatarUrl`, `googleSub`, `lastLoginAt: new Date()`), preserving any existing `saasWaitlistOptInAt`.
     - Issue a short-lived (`maxAge: 900`), scoped HttpOnly preview/waitlist token cookie (`jarvis_waitlist_ctx`) containing `{ userId: user.id, email: user.email, name: user.name, avatarUrl: user.avatarUrl }` so the Coming Soon popup can confirm their email and let them toggle launch notifications without spoofing.
     - Redirect: `302 /admin/login?notice=saas_coming_soon`

### 4.3 Flow C: "JARVIS SaaS Launching Soon" UI & Waitlist Confirmation (`/admin/login`)

When `/admin/login` detects `?notice=saas_coming_soon` and reads `jarvis_waitlist_ctx` server-side:

- Render a high-contrast monochrome Coming Soon Modal / Callout Card (`SaasComingSoonDialog.tsx`) displaying:
  - **Badge:** `PRIVATE PREVIEW • SAAS COMING SOON`
  - **User Pill:** Google avatar + verified email (`you@gmail.com`)
  - **Headline:** "JARVIS SaaS Is Launching Soon"
  - **Message:** "This Command Deck is currently restricted to the workspace owner. We are opening public multi-user accounts soon—your Google profile has been recorded under our early-access User registry so your workspace, resume sync, and AI assistant will be ready on launch."
  - **Interactive Actions:**
    - **"Notify Me & Reserve Early Access"** button → calls `POST /api/auth/waitlist/confirm` (verified via `jarvis_waitlist_ctx` cookie), sets `saasWaitlistOptInAt = new Date()` on their `User` record, and switches button state to **"Reserved for Launch"**.
    - **"Switch Google Account"** button → navigates to `/api/auth/google/login?prompt=select_account` so the owner can sign in with the right Google account if they clicked the wrong profile.
    - **"Return to Public Portfolio"** link → `/`.

---

## 5. AI-Guided First-Run Onboarding Wizard (`/admin/onboarding`)

### 5.1 Edge & Server Route Protection (`src/proxy.ts` + `requireAdminSession`)

- `src/proxy.ts` excludes `/api/auth/google/*` and `/api/auth/waitlist/*` from the admin cookie gate.
- For authenticated sessions (`portfolio_admin_session`):
  - If `session.onboardingComplete === false` and path starts with `/admin` (excluding `/admin/onboarding` and `/api/*`), `src/proxy.ts` redirects `302 /admin/onboarding`.
  - If `session.onboardingComplete === true` and user visits `/admin/onboarding` (unless `?rerun=1` is passed from `/admin/preferences`), redirect `302 /admin/chat`.

### 5.2 Three-Step Onboarding Experience

- **Step 1: Identity Verification & Multimodal Resume Ingestion**
  - **Header:** Greets user by Google first name, displays connected Google Workspace scopes badge (Calendar, Gmail Drafts, Tasks, Drive), and step progress (`01 / 03 — IDENTITY & RESUME`).
  - **Resume Uploader:**
    - Drag-and-drop PDF dropzone (≤ 8 MB) or **Import from Google Drive** (`GoogleDriveResumePicker` calling `GET /api/admin/google/drive/resumes` and `POST /api/admin/resume/from-drive`), reusing the `resume-service.ts` pipeline (`gemini-4-hydrogen` native PDF extraction + Backblaze B2 `resumes/` upload with DB fallback).
    - Displays an interactive structured preview card: Extracted Headline/Role, Top Skills, Experience Roles, and Key Projects.
  - **Primary CTA:** "Save Resume & Continue" → `POST /api/admin/onboarding/resume` (`action: "activate"`) marks `ResumeDocument.isActive = true`, embeds resume summary chunks into `KnowledgeEmbedding` (`sourceType: "resume"`, `userId`), updates `User.onboardingStep = 2`, and advances to Step 2.
  - **Secondary CTA:** "Skip Resume for Now" → `POST /api/admin/onboarding/resume` (`action: "skip"`) advances directly to Step 2 without blocking onboarding.

- **Step 2: Conversational AI Personality & Operating Calibration (5–7 Adaptive Questions)**
  - **Backend Endpoint:** `POST /api/admin/onboarding/interview`
    - Input: `{ turnIndex: number, history: OnboardingTurn[], resumeSummary?: string }`
    - Model: `gemini-4-hydrogen` (with automatic Groq `openai/gpt-oss-120b` fallback via `createRoutedChatModel()`).
  - **Behavior:** Generates one focused, context-aware question per step (5 core questions + up to 2 dynamic follow-ups if answers are ambiguous), tailored to the user's extracted resume role/stack when available, accompanied by 3–4 clickable quick-reply chips plus a free-text input box:
    - **Q1 — Assistant Name, Preferred Address & Style:** Allows customizing `assistantName` (`1–24` chars, presets or custom, persisted in `JarvisSettings.assistantName` via `0002_jarvis_assistant_name.py` and synced to `AssistantNameProvider`), `preferredAddress`, and communication style.
    - **Q2 — Primary 90-Day Focus:** "Looking at your background [in X], what is your #1 career, engineering, or financial goal over the next 90 days?"
    - **Q3 — Daily Rhythm & Check-ins:** "What hours do you usually start and wrap up work, and would you like a morning briefing or evening review?"
    - **Q4 — Proactivity & Autonomy:** "When tasks or goals stall for a few days, should I proactively nudge you or wait until you ask?"
    - **Q5 — Hard Boundaries & Pet Peeves:** "Are there any habits, phrasing, or actions you dislike in an AI assistant that I should strictly avoid?"
  - **Real-Time Structured Extraction:** Alongside each conversational next question, the LLM extracts structured patches into a preview state (`preferredAddress`, `personaRules[]`, `initialGoals[]`, `scheduleWindows[]`) shown live in a collapsible "Compiled Profile Preview" side panel.

- **Step 3: Profile Review & Command Deck Compilation**
  - Displays a clean monochrome summary of everything synthesized during onboarding:
    - Salutation & Voice Style (`JarvisSettings.preferredAddress`)
    - Active Resume Status (Version & skill count)
    - Generated `PersonaRule` Items (editable/removable before launch)
    - Initial `LifeGoal` & `ScheduleWindow` Entries (editable/removable before launch)
  - **Primary CTA:** "Compile Brain & Launch Command Deck" → calls `POST /api/admin/onboarding/complete`:
    - Persists `JarvisSettings`, `PersonaRule` rows (`userId`), `LifeGoal` rows (`userId`), and `ScheduleWindow` rows in a Neon transaction.
    - Saves full Q&A transcript to `User.onboardingAnswersJson` and sets `User.onboardingCompletedAt = new Date()`, `User.onboardingStep = 3`.
    - Re-signs `portfolio_admin_session` JWT with `onboardingComplete: true`.
    - Dispatches `self_trainer` (`dispatchJarvisJob("self_trainer")`) so `jarvis-master-dossier.md` and Redis `jarvis:hot:dossier:v1` immediately reflect the user's resume and personality rules.
    - Redirects to `/admin/chat?welcome=1` where JARVIS greets the user by their chosen `preferredAddress` with tailored `ActionChip` quick starters.

---

## 6. File & Route Map

### New & Updated Files

- `prisma/schema.prisma` + `prisma/migrations/20261208000000_google_sso_user_onboarding/migration.sql` — `User` model + nullable `userId` relations.
- `src/server/auth/user-service.ts` — `isAuthorizedAdminEmail()`, `upsertGoogleUser()`, `ensureOwnerUserAndBackfill()`, `signWaitlistContextCookie()`, `verifyWaitlistContextCookie()`.
- `src/server/auth/session.ts` — Extend `AdminSessionPayload` with `{ userId, email, role, onboardingComplete }` (keeping backward compatibility with existing session helpers).
- `src/app/api/auth/google/login/route.ts` — Google OAuth 2.0 + PKCE + unified Workspace scope initiator.
- `src/app/api/auth/google/callback/route.ts` — Token exchange, `.env` `ADMIN_EMAIL` gate, encrypted `google_refresh_token` save, waitlist `User` upsert, and onboarding/chat redirect.
- `src/app/api/auth/waitlist/confirm/route.ts` — Updates `saasWaitlistOptInAt` for non-admin waitlist `User` records.
- `src/app/admin/login/page.tsx` + `src/components/admin/SaasComingSoonDialog.tsx` — Google SSO login button, optional legacy password toggle (`ENABLE_LEGACY_PASSWORD_LOGIN`), and "JARVIS SaaS Launching Soon" popup/card.
- `src/app/api/admin/onboarding/resume/route.ts` — Step 1 resume activation (`activate`) and skip (`skip`) handler updating `User.onboardingStep = 2`.
- `src/components/admin/resume/google-drive-resume-picker.tsx` — Google Drive PDF / Google Doc selector (`GET /api/admin/google/drive/resumes` + `POST /api/admin/resume/from-drive`).
- `backend/alembic/versions/0002_jarvis_assistant_name.py` — Adds `JarvisSettings.assistantName` for customizable assistant identity.
- `infra/caddy/Caddyfile` — Routes `/api/auth/google/*`, `/api/auth/waitlist/*`, and `/api/admin/onboarding/*` to `web:3000` while proxying `/api/*` and `/ws/*` to FastAPI `api:8000`.
- `backend/app/services/state_snapshot.py` (`get_ui_state_summary()`) & `backend/app/api/life_os.py` — Serves canonical `StateSummaryPayload` on `GET /api/admin/state/summary` so post-onboarding `/admin/chat` (`CommandChatV9` + `ChatContextDrawer`) and `/admin` (`TodayClient` + `StatusChip`) hydrate without schema mismatches.
- `src/app/api/admin/onboarding/interview/route.ts` — Adaptive AI personality question generator & structured extractor.
- `src/app/api/admin/onboarding/complete/route.ts` — Atomic commit of onboarding profile, JWT refresh, and `self_trainer` dispatch.
- `src/app/admin/onboarding/page.tsx` + `src/components/admin/OnboardingWizard.tsx` — 3-step monochrome onboarding UI.
- `src/app/admin/preferences/page.tsx` — Add "Re-run AI Onboarding" action button linking to `/admin/onboarding?rerun=1`.
- `src/proxy.ts` — Allow `/api/auth/google/*` and `/api/auth/waitlist/*`; enforce `/admin/onboarding` redirect when `onboardingComplete === false`.

---

## 7. Phased Execution Milestones

- **Milestone 1 (Database & Auth Core):**
  - Update `prisma/schema.prisma` with `User` and nullable `userId` foreign keys; generate and apply Prisma migration.
  - Implement `src/server/auth/user-service.ts` and extend `src/server/auth/session.ts`.
  - Run `pnpm db:generate` and `pnpm typecheck`.
- **Milestone 2 (Google SSO Routes, `.env` Gate & Waitlist UI):**
  - Build `/api/auth/google/login`, `/api/auth/google/callback`, and `/api/auth/waitlist/confirm`.
  - Update `/admin/login` with "Continue with Google" and `SaasComingSoonDialog` for non-admin emails.
  - Update `src/proxy.ts` routing rules while preserving runner Bearer pass-through and `/api/inngest`.
- **Milestone 3 (AI-Guided Onboarding Wizard):**
  - Build `/api/admin/onboarding/interview` and `/api/admin/onboarding/complete`.
  - Build `/admin/onboarding` and `OnboardingWizard.tsx` (Step 1 Resume upload/sync, Step 2 Adaptive AI Q&A, Step 3 Review & Brain compilation).
  - Add "Re-run AI Onboarding" trigger in `/admin/preferences`.
- **Milestone 4 (Verification & Tests):**
  - Add unit/integration tests in `tests/jarvis-v11-google-sso-onboarding.test.ts` covering:
    - `ADMIN_EMAIL` gate (exact match, case-insensitivity, comma-separated list, unauthorized email rejection without session cookie).
    - Waitlist `User` upsert & `saasWaitlistOptInAt` confirmation without admin privileges.
    - `gmail.send` scope exclusion guard in OAuth URL builder.
    - JWT `onboardingComplete` redirect behavior in `src/proxy.ts`.
    - Onboarding completion atomic write (`PersonaRule`, `LifeGoal`, `JarvisSettings`, `onboardingCompletedAt`).
  - Verified with `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` (`327` unit tests / `82` suites), and `bash scripts/verify-backend.sh --check` (`35` backend tests + strict Ruff).

---

## 8. Security & Invariant Checklist

- **Zero Privilege Escalation for Waitlist Users:** Non-admin sign-ins create `User` rows with `role: "waitlist"` and `status: "waitlist"` and never receive `portfolio_admin_session`.
- **Draft-Only Gmail Guarantee:** Unified OAuth scopes include `gmail.modify` (or `gmail.readonly` + `gmail.compose`) and strictly forbid `gmail.send`.
- **Strict Monochrome Admin UI:** Both `/admin/login` (including `SaasComingSoonDialog`) and `/admin/onboarding` must adhere strictly to `src/app/globals.css` monochrome Admin Command Deck tokens.
- **External Runner & Cron Continuity:** `/api/jarvis/jobs/runner/*`, `/api/jarvis/browser/worker/*`, `/api/cron/jarvis`, `/api/inngest`, and `/api/telegram/webhook` remain unaffected by browser session redirects.
