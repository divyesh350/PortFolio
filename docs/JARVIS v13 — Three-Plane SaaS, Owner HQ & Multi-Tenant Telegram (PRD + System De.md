# JARVIS v13 — Three-Plane SaaS, Owner HQ & Multi-Tenant Telegram

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

_PRD + System Design • Baseline: JARVIS v12 (M1–M5) • **Status: Shipped** (planes 1–3, `owner_api`, Telegram MT, migrations `0006`–`0010`) • **Successors:** [jarvis-v14-agentic-os-prd.md](./jarvis-v14-agentic-os-prd.md) (dual-plane Command Center), [jarvis-v15-flagship-os-prd.md](./jarvis-v15-flagship-os-prd.md) (flagship voice/HUD/wiki)_

> **Operational addendum (Dec 2026 — two public hostnames):** Production no longer uses a **third** DNS name (`hq.mezudion.com`) for Owner HQ. **`PUBLIC_HOST` and `HQ_HOST` both point to `divyesh.mezudion.com`** (portfolio + owner `/admin` + `/hq` + `/api/owner/*`); **`APP_HOST` is `jarvis.mezudion.com`** for tenants only. Trust boundaries (`api:8000` vs `owner_api:8001`) are unchanged. Canonical ops: [two-host-production-layout.md](./two-host-production-layout.md).

---

## 0. How to read this document

This plan takes your brainstorm (three planes, Owner HQ, one official Telegram bot) and does three things: it **keeps what is right**, **corrects what is risky**, and **fills what is missing** so you can actually operate this as a business as a solo founder. Section 1 is the executive verdict. Section 2 lists the changes I made to your proposal and why. Sections 3–14 are the implementation-ready spec. Section 15 onward covers roadmap, risks, metrics and the decisions I need from you.

---

## 1. Executive verdict (direct feedback)

**What you got right**

- Splitting Public / SaaS App / Owner HQ is the correct move. Today `/admin/*`, `ProviderSecret`, Cloudflare Access and the Portfolio CMS share one trust boundary; that cannot survive paying customers.
- A single official Telegram bot with pairing removes the biggest onboarding friction (BotFather, tokens, webhooks).
- A separate `PlatformSecret` vault for Stripe/Razorpay/Telegram keys is mandatory, not optional.
- Privacy-first owner telemetry with consented support access is the right trust posture.

**Where the plan is weak or risky (unvarnished)**

1. **Path-split on one origin is not real isolation.** `/app/*` and `/owner/*` on the same origin share cookies scope, CSP and XSS blast radius. Your tenant app renders user-controlled Markdown, a live browser canvas and Obsidian notes — that is exactly where XSS appears. One XSS in the app must never be able to call an owner endpoint. **Use separate hostnames with host-only `__Host-` cookies.**
2. **A static, long-lived Telegram "Unique Link ID" is a bearer password.** Anyone who sees it (screenshot, shoulder-surf, support chat) and pastes it into their own Telegram takes over that tenant's JARVIS — including approvals. Pairing must be **short-lived, single-use, hashed at rest, and confirmed in the web app**.
3. **Putting your personal OS inside Owner HQ enlarges the highest-privilege origin.** Chat, markdown rendering and the browser dock do not belong on the origin that holds Stripe keys. HQ should _link out_ to your personal workspace on the app origin (same SSO, different cookie).
4. **Owner commands over Telegram make your phone a root key.** If your Telegram account is compromised, `/hq` + `[Grant Pro]` + `/broadcast` become attacker tools. Owner Telegram must be **read-mostly, with step-up for anything destructive**.
5. **The single self-hosted box is the real scaling cliff.** The 1 GB Postgres cap, one concurrent Docker browser (<80% RAM), a shared Indian IP for job-site automation, and global (not per-tenant) provider cooldowns all assume one user. Multi-tenant needs per-tenant quotas, a separate browser fleet, and a defined migration trigger off the 1 GB cap.
6. **One `AUTH_SECRET` currently signs JWTs _and_ derives encryption keys.** Different cookie names and `aud` claims do not help if the same secret signs both. Owner and tenant tokens need **different keys**, and encryption roots must be separate from session signing.
7. **Compulsory 5-stage BYOK onboarding will crush conversion.** Users must feel value before they paste API keys.
8. **Gmail scopes will gate your public launch.** As far as I know, `gmail.modify` and Drive scopes are Google "restricted" scopes requiring OAuth app verification and a third-party security assessment before you can serve the public. Verify this against Google's current policy now; it can dominate your timeline.
9. **Legal exposure of auto-apply on job boards for paying customers** (account bans, ToS, shared IP reputation) is a business risk, not just a technical one.

---

## 2. Change log vs. your proposal

| #   | Your proposal                                                       | Recommendation                                                                                               | Reason                                                                                                  |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 1   | Single domain, path split (or subdomains, undecided)                | **Separate hostnames, ideally a dedicated product domain**                                                   | Origin isolation; `mezudion.com` hosts agency/client sites → subdomain-takeover and cookie-tossing risk |
| 2   | Owner HQ embeds My OS + Portfolio CMS                               | **HQ hosts SaaS HQ + Portfolio CMS only; "Open My OS" links to app origin**                                  | Keep the privileged origin minimal                                                                      |
| 3   | `jarvis_owner_session` / `jarvis_user_session` with different `aud` | Different **signing keys**, `__Host-` cookies, server-side session table for revocation                      | Aud-only separation fails if one key leaks                                                              |
| 4   | Static `linkCode` + Rotate button                                   | **Ephemeral one-time codes (10 min), hashed, web-side confirmation**                                         | Prevent takeover via leaked code                                                                        |
| 5   | Owner `/hq` commands incl. grant/suspend/broadcast                  | **Read-only by default; mutations need step-up (web confirm link or passkey)**                               | Telegram compromise ≠ platform compromise                                                               |
| 6   | Owner sees metrics; consented support access                        | Keep, but **enforce in the database** with a restricted `owner_ops` DB role, not just UI hiding              | UI-only privacy is a bug away from a breach                                                             |
| 7   | Both Stripe and Razorpay at launch                                  | **Launch with Razorpay (INR/UPI) first; Stripe second**                                                      | Halves billing surface for an India-first ICP                                                           |
| 8   | Open vs Waitlist toggle                                             | **Three modes + capacity gate** (closed / invite / open), auto-close at capacity                             | Protects the 1 GB DB and browser fleet                                                                  |
| 9   | BYOK Telegram bot later                                             | **Defer past GA**                                                                                            | Per-bot secrets/webhooks multiply support and risk                                                      |
| 10  | 5-stage compulsory BYOK onboarding                                  | **Progressive onboarding with capped managed trial**                                                         | Activation before friction                                                                              |
| 11  | Per-user dashboards                                                 | Add **feature flags / kill switches, audit log, capacity gates, cost-per-tenant**                            | Solo operator needs levers, not just charts                                                             |
| 12  | (not covered)                                                       | Add **compliance, DPDP/data export/crypto-shredding, Google verification, incident runbooks, backup drills** | Required to charge money legitimately                                                                   |

---

## 3. Product definition

### 3.1 Vision and positioning

JARVIS OS is a **personal AI operating system for working professionals in India** (career automation, Life OS: tasks, habits, money, schedules; reachable on web, voice and Telegram). The founder's portfolio is a separate proof-of-craft asset, not part of the product surface.

### 3.2 Personas

| Persona                                | Goal                                                     | Plane             |
| -------------------------------------- | -------------------------------------------------------- | ----------------- |
| **Visitor / Recruiter**                | See portfolio, ask Recruiter AI, view `/u/slug`          | Public            |
| **Tenant User (Starter/Pro/Ultra)**    | Run daily life + career on JARVIS                        | SaaS App          |
| **Founder-Owner (you)**                | Operate the business, billing, fleet, support, portfolio | Owner HQ          |
| **Support grantee (you, temporarily)** | Debug one user's issue with their consent                | Owner HQ (scoped) |

### 3.3 Jobs-to-be-done and activation

- **Core JTBD:** "Tell me what matters today and get it done without me opening five apps."
- **Activation moment (north-star leading indicator):** within 10 minutes of signup the user receives a useful JARVIS briefing **on Telegram** and completes one assisted action (task, habit, calendar).
- **North-star metric:** _Weekly Active Workspaces with ≥3 JARVIS-completed actions._

### 3.4 Packaging (assumptions to validate with a price test)

|                         | Starter                                                         | Pro                                | Ultra                       |
| ----------------------- | --------------------------------------------------------------- | ---------------------------------- | --------------------------- |
| Price (illustrative)    | Free                                                            | ₹999/mo                            | \~$49 / ₹2,999+/mo          |
| AI                      | Managed trial credits (capped, one-time) then **BYOK required** | BYOK; small monthly managed top-up | BYOK **or** Managed Credits |
| Browser minutes         | 0 (demo only)                                                   | Capped monthly                     | Higher cap                  |
| Telegram                | Yes                                                             | Yes                                | Yes + priority queue        |
| Storage (DB+vectors+B2) | Small cap                                                       | Medium                             | Large                       |
| `/u/slug` Recruiter AI  | Off or tiny daily cap                                           | On                                 | On, higher cap              |

**Unit-economics rule:** managed-credit COGS per tenant ≤ 35% of that tier's net ARPU after payment-gateway fees and GST. Starter must be _near-zero marginal cost_ (no managed browser, no managed TTS). Free tiers are the most common way solo SaaS bleeds money; every free resource needs a hard cap.

---

## 4. Three-plane architecture

### 4.1 Hostnames and origins

**Recommended (target):** a dedicated product registrable domain (call it `product.tld` here) so the SaaS and HQ are not same-site with agency/client properties.

| Plane                                     | Host                       | Auth                                                  | Cloudflare Access                            |
| ----------------------------------------- | -------------------------- | ----------------------------------------------------- | -------------------------------------------- |
| Portfolio                                 | `divyesh.mezudion.com`     | none                                                  | none                                         |
| Marketing / pricing / legal / `/u/[slug]` | `product.tld` (apex/`www`) | none; **no cookies set on this origin**               | none                                         |
| SaaS App                                  | `app.product.tld`          | Google SSO → `__Host-jv_t`                            | **none** (public product), WAF + rate limits |
| Owner HQ                                  | `hq.product.tld`           | Access + Google SSO + passkey step-up → `__Host-jv_o` | **Required**, email-locked, 8h session       |

**Fallback until the domain is bought:** `jarvis.`, `app.`, `hq.` under `mezudion.com` with host-only cookies. Note: Cloudflare Universal SSL covers one subdomain level only; avoid `app.jarvis.mezudion.com` unless you buy advanced certificates. Audit all `*.mezudion.com` DNS for dangling records before launch.

**Public profiles on the marketing origin:** `/u/[slug]` is user-generated content. Serving it from the cookie-less marketing origin with a strict CSP means a malicious profile cannot touch any session.

### 4.2 Deployables

```
monorepo (pnpm workspaces + uv)
├─ apps/web          Next.js 16, three route groups, host-gated by middleware
│   ├─ (public)      portfolio, marketing, /u/[slug]
│   ├─ (app)         tenant workspace  → host app.*
│   └─ (hq)          owner control plane → host hq.*
├─ backend/
│   ├─ app_api       FastAPI  :8000  routers: /api/app, /api/public, /api/webhooks
│   ├─ owner_api     FastAPI  :8001  routers: /api/owner  (separate process, never routed from app.* host)
│   └─ worker        ARQ (tenant jobs) + ops-worker (platform jobs)
└─ packages/         shared types, UI kit, auth lib, tenant-context lib
```

- **Phase 1:** one Next.js container, host-based middleware rejects any route group on the wrong host (404, not 403). **Phase 2:** split into three builds once traffic or team requires.
- `owner_api` is a **separate process on a separate internal port**, reachable only via the `hq.*` Caddy site block. A bug in the tenant router tree cannot expose it because it is not mounted there.
- Caddy enforces host→upstream mapping; unknown hosts get no route.

### 4.3 Identity, sessions and token design

| Property   | Tenant session                                               | Owner session                                                                                                        |
| ---------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Cookie     | `__Host-jv_t` (Secure, HttpOnly, SameSite=Lax, Path=/)       | `__Host-jv_o` (SameSite=Strict)                                                                                      |
| Signing    | EdDSA/HS256 with **`TENANT_JWT_KEY`**                        | EdDSA with **`OWNER_JWT_KEY`** (different secret, different `kid` space)                                             |
| Claims     | `sub, tenantId, role:user, sid, aud:tenant, onboardingStage` | `sub, role:owner, sid, aud:owner, amr:[google,cf_access,webauthn]`                                                   |
| TTL        | 7d sliding, 30d absolute, rotate refresh                     | **8h absolute**, no sliding                                                                                          |
| Revocation | `Session` table + Redis `sid` deny-list; instant logout-all  | same, plus kill-all from Telegram/web                                                                                |
| Step-up    | none                                                         | **WebAuthn passkey** required for: billing keys, plan override, suspend, broadcast, support-grant view, key rotation |

Additional rules:

- `ADMIN_EMAIL` env check is replaced by a `PlatformAdmin` table (email, passkeys, status). Env remains only as bootstrap-once.
- Verify the `Cf-Access-Jwt-Assertion` JWT (team domain, `aud`, signature) **at the origin** as well; do not trust the header's presence.
- CSRF: `Origin`/`Sec-Fetch-Site` check on every mutating request + SameSite cookies; WebSocket upgrade (`/ws/browser`) validates `Origin` and a one-time ticket minted by an authenticated REST call.
- Cookie and JWT secrets live in Docker secrets (files), not plain env, and are rotated with overlapping `kid`s.

### 4.4 Tenant context and database access

- Tenant requests set `SELECT set_config('app.current_tenant_id', :id, **true**)` — **transaction-local only**. Session-level settings leak across pooled connections; this is the classic multi-tenant RLS bug. If PgBouncer is added, use transaction pooling and keep this rule.
- Three DB roles:
  - `jarvis_app` — NOBYPASSRLS, not table owner; used by tenant API/worker.
  - `jarvis_owner_ops` — **no access to content tables** (chat, finance, brain, tasks…). Only `SELECT` on telemetry/aggregate tables and views plus controlled `UPDATE` on `Tenant.status/plan_override/limits`. Cannot decrypt tenant secrets.
  - `jarvis_migrator` — DDL only, used by init containers.
- **Owner privacy is therefore enforced by Postgres, not by UI hiding.**
- Support access = a `SupportGrant` row (tenant-created, scope, expiry ≤ 24h). Only while a grant is active does an `owner_support_view` (redacted traces, error contexts, settings shape — never BYOK plaintext, never finance amounts) return rows for that tenant. Every read writes `OwnerAuditLog`.
- Platform tables (`PlatformSecret`, `PlatformAdmin`, `PlatformSetting`, `OwnerAuditLog`, portfolio CMS) have **no `tenantId`** and no `jarvis_app` grants.

---

## 5. Owner HQ (`hq.*`) — functional spec

### 5.1 Navigation

`Overview • Tenants • Billing & Revenue • Fleet (Browsers) • Telegram • Platform Settings • Flags & Kill Switches • Audit Log • Portfolio CMS • Open My OS ↗`

### 5.2 Modules

**Overview.** Total / active-today tenants, MRR (INR + USD), trial→paid, churn, DB MB of 1,024, B2 GB, running browsers, queue depth, worker heartbeat, error rate, LLM cost today vs. revenue today, top 5 cost tenants.

**Tenants (`/tenants`, `/tenants/[id]`).**

- List filters: stage, tier, status, last active, cost percentile, errors.
- Inspector (telemetry only): onboarding stage, tier + gateway status, 7/30-day calls/tokens split BYOK vs Managed, error rate and sanitized `TurnFailure` codes, browser minutes used/cap, storage (PG rows, vectors, B2, vault), Google/Telegram linked flags, support-grant state.
- Actions (all audited, passkey step-up where marked ★): approve/reject waitlist, resend invite, **suspend/unsuspend ★**, **override plan ★**, add bonus browser minutes/credits ★, reset onboarding, reset model cooldowns, force-release stuck lock, **kill browser session**, trigger storage prune, unlink Telegram, start data export, **delete tenant ★** (see §12).

**Billing & Revenue.** Subscriptions by gateway/status, failed payments (dunning queue), refunds, webhook delivery log with replay, revenue by tier, GST invoice register, "Billing Setup" cards (§7).

**Fleet.** Live Docker Chromium sessions: tenant, domain, age, RAM, minutes used; kill, drain-node, pause-new-sessions; per-node RAM/CPU; queue of waiting sessions.

**Telegram.** Platform bot token card, webhook registration/health (`getWebhookInfo`: pending count, last error), founder alert toggles, link statistics, abuse blocklist.

**Flags & Kill Switches** (instant, Redis-backed with DB source of truth): `signups_mode`, `browser_enabled`, `managed_ai_enabled`, `telegram_enabled`, `public_recruiter_ai_enabled`, `billing_checkout_enabled`, `read_only_mode` (maintenance), per-tenant overrides. **This is your most valuable solo-founder tool.**

**Audit Log.** Append-only, hash-chained (`prev_hash`), searchable, exportable; inserted by a role with INSERT-only rights.

**Portfolio CMS.** Projects, Experience, Skills, Resume Auto-Sync for `/` — moved to platform-scoped tables so portfolio resumes never mix with a tenant's Career OS resume (today both use `ResumeDocument`).

**Open My OS ↗.** Link to `app.*`. You sign in as a normal tenant (your own tenant, `plan_override: ultra`). Testing as a customer in another tab works because cookies are separate.

---

## 6. SaaS App (`app.*`) — functional spec

### 6.1 Routes

`/login • /onboarding • /today • /chat • /workspace (goals, tasks, habits, money, career) • /brain • /automations • /connections (Google, Telegram, browser logins) • /keys (BYOK) • /preferences • /billing • /profile (public slug, Recruiter AI) • /privacy (export, delete, support access)`

Removed from the tenant surface forever: Portfolio CMS, SaaS metrics, merchant keys, platform bot settings, other tenants' anything.

### 6.2 Progressive onboarding (replaces the compulsory 5-stage BYOK wall)

Principle: **value first, friction later.** The original five stages stay, but are reordered, made skippable where safe, and gated by what the user actually needs.

| Step | What the user does                                                                              | Why / guardrail                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1    | Google SSO (Turnstile on the sign-in page)                                                      | Identity, `Tenant` provisioned in `pending` or `active` per signup mode                                    |
| 2    | Name the assistant, confirm timezone, **link Telegram** (code + confirm)                        | Fastest route to the aha moment; sets timezone for briefings                                               |
| 3    | First briefing delivered on Telegram using **managed trial credits**                            | Value before keys. Trial is capped (e.g. \~40 messages, 0 browser minutes, cheapest write-safe model path) |
| 4    | Optional: import resume (PDF/Drive), connect Calendar                                           | Unlocks Career OS; Calendar scope is lower-risk than Gmail                                                 |
| 5    | Conversational Life OS blueprint (goals, schedule, habits, loans) via `goal_blueprint` proposal | Existing Goal Architect; user approves before any write                                                    |
| 6    | At \~80% of trial credits: **BYOK key wizard** (live-verified, with micro-guides) or upgrade    | Friction appears only when the user already sees value                                                     |

The 7-row Behavior Preferences Matrix ships with safe defaults (approvals required for anything external) and moves to Preferences; it is no longer a blocking step.

### 6.3 Abuse controls for free trials

- One trial per Google account; disposable-email and new-account heuristics; Cloudflare Turnstile on sign-in and on public Recruiter AI.
- Trial cannot use browser, TTS, or `/u/slug` publishing; trial tenants have a hard storage cap and a hard daily message cap.
- Per-IP and per-account signup velocity limits; automatic switch to `invite` mode if signups exceed a configurable hourly threshold.

---

## 7. Platform billing, secrets and entitlements

### 7.1 `PlatformSecret` vault (owner-only, outside tenant RLS)

| Group                     | Keys                                                                                                            | Notes                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Razorpay (launch gateway) | `razorpay_key_id`, `razorpay_key_secret`, `razorpay_webhook_secret`, `razorpay_plan_pro`, `razorpay_plan_ultra` | Test/Live badge; read-only probe on save                                |
| Stripe (phase 2)          | `stripe_secret_key`, `stripe_publishable_key`, `stripe_webhook_secret`, price ids                               | Restricted API key with minimum scopes, never the root secret key       |
| Platform Telegram         | `platform_telegram_bot_token`, `platform_telegram_webhook_secret`, bot username                                 | One-click `setWebhook` with `allowed_updates=[message, callback_query]` |
| Managed AI pool           | Gemini/Groq/Mistral/NIM/Cloudflare keys, managed browser provider keys                                          | Used only for entitled tenants; spend capped (7.5)                      |

**Cryptography.** Introduce a dedicated `PLATFORM_KEK` (Docker secret file), distinct from session-signing keys and from the tenant HKDF root. Envelope encryption: random DEK per secret, wrapped by the KEK, `key_version` column, scheduled rotation job (re-wrap, no downtime). Responses return `source`, `lastFour`, `updatedAt` only. Precedence stays DB > `.env`, so rotation needs no container rebuild. Every create/update/read-for-use writes `OwnerAuditLog`.

### 7.2 Subscription state machine

```
trialing → active → past_due (7-day grace, dunning via email + Telegram)
                      → restricted (read-only: no managed AI, no browser, no new automations)
                      → canceled (30-day retention, export available)
                      → deletion_scheduled → deleted (crypto-shred, §12)
```

Single function `get_entitlements(tenant)` combines `Subscription`, `plan_override`, bonus grants and kill-switch flags. Cached 60 s in Redis (`t:{id}:ent`), invalidated on any billing event. The client never decides entitlement; every browser start, managed LLM call and storage write checks it server-side.

### 7.3 Webhook handling (both gateways)

1. Verify HMAC over the **raw body** (Stripe also enforces timestamp tolerance); reject on mismatch before parsing.
2. Insert `BillingEvent(provider, provider_event_id UNIQUE, payload_hash)`; duplicate → 200 and stop (plus 7-day Redis fast-path).
3. Return 2xx within \~200 ms; process in ARQ.
4. Handle out-of-order events by comparing the gateway object's version/`created` time to the stored subscription version.
5. Nightly **reconciliation job** pulls subscription state from each gateway and diffs against local state; mismatches page you.
6. HQ shows webhook delivery log with one-click replay (step-up required).

### 7.4 India-specific commercial items (confirm with a CA before launch)

- GST registration, GSTIN capture for business buyers, sequential tax-invoice numbering, correct SAC code and rate, invoice PDF per payment.
- Razorpay Subscriptions with UPI AutoPay / card mandates; check current RBI e-mandate and additional-factor-of-authentication thresholds for recurring payments.
- Refund policy, cancellation flow, and chargeback evidence process documented before the first paying user.
- Stripe added later for international customers (with tax handling decided up front).

### 7.5 Managed credits ledger and cost circuit breakers

- `CreditLedger` is append-only (`grant`, `reserve`, `settle`, `expire`, `refund`). A call **reserves** an estimate before running and **settles** with actual tokens; zero balance hard-stops managed usage.
- Per-tenant daily managed-spend cap and per-tier monthly cap; **platform-wide daily spend breaker** that flips `managed_ai_enabled=false` when a threshold is crossed and alerts you.
- **Quota namespacing fix (important):** today `cooldown:<provider>:<model>` and quota counters are global. In multi-tenant mode a tenant's BYOK 429 must not cool down everyone. BYOK usage uses `t:{tenantId}:cooldown:*` and `t:{tenantId}:quota:*`; the managed pool uses platform-level keys with **weighted fair queuing** (per-tenant concurrency of 1–3 in-flight LLM calls) so one noisy tenant cannot starve the rest.

---

## 8. Multi-tenant Telegram (one official bot)

### 8.1 Webhook pipeline

```
Telegram → Cloudflare → Caddy → POST /api/webhooks/telegram (app_api)
  1. constant-time check of X-Telegram-Bot-Api-Secret-Token (PlatformSecret)
  2. SETNX tg:upd:{update_id} (24h)  → duplicate? return 200
  3. enqueue ARQ job tg_update(chat_id, update)  → return 200 in <100 ms
ARQ worker:
  4. per-chat lock tg:chatlock:{chat_id} (preserves message order)
  5. resolve TelegramLink by chat_id (Redis cache 5 min, busted on unlink)
  6. BEGIN; set_config('app.current_tenant_id', tenant, true); run the turn; COMMIT
```

Only `message` and `callback_query` updates are accepted. Group and channel chats are refused (`chat.type != private` → bot leaves). Unlinked chats can only run `/start`, `/help`, and code pairing; responses never reveal whether any tenant or email exists.

### 8.2 Pairing protocol (web-initiated, two-sided confirmation)

This replaces the static Unique Link ID.

1. Logged-in tenant clicks **Connect Telegram**. Server creates `TelegramLinkCode`: 10-character Crockford-base32 random code (\~50 bits), **TTL 10 minutes, single use**, stored only as `SHA-256(code || pepper)`, bound to `tenantId + userId + sessionId`. UI shows the code, a countdown, a QR and the deep link `https://t.me/<bot>?start=<code>` (payload ≤ 64 chars, `A-Za-z0-9_-`).
2. In Telegram the user taps Start (deep link) or pastes the code. The bot validates format, rate limits and hash, then marks the code `claimed` with `chat_id`, `from.id`, `username`. It replies: _Waiting for you to confirm in your dashboard._ The bot then best-effort deletes the message containing the pasted code.
3. The web app (SSE) shows: **Telegram @handle (display name) wants to connect. Confirm / Reject.**
4. On Confirm, one transaction creates `TelegramLink` (`chat_id UNIQUE`, `tenant_id`, `telegram_user_id`), consumes the code, and invalidates other outstanding codes. The bot sends a welcome message containing the masked email and assistant name.
5. `/unlink` in Telegram and **Disconnect** in the web app both deactivate the link, flush the Redis cache and invalidate pending callback buttons.

Why two-sided: an attacker who learns a code still needs the victim's authenticated web session to confirm, so a leaked screenshot cannot take over a workspace. Failure handling: 5 bad codes / 15 min per `chat_id` then 1-hour lockout; global alert if failed-pairing rate spikes.

### 8.3 Isolation rules inside the shared webhook

- Whole turn runs inside the tenant transaction context; RLS makes forged row ids return nothing even if application checks were missed (defense in depth).
- Callback data is opaque and ≤ 64 bytes: `a:{kind}:{shortid}`. Handler verifies `callback.from.id == link.telegram_user_id`, the original message belongs to this chat, the proposal has not expired, and the row's `tenantId` equals the resolved tenant. Idempotency key per tap (existing 60 s lock).
- Telegram content (forwarded messages, replies) is **untrusted input**; the existing approval engine is the guard against prompt-injection-driven tool calls. Send-capable and money-moving tools stay approval-gated for every tier.
- Tenant settings (assistant name, behavior matrix, BYOK or managed LLM path, STT/TTS, timezone) are loaded per turn; nothing is cached across tenants in process memory.

### 8.4 Outbound delivery at scale

- **Global token bucket** (Redis Lua) at \~20 msg/s for the bot, plus a per-chat spacing of ≥ 1.1 s; honor `retry_after` on 429 and back off the whole queue.
- Priority classes: approvals > reminders > briefings > announcements.
- Scheduling: one scanner each minute selects due rows from an indexed `next_fire_at` using `FOR UPDATE SKIP LOCKED`, evaluates each tenant's own timezone, adds up to 90 s jitter so 8:00 does not become a thundering herd, retries 3x, then dead-letters.
- HTTP 403 from Telegram (user blocked the bot) → link marked `inactive`, web banner shown, sends stop.
- Voice notes: duration and size caps by tier; STT uses the tenant's BYOK Groq key or managed credits; TTS is Pro and above.

### 8.5 Owner mode in the same bot

Owner role comes from `PlatformAdmin.telegram_chat_id`, **set only from HQ** with the same two-sided confirmation plus passkey. Non-owners typing `/hq` receive the exact same "Unknown command" as any typo.

| Class  | Commands                                                               | Policy                                                                                                                                                                                                                                                                |
| ------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read   | `/hq`, `/users`, `/user <email>`, `/browsers`, `/errors`, `/portfolio` | Allowed in Telegram; output is telemetry only; each call audited                                                                                                                                                                                                      |
| Write  | grant plan, suspend, kill browser, broadcast                           | Telegram shows a button that opens `hq.*/confirm/<one-time-token>` (Cloudflare Access + passkey). **No destructive action completes inside Telegram.** Exception you may allow: _Kill Browser Session_ with a single confirm tap, because it is reversible and urgent |
| Alerts | signups, payments, failures, infra thresholds, error spikes            | Toggles in HQ; dedupe key + 10-minute collapse; digest mode when more than N alerts per hour                                                                                                                                                                          |

Broadcast is composed and approved **only in HQ** (passkey), shows the audience count, respects a `product_updates` consent flag and `/mute`, and drips at ≤ 10 msg/s.

Operational hardening: rotate the webhook secret on a schedule; on bot-token rotation call `setWebhook` with `drop_pending_updates`; periodically check `getWebhookInfo` for `pending_update_count` and `last_error_message`; tell users in onboarding that JARVIS will never ask for passwords or API keys in Telegram.

---

## 9. Tenant monitoring, privacy and support access

### 9.1 Telemetry pipeline (what the owner can see)

Tenant workloads emit **content-free** events (counts, durations, provider, model, error code, tokens, bytes, session ids). A worker rolls them into `TenantUsageDaily`, `TenantHealth` and `TenantCost` tables readable by `jarvis_owner_ops`. HQ never queries content tables.

| Dimension | Visible by default                                      | Never visible                           |
| --------- | ------------------------------------------------------- | --------------------------------------- |
| Account   | email, slug, stage, last active, timezone, status       | Chat text, task titles, notes           |
| Billing   | tier, gateway status, revenue, plan overrides           | Card/UPI details (gateway-hosted)       |
| AI        | calls, tokens, BYOK vs managed split, error codes, cost | Prompts and completions, BYOK plaintext |
| Browser   | active sessions, domain, duration, RAM, minutes         | Page pixels, form values, cookies       |
| Storage   | PG footprint, vector count, B2 MB, vault size           | File contents                           |
| Channels  | Google/Telegram linked Y/N, last delivery status        | Message content                         |

Error payloads pass through the existing redaction filter plus a PII scrubber (emails, phone numbers, amounts) before storage.

### 9.2 Consented support access

1. User opens `/privacy` and clicks **Allow founder support diagnostics**, chooses scope (`diagnostics` or `diagnostics+traces`) and duration (1–24 h). A `SupportGrant` row is created.
2. While active, HQ's inspector unlocks an `owner_support_view` with redacted traces and settings shape for that tenant only. Banner: _Viewing with the user's consent. Logged._
3. Each access writes `OwnerAuditLog`, and the user sees the same entries in their own access log. The grant auto-expires and can be revoked instantly. Extension requires a new consent.
4. Even under a grant: no decrypted keys, no finance amounts, no browser pixels, and no "impersonate user" feature exists at all.

### 9.3 Abuse and anomaly rules (automatic)

| Signal                                        | Automatic response                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| Browser minutes > 3x tier daily norm          | Throttle new sessions, alert owner                                     |
| Managed spend outlier (> 95th percentile x 3) | Pause managed credits for tenant, notify tenant                        |
| Failed login / pairing bursts                 | Temporary lockout, alert                                               |
| Public Recruiter AI abuse on a slug           | Per-slug cap, Turnstile challenge, auto-unpublish after repeated abuse |
| Storage at 90% of tenant cap                  | Block new embeddings, prompt to prune                                  |

---

## 10. Data model deltas

### 10.1 Platform-scoped (no `tenantId`, no grants to `jarvis_app`)

| Table                                            | Key columns                                                              | Purpose                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------ | --------------------------------------------- |
| `PlatformAdmin`                                  | email, status, webauthn credentials, `telegram_chat_id`, `last_login_at` | Replaces `ADMIN_EMAIL` as source of truth     |
| `PlatformSecret`                                 | name, ciphertext, iv, tag, `key_version`, last\_four, updated\_by        | Merchant, bot and managed-pool keys           |
| `PlatformSetting`                                | key, value\_json                                                         | `signups_mode`, capacity caps, spend breakers |
| `FeatureFlag`                                    | key, enabled, tenant\_override\_json                                     | Kill switches                                 |
| `OwnerAuditLog`                                  | id, actor, action, target, ip, ua, `prev_hash`, `row_hash`, at           | Append-only, INSERT-only role                 |
| `Invite` / `WaitlistEntry`                       | email, token\_hash, status, expires\_at, approved\_by                    | Rollout control                               |
| `Broadcast`                                      | body, audience\_query, status, approved\_by, sent\_count                 | Approval-gated announcements                  |
| `PortfolioProject/Experience/Skill/Resume`       | existing CMS fields                                                      | Portfolio CMS split from tenant tables        |
| `BillingEvent`                                   | provider, provider\_event\_id UNIQUE, payload\_hash, processed\_at       | Webhook idempotency                           |
| `TenantUsageDaily`, `TenantHealth`, `TenantCost` | tenant\_id, day, counters                                                | Content-free telemetry for HQ                 |

### 10.2 Tenant-scoped (RLS `FORCE`, composite unique constraints)

| Table              | Notes                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Tenant` (extend)  | `status` (pending/active/suspended/deleting), `slug`, `dek_salt` (random, for crypto-shredding), `plan_override`, `limits_json`, `signup_source`, `region` |
| `Session`          | sid, user\_id, tenant\_id, ua\_hash, ip\_prefix, created, expires, revoked\_at                                                                             |
| `Subscription`     | gateway, gateway\_sub\_id, status, tier, period\_end, version                                                                                              |
| `CreditLedger`     | append-only entries with `idempotency_key`                                                                                                                 |
| `TelegramLink`     | tenant\_id UNIQUE, `chat_id` UNIQUE, telegram\_user\_id, username, status, linked\_at                                                                      |
| `TelegramLinkCode` | code\_hash UNIQUE, tenant\_id, user\_id, session\_id, expires\_at, claimed\_chat\_id, consumed\_at                                                         |
| `SupportGrant`     | tenant\_id, scope, expires\_at, revoked\_at                                                                                                                |
| `TenantAccessLog`  | every owner/support read, visible to the tenant                                                                                                            |
| `UserConsent`      | product\_updates, marketing, ToS version, privacy version, timestamps                                                                                      |

**Rules enforced by CI:** every table that has a `tenant_id` column must have `FORCE ROW LEVEL SECURITY` and a policy (a migration lint fails the build otherwise); no table with content may be readable by `jarvis_owner_ops`; every Redis key written by tenant code must start with `t:{tenantId}:`.

Indexes to add up front: `(tenant_id, created_at)` on every high-volume table, `next_fire_at` partial index for schedules/reminders, `(tenant_id, is_active)` on `KnowledgeEmbedding`, HNSW per partition strategy reviewed at 10k+ vectors per tenant.

---

## 11. Security architecture

### 11.1 Threat model (top risks)

| #   | Threat                                                                                                     | Impact       | Mitigation                                                                                                                                                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Cross-tenant data read (RLS bug, forgotten policy, pooled-connection leak)                                 | Catastrophic | `FORCE RLS`, transaction-local `set_config`, `NOBYPASSRLS` app role, migration lint, automated two-tenant leakage tests on every table in CI, canary tenant with seeded secrets monitored for appearance in other tenants' output |
| T2  | Tenant XSS → call to owner API                                                                             | Catastrophic | Separate origins, `__Host-` host-only cookies, owner API not routable from `app.*`, strict CSP, Markdown sanitized server-side and client-side                                                                                    |
| T3  | Owner account takeover                                                                                     | Catastrophic | Cloudflare Access + Google SSO + passkey step-up, 8 h sessions, audit log, break-glass procedure                                                                                                                                  |
| T4  | Telegram pairing takeover                                                                                  | High         | Ephemeral hashed single-use codes, web-side confirmation, private-chat-only, rate limits                                                                                                                                          |
| T5  | Webhook forgery / replay (billing, Telegram)                                                               | High         | Raw-body HMAC, secret-token compare, event-id dedupe, timestamp tolerance, reconciliation job                                                                                                                                     |
| T6  | Prompt injection from email, web pages, Telegram forwards leading to data exfiltration or unwanted actions | High         | Treat all fetched content as untrusted; approvals for external effects; tool allowlists per turn; no tool can both read untrusted content and send data out without approval; output redaction                                    |
| T7  | Browser sandbox escape / SSRF / lateral movement                                                           | High         | Dedicated browser network, no route to Postgres/Redis/Docker socket, egress allowlist with RFC1918/link-local/metadata blocked, ephemeral profile per session, no host mounts, per-session memory/CPU limits, idle reaper         |
| T8  | Key compromise (single root secret)                                                                        | High         | Separate keys for JWT-owner, JWT-tenant, tenant-HKDF root, `PLATFORM_KEK`; versioned rotation; secrets as files; no secrets in logs/images                                                                                        |
| T9  | Cost-based abuse (free-tier, public Recruiter AI, managed pool)                                            | Medium-High  | Caps, Turnstile, reserve/settle ledger, platform spend breaker                                                                                                                                                                    |
| T10 | Supply-chain compromise                                                                                    | Medium-High  | Lockfiles, `pnpm audit`/`pip-audit`/Trivy in CI, Dependabot, pinned image digests, signed images where practical                                                                                                                  |
| T11 | Insider/self error (you, tired, at 2 a.m.)                                                                 | Medium       | Step-up for destructive actions, confirmations show blast radius, audit log, dry-run on bulk operations                                                                                                                           |

### 11.2 Controls checklist

**Edge:** Cloudflare WAF managed rules, bot fight mode on `/login` and public ask, rate-limit rules per path, HSTS preload, TLS 1.2+.

**Headers/CSP:** `Content-Security-Policy` with nonces (no `unsafe-inline`), `frame-ancestors 'none'` (except the explicitly allowed live-view frame if ever used), `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` locking camera/mic to the app origin only, `X-Content-Type-Options: nosniff`, COOP/CORP.

**AuthN/Z:** all handlers use dependency-injected `require_tenant` or `require_owner`; the dependency, not the handler, sets DB context. A route-inventory test fails the build if any `/api/*` route lacks an explicit auth class.

**Containers:** non-root, read-only root FS, `no-new-privileges`, `cap_drop: ALL`, seccomp default, resource limits, healthchecks, three Docker networks (`edge`, `data`, `browser`), data network not reachable from `browser`.

**Data:** AES-256-GCM envelopes; per-tenant DEK = HKDF(root, tenant salt, info); backups encrypted; B2 keys scoped to bucket, `tenants/{id}/` prefix enforced by server, signed URLs short-lived and tenant-checked.

**Google OAuth:** minimal scopes by feature, incremental consent, refresh tokens encrypted per tenant, revoke-on-disconnect, `gmail.send` remains blocked at code and policy level.

**AI-specific:** per-turn tool slicing already exists; add a **data-flow rule** (no turn may combine `read-private-data`, `read-untrusted-content`, and `external-send` without a human approval), canary strings in tenant vaults to detect cross-tenant bleed, and output filters for API-key and token patterns.

**Verification program:** OWASP ASVS Level 2 subset as acceptance criteria, an external review of RLS and the pairing flow before opening signups, and a documented incident-response runbook with a tested secret-rotation drill.

---

## 12. Compliance and data lifecycle

- **Legal pages before first signup:** Terms, Privacy Policy, Acceptable Use (incl. job-site automation clauses), Refund/Cancellation, Subprocessors list (Cloudflare, Backblaze, Neon, LLM providers, Razorpay/Stripe, Telegram, Google). Have them reviewed by a lawyer.
- **India DPDP Act 2023 readiness (verify specifics with counsel):** purpose-limited consent, notice at collection, data-principal rights (access, correction, erasure, grievance contact), breach-notification procedure, children's-data exclusion (18+ gate).
- **Export:** `/privacy` → _Download my data_ produces an encrypted ZIP (JSON + files) assembled by a worker within 24 h.
- **Deletion with crypto-shredding:** `Tenant.status=deleting` → stop jobs, revoke Google/Telegram/gateway tokens → delete rows and B2 prefix → **destroy `dek_salt`** so any residual ciphertext (including backups) becomes undecryptable → write a tombstone audit entry. Backups age out by retention policy (state it in the Privacy Policy).
- **Retention defaults:** chat 12 months (configurable), telemetry 13 months, audit log 7 years, browser proofs 30 days, canceled-tenant data 30 days.
- **Google OAuth verification (critical path):** submit early. As far as I know, Gmail and Drive scopes are _restricted_ and need app verification plus an annual third-party security assessment; Calendar is _sensitive_ and needs verification but a lighter process. Also, unverified/testing-mode apps have user caps and short refresh-token lifetimes. Confirm current rules in Google's documentation. **Recommendation:** closed beta on Calendar + Tasks; ship Gmail read/draft as a later opt-in feature after verification.
- **Job-site automation:** keep Naukri/LinkedIn flows assist-only or user-risk-acknowledged (as in v9.1/v12), never bypass CAPTCHA/OTP, and make the user the accountable party in the ToS. Do not run many tenants' job-site sessions from one shared IP.

---

## 13. Performance and capacity

### 13.1 Service-level objectives

| Path                          | SLO (p95)       | Notes                                    |
| ----------------------------- | --------------- | ---------------------------------------- |
| Page TTFB (app, cached shell) | < 400 ms        | Next.js standalone behind Cloudflare     |
| REST read                     | < 300 ms        | Indexed tenant-scoped queries            |
| Chat first token              | < 2.5 s         | Hot context single `MGET`, model routing |
| Telegram webhook ack          | < 150 ms        | Enqueue-only handler                     |
| Telegram reply (text)         | < 6 s           | Worker queue wait < 2 s                  |
| Approval decision propagation | < 1 s           | Redis pub/sub                            |
| Browser session start         | < 20 s          | Warm pool of 1                           |
| Availability (app)            | 99.5% initially | Single-region, honest target             |

### 13.2 Design rules

- **DB pooling:** SQLAlchemy pool sized per worker; add PgBouncer (transaction mode) when connections > \~60. Never use session-level `SET`.
- **Redis:** per-tenant key prefix, bounded TTLs, `MGET` for hot context as today; cache stampede protection (single-flight lock) on persona/dossier.
- **Queues:** separate ARQ queues (`interactive`, `telegram`, `scheduled`, `heavy`) with their own concurrency; interactive never waits behind ingestion or training.
- **Schedulers:** one minute-tick scanner over indexed `next_fire_at`, not a scheduler object per tenant. Heavy nightly jobs (compactor, dossier compile) run **per tenant staggered** across the night with a global concurrency of 1–2.
- **LLM fairness:** per-tenant concurrency caps, weighted fair queue on the managed pool, token-saver and semantic cache keyed **per tenant** (never shared).
- **pgvector sizing (estimate, measure it):** one 768-d `float4` vector is \~3 KB; with chunk text and an HNSW index, budget \~6–8 KB per chunk. 10k chunks ≈ 60–80 MB per tenant. Tier caps are expressed in chunks (e.g. Starter 2k, Pro 10k, Ultra 30k) and enforced on write.
- **Static/edge:** marketing and `/u/slug` pages are ISR/CDN-cached; the app shell is split from heavy 3D/Three.js assets (the Iron Man scene must not load in the app bundle).

### 13.3 Capacity gates (auto-close signups when any trips)

| Resource               | Warn          | Close new signups | Action                                                                  |
| ---------------------- | ------------- | ----------------- | ----------------------------------------------------------------------- |
| Local PG17 vs 1 GB cap | 60%           | 75%               | Move primary to managed Postgres (Neon paid or dedicated VM) before 85% |
| Active tenants         | 20            | 30                | Revisit host sizing and DB plan                                         |
| Browser queue wait p95 | 60 s          | 120 s             | Add browser node or lower caps                                          |
| Host RAM               | 70%           | 80%               | Scale out workers/browsers off the data host                            |
| Managed AI spend/day   | 70% of budget | 100%              | Flip `managed_ai_enabled=false`                                         |

The 1 GB cap and single-concurrency local browser are _prototype_ constraints. Treat them as a signal to plan the data tier and browser fleet as separate scalable pieces **before** the first 20 paying tenants.

### 13.4 Load and chaos testing

k6 scenarios: 50 concurrent chats, 200 Telegram updates/min, 100 simultaneous approvals, scheduler fire at 08:00 for 200 tenants. Chaos: kill worker mid-turn, drop Redis for 60 s, delay Postgres, fail Telegram with 429. Pass criteria: no cross-tenant leakage, no lost approvals, no duplicate financial writes, queue drains within SLO after recovery.

---

## 14. Browser fleet (multi-tenant safe)

- Separate **browser host/VM** from the data host as soon as any paying tenant uses it; connect via authenticated CDP over a private link (WireGuard/Tailscale or the Docker network if co-located initially).
- One **ephemeral container per session**, fresh profile, destroyed at end; session vault cookies injected from the tenant's encrypted vault and wiped after.
- Hard limits: 1 concurrent per Pro tenant, 2 per Ultra; global fleet cap with a visible queue; per-session wall-clock and RAM cap; idle reaper at 10 minutes; kill switch per tenant and global.
- Egress: DNS and IP policy blocking private ranges and cloud metadata; per-tenant domain allowlist from site policy; log destination hostnames (not content).
- IP reputation: shared egress is risky for job sites. Offer provider-backed residential/ISP IPs (Kernel/Anchor/Browserless already supported) as the paid option; keep the local Indian IP for the owner tenant only.
- Live view WebSocket: one-time ticket, origin-checked, tenant-bound; frames never stored; only a final proof JPEG is retained 30 days.

---

## 15. Reliability, observability and DR

- **Observability:** structured JSON logs with `tenant_id`, `request_id`, `turn_id`; OpenTelemetry traces across Next → FastAPI → ARQ; Sentry for errors (PII scrubbed); external uptime checks plus Healthchecks-style heartbeats for the scheduler, worker, Telegram webhook and nightly jobs; a public status page.
- **Alert catalog (to your Telegram, deduped):** worker heartbeat missed 3 min, queue depth, DB 60/75/85%, 5xx rate, webhook failure rate, payment failure spike, failed-pairing spike, managed spend breaker, browser queue wait, backup failure, certificate/tunnel down.
- **Backups/DR:** nightly encrypted `pg_dump` to B2 + Neon mirror as today; targets **RPO 6 h, RTO 4 h** initially; **monthly restore drill** into a scratch DB with a tenant-isolation smoke test; documented failover/failback steps; Redis treated as rebuildable.
- **Change safety:** migrations are expand/contract; feature flags guard new behavior; one-command rollback; staging environment with seeded multi-tenant data; production deploys never on Fridays while solo.
- **Runbooks (write before beta):** suspected tenant data leak, owner account compromise, bot token leak, gateway webhook outage, DB 85% emergency, Telegram flood/429, browser abuse.

---

## 16. Migration from v12 to v13

1. **Backup + freeze** schema; ship migrations `0006_platform_plane`, `0007_telegram_links`, `0008_billing_ledger`, `0009_support_telemetry` (expand-only).
2. Create `PlatformAdmin` from `ADMIN_EMAIL`; create **your own tenant** (owner tenant, `plan_override=ultra`); move existing personal data under it.
3. Split portfolio CMS and resume into platform tables; keep `/` rendering from them (zero visual change).
4. Introduce hosts and cookies: new cookies issued from `app.*`/`hq.*`; old `portfolio_admin_session` honored for 14 days via redirect shim, then removed. `/admin/*` redirects to `app.*` (tenant pages) or `hq.*` (owner pages).
5. Move Telegram: register official bot webhook, pair your own account through the new flow, retire your personal bot token.
6. Move Cloudflare Access to `hq.*` only; remove Access from tenant routes; keep WAF/rate limits.
7. **Freeze the legacy TypeScript JARVIS fallback** (`src/server/jarvis/`) for SaaS mode (`SAAS_MODE` requires FastAPI). Two parallel server stacks double the security surface; keep legacy only for local dev.
8. Housekeeping: README and system-design docs disagree on counts (327 vs 384 unit tests, 35 vs 54 pytest). Generate counts from CI so docs cannot drift.

---

## 17. Roadmap (solo, part-time ≈ 15–20 h/week)

| Phase                        | Weeks | Scope                                                                                                                                                                                                                                     | Exit criteria                                                                                              |
| ---------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **0 Foundations**            | 1–2   | Decisions, product domain + DNS audit, hosts + Caddy blocks, host-gating middleware, `__Host-` cookies, separate JWT keys, `PlatformAdmin`, Cloudflare Access moved to `hq.*`, **submit Google OAuth verification**, legal drafts started | Owner and tenant sessions cannot be swapped; route-inventory test green                                    |
| **1 Owner HQ core**          | 3–5   | `owner_api` process, DB roles, Tenants list/inspector (telemetry), flags/kill switches, audit log, portfolio CMS migration                                                                                                                | Owner can suspend a test tenant; audit log chain verifies; `owner_ops` cannot read content tables (tested) |
| **2 Telegram multi-tenant**  | 6–8   | Official bot, webhook pipeline, pairing with web confirmation, callbacks, rate-limited outbound, scheduler scanner                                                                                                                        | 2 tenants + owner use one bot; forged callbacks fail; 200-send stress passes with zero 429 storms          |
| **3 Billing & entitlements** | 9–11  | `PlatformSecret`, Razorpay checkout + webhooks, subscription state machine, entitlements, credit ledger, spend breakers, GST invoice flow                                                                                                 | Replay/out-of-order webhook tests pass; nightly reconciliation clean                                       |
| **4 Ops & trust**            | 12–13 | Support grants + access log, abuse rules, fleet controls, owner alerts, `/hq` Telegram read commands + step-up confirm                                                                                                                    | Grant expires automatically; kill-browser works from HQ and Telegram                                       |
| **5 Hardening & beta**       | 14–16 | Cross-tenant test suite, load/chaos, restore drill, external review of RLS + pairing, runbooks, status page, closed beta (10 invited users)                                                                                               | No Sev-1/2 open; SLOs met for 2 weeks; first 3 paid conversions or documented blockers                     |
| **6 Controlled GA**          | 17+   | Invite → open at capacity gates; Stripe; Gmail after verification; BYOK bot only if demanded                                                                                                                                              | Activation ≥ target (§18), churn and COGS inside plan                                                      |

**Cut lines if time slips (in order):** BYOK Telegram bot → broadcast → Stripe → Ultra managed credits → Gmail. **Do not cut:** origin separation, pairing confirmation, RLS test suite, kill switches, audit log, backup drills.

---

## 18. Product and business metrics

| Metric                 | Definition                                              | Beta target (starting guess) |
| ---------------------- | ------------------------------------------------------- | ---------------------------- |
| Activation             | Signup → Telegram linked + first briefing within 10 min | ≥ 50%                        |
| Aha                    | First JARVIS-completed action in 24 h                   | ≥ 40%                        |
| Week-4 retention       | Active in week 4                                        | ≥ 30%                        |
| Trial → BYOK/paid      | Reached 80% credits then upgraded or added key          | ≥ 15%                        |
| Gross margin           | (Revenue − gateway − LLM − browser − infra) / revenue   | ≥ 70% on Pro                 |
| COGS per active tenant | Managed AI + browser + storage                          | Tracked daily in HQ          |
| Support load           | Tickets per 100 tenants/week                            | Track; automate top 3 causes |
| Reliability            | SLO attainment, MTTR                                    | Per §13                      |

Targets are starting hypotheses; replace them with measured baselines after the first 20 users.

---

## 19. Test and quality strategy

- **Tenant isolation suite (must pass in CI):** for each tenant-scoped table, create tenants A/B, attempt cross-reads/writes through API, Telegram callbacks, worker jobs, Redis keys and B2 paths; assert zero leakage. Includes the pooled-connection leak test.
- **Auth tests:** owner token rejected on tenant API and vice versa; expired/revoked sessions; CSRF and WebSocket origin checks; passkey step-up enforced.
- **Pairing tests:** expired/replayed/rate-limited codes, claim without confirmation, confirmation from a different session, chat already linked.
- **Billing tests:** signature tamper, replay, out-of-order, partial failure mid-processing, reconciliation mismatch.
- **Golden evals S11 (v13):** owner command denial for non-owners, tenant-scoped answers, no cross-tenant memory recall, approval gating on external effects; keep the ≥ 95% release gate.
- **Security:** SAST (Ruff + Semgrep), dependency/image scans, secret scanning in pre-commit and CI, quarterly external or peer pen-test.
- **UX:** onboarding funnel instrumentation with session replay disabled for private content; moderated tests with 5 target users before beta.

---

## 20. Risk register

| Risk                                   | Likelihood | Impact       | Response                                                                   |
| -------------------------------------- | ---------- | ------------ | -------------------------------------------------------------------------- |
| Google verification delays launch      | High       | High         | Start in week 2; beta without restricted scopes                            |
| Single-host failure/overload           | Medium     | High         | Capacity gates, backups, early split of browser + data tiers               |
| Solo-founder bandwidth (day job + MCA) | High       | High         | Strict phase exit criteria, cut lines, flags to ship dark, no scope growth |
| Cost blowout from managed AI           | Medium     | High         | Ledger, caps, breakers, BYOK-first                                         |
| Account bans on job sites harm users   | Medium     | High         | Assist-only defaults, ToS, risk acknowledgement, provider IPs              |
| Telegram policy/API limits             | Low-Med    | Medium       | Rate limiter, graceful degradation to web notifications                    |
| RLS misconfiguration                   | Low        | Catastrophic | Lint + tests + canaries + external review                                  |
| Regulatory/GST mistakes                | Medium     | Medium       | CA review before billing goes live                                         |
| Prompt-injection incident              | Medium     | High         | Approval gates, data-flow rule, tool slicing                               |

---

## 21. Decisions

### 21.1 Answers to your six questions

| #   | Question           | Decision                                                                                                                                         | Note                                                                                            |
| --- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| 1   | Domain strategy    | **B (subdomains), on a dedicated product domain**                                                                                                | Fallback: `jarvis.`, `app.`, `hq.` under `mezudion.com`. Host-only `__Host-` cookies either way |
| 2   | Landing page       | **B**: portfolio stays at `divyesh.mezudion.com`; SaaS marketing, pricing and `/u/slug` live on the product domain root, cookie-less             | Portfolio remains a personal-brand asset                                                        |
| 3   | Personal workspace | **A, modified**: HQ has a mode switcher, but _My OS_ **opens on `app.*`** with your normal tenant session; HQ keeps only SaaS HQ + Portfolio CMS | Keeps the privileged origin small                                                               |
| 4   | Monitoring privacy | **A, enforced in Postgres** via `jarvis_owner_ops` + `SupportGrant`                                                                              | Not just hidden in the UI                                                                       |
| 5   | Telegram           | **A** for launch; **B deferred** until paying demand                                                                                             | One official bot, ephemeral pairing with web confirmation                                       |
| 6   | Rollout            | **Both modes, three states** (closed / invite / open) + automatic capacity gate                                                                  | Start closed beta, then invite cohorts                                                          |

### 21.2 Decisions I need from you

1. Product name and domain (this unblocks Google OAuth branding, legal pages and DNS).domain is divyesh.mezudion.com
2. ICP confirmation: India-first working professionals and job-seekers? (affects gateway, pricing and GST work). its indian first but for now we are not going publically yet.
3. Pricing: confirm the three tiers and the managed-credit budget per tier after we model COGS with real token numbers from your `LlmUsageLog`. and this pricing can be manage by owner
4. Will paid tiers include browser auto-apply for LinkedIn/Naukri, or ATS-only plus assist mode? both
5. Gmail: accept a beta without Gmail, adding it after Google verification? gmail is required
6. Passkey hardware: security key plus phone passkey (recommended: two authenticators). okay we will do that
7. Hosting plan: when do we split browser and data tiers (default: before first paying browser user)?i am not sure which works best you do

### 21.3 Definition of done for v13

Owner and tenant planes isolated by origin, key and database role; pairing confirmed in-dashboard; billing state reconciled nightly; all kill switches tested; cross-tenant suite green in CI; restore drill passed within the last 30 days; legal pages live; Google verification submitted (or beta scoped to non-restricted scopes); runbooks written; ten beta users onboarded with SLOs met.

---

## 22. Decision record and plan adjustments

Your answers in §21.2 are now binding. Where this section conflicts with §4.1, §7.4, §17 or §21, **this section wins**.

### 22.1 What each answer changes

| Your answer                      | Plan impact                                                                                                                                                    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain is `divyesh.mezudion.com` | Use single-level hostnames under `mezudion.com` (§22.2). Hostnames become config, so a dedicated domain can be swapped in before public launch                 |
| India-first, **not public yet**  | Run a **private beta** (closed signups, invites only, ≤ 10 tenants). Billing is built but switched off; GST and gateway work move to a pre-public gate (§22.8) |
| Pricing managed by the owner     | Plans are data, not code: versioned plan catalog with an HQ Plans editor (§22.3)                                                                               |
| Browser auto-apply: both         | Paid tiers include ATS auto-with-review plus Naukri/Instahyre/Hirist, and LinkedIn in assist-only mode, all under site policy (§22.4)                          |
| Gmail is required                | Gmail verification becomes the **critical path**; add Limited Use data rules (§22.5)                                                                           |
| Two authenticators               | Security key + phone passkey enrolled in Phase 0; HQ refuses sign-in until both are registered                                                                 |
| Hosting split: you decide        | Staged split with hard triggers (§22.6)                                                                                                                        |

### 22.2 Final hostnames

> **Production (Dec 2026):** Owner HQ is on **`divyesh.mezudion.com`** (`HQ_HOST` = `PUBLIC_HOST`). See [two-host-production-layout.md](./two-host-production-layout.md). The `hq.mezudion.com` row below is the **original v13 design** (legacy redirect only).

| Plane                                | Host                   | Notes                                                           |
| ------------------------------------ | ---------------------- | --------------------------------------------------------------- |
| Portfolio + owner admin + Owner HQ   | `divyesh.mezudion.com` | Public `/` + owner `/admin`, `/hq`, `/api/owner/*`, `/obsidian` |
| Tenant app                           | `jarvis.mezudion.com`  | `__Host-jv_t` cookie, Google SSO; `/api/owner/*` → 404          |
| Owner HQ _(v13 design, retired DNS)_ | `hq.mezudion.com`      | Redirect → `https://divyesh.mezudion.com/hq`                    |

Why not `app.divyesh.mezudion.com`: as far as I know, Cloudflare's free Universal certificate covers one subdomain level, so a second level needs a paid certificate. Why not paths on one host: it gives up origin isolation (§1, item 1), which is the point of v13.

Because you share the registrable domain with agency and client sites, add these controls:

- Audit every `*.mezudion.com` DNS record for dangling targets (subdomain takeover) before the first invite.
- Never set cookies with a `Domain=` attribute anywhere on `mezudion.com`. `__Host-` cookies cannot be overwritten by a sibling subdomain, which defeats cookie tossing.
- Do not enable HSTS `includeSubDomains` or preload on `mezudion.com` until every subdomain serves HTTPS.
- Put hostnames in env config (`APP_HOST`, `HQ_HOST`, `PUBLIC_HOST`), never in code.
- **Public-launch gate:** move to a dedicated product domain before opening beyond invited users. It helps Google brand verification and customer trust.

### 22.3 Owner-managed pricing (Plans editor in HQ)

| Object                    | Fields                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Plan`                    | key, name, status, sort order                                                                                                                                                                                                  |
| `PlanVersion` (immutable) | price INR paise, price USD cents, `limits_json` (browser minutes, vector chunks, managed credits, Telegram voice seconds, public Recruiter AI asks per day, concurrent browsers, features), `effective_from`, gateway plan ids |
| `Subscription`            | points at a `PlanVersion`, so existing customers are **grandfathered** until they change plan                                                                                                                                  |

Rules:

- Application code checks **capabilities** (`can_use_browser`, `limits.browser_minutes`), never tier names. A lint rule fails the build on `tier == 'pro'` style checks.
- Editing a plan creates a new `PlanVersion`. The editor shows how many tenants are on each version, a margin preview from `TenantCost` and `LlmUsageLog`, and requires passkey step-up plus an audit entry.
- Gateway plans are immutable in Razorpay and Stripe, so a price change creates a new gateway plan and maps it to the new version.
- Per-tenant overrides (`plan_override`, bonus minutes, bonus credits) stay available for testers and friends.
- During private beta every invited tenant gets a free override and no checkout is exposed.

### 22.4 Job automation in paid tiers

| Site class                                   | Mode                                                                 | Guardrails                                                         |
| -------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| ATS career pages (Greenhouse, Lever, Ashby…) | `auto_with_review`                                                   | Human approves the submit                                          |
| Naukri, Instahyre, Hirist                    | `auto_with_review` after risk acknowledgement                        | Login handoff by the user, daily caps, auto-pause after two blocks |
| LinkedIn                                     | **assist-only** (stays as in v9.1/v12: never clicks Apply or Submit) | Risk acknowledgement, no automation of the final action            |

Common rules: no CAPTCHA or OTP bypass; risk acknowledgement stored with the ToS version and timestamp; per-site daily caps per tenant; the user is the accountable party in the Terms; shared egress IPs are not used for these sites (provider IPs only, §14). If you want LinkedIn auto-apply later, treat it as a separate, explicit legal decision.

### 22.5 Gmail is required: execution plan

1. **Start now.** Configure the OAuth consent screen, verify `mezudion.com` in Search Console, publish a privacy policy and homepage on it, and submit for verification. As far as I know, Gmail read/compose/modify scopes are _restricted_ and need a third-party security assessment (paid, takes weeks). Confirm the current requirements in Google's docs before you budget.
2. **Least privilege.** Request only what features need (read + draft). Note that, as far as I know, `gmail.compose` and `gmail.modify` can technically send mail, so the _never send_ rule is enforced by code and policy, not by the scope itself. Describe that honestly in the review and keep the hard block on `messages.send`.
3. **Private beta bridge.** An unverified app in Testing mode is capped at 100 test users, and as far as I know its refresh tokens expire after about 7 days. Build a `google_reauth_needed` health check that notifies the user on Telegram and shows a one-tap reconnect.
4. **Limited Use compliance.** As far as I know, Google's policy restricts using Gmail data to train generalized models and restricts human access. Therefore: exclude Gmail-derived content from the Dossier, SFT and DPO datasets, from public vectors and from `/u/slug`; do not retain email bodies by default (fetch on demand, truncate, redact, short cache TTL); the owner support view never exposes mail content; add the Limited Use disclosure to the privacy policy.
5. **Prompt-injection hardening.** Email is untrusted content next to private data. Reuse the data-flow rule (§11.2): a turn that reads mail may draft but may not trigger external effects without approval.
6. **Fallback if verification stalls:** allow power users to connect their own Google Cloud OAuth client (BYO project). It is clumsy, so treat it as a last resort.

### 22.6 Hosting decision (my call)

| Stage                            | When                                                                                                   | Layout                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Private beta**              | You + up to 3 invited tenants                                                                          | Single host. Browser containers on an isolated Docker network, hard cap of 1 concurrent session, RAM guard that refuses new sessions above 70% host RAM                    |
| **B. Split the browser tier**    | **Before the 4th invited tenant gets browser access, or before any public launch, whichever is first** | Separate browser VM running the same Docker Chromium image, reached as a `docker_fleet` provider over CDP on a private link. Existing provider router means no app rewrite |
| **C. Move the primary database** | **At 60% of the 1 GB cap, or before public launch, whichever is first**                                | Neon becomes primary (it is already your DR mirror, so this is the lowest-effort path); local PG17 becomes the replica or is retired                                       |
| **D. Scale workers**             | Queue wait p95 above 2 s on `interactive`                                                              | Separate worker host                                                                                                                                                       |

Why this order: Chromium is the unpredictable memory consumer, and one OOM kill on a shared host can take down Postgres or Redis for everyone. Sizing starting point (measure it): about 1–1.5 GB RAM per concurrent Chromium session, so a 4 vCPU / 8 GB browser VM runs roughly 3–4 sessions with headroom.

### 22.7 Updated roadmap (private beta first)

| Phase                        | Weeks | Scope                                                                                                                                                                                                 | Exit criteria                                                           |
| ---------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 0 Foundations                | 1–2   | Config-driven hosts, host-gating middleware, `__Host-` cookies, separate JWT keys, `PlatformAdmin`, Access moved to `hq.*`, two passkeys enrolled, **Google OAuth verification submitted**, DNS audit | Owner and tenant tokens cannot be swapped; route-inventory test green   |
| 1 Owner HQ core              | 3–5   | `owner_api`, DB roles, tenants list, flags and kill switches, audit log, portfolio CMS split                                                                                                          | `owner_ops` cannot read content (tested); audit chain verifies          |
| 2 Telegram multi-tenant      | 6–8   | One bot, pairing with web confirmation, queue, rate limiter, scheduler scanner                                                                                                                        | 2 tenants + owner on one bot; forged callbacks fail                     |
| 3 Plans and entitlements     | 9–10  | Plan catalog + Plans editor, entitlements, credit ledger, spend breakers (**no gateway yet**)                                                                                                         | Plan edit grandfathers existing tenants; breaker trips in test          |
| 4 Trust and ops              | 11–12 | Support grants, access log, abuse rules, fleet controls, Gmail Limited Use rules, reauth health check                                                                                                 | Grant auto-expires; Gmail content absent from training exports (tested) |
| 5 Hardening and private beta | 13–15 | Cross-tenant suite, load/chaos, restore drill, browser VM split (Stage B), runbooks, invite ≤ 10 users                                                                                                | No Sev-1/2 open; SLOs met for 2 weeks                                   |

### 22.8 Pre-public launch gate (not scheduled yet)

All must be true before opening beyond invited users:

- [ ] Dedicated product domain live (or an explicit decision to stay on `mezudion.com`)
- [ ] Google verification and security assessment complete for Gmail scopes
- [ ] Razorpay subscriptions live, GST invoicing reviewed by a CA, refund policy published
- [ ] Terms, Privacy, Acceptable Use and subprocessor list reviewed by counsel
- [ ] External review of RLS isolation and Telegram pairing done, findings closed
- [ ] Primary database moved off the 1 GB local cap (Stage C)
- [ ] Restore drill passed in the last 30 days; incident runbooks tested
- [ ] Capacity gates and kill switches verified in production

### 22.9 Open items left

1. Your target private-beta size and who the first invitees are (I assumed ≤ 10).
2. Whether you want the SaaS landing page copy and pricing page drafted now or after Phase 3.
3. Which implementation artifact you want first (see below).

### 22.10 Next deliverables I can produce (ready to paste)

| Order | Deliverable                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------- |
| 1     | Caddyfile + `docker-compose` changes for the three hosts, `owner_api` service and Docker networks |
| 2     | Alembic migration `0006_platform_plane` (tables, roles, RLS policies, lint test)                  |
| 3     | FastAPI auth dependencies (`require_tenant`, `require_owner`), session table and key separation   |
| 4     | Telegram pairing + webhook worker implementation spec with test cases                             |
| 5     | Plans editor data model and entitlement function                                                  |
| 6     | Google verification checklist and privacy-policy Limited Use text                                 |
