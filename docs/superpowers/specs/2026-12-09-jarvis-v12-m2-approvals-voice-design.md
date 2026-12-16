# JARVIS v12 Milestone M2 Design Spec: Universal Approval Engine & Live Voice Transcript

> **Historical implementation note (v12, Dec 2026).** Current behavior is [system design §22](../../jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Status:** Approved Design Spec (Ready for M2 Implementation)  
> **Parent PRD:** [jarvis-v12-prd.md](../../jarvis-v12-prd.md) (Milestone M2, PRD §§7, 8, 10)  
> **Prior Milestone:** [2026-12-09-jarvis-v12-m1-glassbox-browser-design.md](./2026-12-09-jarvis-v12-m1-glassbox-browser-design.md)

---

## 1. Scope & Non-Goals

### In Scope (M2)

1. **Universal Idempotent Approval Engine (`backend/app/services/approval_engine.py`):**
   - `decide_approval(db, redis_client, proposal_id, decision, *, modified_payload=None, channel="web")` with a 60s Redis idempotency lock (`jarvis:approval:lock:{proposalId}`).
   - Exception-safe lock cleanup: deletes `jarvis:approval:lock:{proposalId}` if domain execution fails before DB commit so users can retry immediately.
   - Full `JarvisProposal` kind coverage: `log_expense`, `log_loan_payment`, `finance_entry`, `void_finance_entry`, `reset_loan_payments`, `update_goal`, `goal_update`, `goal_blueprint`, `delete_calendar_event`, `browser_apply_plan`, `browser_apply_submit`, `browser_web_action`, `create_task`, `task_create`, `create_reminder`, `schedule_update`, and `habit_checkin`.
   - `POST /api/jarvis/approvals/{id}/decide` (FastAPI + Next.js proxy/fallback).
   - `GET /api/jarvis/approvals/stream` (FastAPI SSE subscribing to Redis `jarvis:approvals:events` with `: ping\n\n` every 15s and immediate `unsubscribe` + `aclose` on client disconnect, plus Next.js SSE proxy).
   - Unified delegation from `/api/jarvis/actions/quick`, `/api/telegram/webhook` (`prop:approve:<id>`, `prop:reject:<id>`), and `workflow.py` `pre_router_node`.
2. **Strict Voice Approval Safety & Instant Voice Turn Headers:**
   - `pre_router_node` enforces a strict **1-pending-proposal guard** before auto-approving spoken `"yes"` / `"approve"`: if `> 1` proposals are pending, it never guesses and instead asks the user to specify or tap one.
   - `POST /api/jarvis/voice-turn` emits `viaVoice: true` in `JarvisMessage.metadataJson` and adds URI-encoded `X-Jarvis-Execution-Steps` (capped to 6 compact steps), `X-Jarvis-Created-Proposal` (URI-encoded JSON when a proposal is created), `X-Jarvis-Mutated-Domains`, and `X-Jarvis-Proposals-Changed`.
3. **Unified `ApprovalCard.tsx` & Singleton `useApprovalSync()`:**
   - Strictly monochrome `cd-*` component rendered across `CommandChatV9.tsx`, `LiveCallStageV2.tsx`, `LiveBrowserDock.tsx`, and `NotificationCenter`.
   - `useApprovalSync()` shares **one** SSE connection per page across all mounted `ApprovalCard` / surface consumers via a module-level pub/sub registry (with `window` CustomEvent fallback when `FASTAPI_INTERNAL_URL` is unset).
4. **`LiveCallStageV2.tsx`:**
   - Split monochrome interface (Voice Orb + Mute/Interrupt/End + `Operator | Mock Interviewer` mode switcher + TTS provider pill on top/left; live scrolling transcript with interim grey italic user speech, inline Glass-Box step pills, streaming assistant text, `via Voice` badge, and inline `ApprovalCard` supporting dual-confirmation by tap or voice).

### Explicit Non-Goals (Deferred to M3–M5)

- 5-stage compulsory onboarding wizard, `OnboardingDraft`, and 6 behavior dropdowns (**M3**).
- Multi-tenant `Tenant` / RLS / Stripe & Razorpay billing (**M4**).
- `/admin/saas-metrics`, `/u/{username}` share links, and M5 eval expansion (**M5**).

---

## 2. Universal Approval Engine & Cross-Surface Sync

### 2.1 `decide_approval()` Lifecycle

1. Validate `decision in ("approve", "reject", "modify")`.
2. Acquire Redis idempotency lock `SET jarvis:approval:lock:{proposalId} "1" NX EX 60`.
   - If lock already held, query proposal and return `{ ok: True, deduped: True, alreadyResolved: True, proposal }` (HTTP 200).
3. Load `JarvisProposal` (`404` if missing). If `status != "pending"`, release lock cleanly and return `{ ok: True, deduped: True, alreadyResolved: True, proposal }`.
4. **In `try ... except:` (releasing `jarvis:approval:lock:{proposalId}` on exception before DB commit):**
   - If `decision == "modify"`: validate `modified_payload` is a dict and merge into `proposal.payload` before executing approval.
   - If `decision in ("approve", "modify")`: execute side effect for `proposal.kind` (`finance_entry` / `log_expense` / `log_loan_payment` / `void_finance_entry` / `reset_loan_payments`, `update_goal` / `goal_update` / `goal_blueprint`, `delete_calendar_event`, `browser_apply_plan` / `browser_apply_submit` / `browser_web_action`, `create_task` / `task_create`, `create_reminder`, `schedule_update`, `habit_checkin`), set `proposal.status = "approved"`, `proposal.resolvedAt = utc_now()`.
   - If `decision == "reject"`: set `proposal.status = "rejected"`, `proposal.resolvedAt = utc_now()`.
   - Commit DB transaction and call `invalidate_state_snapshot(redis_client)`.
5. Publish `{ "type": "approval_decided", "proposalId": proposal.id, "status": proposal.status, "decision": decision, "kind": proposal.kind, "summary": proposal.summary, "resolvedAt": ..., "channel": channel, "mutatedDomains": mutated }` to Redis channel `jarvis:approvals:events`.

### 2.2 `GET /api/jarvis/approvals/stream`

- Authenticated SSE endpoint (`require_admin`).
- Subscribes to `jarvis:approvals:events` on Redis pub/sub; yields `: ping\n\n` every `15s` when idle; forwards `event: approval_decided\ndata: {...}\n\n` immediately.
- On client disconnect / `asyncio.CancelledError`, `finally:` immediately runs `await pubsub.unsubscribe("jarvis:approvals:events")` and `await pubsub.aclose()`.

---

## 3. Unified Frontend Sync & `LiveCallStageV2`

### 3.1 `useApprovalSync()` (`src/hooks/use-approval-sync.ts`)

- Module-level singleton manager maintains at most **one** `fetch` SSE reader to `/api/jarvis/approvals/stream` per browser tab, reference-counted by active hook subscribers (`mount` increments, `unmount` decrements and aborts stream when `count === 0`).
- Also listens to `window` event `jarvis:approval-decided` so local TS fallback decisions without Redis sync immediately across mounted components.

### 3.2 `ApprovalCard.tsx` (`src/components/admin/jarvis/ApprovalCard.tsx`)

- Props: `proposal`, `onDecided?`, `compact?`, `allowModify?`, `onBeforeAction?`.
- Displays risk tag (`HIGH` for `delete_calendar_event`, `browser_apply_submit`, `reset_loan_payments`, `log_loan_payment`; `MEDIUM` for `log_expense`, `finance_entry`, `browser_web_action`, `goal_blueprint`; `LOW` for tasks/reminders/habits), formatted payload preview, expiry countdown, `[Approve]`, `[Reject]`, and optional `[Modify]` inline JSON/field editor.
- Calls `POST /api/jarvis/approvals/${proposal.id}/decide`, dispatches `jarvis:approval-decided` locally, and invalidates React Query `["admin-state-summary"]`.

### 3.3 `LiveCallStageV2.tsx` & Voice Turn Headers

- `POST /api/jarvis/voice-turn` (FastAPI + Next.js) returns URI-encoded headers:
  - `X-Jarvis-Execution-Steps`: `encodeURIComponent(JSON.stringify(steps.slice(0, 6)))`
  - `X-Jarvis-Created-Proposal`: `encodeURIComponent(JSON.stringify(created_proposals[0]))` (when present)
  - `X-Jarvis-Mutated-Domains`, `X-Jarvis-Proposals-Changed`
- `LiveCallStageV2.tsx` renders:
  - Top/Left compact Voice Orb + Mute + Send/Interrupt + End + `Operator | Mock Interviewer` mode switcher + Murf/Edge selector.
  - Bottom/Right Live Scrolling Transcript with interim user speech (grey italic), inline Glass-Box step pills, assistant replies with `via Voice` badge, and inline `ApprovalCard`s synchronized with spoken `"Yes, approve"` via `useApprovalSync()`.
