# JARVIS v12 Milestone M1 Design Spec: Glass-Box Trace & Smart Browser Fix

> **Historical implementation note (v12, Dec 2026).** Current behavior is [system design §22](../../jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Status:** Approved Design Spec (Ready for M1 Implementation)  
> **Parent PRD:** [jarvis-v12-prd.md](../../jarvis-v12-prd.md) (Milestone M1, PRD §§2, 5, 6, 8, 9, 10)  
> **Architecture Choice:** **Approach B** — 100% of the interactive Docker `BrowserAgent` + Redis command/ack bridge lives in FastAPI (`backend/`) and the ARQ Playwright worker (`local_runner.py`), while Next.js (`src/app/api/jarvis/chat/route.ts` & browser session routes) transparently proxies to `FASTAPI_INTERNAL_URL` when configured and keeps the legacy TypeScript fallback minimal (`Glass-Box SSE`, `error_diagnostic`, `openExternalUrl` Smart Disambiguation, and an honest diagnostic card if Docker mode is selected without FastAPI).

---

## 1. Scope & Non-Goals

### In Scope (M1)

1. Standardized Glass-Box SSE protocol (`step_start`, `thinking_delta`, `step_complete`, `browser_session_event`, `approval_required`, `token`, `mutated_domains`, `done`, `error_diagnostic`, plus `: ping\n\n` 15s keepalive heartbeats) and persisted `JarvisMessage.metadata.executionTrace`.
2. Additive schema columns via Prisma + Alembic `0003_jarvis_v12_m1_browser_glassbox.py`: `BrowserSession.sessionKind`, `BrowserSession.targetUrl`, and `JarvisSettings.browserLaunchDefault`.
3. Shared `BrowserIntentRouter` (DRM/local-audio/personal-app disambiguation vs. Docker Chromium) + 500ms pre-flight health check (`jarvis:worker:heartbeat`, kill switch, SSRF validation, concurrency cap, cloud key check) enforced in both `BrowserAgent` and `POST /api/jarvis/browser/sessions`.
4. General-purpose `BrowserAgent` in FastAPI (`open_external_url`, `start_live_browser_session`, `browser_act`, `request_browser_approval`) bridged over Redis to a persistent, interactive loop in `backend/app/browser/local_runner.py`.
5. Production hardening guardrails: 1-concurrent-session cap + 10-minute idle auto-reaper + worker-startup orphan cleanup, async-DNS Playwright `page.route("**/*")` SSRF blocklist, 600s-TTL `Take Over` Redis mutex + `finally:` cleanup, 15s `browser_act` ack timeout with immediate `Kill` abort, and backwards-compatible SSE `error_diagnostic` parsing in `CommandChatV9.tsx`.
6. Monochrome `/admin/chat` UI upgrades: `ExecutionTraceAccordion.tsx` (live streaming + collapsed post-turn replay) and inline split-pane `LiveBrowserDock.tsx` (45% desktop right split-pane with `[Browser | Context]` tab coexistence, mobile floating pill + fullscreen modal, `<canvas>` `/ws/browser/{session_id}` Take Over, Pause/Resume, Open in My Browser, Save to Brain, Kill).

### Explicit Non-Goals (Deferred to M2–M5)

- Multi-surface `ApprovalCard.tsx`, `POST /api/jarvis/approvals/{id}/decide`, and `LiveCallStageV2.tsx` voice transcripts (**M2**).
- 5-stage compulsory onboarding wizard and 6 `BehaviorPreferencesMatrix` dropdowns (**M3**).
- `Tenant` model, PostgreSQL Row-Level Security (RLS), `t:{tenantId}:` namespacing, and Stripe/Razorpay billing (**M4**).
- `/admin/saas-metrics`, public `/u/{username}` share pages, and full v12 golden eval expansion (**M5**).

---

## 2. Schema & Standardized Glass-Box SSE Contract

### 2.1 Additive Database Changes

Apply identically in `prisma/schema.prisma` (plus `prisma/migrations/20261209000000_jarvis_v12_m1_browser_glassbox/migration.sql`), `backend/app/db/models/jarvis.py`, and `backend/alembic/versions/0003_jarvis_v12_m1_browser_glassbox.py` (`down_revision = "0002_jarvis_assistant_name"`):

| Table            | Column                    | Type & Default                    | Notes                                                                                                                        |
| :--------------- | :------------------------ | :-------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `BrowserSession` | `sessionKind`             | `TEXT NOT NULL DEFAULT 'general'` | Allowed values: `"general" \| "research" \| "job_apply" \| "login_capture"`                                                  |
| `BrowserSession` | `targetUrl`               | `TEXT NULL`                       | Canonical requested URL mirrored alongside legacy `sourceUrl`                                                                |
| `JarvisSettings` | `browserLaunchDefault`    | `TEXT NOT NULL DEFAULT 'ask'`     | Allowed values: `"ask" \| "docker" \| "external"` (read by `BrowserIntentRouter` in M1; preferences dropdown UI ships in M3) |
| `JarvisMessage`  | `metadata.executionTrace` | Existing `JSONB` (`metadata`)     | Stores `{ steps, totalLatencyMs, specialist, model, provider, routeTrace }` without DDL changes                              |

### 2.2 Canonical SSE Streaming Protocol (`POST /api/jarvis/chat`)

Both FastAPI ([backend/app/api/jarvis.py](../../../backend/app/api/jarvis.py)) and Next.js ([src/app/api/jarvis/chat/route.ts](../../../src/app/api/jarvis/chat/route.ts)) emit:

| SSE Event               | Payload Shape                                                                                                                                                                                     | Behavior                                                                                                                |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------- |
| `: ping\n\n`            | SSE comment heartbeat (no event name)                                                                                                                                                             | Sent every `15s` while a turn or active browser tool loop is in progress to keep Cloudflare/Caddy SSE connections alive |
| `step_start`            | `{ stepId: string, phase: "thinking" \| "routing" \| "memory" \| "tool" \| "browser" \| "synthesis", title: string, detail?: string }`                                                            | Opens an active timeline row in `ExecutionTraceAccordion`                                                               |
| `thinking_delta`        | `{ stepId: string, summaryChunk: string }`                                                                                                                                                        | Appends redacted planner rationale / decision checkpoints (never raw prompts or secrets) to the active step             |
| `step_complete`         | `{ stepId: string, status: "ok" \| "warning" \| "error", latencyMs: number, summary?: string, metadata?: Record<string, unknown> }`                                                               | Finalizes the step row with latency badge & expandable details                                                          |
| `browser_session_event` | `{ sessionId: string, status: string, url: string, stepTitle: string, targetMode: "docker" \| "external" \| "cloud", stage?: string }`                                                            | Auto-opens/updates `LiveBrowserDock` in `/admin/chat`                                                                   |
| `approval_required`     | `{ approvalId: string, kind: string, title: string, description: string, payloadPreview?: Record<string, unknown>, actions: Array<{ id: string, label: string, style: string }> }`                | Triggers inline proposal card & `LiveBrowserDock` approval strip when browser approval is requested                     |
| `token`                 | `{ delta: string }`                                                                                                                                                                               | Streams final assistant Markdown (backward-compatible with existing clients)                                            |
| `mutated_domains`       | `{ domains: string[], financeSummary?: unknown }`                                                                                                                                                 | Triggers React Query state snapshot invalidation                                                                        |
| `done`                  | `{ reply, messageId, assistantMessageId, proposals, createdProposals, actionChips, mutatedDomains, executionTrace, routeTrace?, provider?, model?, latencyMs? }`                                  | Finalizes message + persists `executionTrace` on `JarvisMessage.metadata`                                               |
| `error_diagnostic`      | `{ code: string, title: string, explanation: string, remediationAction?: { label: string, type: "open_external" \| "navigate" \| "retry", url?: string, route?: string, retryPrompt?: string } }` | Replaces generic `"encountered an error."` strings with actionable recovery cards                                       |

### 2.3 Next.js Proxy & TypeScript Fallback Behavior

In `src/app/api/jarvis/chat/route.ts`:

- **When `getFastApiBaseUrl()` is set (`FASTAPI_INTERNAL_URL`):** Authenticate session cookie via `requireAdminSession()`, validate body with Zod (`redactSecrets`), forward `POST ${baseUrl}/api/jarvis/chat` with `portfolio_admin_session` cookie and `request.signal` abort propagation, and pipe the raw `ReadableStream` directly to the client with `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, and `X-Accel-Buffering: no`. If the upstream fetch fails to connect, emit a structured `error_diagnostic` (`code: "FASTAPI_UNREACHABLE"`).
- **When `FASTAPI_INTERNAL_URL` is unset (minimal TypeScript fallback):** Emit `step_start`, `thinking_delta`, `step_complete`, and `done.executionTrace` around `runJarvisGraph`, catch all errors into `error_diagnostic` (using `toUserFacingError()`), and run TS `BrowserIntentRouter` (`openExternalUrl` Smart Disambiguation works natively; choosing Docker mode emits `error_diagnostic` `code: "FASTAPI_WORKER_REQUIRED"` with `[↗ Open in My Browser]` and `[⚙ Check Browser Settings]`).

---

## 3. `BrowserIntentRouter`, 500ms Pre-Flight & FastAPI `BrowserAgent`

### 3.1 `BrowserIntentRouter` (`backend/app/browser/intent_router.py` & `src/server/jarvis/browser/intent-router.ts`)

Runs deterministically in `pre_router` / tool routing before any container or LLM browser launch:

1. **Extract Target & Explicit Override:**
   - Parses URLs (`https://...`, `http://...`) or recognizable app/site targets (`spotify`, `netflix`, `youtube`, `youtube music`, `prime video`, `hotstar`, `apple music`, `soundcloud`, `github`, `gmail`, `naukri`, `linkedin`, etc.) and normalizes search targets (e.g., `"open spotify and play lofi music"` -> `https://open.spotify.com/search/lofi%20music`).
   - Detects explicit mode overrides:
     - Docker override (`"in docker"`, `"docker browser"`, `"live view"`, `"sandbox browser"`, `"automated browser"`).
     - External override (`"in my browser"`, `"my own browser"`, `"native app"`, `"desktop app"`, `"new tab"`).
2. **Classify Intent:**
   - **Personal Media / DRM / Audio / Local-Session Domains** (`open.spotify.com`, `spotify.com`, `netflix.com`, `music.youtube.com`, `primevideo.com`, `hotstar.com`, `tv.apple.com`, `soundcloud.com`, `jiosaavn.com`, `gaana.com`): flagged `is_media_or_drm = True` because headless Docker Chromium lacks host audio output and Widevine DRM playback.
   - **Decision Matrix:**
     - Explicit external override OR (`browserLaunchDefault == "external"` and no explicit Docker override) -> `open_external` (emits `browser_open_external` ActionChip + confirmation).
     - Explicit Docker override -> `start_docker` (runs 500ms pre-flight check first).
     - Media/DRM site OR (`browserLaunchDefault == "ask"` on a general open/play/visit prompt) -> `ask_disambiguation` (immediately renders the Smart Disambiguation Card with **`[ ↗ Open in My Browser / <Site> ]`** and **`[ 🖥 Open in Docker Browser (Live View) ]`**, costing zero container RAM).
     - Autonomous research / multi-site compare / form filling / ATS apply (or `browserLaunchDefault == "docker"` on non-DRM sites) -> `start_docker` (subject to pre-flight check).

### 3.2 500ms Pre-Flight Health Check & Direct-Launch Parity

Add `preflight_browser_launch(db, redis_client, *, url, requested_provider=None)` in `backend/app/browser/provider_router.py` wrapped in a `500ms` Redis budget:

1. **SSRF Validation:** Calls `validate_safe_target_url(url)` first (rejecting non-HTTP(S), embedded creds, loopback/private IPs, `.local`/`.internal`, and Docker service hostnames).
2. **Kill Switch:** Checks `settings.browserKillSwitch` -> diagnostic `BROWSER_KILL_SWITCH_ACTIVE`.
3. **1-Session Concurrency Cap:** Checks active `local_indian_ip` sessions (`queued`, `running`, `paused`, `takeover`, `review`) -> diagnostic `BROWSER_CONCURRENCY_LIMIT` if `>= 1` and no cloud fallback is active.
4. **Worker Heartbeat & Cloud Fallback:**
   - `backend/app/jobs/worker.py` writes `jarvis:worker:heartbeat` (`ex=30`) on `on_worker_startup` and refreshes it every `10s` via a background heartbeat task (deleted cleanly in `on_worker_shutdown`).
   - `preflight_browser_launch` reads `jarvis:worker:heartbeat` (`<= 500ms`); if missing/stale and no cloud fallback (`kernel`, `anchor`, `browserless`) is configured, raises `BrowserPreflightError(code="BROWSER_WORKER_OFFLINE", ...)` with remediation `[↗ Open in My Browser]` and `[⚙ Check Browser Settings]`.
5. **Direct-Launch Guard on `POST /api/jarvis/browser/sessions`:**
   - FastAPI `start_v11_browser_session` (`candidate_browser.py`) invokes `preflight_browser_launch` before `create_browser_session`, returning `JSONResponse` `{ error, errorDiagnostic }` (`400` on SSRF/validation, `409` on concurrency/kill switch, `503` on worker offline).
   - Next.js adds `POST /api/jarvis/browser/sessions` (`src/app/api/jarvis/browser/sessions/route.ts`) which proxies `GET`/`POST` to `FASTAPI_INTERNAL_URL` (passing status + `errorDiagnostic` JSON verbatim), or enforces `validateSafeUrl` + returns `503` `FASTAPI_WORKER_REQUIRED` diagnostic when unset.
   - Browser `[Approve & Submit]` actions inside `LiveBrowserDock` continue using `POST /api/jarvis/browser/sessions/{id}` (`{ action: "approve_submit" }`) until M2 ships the unified `POST /api/jarvis/approvals/{id}/decide` engine.

### 3.3 General-Purpose `BrowserAgent` (`backend/app/agents/workflow.py`)

When a turn routes to browser execution (`browser` / `research` specialist with `BrowserIntentRouter`), expose the 4 PRD §6.2 tools with up to 6 bounded tool iterations per turn:

1. `open_external_url(url, label, reason)` — Validates safe HTTP(S) URL and emits `browser_open_external` ActionChip + `browser_session_event(targetMode="external")`.
2. `start_live_browser_session(url, objective, provider_preference="local_indian_ip", session_kind="general")` — Runs `preflight_browser_launch` + `create_browser_session`, emits `browser_session_event(targetMode="docker" | "cloud")`, and waits briefly (`<= 4s`) for initial `running` state.
3. `browser_act(session_id, action, target_description, value="")` — Executes one bounded Playwright action (`click | fill | press | scroll | wait | extract_text`) via the Redis command/ack bridge (see §4). Returns extracted page title/URL/text or diagnostic/mutex state.
4. `request_browser_approval(session_id, action_summary)` — Captures screenshot/status, creates a gating `JarvisProposal` via `ensure_submit_proposal`, transitions session to `status="review"`, and emits `browser_session_event` + `approval_required`.

---

## 4. `local_runner.py` Redis Bridge & Mandatory Guardrails

### 4.1 Worker Startup Orphan Cleanup (`backend/app/jobs/worker.py`)

In `on_worker_startup`:

- Query Postgres for any `BrowserSession` where `providerUsed == "local_indian_ip"` and `status IN ("queued", "running", "paused", "takeover", "review")`.
- Mark each as `status = "failed"`, `errorKind = "worker_restarted"`, `stage = "orphan_cleanup"`, `endedAt = utc_now()`, append a step log note, and delete `jarvis:browser:lock:{id}` and `jarvis:browser:frame:latest:{id}` from Redis.
- This guarantees container restarts or OOM kills never permanently block the 1-concurrent-session cap.

### 4.2 Interactive General Session Loop & 10-Minute Idle Auto-Reaper (`backend/app/browser/local_runner.py`)

- **Startup Concurrency Verification:** Before launching Chromium, verify no other active `local_indian_ip` session (`id != session_id`) is running in DB; if one exists, mark this queued session `failed` (`errorKind="concurrency_limit"`) and return cleanly.
- **Persistent Loop for `sessionKind in ("general", "research")`:**
  - Launches Chromium, attaches async `_ssrf_route_guard` on `context.route("**/*", ...)`, loads Vault cookies (if any), starts CDP `Page.startScreencast` (`<= 4 FPS`, JPEG quality `60`, max `1280x720`), and navigates to `targetUrl`.
  - Instead of closing immediately after `inner_text()`, enters an interactive command/idle loop watching `stop_event` and `last_activity_monotonic`.
  - **Deterministic Playwright `browser_act` Executor (`execute_page_action`):** Translates `browser_act` commands (`click`, `fill`, `press`, `scroll`, `wait`, `extract_text`) without any worker-side LLM call using a bounded Playwright locator cascade (`targetDescription` as CSS selector if valid/explicit, else `get_by_role("button" | "link" | "textbox" | "searchbox", name=...)`, `get_by_label`, `get_by_placeholder`, `get_by_text`) and returns `{ ok, url, title, textExcerpt, interactiveSummary }` so `BrowserAgent` in FastAPI has live DOM context for subsequent steps.
  - **10-Minute (`600s`) Idle Auto-Reaper:** Any `browser_act`, `resume`, `takeover` user input, or `approve_submit` refreshes `last_activity_monotonic`. A watchdog loop checks `time.monotonic() - last_activity_monotonic >= 600`; upon expiry, transitions `session_row.status = "idle_expired"`, `stage = "idle_timeout"`, `endedAt = utc_now()`, publishes status over `jarvis:browser:frames:{sessionId}`, and exits cleanly.
  - Preserves existing `job_apply` / `apply` form-fill + `ensure_submit_proposal` behavior when `sessionKind == "job_apply"` (or `mode == "job_apply"`).

### 4.3 Async-DNS Playwright SSRF Guard (`context.route("**/*", ...)`)

Before `page.goto()`, attach `await context.route("**/*", _ssrf_route_guard)` to check every document navigation, redirect, frame, XHR/fetch, and subresource:

1. Reject any scheme not in `{"http", "https"}` and any URL containing embedded credentials (`username` / `password`).
2. Reject blocked hostnames immediately: `localhost`, `ip6-localhost`, `0.0.0.0`, `169.254.169.254`, hostnames ending in `.local` or `.internal`, and internal Docker service hostnames (`api`, `postgres`, `redis`, `obsidian`, `caddy`, `web`, `worker`, `cloudflared`, `local-llm`, `migrate`, `migrate-backend`).
3. If `hostname` parses as an IP literal, reject unless it is strictly global/public (blocking private, loopback, link-local, multicast, reserved, unspecified, IPv4-mapped private IPv6).
4. Otherwise, resolve via `await asyncio.get_running_loop().getaddrinfo(hostname, None, type=socket.SOCK_STREAM)` (with a bounded 60s in-memory hostname->bool cache so subresource bursts under `**/*` never block the asyncio event loop or repeatedly hammer DNS) and abort any request whose resolved address set contains any non-public IP (`route.abort("blockedbyclient")`).

### 4.4 Take Over Mutex (`jarvis:browser:lock:{sessionId}`, 600s TTL)

- **Acquiring Lock:** `send_session_command` in `session_manager.py` sets `jarvis:browser:lock:{sessionId}` to `"takeover"` or `"paused"` with `ex=600` whenever transitioning to `"takeover"` or `"paused"`.
- **Refreshing Lock:** Any `"input"` command relayed via `/ws/browser/{session_id}` while in `"takeover"` refreshes `jarvis:browser:lock:{sessionId}` (`ex=600`) and updates `last_activity_monotonic` in the worker.
- **Releasing Lock:** `"resume"`, `"human_done"`, `"assist_done"`, `"approve_submit"`, and `"kill"` delete `jarvis:browser:lock:{sessionId}`.
- **Enforcement:** Both `browser_act` (in `session_manager.py`) and the `browser_act` handler in `local_runner.py` inspect `jarvis:browser:lock:{sessionId}` (and `session_row.status`) before executing any AI command; if locked, `browser_act` returns immediately: `{ "ok": False, "blockedByUserControl": True, "status": lock_val, "message": "Session is currently paused or under user Take Over control." }`.

### 4.5 15s `browser_act` Command/Ack Bridge, Immediate Kill Abort & `finally:` Cleanup

- **`send_browser_act_command(db, redis_client, session_id, act, target, value)` in `session_manager.py`:**
  1. Checks `session_row.status` and `jarvis:browser:lock:{sessionId}` first (fast return if `"takeover"`/`"paused"` or terminal status).
  2. Generates `cmd_id = new_id()`.
  3. Subscribes to **both** `jarvis:browser:ack:{cmd_id}` and `jarvis:browser:ctrl:{session_id}` **before** publishing the `browser_act` payload to `jarvis:browser:ctrl:{session_id}` (zero publish-before-subscribe race).
  4. Awaits matching ack or `kill`/`stop` event with strict `15.0s` timeout:
     - On `kill`/`stop`: aborts immediately (`{ "ok": False, "errorCode": "BROWSER_SESSION_KILLED", "error": "Browser session was stopped by user." }`).
     - On `15.0s` timeout: aborts cleanly (`{ "ok": False, "errorCode": "BROWSER_COMMAND_TIMEOUT", "error": "Browser action timed out after 15s." }`).
- **Guaranteed `finally:` Cleanup in `local_runner.py`:**
  - Always cancels control/idle tasks, sends `Page.stopScreencast` (suppressed if already closed), closes `context` and `browser`, and deletes `jarvis:browser:lock:{session_id}` and `jarvis:browser:frame:latest:{session_id}`.

---

## 5. Frontend Glass-Box & Inline `LiveBrowserDock` UI (`/admin/chat`)

All new TSX components under `src/components/admin/` strictly obey `tests/jarvis-v10-ui-monochrome.test.ts` (use `cd-*` design tokens from `src/app/globals.css`, zero hex literals in `.tsx`, zero `[var(--cd-...)]` brackets, zero `text-[...px]` arbitrary sizes, and zero yellow/gold/amber classes).

### 5.1 `ExecutionTraceAccordion.tsx` (`src/components/admin/chat/ExecutionTraceAccordion.tsx`)

- **Live Streaming State:** Expanded by default while `isStreaming` is true:
  - Header: `▾ Working on your request (1.4s)` with live elapsed counter.
  - Rows per `TraceStep`: monochrome pulse dot (`running`), check icon + latency (`✓ 120ms`), warning/error indicator, plus expandable `thinking_delta` rationale & tool summary lines.
- **Completed / Persisted State:** Auto-collapses upon `done` into a single clickable pill above the assistant reply (`▸ Completed 4 steps · OpsAgent + BrowserRouter · 1.8s`), reading `msg.metadata?.executionTrace` on reload and falling back cleanly to legacy `routeTrace` telemetry for older v10/v11 messages.

### 5.2 `LiveBrowserDock.tsx` (`src/components/admin/browser/LiveBrowserDock.tsx`)

Replaces inline `<BrowserSessionPanel />` in `CommandChatV9.tsx` (while leaving `BrowserSessionPanel` intact on `/admin/career`).

- **Desktop Coexistence & Responsive Layout:**
  - Right-hand panel in `CommandChatV9.tsx` manages a shared right-pane view state (`rightPaneMode: "closed" | "context" | "browser"`).
  - Receiving `browser_session_event` (or detecting an active session on load) sets `rightPaneMode = "browser"` and opens `LiveBrowserDock` as a **45% desktop right split-pane** beside the chat thread (with `[Expand Fullscreen]` and `[Collapse to Pill]` controls).
  - Header & right-pane tab bar provide a crisp `[Browser | Context]` pill switch whenever a browser session is active/collapsed so `ChatContextDrawer` stays one click away without 3-column crowding.
  - **Mobile (`< lg`):** Renders a floating bottom status bar above the composer (`● Live Browser: <site> — Tap to Watch`) that expands into a full-screen interactive modal.
- **Dock Chrome, `<canvas>` & Controls:**
  - **Top Chrome Bar:** Status pill (`Connecting · AI Driving · Paused · You Have Control · Waiting for Approval · Ended`), provider pill (`Docker Chromium` / `Kernel` / `Browserless`), address bar showing `targetUrl` / `sourceUrl`, and controls: `[Pause / Resume]`, `[Take Over / Hand Back]`, `[↗ Open in My Browser]`, `[Save to Brain]`, `[Kill]`.
  - **Canvas Relay:** Reuses the authenticated `/ws/browser/{session_id}` WebSocket `<canvas>` screencast and Take Over mouse click, wheel, and text/Enter forwarding, showing subtle monochrome crosshairs & input bar only while `status === "takeover"`.
  - **Bottom Step Feed & Approval Strip:** Displays the latest 3 `stepLogJson` entries in real time and highlights an inline approval strip when `status === "review"` (`[Approve & Submit]` / `[Take Over Instead]` / `[Kill]`).

### 5.3 ActionChips & SSE Error Safety (`CommandChatV9.tsx` & `outbound-formatter.ts`)

- Extend `ActionChip` union & `sanitizeActionChips()` in `src/server/jarvis/formatters/outbound-formatter.ts`:
  - `browser_open_external`: `{ id, kind: "browser_open_external", label, url, siteLabel? }` (validated `http:`/`https:` URL; opens in new tab with `noopener,noreferrer` and settles pill).
  - `browser_start_docker`: `{ id, kind: "browser_start_docker", label, url, objective?, mode? }` (posts `POST /api/jarvis/browser/sessions`; on success opens `LiveBrowserDock`, on `400/409/503` renders `error_diagnostic` recovery card).
  - `open_route`: `{ id, kind: "open_route", label, route }` (only allows safe internal `/admin/*` paths; navigates via Next.js router).
- Upgrade `handleSseEvent` in `CommandChatV9.tsx`:
  - Ignores SSE `: ping` comment heartbeats automatically.
  - Handles `step_start`, `thinking_delta`, `step_complete`, `browser_session_event`, `approval_required`, `error_diagnostic`, `token`, `mutated_domains`, `done`, and legacy `error` (`data.message || data.error || "${activeAssistantName} encountered an error."` — never swallowing explicit error strings).
  - Renders `error_diagnostic` blocks inline with title, plain-English explanation, diagnostic code badge, and clickable remediation CTA (`Open in My Browser`, `Check Browser Settings`, `Retry`).

---

## 6. Verification Plan & Ship Criteria

1. **Backend Tests (`bash scripts/verify-backend.sh --check`):**
   - Enhance `FakeRedis.pubsub()` / `PubSubDouble` in `backend/tests/fakes.py` so real pub/sub channel routing (`subscribe` + `publish` delivery) works in unit tests without live Redis.
   - `BrowserIntentRouter` disambiguation (Spotify/Netflix/YouTube Music, explicit `"in docker"` / `"in my browser"` overrides, `browserLaunchDefault` modes).
   - 500ms pre-flight heartbeat offline (`BROWSER_WORKER_OFFLINE`) + direct `POST /api/jarvis/browser/sessions` SSRF/worker checks.
   - Async-DNS SSRF `page.route` tests (`localhost`, `127.0.0.1`, `169.254.169.254`, `10.0.0.1`, `192.168.1.1`, `http://api:8000`, `http://postgres:5432`, `http://redis:6379`, `http://obsidian:3000`, plus mocked private DNS resolution).
   - Take Over Redis mutex (`600s` TTL, blocks `browser_act` cleanly, cleared on `resume` and in `finally:`).
   - `15s` `browser_act` timeout + immediate `kill` abort + `10m` idle reaper + `1`-concurrent-session cap + `worker.py` startup orphan cleanup.
   - `POST /api/jarvis/chat` SSE lifecycle test asserting `step_start` -> `thinking_delta` -> `step_complete` -> `error_diagnostic` / `done.executionTrace` persisted in `JarvisMessage.metadataJson`.
2. **Frontend & CI Gates (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`):**
   - `tests/jarvis-v10-ui-monochrome.test.ts` passes with `ExecutionTraceAccordion.tsx` & `LiveBrowserDock.tsx`.
   - New unit tests for M1 SSE parser (`error_diagnostic`, `data.message` + `data.error` fallback), `ActionChip` sanitization (`browser_open_external`, `browser_start_docker`, `open_route`), TS `BrowserIntentRouter`, and `/api/jarvis/chat` FastAPI SSE proxy pass-through.
3. **Acceptance Check:** Asking `"open the browser then open spotify and play lofi music"` streams live Glass-Box steps, renders the Smart Disambiguation Card, opens Spotify cleanly in native browser or launches live interactive Docker Chromium inside `LiveBrowserDock` with zero `"encountered an error."` crashes.
