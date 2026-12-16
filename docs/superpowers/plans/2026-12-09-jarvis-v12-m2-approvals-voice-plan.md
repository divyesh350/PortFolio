# JARVIS v12 Milestone M2 Implementation Plan: Universal Approval Engine & Live Voice Transcript

> **Historical implementation note (v12, Dec 2026).** Current behavior is [system design §22](../../jarvis-system-design.md#22-current-product-how-every-feature-works).

> **Spec:** [2026-12-09-jarvis-v12-m2-approvals-voice-design.md](../specs/2026-12-09-jarvis-v12-m2-approvals-voice-design.md)

---

### Task 1: Universal Approval Engine & SSE Stream (`backend/`)

- Create `backend/app/services/approval_engine.py` (`APPROVAL_EVENTS_CHANNEL`, `decide_approval()` with 60s Redis lock, exception-safe lock deletion on pre-commit failure, full `JarvisProposal` kind handlers, and pub/sub broadcast).
- Add `POST /api/jarvis/approvals/{proposal_id}/decide` and `GET /api/jarvis/approvals/stream` (with immediate `unsubscribe` + `aclose` on disconnect) in `backend/app/api/life_os.py` (or dedicated router registered in `backend/app/main.py`).
- Delegate `/api/jarvis/actions/quick` (`proposal_approve` / `proposal_reject`) in `backend/app/api/life_os.py`, `/api/telegram/webhook` (`prop:approve:` / `prop:reject:`) in `backend/app/api/jarvis.py`, and `pre_router_node` (`_APPROVE_RE` with strict 1-pending-proposal guard) in `backend/app/agents/workflow.py` to `decide_approval()`.

### Task 2: Voice Turn Headers & Next.js Proxy/Fallback Routes

- Upgrade `POST /api/jarvis/voice-turn` in `backend/app/api/jarvis.py` and `src/app/api/jarvis/voice-turn/route.ts` to persist `viaVoice: true` and emit URI-encoded `X-Jarvis-Execution-Steps` (capped to 6 steps), `X-Jarvis-Created-Proposal`, `X-Jarvis-Mutated-Domains`, and `X-Jarvis-Proposals-Changed`.
- Create `src/app/api/jarvis/approvals/[id]/decide/route.ts` (Next.js proxy to `FASTAPI_INTERNAL_URL` with TS fallback) and `src/app/api/jarvis/approvals/stream/route.ts` (SSE proxy to `FASTAPI_INTERNAL_URL` with clean no-op keepalive fallback when unset).

### Task 3: `useApprovalSync()`, `ApprovalCard.tsx`, and `LiveCallStageV2.tsx`

- Create `src/hooks/use-approval-sync.ts` (module-level singleton SSE connection shared across all mounted consumers + `jarvis:approval-decided` window event fallback).
- Create monochrome `src/components/admin/jarvis/ApprovalCard.tsx`.
- Update `src/hooks/use-live-voice-call.ts` to parse `X-Jarvis-Execution-Steps` and `X-Jarvis-Created-Proposal`.
- Upgrade `src/components/admin/jarvis/live-call-drawer.tsx` with `LiveCallStageV2` split layout, live interim transcript, inline Glass-Box step pills, `via Voice` badge, and inline `ApprovalCard` dual-confirmation.

### Task 4: Cross-Surface Wiring (`CommandChatV9`, `LiveBrowserDock`, `NotificationCenter`)

- Replace inline proposal cards in `src/components/admin/chat/CommandChatV9.tsx`, `src/components/admin/browser/LiveBrowserDock.tsx`, and `src/components/admin/notifications/notification-center.tsx` with `ApprovalCard` + `useApprovalSync()`.

### Task 5: M2 Tests & Full CI Verification

- Add `backend/tests/test_m2_approvals_voice.py` and `tests/jarvis-v12-m2-approvals-voice.test.ts`.
- Run `bash scripts/verify-backend.sh --check`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test`, and `pnpm test:evals`.
