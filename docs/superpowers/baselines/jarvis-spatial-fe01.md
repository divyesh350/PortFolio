# JARVIS Spatial Redesign · FE-01 Baseline Record

- **Baseline Commit:** `6e4d1e5` (`Merge pull request #32 from divyesh350/phase-10/agent-first-activation`)
- **Date:** 2026-12-29
- **PRD Source:** `JARVIS-Spatial-UI-UX-Redesign-PRD.md` v1.0

## Route Inventory (16 Pages)

1. `/today` — `src/app/(jarvis)/today/page.tsx`
2. `/chat` — `src/app/(jarvis)/chat/page.tsx`
3. `/tasks` — `src/app/(jarvis)/tasks/page.tsx`
4. `/life-os` — `src/app/(jarvis)/life-os/page.tsx`
5. `/artifacts` — `src/app/(jarvis)/artifacts/page.tsx`
6. `/agents` — `src/app/(jarvis)/agents/page.tsx`
7. `/brain` — `src/app/(jarvis)/brain/page.tsx`
8. `/browser` — `src/app/(jarvis)/browser/page.tsx`
9. `/browser/test` — `src/app/(jarvis)/browser/test/page.tsx`
10. `/career` — `src/app/(jarvis)/career/page.tsx`
11. `/recruiter` — `src/app/(jarvis)/recruiter/page.tsx`
12. `/mail` — `src/app/(jarvis)/mail/page.tsx`
13. `/obsidian` — `src/app/(jarvis)/obsidian/page.tsx`
14. `/skills` — `src/app/(jarvis)/skills/page.tsx`
15. `/settings` — `src/app/(jarvis)/settings/page.tsx`
16. `/login` — `src/app/(jarvis)/login/page.tsx`

Shared boundaries: `layout.tsx`, `loading.tsx`, `error.tsx`, `not-found.tsx`.

## Component Inventory

- `src/components/jarvis/`: **125 `.tsx`** + **30 `.ts`** files (16 subdirectories).
- Protected monochrome surface: `src/app/admin/**`, `src/components/admin/**`, `src/styles/tokens/admin.css`.
- Public portfolio surface: `src/app/(portfolio)/**`, `src/app/u/[username]/**`, `src/styles/tokens/portfolio.css`.

## Existing Infrastructure Reused

- Singleton SSE journal subscriber: `src/components/jarvis/providers.tsx` (`reduceJournalEvent` + exponential backoff + gap snapshot).
- Event reducer: `src/lib/jarvis/event-client.ts`.
- Contracts: `src/lib/jarvis/contracts.ts` (Zod v4).
- Chat UI state: `src/components/jarvis/chat/chat-ui-store.ts` (Zustand).
- Query keys: `src/lib/jarvis/query-keys.ts` (TanStack Query).
- Installed primitives: `@radix-ui/react-dialog`, `@radix-ui/react-switch`, `@radix-ui/react-tabs`, `@radix-ui/react-slot`, `cmdk`, `framer-motion`, `lucide-react`, `three` (`^0.187.0`), `d3-force`.

## Live Browser Baseline Status

- **Code & Governance Baseline:** Complete.
- **Visual/Perf Lab Baseline:** Capture with live authenticated test accounts at `390×844`, `768×1024`, `1024×768`, `1280×800`, `1440×900` before FE-06 cutover.
