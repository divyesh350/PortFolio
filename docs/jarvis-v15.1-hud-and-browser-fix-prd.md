# PRD: Project JARVIS v15.1

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

Unified Flagship HUD Visual Overhaul, 60fps Performance and Interactive Active-Session Browser Agent Fix.

Builds strictly on shipped JARVIS v1-v15 (two-host topology: `PUBLIC_HOST` = divyesh.mezudion.com owner + portfolio + `/hq`; `APP_HOST` = jarvis.mezudion.com tenants; Alembic head `0012_jarvis_v15_flagship_os`). Zero schema migrations for core v15.1 fixes. All v1-v15 features and strict monochrome `cd-*` styling are preserved. Milestones M1 -> M4 run sequentially.

## Targets

- Surfaces: `/admin`, `/hq?mode=personal|hq`, `/admin/chat` (CommandChatV9 + LiveBrowserDock), `backend/app/browser/*`, `backend/app/agents/workflow.py`.
- Visual contract: `cd-*` tokens only; no raw hex, no arbitrary `text-[...px]`, no gold/amber/yellow utilities (`tests/jarvis-v10-ui-monochrome.test.ts` stays green).
- Performance: warm `/admin` hydration < 150ms; 60fps ParticleGlobe, < 5% idle CPU; zero parent re-renders on clock ticks; browser steps resolve within 15s.
- Zero regression: Job Scout (08:30 IST), `scripts/job-runner/`, Tasks, Projects, Goals, Habits, Finance, Obsidian `/vault`, Recruiter AI, two-host isolation (`/api/owner/*` 404 on jarvis).

## 1. Root-cause audit

| Area                   | Defect                                                                                              | Root cause                                                                    | Resolution                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Orb (`/admin`)         | ParticleGlobe cropped, no artifact nodes                                                            | Short grid row, overflow-hidden, uncentered camera                            | `min-h-[460px]` radial stage, square ResizeObserver canvas, SVG reticle, ArtifactsRing with starter fallbacks |
| Top bar                | "Auto" clipped, filter jammed in header                                                             | Multi-row flex competing for width                                            | Single-row `h-12` bar; filter moved under orb                                                                 |
| Widgets                | Clipped Today Pulse, tz names, giant micro apps, empty skills/routines                              | Fixed row heights, unseeded `JarvisSkill`, placeholder shells                 | CSS Grid in view mode, seeded 5 skills, live IST routines, icon tiles, inline inbox refresh                   |
| Chat hygiene           | Debug "Verify via StateQuery / Dump full state" in prod; duplicate Live call; dead-end Spotify chip | Unguarded dev control; two triggers; generic URL                              | Dev-only debug; single Live call; exact deep links + `ui_command`                                             |
| Lag                    | Sluggish `/admin`                                                                                   | 1s clock re-rendering parent, full-DPR WebGL, blocking hydration, grid thrash | Memoized clock, DPR <= 1.5, pause when hidden, SWR Redis hydration, CSS Grid                                  |
| Browser amnesia        | Turn 2 re-searches / re-launches                                                                    | Stateless router                                                              | Inject `active_browser_session` at turn start                                                                 |
| Browser can't navigate | Only click/fill/press/scroll/wait/extract_text                                                      | Blind locators                                                                | Add `navigate`, `back`, `snapshot` with `data-jarvis-ref` refs; 8-step loop                                   |
| Silent media           | Docker Chromium has no Widevine/audio                                                               | Screencast is silent JPEG                                                     | Exact deep link + `open_external_url`; optional Spotify Connect; optional desktop CDP mode                    |

## 2. Part A: HUD overhaul

- Top bar (`h-12`, single row): status dot + label (or SaaS HQ / My OS switcher); center Runtime segmented control Auto | Fast | Deep | Code (`whitespace-nowrap shrink-0`; Code on Owner HQ / Pro+); right: Live Voice, Terminal (HQ only), Edit Layout, Reset, Full Chat. No Today button on `/admin`. Artifact filter removed from header.
- `CommandOrbStage`: `col-span-6`, `min-h-[460px]`, overflow-visible, radial monochrome vignette; square 260px (200px mobile) canvas observed by ResizeObserver, camera `(0,0,3.2)`, DPR <= 1.5, particles <= 2,200, pause on `document.hidden` / offscreen, `React.memo`, state via ref bridge.
- `ArtifactsRing` (r=192) with up to 10 recent `JarvisArtifact` pills, hover pause, preview tooltip; 4 starter nodes when empty. Reticle inner r=148. `OrbJobNodes`: up to 4 tethered active jobs with tabular-nums elapsed.
- Docked under orb: Second Brain, Live Voice, quick prompt; artifact filter + type pills.
- Widgets wired live: MicroApps (icon tiles), CalendarClock (`LiveClockStrip` memo + next 3 events), InboxTriage (inline refresh, draft reply, `gmail.send` blocked), TodayPulse (3 KPIs + toggles), SkillsDeck (auto-seed 5 starters, model/effort/run), RoutinesBoard (system + user schedules, IST countdown, pause/run); owner equivalents on `owner_api:8001`.
- `/admin/chat`: debug controls dev-only; one Live call button (mic icon in composer); exact external URL chips via `window.open(url,"_blank","noopener,noreferrer")`; `browser_start_docker` opens LiveBrowserDock immediately.
- Performance: static CSS Grid in view mode, lazy `react-grid-layout` in Edit Mode; command-center endpoints use `asyncio.gather` + Redis stale-while-revalidate; singleton SSE stores with 2s -> 10s backoff.

## 3. Part B: Browser agent

- `get_active_browser_session(db, tenant_id)` (status in running/paused/takeover/review) + Redis mirror `t:{tenantId}:jarvis:browser:active`; injected into chat and voice-turn state.
- Follow-up browser turns route to `BrowserAgent` with the session pre-bound; never Firecrawl, never a second container. Paused/takeover: tell user to Resume AI.
- `browser_act` gains `navigate` (SSRF-validated, `goto` 15s), `back`, `snapshot` (<= 80 refs `e1..e80`, <= 1,500 char excerpt), ref-first targeting, `fill(submit=True)`, rich acks `{ok, action, previousUrl, currentUrl, urlChanged, title, textExcerpt, interactiveElements}`.
- BrowserAgent: 8-step Observe -> Plan -> Act -> Verify loop; reuse session; verify before claiming success; `request_browser_approval` before login/checkout/submit; glass-box step events.
- Guardrails kept: async-DNS SSRF route guard, 600s takeover mutex, 15s ack timeout, 10-minute idle reaper, orphan cleanup.
- Media: Tier 1 exact Spotify/YouTube search URL + `open_external_url` ui_command + `browser_open_external` chip; Tier 2 optional Spotify Connect; Tier 3 optional `--mode desktop-control` local Chrome CDP bridge.

## 4. Guardrails

No migrations. `job_apply`, Job Scout, Life OS writes, `/vault` taxonomy, B2 keys untouched. `/api/owner/*` 404 on jarvis. ArtifactViewerModal keeps `sandbox="allow-scripts allow-forms"`.

## 5. Milestones and verification

- M1 backend browser fix; M2 command center layout + performance; M3 widget wiring + chat cleanup; M4 tests and regression gate.
- Gate: `bash scripts/verify-backend.sh --check`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:evals`, `pnpm test:e2e`, `CLOUDFLARE_TUNNEL_TOKEN=test docker compose config -q`.
