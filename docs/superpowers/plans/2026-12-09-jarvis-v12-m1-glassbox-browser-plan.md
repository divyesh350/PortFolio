# JARVIS v12 Milestone M1 Implementation Plan: Glass-Box Trace & Smart Browser Fix

> **Historical implementation note (v12, Dec 2026).** Current behavior is [system design §22](../../jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Spec:** [2026-12-09-jarvis-v12-m1-glassbox-browser-design.md](../specs/2026-12-09-jarvis-v12-m1-glassbox-browser-design.md)  
> **Approach:** Approach B — Full interactive Docker `BrowserAgent` + Redis command/ack bridge in FastAPI (`backend/`) and ARQ Playwright worker (`local_runner.py`), transparent SSE/session bridge in Next.js when `FASTAPI_INTERNAL_URL` is configured, and minimal TypeScript fallback (`Glass-Box SSE`, `error_diagnostic`, `openExternalUrl` Smart Disambiguation, and clean diagnostic prompt when Docker mode is requested without FastAPI).

---

## Execution Order (TDD & Verify-Per-Phase)

Execute Tasks 1–6 sequentially, verifying unit tests, linters, and typechecks after each logical unit before moving to the next.

---

### Task 1: Additive Schema & Migrations (`Prisma` + `Alembic 0003`)

**Files to modify/create:**

- `prisma/schema.prisma`
- `prisma/migrations/20261209000000_jarvis_v12_m1_browser_glassbox/migration.sql` (new)
- `backend/app/db/models/jarvis.py`
- `backend/alembic/versions/0003_jarvis_v12_m1_browser_glassbox.py` (new)

**Steps:**

1. Add additive fields to `BrowserSession` (`sessionKind String @default("general")`, `targetUrl String?`) and `JarvisSettings` (`browserLaunchDefault String @default("ask")`) in `prisma/schema.prisma` and matching SQLAlchemy mapped columns in `backend/app/db/models/jarvis.py`.
2. Create Prisma SQL migration (`ALTER TABLE "BrowserSession" ADD COLUMN IF NOT EXISTS ...`, `ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS ...`) and idempotent Alembic `0003_jarvis_v12_m1_browser_glassbox.py` (`down_revision = "0002_jarvis_assistant_name"`).
3. Run `pnpm db:generate` (if Prisma CLI is available locally) and `bash scripts/verify-backend.sh --fast` to verify clean Python syntax & Ruff compliance.

---

### Task 2: FastAPI `BrowserIntentRouter`, Pre-Flight Check, SSRF Guard & Redis Bridge

**Files to modify/create:**

- `backend/app/browser/intent_router.py` (new)
- `backend/app/browser/provider_router.py`
- `backend/app/browser/session_manager.py`
- `backend/app/browser/local_runner.py`
- `backend/app/jobs/worker.py`
- `backend/app/api/candidate_browser.py`

**Steps:**

1. **Test-first (`backend/tests/fakes.py` + `backend/tests/test_m1_glassbox_browser.py`):**
   - Enhance `FakeRedis.pubsub()` / `PubSubDouble` in `backend/tests/fakes.py` to support real channel-scoped `subscribe`/`publish` message delivery for command/ack unit tests.
   - Write failing tests for:
     - `BrowserIntentRouter` (Spotify `"open the browser then open spotify and play lofi music"` -> `ask_disambiguation` with canonical `https://open.spotify.com/search/lofi%20music`; explicit `"in docker"` vs `"in my browser"` overrides; `browserLaunchDefault` `"ask" | "docker" | "external"`).
     - `preflight_browser_launch` (SSRF check, kill switch, 1-session concurrency cap, `500ms` Redis `jarvis:worker:heartbeat` missing -> `BROWSER_WORKER_OFFLINE`).
     - Async-DNS SSRF guard (`localhost`, `127.0.0.1`, `169.254.169.254`, `10.0.0.5`, `192.168.1.10`, `http://api:8000`, `http://postgres:5432`, `http://redis:6379`, `http://obsidian:3000`, mocked private DNS lookup).
     - `Take Over` Redis mutex (`jarvis:browser:lock:{sessionId}` with `600s` TTL, blocking `browser_act` until `resume`, cleared in `finally:`).
     - `browser_act` `15s` timeout + immediate `kill` abort + `10m` idle reaper + `worker.py` startup orphan cleanup.
2. **Implement `backend/app/browser/intent_router.py`:**
   - Implement domain matching (Spotify, Netflix, YouTube Music, Prime Video, Hotstar, Apple Music, SoundCloud, JioSaavn, Gaana, Gmail, GitHub, LinkedIn, Naukri), explicit mode override parsing, canonical search URL builder, and `BrowserIntentDecision` dataclass.
3. **Implement `backend/app/browser/provider_router.py`:**
   - Add `WORKER_HEARTBEAT_KEY = "jarvis:worker:heartbeat"`, `BrowserPreflightError(code, title, explanation, remediation_action)`, and `preflight_browser_launch(...)` executing within a `0.5s` Redis timeout budget.
4. **Implement `backend/app/browser/session_manager.py`:**
   - Add `browser_lock_key(session_id)`, `browser_ack_channel(cmd_id)`, `is_blocked_host_or_ip(hostname)` (shared async-DNS helper with 60s in-memory TTL cache), `acquire_browser_lock(..., ttl=600)`, `refresh_browser_lock(...)`, `release_browser_lock(...)`.
   - Persist `sessionKind` and `targetUrl` in `create_browser_session()` / `serialize_browser_session()`.
   - Update `send_session_command()` to set/refresh/delete `jarvis:browser:lock:{sessionId}` on `takeover`/`paused`/`input`/`resume`/`human_done`/`assist_done`/`approve_submit`/`kill`.
   - Add `send_browser_act_command()` subscribing to `jarvis:browser:ack:{cmdId}` + `jarvis:browser:ctrl:{sessionId}` _before_ publishing to `jarvis:browser:ctrl:{sessionId}`, enforcing the `Take Over` mutex check and `15.0s` timeout + immediate `kill` abort.
5. **Implement `backend/app/browser/local_runner.py` & `backend/app/jobs/worker.py`:**
   - In `worker.py`: write/refresh `jarvis:worker:heartbeat` every `10s` (`ex=30`), delete on shutdown, and add `cleanup_orphaned_local_sessions()` on `on_worker_startup` marking stuck `local_indian_ip` sessions `failed` (`errorKind="worker_restarted"`) and clearing Redis lock/frame keys.
   - In `local_runner.py`: verify `1`-concurrent-session cap on startup, attach async `_ssrf_route_guard` on `context.route("**/*", ...)`, add `execute_page_action()` deterministic Playwright locator cascade (`click`, `fill`, `press`, `scroll`, `wait`, `extract_text`), run persistent command + `600s` idle auto-reaper loop for `sessionKind in ("general", "research")`, refuse AI `browser_act` while `jarvis:browser:lock:{sessionId}` or status is `"takeover"`/`"paused"`, refresh `last_activity` on Take Over inputs / resume / actions, and guarantee lock/frame-cache/screencast/context/browser cleanup in `finally:`.
6. **Upgrade `POST /api/jarvis/browser/sessions` in `backend/app/api/candidate_browser.py`:**
   - Accept optional `sessionKind` (`"general"` default), call `preflight_browser_launch`, and return structured `JSONResponse` `{ error, errorDiagnostic }` (`400`/`409`/`503`) on pre-flight or SSRF rejection.
7. Run `bash scripts/verify-backend.sh --check` until green.

---

### Task 3: FastAPI Glass-Box SSE & General `BrowserAgent`

**Files to modify:**

- `backend/app/agents/workflow.py`
- `backend/app/api/jarvis.py`

**Steps:**

1. **Test-first (`backend/tests/test_m1_glassbox_browser.py`):**
   - Add SSE stream tests for `POST /api/jarvis/chat` verifying:
     - `"open the browser then open spotify and play lofi music"` emits `step_start`, `thinking_delta`, `step_complete`, and `done` with `browser_open_external` + `browser_start_docker` `actionChips` and `executionTrace` persisted in `JarvisMessage.metadataJson`.
     - Unhandled runtime/Redis exceptions in `run_jarvis_turn` emit `error_diagnostic` (never crashing mid-stream or returning bare `{"error": ...}` without diagnostic fields).
     - Periodic `: ping\n\n` SSE keepalive emission helper works cleanly during slow async tool turns.
2. **Update `backend/app/agents/workflow.py`:**
   - Expand `TurnExecutionHooks` with `on_step_start`, `on_thinking_delta`, `on_step_complete`, `on_browser_session_event`, `on_approval_required`.
   - Integrate `classify_browser_intent()` in `pre_router_node` / `specialist_node` (reading `settings.browserLaunchDefault`), producing immediate Smart Disambiguation ActionChips for `ask_disambiguation` / `open_external` without launching containers.
   - Add `browser` specialist / toolset (`open_external_url`, `start_live_browser_session`, `browser_act`, `request_browser_approval`) with bounded multi-step loop (up to 6 steps) emitting live Glass-Box steps and `browser_session_event` payloads.
   - Collect structured `executionTrace` (`steps`, `totalLatencyMs`, `specialist`, `model`, `provider`) into `TurnResult` and `JarvisMessage.metadataJson["executionTrace"]`.
3. **Update `backend/app/api/jarvis.py`:**
   - Wire new `TurnExecutionHooks` callbacks to `_sse_event(...)`.
   - Wrap SSE queue consumer with a `15s` keepalive wait emitting `: ping\n\n` while `_run()` is active.
   - Replace narrow `except (RuntimeError, ...)` with catch-all `except Exception` (preserving `asyncio.CancelledError`), redacting internal details and emitting structured `error_diagnostic` (`code`, `title`, `explanation`, `remediationAction`).
4. Run `bash scripts/verify-backend.sh --check` until green.

---

### Task 4: Next.js SSE Proxy, Minimal TypeScript Fallback & ActionChips

**Files to modify/create:**

- `src/server/jarvis/formatters/outbound-formatter.ts`
- `src/server/jarvis/browser/intent-router.ts` (new)
- `src/server/jarvis/graph/state.ts`
- `src/server/jarvis/graph/workflow.ts`
- `src/server/jarvis/chat-service.ts`
- `src/app/api/jarvis/chat/route.ts`
- `src/app/api/jarvis/browser/sessions/route.ts`
- `src/app/api/jarvis/browser/sessions/[id]/route.ts`

**Steps:**

1. **Extend `ActionChip` contracts in `src/server/jarvis/formatters/outbound-formatter.ts`:**
   - Add `BrowserOpenExternalActionChip`, `BrowserStartDockerActionChip`, and `OpenRouteActionChip` + strict URL/internal-route sanitization inside `sanitizeActionChips()`.
2. **Add minimal TS `BrowserIntentRouter` (`src/server/jarvis/browser/intent-router.ts`):**
   - Mirror deterministic Smart Disambiguation (`ask_disambiguation` / `open_external`) and safe target URL extraction (`open.spotify.com/search/...`, etc.).
3. **Update `src/server/jarvis/graph/*` & `src/server/jarvis/chat-service.ts`:**
   - Add `ExecutionTraceStep` / `ExecutionTracePayload` types to `state.ts` and persist `executionTrace` in `ChatMessageMetadata`.
   - Emit `step_start`, `thinking_delta`, `step_complete` hooks cleanly around `preRouteTurn` -> `planner` -> specialist -> `synthesizer`, and trigger Smart Disambiguation in `preRouteTurn` (or emit `FASTAPI_WORKER_REQUIRED` diagnostic if Docker mode is explicitly requested while `FASTAPI_INTERNAL_URL` is unset).
4. **Upgrade `src/app/api/jarvis/chat/route.ts`:**
   - When `getFastApiBaseUrl()` is set: authenticate session, validate payload, forward `POST ${baseUrl}/api/jarvis/chat` with `portfolio_admin_session` cookie, and stream FastAPI SSE directly without buffering (emitting `error_diagnostic` `FASTAPI_UNREACHABLE` on upstream connection failure).
   - When `getFastApiBaseUrl()` is unset: stream `step_start`, `thinking_delta`, `step_complete`, `done.executionTrace`, `: ping\n\n` (15s interval), and `error_diagnostic` on failure.
5. **Upgrade `src/app/api/jarvis/browser/sessions/route.ts` & `[id]/route.ts`:**
   - Forward `GET`/`POST` to `FASTAPI_INTERNAL_URL` when set (preserving status + `errorDiagnostic` JSON); in standalone TS mode, add `POST` enforcing SSRF URL validation + returning `503` `{ error, errorDiagnostic: { code: "FASTAPI_WORKER_REQUIRED", ... } }`.

---

### Task 5: Monochrome `/admin/chat` UI (`ExecutionTraceAccordion` + `LiveBrowserDock`)

**Files to modify/create:**

- `src/components/admin/chat/ExecutionTraceAccordion.tsx` (new)
- `src/components/admin/browser/LiveBrowserDock.tsx` (new)
- `src/components/admin/chat/CommandChatV9.tsx`

**Steps:**

1. **Create `src/components/admin/chat/ExecutionTraceAccordion.tsx`:**
   - Build strictly monochrome (`cd-*` CSS tokens only, zero raw hex, zero `text-[...px]` arbitrary sizes).
   - Support live `steps` streaming mode (expanded by default with elapsed timer, monochrome pulse dot on running steps, expandable rationale/tool details) and completed/persisted mode (auto-collapsed single-line pill above assistant replies, hydrated from `msg.metadata?.executionTrace` with `routeTrace` fallback).
2. **Create `src/components/admin/browser/LiveBrowserDock.tsx`:**
   - Build strictly monochrome right split-pane (`w-full lg:w-[45%]`) + `[Expand Fullscreen]` + `[Collapse to Pill]` + `[Browser | Context]` tab switcher + mobile floating bottom pill & full-screen modal.
   - Connect to `/ws/browser/{session_id}` `<canvas>` screencast, wire Top Chrome Bar (`[Pause / Resume]`, `[Take Over / Hand Back]`, `[↗ Open in My Browser]`, `[Save to Brain]`, `[Kill]`), address bar, bottom 3-step feed, and inline approval strip when `status === "review"`.
   - Accept external session updates pushed via SSE `browser_session_event` as well as `/api/jarvis/browser/sessions?active=1` snapshot sync.
3. **Update `src/components/admin/chat/CommandChatV9.tsx`:**
   - Replace inline `<BrowserSessionPanel />` with `LiveBrowserDock` + right-pane state (`rightPaneMode: "closed" | "context" | "browser"`).
   - Parse all M1 SSE events (`step_start`, `thinking_delta`, `step_complete`, `browser_session_event`, `approval_required`, `error_diagnostic`, `token`, `mutated_domains`, `done`, and legacy `error` reading `data.message || data.error`).
   - Render `ExecutionTraceAccordion` during streaming and above completed assistant messages, render `error_diagnostic` recovery cards with actionable buttons, and handle `browser_open_external`, `browser_start_docker`, and `open_route` ActionChips cleanly.

---

### Task 6: Frontend Tests & Full Cross-Stack CI Verification

**Files to create/run:**

- `tests/jarvis-v12-m1-glassbox-browser.test.ts` (new)

**Steps:**

1. Write unit tests in `tests/jarvis-v12-m1-glassbox-browser.test.ts` covering:
   - `ActionChip` sanitization for `browser_open_external`, `browser_start_docker`, and `open_route` (including rejecting unsafe `javascript:`/`file:` URLs and non-`/admin` routes).
   - TS `BrowserIntentRouter` disambiguation for Spotify/Netflix/YouTube Music, explicit overrides, and `browserLaunchDefault`.
   - SSE `error_diagnostic` + `data.message || data.error` fallback parser helper and `/api/jarvis/chat` proxy routing behavior when `FASTAPI_INTERNAL_URL` is set vs. unset.
2. Run the full verification suite cleanly:
   - `bash scripts/verify-backend.sh --check`
   - `pnpm format:check`
   - `pnpm lint`
   - `pnpm typecheck`
   - `pnpm test`
   - `pnpm test:evals`
   - `CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q`
