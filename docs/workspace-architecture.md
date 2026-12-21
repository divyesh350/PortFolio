# Portfolio and JARVIS development guide

## Where a change belongs

| Change                         | Start here                                      | Contract                                                                                                                                                                                                                                                                |
| ------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser or Career              | `src/components/jarvis/browser`                 | Both route entries share the browser workspace. Check both and the profile and jobs URL fragments.                                                                                                                                                                      |
| Life OS                        | `src/components/jarvis/life-os`                 | Use the resource keys in `use-life-data.ts` to invalidate affected collections after a successful mutation.                                                                                                                                                             |
| Chat, Today, Brain or Settings | Respective folder under `src/components/jarvis` | The workspace hook coordinates state and the panels render it. Keep page layout and navigation in the entry component.                                                                                                                                                  |
| Admin scheduler                | `src/components/admin/schedules`                | Keep the existing serialized data boundary for the server page.                                                                                                                                                                                                         |
| Public portfolio               | `src/server/services/portfolio.service.ts`      | Both public views read a single cached snapshot. Invalidate its tags when changing published content or resumes.                                                                                                                                                        |
| New HTTP operation             | `backend/app/api/<domain>_routes`               | Register the subrouter in the existing domain module. Check path order and include the domain prefix only once.                                                                                                                                                         |
| Assistant routing              | `backend/app/services/neural`                   | Routing, intent matching, cancellation, result projection, deterministic replies, `context_assembler.py`, and `cashflow.py` have separate modules. Turn execution stays in `orchestrator.py`; private facts and tombstones live in `backend/app/rag/memory_service.py`. |

## State and rendering

Keep inputs in React state. The Life OS query client belongs to one mounted workspace. Pass its abort signal to reads and retain previous records on a failed refresh. The goals endpoint is a fallback when the tree cannot provide flat goals. Creating a task refreshes tasks. Deleting a project also refreshes the dependent task list.

The Browser workspace owns one vanilla Zustand store for the latest image. Only the preview subscribes to its pixels. The stream and polling fallback use the same setter. Never put credentials, cookies, screenshots or login tokens into persisted client state. The Personal Chrome extension continues to use its existing authenticated bridge.

Use a lazy panel for optional tab content. Keep the first visible panel immediately available. Use the shared panel loading indicator, menu, status banner and keyboard-accessible tabs. Keep critical actions reachable on a narrow phone and keep automatic scrolling inside the relevant list.

## API and persistence

Declare authenticated endpoints with `SignedInAdmin` and request-scoped database work with `DatabaseSession` from `app.api.dependencies`. These wrap the same FastAPI dependencies used by dependency overrides. Keep transaction ownership explicit. A single SQLAlchemy async session cannot run independent operations concurrently. The Today aggregates share one SQL statement in `app.services.today_metrics`.

Keep the existing proposal checks for writes and submissions. Review behavior on interrupted requests and repeated actions. A schema change still requires coordinated Prisma, SQLAlchemy and migration edits.

## Verification

1. Use the pinned pnpm version, run `pnpm install --frozen-lockfile`, then `pnpm db:generate`.
2. Run `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:evals`, `pnpm test:e2e`, `node --test tests/personal-chrome.test.mjs` and `pnpm build`.
3. From `backend`, run `uv sync --frozen --extra dev`. Run `bash scripts/verify-backend.sh --check` from the repository root. For integration coverage set `JARVIS_TEST_POSTGRES_URL` to an isolated disposable asyncpg database. The fixtures create and drop schemas.
4. For a structural API change, compare the sorted output of `app.main.app.openapi()` on the base branch and the feature branch. Check authenticated requests as well. OpenAPI alone cannot verify authorization or side effects.
5. Smoke-test navigation at phone, tablet and desktop widths. Check a task edit, the job tracker, switching browser sessions, voice cancellation and the settings save path. Use a test account and avoid external submissions.

## Remaining boundaries

Voice capture and live transport still share the voice hook. The neural turn coordinator, browser worker and provider adapters retain their lifecycle and retry logic. Changes there need live microphone, streaming and provider tests. The UI uses a mix of component state, TanStack Query and the frame store. Avoid introducing a global copy of server data.
