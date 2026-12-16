# JARVIS v12 Milestone M4 Implementation Plan

> **Historical implementation note (v12, Dec 2026).** Current behavior is [system design §22](../../jarvis-system-design.md#22-current-product-how-every-feature-works).

1. **Task 1 — Schema, Composite Unique Indexes & Reversible RLS Migration:**
   - Update `prisma/schema.prisma` (`Tenant` model, `tenantId` on operational models, composite `@@unique([tenantId, ...])`, `AdminUser.tenantId`).
   - Create `backend/app/db/models/tenant.py` (`Tenant`), add `tenantId` + composite `UniqueConstraint`s to `cms.py`, `jarvis.py`, `life_os.py`, `v11.py`.
   - Create `backend/alembic/versions/0005_jarvis_v12_m4_multitenant_rls.py` (with full `upgrade` + `downgrade`, backfill `'default'`, `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` policies).
2. **Task 2 — Tenant Context, HKDF Envelope Encryption & Namespace Isolation:**
   - Add `saas_mode`, `stripe_*`, `razorpay_*` to `backend/app/core/config.py`.
   - Update `backend/app/core/security.py` with `tenant_id` on `AdminSessionPayload` and HKDF-SHA256 per-tenant `derive_tenant_dek()`.
   - Update `backend/app/core/auth.py` (`require_tenant_context`), `backend/app/core/utils.py` (`tenant_redis_key`), `backend/app/db/session.py` (`set_config('app.current_tenant_id', ...)`), `backend/app/services/secrets.py`, `backend/app/services/state_snapshot.py`, `backend/app/obsidian/vault_service.py`, `backend/app/services/b2_storage.py`, `backend/app/rag/hybrid_retriever.py`.
   - Update Next.js session/auth/bridge (`src/lib/auth.ts`, `src/lib/fastapi-bridge.ts`, `src/server/jarvis/life-os/api-helpers.ts`) to propagate `tenantId` and validate reserved slugs.
3. **Task 3 — Entitlement Guards, Browser Metering & Background Tenant Loops:**
   - Create `backend/app/services/entitlements.py` (`check_tenant_entitlement`, `record_browser_minutes`, `is_valid_tenant_slug`, `RESERVED_SLUGS`).
   - Enforce entitlements & per-tenant context directory / concurrent session caps in `backend/app/browser/session_manager.py`, `backend/app/browser/local_runner.py`, and `backend/app/api/brain_jobs_browser.py` (`/ws/browser/{session_id}` tenant ownership check).
   - Update `backend/app/jobs/worker.py` background tasks to iterate across active tenants.
4. **Task 4 — Stripe + Razorpay Billing APIs, Webhooks & Monochrome Settings UI:**
   - Create `backend/app/services/billing.py` and `backend/app/api/billing.py` (`GET /api/billing/status`, `POST /api/billing/checkout`, `POST /api/billing/webhook` with raw-body HMAC + 7d Redis event dedupe + downgrade handling).
   - Register `billing_router` in `backend/app/main.py`.
   - Create Next.js proxy routes `src/app/api/billing/checkout/route.ts`, `src/app/api/billing/webhook/route.ts`, `src/app/api/billing/status/route.ts` and monochrome `BillingPanel.tsx` in `/admin/settings`.
5. **Task 5 — Comprehensive M4 Tests & Full CI Verification:**
   - `backend/tests/test_m4_multitenant_billing.py` (cross-tenant isolation, HKDF isolation, Starter Docker block, Stripe/Razorpay raw-body HMAC + Redis dedupe + downgrade, SSRF blocklist).
   - `tests/jarvis-v12-m4-multitenant-billing.test.ts` (Prisma schema, Alembic 0005, reserved slug blocklist, monochrome UI check, Next.js billing routes).
   - Run `verify-backend.sh --check`, `pnpm typecheck`, `pnpm format:check`, `pnpm lint`, `pnpm test`, `pnpm test:evals`.
