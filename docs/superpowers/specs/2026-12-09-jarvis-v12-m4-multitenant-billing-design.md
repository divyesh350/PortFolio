# JARVIS v12 Milestone M4 — Multi-Tenant SaaS Isolation & Billing Design

> **Historical implementation note (v12, Dec 2026).** Current behavior is [system design §22](../../jarvis-system-design.md#22-current-product-how-every-feature-works).

**Date:** 2026-12-09  
**Milestone:** M4 (`SAAS_MODE`, `Tenant`, PostgreSQL RLS, Envelope Encryption, Namespace Isolation, Entitlements, Stripe + Razorpay Billing)

## 1. Tenant Model, Composite Constraints & PostgreSQL RLS

- **`Tenant` Table:**
  - `id` (CUID/String PK; `"default"` seeded for single-owner backward compatibility)
  - `slug` (Unique, validated against reserved words: `admin`, `api`, `login`, `onboarding`, `pricing`, `billing`, `u`, `auth`, `static`, `public`, `health`, `ws`)
  - `planTier` (`"starter"` | `"pro"` | `"ultra"`, default `"starter"`)
  - `billingStatus` (`"trialing"` | `"active"` | `"past_due"` | `"canceled"`, default `"trialing"`)
  - `stripeCustomerId` (Unique nullable), `razorpayCustomerId` (Unique nullable)
  - `aiKeyMode` (`"byok"` | `"managed"`, default `"byok"`)
  - `browserMinutesUsed` (Int, default `0`), `browserMinutesCap` (Int, default `0` for `starter`, `900` for `pro`, `180` for `ultra` — or daily/monthly metered caps)
  - `onboardingStage` (Int `1..5`), `onboardingCompletedAt` (DateTime nullable)
  - `createdAt`, `updatedAt`
- **`AdminUser` / `User` ↔ `Tenant` Linkage:**
  - `AdminUser.tenantId` links each authenticated operator to their `Tenant.id` (defaults to `"default"`).
  - Public routes (`GET /api/resume`, `POST /api/public/ask`) resolve `"default"` when `SAAS_MODE=false`.
- **Operational Tables & Composite Unique Constraints:**
  - Add non-nullable `tenantId` (default `"default"`) + index on all operational tables (`AdminUser`, `JarvisSettings`, `OnboardingDraft`, `ProviderSecret`, `JarvisMessage`, `JarvisProposal`, `JarvisTask`, `TaskSubtask`, `LifeArea`, `LifeGoal`, `WorkspaceProject`, `HabitDefinition`, `HabitLog`, `FinanceBudget`, `RecurringCommitment`, `FinanceEntry`, `ScheduleWindow`, `Reminder`, `JarvisNotification`, `BriefingDispatch`, `JobApplication`, `CandidateApplyProfile`, `ResumeDocument`, `KnowledgeEmbedding`, `PersonaConfig`, `PersonaRule`, `AgentFeedback`, `BrowserSession`, `BrowserSiteConfig`, `BrowserProviderConfig`, `SiteConnection`, `SessionVaultEntry`, `ObsidianNoteIndex`, `LlmUsageLog`, `LlmUsageDailySummary`, `TurnFailure`, `TrainingArtifact`, `CronRunLog`).
  - Convert single-column unique constraints to composite `(tenantId, ...)`:
    - `ProviderSecret(tenantId, provider)`
    - `HabitDefinition(tenantId, name)`
    - `ScheduleWindow(tenantId, name)`
    - `FinanceBudget(tenantId, category)`
    - `ResumeDocument(tenantId, version)`
    - `PersonaConfig(tenantId, version)`
    - `TrainingArtifact(tenantId, version)`
    - `JobApplication(tenantId, urlHash)`
    - `JarvisNotification(tenantId, dedupeKey)`
    - `LlmUsageDailySummary(tenantId, dateIst, provider, model, surface)`
    - `ObsidianNoteIndex(tenantId, relativePath)`
    - `BrowserSiteConfig(tenantId, site)`
    - `BrowserProviderConfig(tenantId, provider)`
    - `SiteConnection(tenantId, domain)`
    - `SessionVaultEntry(tenantId, domain, accountLabel)`
    - `JarvisSettings(tenantId)` and `CandidateApplyProfile(tenantId)`
- **RLS Defense-in-Depth:**
  - Reversible Alembic migration `0005_jarvis_v12_m4_multitenant_rls.py` enables `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` and creates tenant-isolation policies keyed on `COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), 'default') = "tenantId"`.
  - `get_db_session()` executes `SELECT set_config('app.current_tenant_id', :tid, true)` inside the session transaction, and application queries also include explicit `.where(Model.tenantId == tenant_id)` / Prisma `where: { tenantId }`.

## 2. Scoped Infrastructure, Envelope Encryption & Background Worker Loops

- **`SAAS_MODE` Feature Flag:** `Settings.saas_mode` (`SAAS_MODE=false` default) preserves single-owner behavior while `SAAS_MODE=true` provisions an isolated `Tenant` on Google SSO and embeds `tenantId` in `AdminSessionPayload` JWT.
- **Per-Tenant HKDF Envelope Encryption:** `DEK = HKDF-SHA256(AUTH_SECRET, salt=b"jarvis-v12-tenant-dek", info=tenant_id.encode())`. Legacy `"default"` fallback decrypts pre-M4 SHA-256 secrets when `tenant_id == "default"`, never under another tenant.
- **Namespace Scoping:**
  - Redis: `tenant_redis_key(tenant_id, key)` -> `t:{tenantId}:{key}`
  - Obsidian: `/vault/tenants/{tenantId}/...`
  - Backblaze B2: `tenants/{tenantId}/...`
- **Background Jobs:** `job_scout`, `memory_compactor`, `self_trainer`, `briefing_dispatcher`, and `google_tasks_sync` iterate over active tenants and bind `tenant_id` context per iteration.

## 3. Tier Entitlements, Browser Metering & SSRF Pool

- **`check_tenant_entitlement(tenant, capability)`:**
  - `starter`: BYOK required, 1 resume sync, 500 Brain chunks, **Docker Browser blocked** (returns structured `upgrade_required` error/card with external launch option).
  - `pro`: BYOK, 30 mins/day Docker Browser (1 concurrent session).
  - `ultra`: Managed AI Pool or BYOK override, 180 mins/mo Browser (2 concurrent sessions).
- **Browser Metering & SSRF:** Track `browserMinutesUsed` vs `browserMinutesCap` (80% warning, 100% auto-pause), isolate Playwright `BrowserContext` directories per tenant (`/tmp/jarvis-browser/{tenantId}/{sessionId}`), and enforce SSRF blocklist (`localhost`, `127.0.0.1`, `169.254.169.254`, RFC1918, `api`, `postgres`, `redis`, `obsidian`) at pre-flight and inside `page.route()`.

## 4. Stripe & Razorpay Checkout + Webhooks

- `POST /api/billing/checkout`: Creates Stripe Checkout Session (global) or Razorpay Subscription/Order (India UPI/cards) for `pro`, `ultra`, or `$9` Managed AI Overflow.
- `POST /api/billing/webhook`:
  - Verifies `Stripe-Signature` or `X-Razorpay-Signature` HMAC against exact raw request body bytes (`await request.body()`).
  - Deduplicates event IDs in Redis (`billing:webhook:evt:{eventId}`, 7d TTL).
  - Handles upgrades/activations and downgrades (`customer.subscription.deleted`, `subscription.halted`, `subscription.cancelled` -> `planTier = "starter"`, `browserMinutesCap = 0`, `billingStatus = "canceled"`).
- Monochrome `BillingPanel` inside `/admin/settings`.

## 5. Verification Gate

- Cross-tenant isolation tests (Tenant A vs Tenant B): `/api/admin/state/summary`, pgvector RAG search, Obsidian vault indexing, Redis hot cache, HKDF decryption, and `/ws/browser/{session_id}` return 403/404 and zero cross-tenant bytes.
- Entitlement & billing webhook tests: Starter blocked from Docker browser; raw-body HMAC + Redis dedupe + upgrade/downgrade state transitions.
- SSRF test confirming `http://api:8000` and `http://169.254.169.254/latest/meta-data` are blocked.
