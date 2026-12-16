# JARVIS v9.1 Addendum A — Browser Agent & Google Places

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

Shipped on top of [jarvis-v8-prd.md](./jarvis-v8-prd.md) and extended in **JARVIS v10** (`20261204000000_jarvis_v10_architecture`). This addendum covers the approved browser apply pipeline and Google Places Text Search. Job Scout discovery still refuses LinkedIn, Naukri, Instahyre, Hirist.tech, Apna, Indeed, Glassdoor, and Internshala.

Apply the schema with `pnpm db:migrate` (Neon `DIRECT_DATABASE_URL`) before using the new tables in production. Migrations: `prisma/migrations/20261203000000_jarvis_v9_1_addendum_a_browser_places` and `prisma/migrations/20261204000000_jarvis_v10_architecture`.

## What it does

- **Two approvals.** `browser_apply_plan` queues a session. `browser_apply_submit` is the only path that may click Submit. Nothing opens a browser before the plan is approved. LinkedIn never gets a submit proposal.
- **Sites.** Company career pages and ATS hosts (`ats`) may use `auto_with_review` (default daily cap 10). Naukri, Instahyre, and Hirist.tech (`naukri`, `instahyre`, `hirist`) may use `assist` or `auto_with_review` after a risk acknowledgement (default daily cap 5 each). LinkedIn (`linkedin`) is assist-only (default daily cap 3): the worker never clicks Apply or Submit, and `auto_with_review` cannot be saved. Every site defaults to `off`.
- **Hybrid execution (Kernel `remote_exec` primary + CDP worker fallback).** In v10, **Kernel `remote_exec`** is the default serverless path driven step-by-step via Inngest (`jarvis/browser.apply`, timeout <= 35s per step, `stealth: false`), routed by the Smart Provider Router (`browserProviderStrategy`: `smart` default). `pnpm jarvis:worker` remains an optional fallback for **Anchor Browser** (free-tier CDP), **Browserless**, or local Chromium (`BROWSER_PROVIDER=local`). `pnpm jarvis:apply` remains the MacBook Stagehand runner for direct career pages. Playwright and Stagehand stay out of `src/app` and `src/server`.
- **24h Session Vault & Pre-Flight Health.** `/admin/settings/browser-logins` provides interactive human login capture + AES-256-GCM 24h Session Vault storage (`min(now + 24h, earliestCookieExpiry)`, max 64 KB, domain-filtered, admin password re-auth required). `browser_apply_plan` checks `SiteConnection` expiry pre-flight and daily cron `jarvis/browser.login_health` (`06:30 IST`) sweeps expired sessions with sanitized Telegram alerts.
- **Places.** `placesSearch` on ResearchAgent calls Places API (New) Text Search. Results render in Center chat with Save to Brain, Export CSV, and Create tasks.

## Browser policy

| Rule          | Behavior                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| Modes         | `off`, `assist`, `auto_with_review`. LinkedIn allows only `off` and `assist`.                                         |
| Risk ack      | Naukri, Instahyre, Hirist, and LinkedIn need the Preferences checkbox before any mode other than `off`.               |
| Daily cap     | Counts non-cancelled sessions for that site since IST midnight.                                                       |
| Monthly units | `ceil(sessionMinutes * 2)`. One unit is about 30 seconds. Default session is 10 minutes. Default cap is 15,000 units. |
| Human gates   | CAPTCHA, OTP, and login walls pause the session. There is no solver and no stealth. A blocked step is not retried.    |
| Two blocks    | Two consecutive `blocked` outcomes auto-pause that site.                                                              |
| Kill switch   | Career → Browser sessions cancels every open session immediately.                                                     |
| Off-domain    | Navigation outside the approved hosts fails the session.                                                              |
| Timeout       | The session becomes `expired`.                                                                                        |
| Proof         | JPEG only, stored like other job proofs (`job-proofs/{session}/{label}.jpg` on B2 when configured).                   |
| Answers       | Drafted with a write-safe model at temperature 0.1. Unknown employment or legal questions stay blank.                 |

Session statuses: `queued`, `connecting`, `logging_in`, `needs_human`, `filling`, `review`, `submitting`, `submitted`, `failed`, `cancelled`, `expired`. A session ends as `submitted`, `failed`, `cancelled`, or `expired`, with a proof image or an error reason (`connect_failed`, `login_required`, `blocked`, `form_unknown`, `timeout`, `site_changed`). `review` cannot jump to `submitted`. Submit approval sets `submitting` and enqueues `submit_approved`.

Live Browserless URLs are bearer secrets. They live only in Redis (`jarvis:browser:live-url:{sessionId}`, TTL = session timeout), are shown only to a signed-in admin, and are stripped before Postgres, logs, or Telegram. Telegram gets a watch notice plus Approve / Skip. Worker commands use `jarvis:browser:cmd:{sessionId}`.

Browserless regions are `sfo`, `lon`, and `ams` (default `lon`). The Connections test calls `POST https://production-{region}.browserless.io/content?token=…` with `{ url: "about:blank" }`. A rejected token is not marked verified. Health probes do not spend units. The worker connects with `playwright-core` `connectOverCDP` and fetches the token per session. The token is never written to disk.

## Google Places

| Mode                | Auth                                                                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api_key` (default) | `X-Goog-Api-Key` from the encrypted `google_places_api_key` row, else `GOOGLE_PLACES_API_KEY`.                                                                                                                                                                |
| `oauth`             | `Authorization: Bearer` plus `X-Goog-User-Project`. Scope `https://www.googleapis.com/auth/maps-platform.places.textsearch` is requested only from **Keys → connect Google** with `?includePlaces=1`. It is not part of the default Calendar / Gmail consent. |
| `auto`              | Key when one is saved. Otherwise OAuth when a token and Cloud project id exist. Otherwise `setup_required`. A chosen mode does not silently use the other credential.                                                                                         |

Search is `POST https://places.googleapis.com/v1/places:searchText`. The field mask is required and has no spaces. The key test requests `places.id` only. Search requests `displayName`, `formattedAddress`, `googleMapsUri`, `websiteUri`, `nationalPhoneNumber`, `rating`, `userRatingCount`, and `nextPageToken`. “No website” is a post-filter on `websiteUri`. Labels are **No website on Google** and **Website on Google**. Empty searches return status `empty` with the query and filters. At most 3 pages of 20. Full results cache for 600 seconds at `jarvis:places:q:{sha256}` when Redis is available. The API key and a bearer token are never sent together.

Usage is logged as surface `search`, operation `web_search`, provider `google_places`, model `places.searchText`.

## Where it lives

| Piece                             | Path                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Policy, sessions, live URL, usage | `src/server/jarvis/browser/`                                                                                                                                                                                                                |
| Places client and key             | `src/server/jarvis/places/`                                                                                                                                                                                                                 |
| Plan and submit proposals         | `proposal-repository.ts` kinds `browser_apply_plan`, `browser_apply_submit`                                                                                                                                                                 |
| Chat tool                         | `placesSearch` (read-only, ResearchAgent), `proposeBrowserApplication` (write, OpsAgent)                                                                                                                                                    |
| Admin UI                          | Keys → **Browser** (`KernelCard`, `AnchorCard`, `BrowserlessCard`, `PlacesCard`) + `/admin/settings/browser-logins` (24h Session Vault); Preferences → `BrowserPolicyCard`; Career and `/admin/chat` → `BrowserSessionPanel` + Places table |
| Worker & Playbooks                | `scripts/job-runner/src/worker.ts`, `src/providers/` (`anchor`, `browserless`, `local`), `src/playbooks/` (`ats`, `naukri`, `instahyre`, `hirist`, `linkedin` assist), plus Inngest `src/inngest/functions/browser-*.ts` (`Kernel`)         |
| Tests                             | `tests/jarvis-v9-addendum-a.test.ts`, `tests/jarvis-v10-browser-router.test.ts`, `tests/jarvis-v10-session-vault.test.ts`                                                                                                                   |

`browserless_token`, `browserless_proxy`, `kernel_api_key`, `anchor_api_key`, and `google_places_api_key` are AES-256-GCM `ProviderSecret` rows (database, then env). Admin status shows `lastFour` only. They stay out of `AI_PROVIDERS`, `HOT_KEY_NAMES`, and `CachedProviderKeys`.

`BrowserSiteConfig`, `BrowserProviderConfig`, and `SiteConnection` (alongside expired `SessionVaultEntry` sweeps) are protected from unintended selective reset wiping. `BrowserSession` rows and their proof keys are removed with the `career_pipeline` reset.

## Routes

| Route                                              | Who                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET/POST/DELETE /api/admin/settings/kernel`       | Admin. Save, test, or clear Kernel API key.                                          |
| `GET/POST/DELETE /api/admin/settings/anchor`       | Admin. Save, test, or clear Anchor API key.                                          |
| `GET/POST/DELETE /api/admin/settings/browserless`  | Admin. Save, test, or clear the token or proxy.                                      |
| `GET/POST /api/admin/browser/providers`            | Admin. Smart Provider Router budgets & priority settings (`BrowserProviderConfig`).  |
| `GET/POST /api/admin/browser/logins`               | Admin. 24h Session Vault status & encrypted login capture (password re-auth gated).  |
| `POST/DELETE /api/admin/browser/logins/[site]`     | Admin. Verify/capture or clear saved vault cookies for a site.                       |
| `GET/POST/DELETE /api/admin/settings/places`       | Admin. Save key, set mode, test, or clear.                                           |
| `GET/POST /api/admin/settings/browser-sites`       | Admin. Save a site mode or clear an auto-pause.                                      |
| `GET /api/jarvis/browser/sessions`                 | Admin. Active sessions, with the live URL attached from Redis.                       |
| `POST /api/jarvis/browser/sessions/[id]`           | Admin. `stop`, `pause`, `resume`, `takeover`, `human_done`, `assist_done`, `submit`. |
| `GET /api/jarvis/browser/sessions/[id]/screenshot` | Admin. JPEG proof.                                                                   |
| `GET /api/admin/browser/usage`                     | Admin. IST month units, cap, and kill switch.                                        |
| `POST /api/admin/browser/kill-switch`              | Admin.                                                                               |
| `POST /api/jarvis/places/actions`                  | Admin. `save_brain`, `create_tasks`, `export_csv`.                                   |
| `GET /api/jarvis/browser/worker/poll`              | Bearer `JOB_RUNNER_TOKEN`.                                                           |
| `GET /api/jarvis/browser/worker/config`            | Bearer. Returns the Browserless token for one non-terminal session.                  |
| `POST /api/jarvis/browser/worker/events`           | Bearer. Status, screenshot, and live URL.                                            |

`/api/jarvis/browser/worker/` uses the same Bearer pass-through as `/api/jarvis/jobs/runner/`. `/api/inngest` stays outside the cookie matcher. Admin pages send `frame-src` for the Browserless production hosts so the live view can render in a sandboxed iframe.

## Run the worker

```bash
cd scripts/job-runner
export PORTFOLIO_APP_URL="https://your-site.vercel.app"
export JOB_RUNNER_TOKEN="jvr_..."
docker compose up -d --build
```

`BROWSER_PROVIDER=local` uses Chromium on the VM (`BROWSER_PROFILE_DIR`, `BROWSER_POLL_MS`). Browserless is chosen per session from Preferences. See [scripts/job-runner/README.md](../scripts/job-runner/README.md).

## Still refused

- `gmail.send` and `/messages/send`.
- Scout or bulk scraping of LinkedIn, Naukri, Instahyre, Hirist.tech, Apna, Indeed, Glassdoor, and Internshala.
- CAPTCHA or OTP solving, stealth flags, and automatic retry of a blocked step.
- Writing a live URL, session cookies, Browserless/Kernel/Anchor token, or Places key into Postgres, logs, Failures Inbox exports, or Telegram.
