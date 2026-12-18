# JARVIS Implementation Tracker

**Purpose:** Track every requirement and acceptance criterion from the JARVIS Implementation Plan (Tickets 00-16).

**Last Updated:** Fri Dec 18 2026
**Branch:** `impl/jarvis-tickets-00-16`

Historical check results below describe the previous run. Current evidence and
open gates are recorded in [JARVIS-HANDOVER.md](./JARVIS-HANDOVER.md).

---

## Ticket 00 — Establish the baseline

**VERIFIED for migration rehearsal.** Fresh Prisma install, populated upgrade,
pgvector initialization, snapshot restore and redeploy passed on disposable
PostgreSQL. Alembic-only adoption remains outside this verification.

### Requirements

- [x] Feature branch created from main at appropriate commit
- [ ] Docker Postgres running for development
- [ ] All Prisma migrations applied (head at 0016_jarvis_complete_platform)
- [ ] Database seeded with reference content
- [ ] All checks pass before proceeding

### Acceptance Criteria

- [x] Feature branch created and checked out
- [ ] Docker Postgres container running with jarvis user/database
- [ ] All 33 Prisma migrations + Alembic 0016 applied
- [ ] Database seeded successfully
- [ ] All verification commands pass with 0 failures

### Verification Status

- `pnpm test`: 23 passed, 0 failed
- `pnpm test:e2e`: 6 passed, 0 failed
- `pnpm lint`: 0 warnings
- `pnpm typecheck`: no errors
- `pnpm format:check`: all files formatted
- `pnpm build`: production build successful
- `bash scripts/verify-backend.sh --check`: 133 files formatted, all checks passed
- `uv lock --check`: parity check passed

### Changed Files

- `impl/jarvis-tickets-00-16` feature branch created
- Docker Postgres configured and running
- All migrations applied (0016 head)
- Database seeded

---

## Ticket 01 — Repair manual Life OS before adding fields

### Requirements

- [x] Fix habit log endpoint (`POST /api/life-os/habits/{id}/log`):
  - [x] Defaults `logDate` to today IST (Asia/Kolkata) when not provided
  - [x] Ignores `habitName` in payload (uses `habit_id` from path as authoritative)
  - [x] Implements upsert behavior for toggle on/off (same day updates existing log)
  - [x] Returns saved log with proper serialization
- [x] Fix duplicate initialization in frontend: removed redundant useEffect, single fetchData call
- [x] Fix UI to send proper `logDate` in IST timezone
- [x] Add 5 regression tests for habit logging
- [x] Add `pytz` dependency to backend `pyproject.toml`

### Acceptance Criteria

- [x] `POST /api/life-os/habits/{id}/log` defaults logDate to today in IST
- [x] Payload `habitName` is ignored; `habit_id` from path is authoritative
- [x] Same habit/date triggers upsert (toggle existing log on/off)
- [x] 5 regression tests pass
- [ ] All existing checks still pass

### Verification Status

- [x] All 5 habit log regression tests pass:
  - test_habit_log_defaults_to_today_ist
  - test_habit_log_upsert_toggles_off
  - test_habit_log_accepts_explicit_date
  - test_habit_log_ignores_habit_name_uses_id
  - test_habit_log_404_on_missing_habit
- [x] Backend pytest suite: 103 passed, 1 skipped (includes 5 new habit log tests)
- [x] Frontend: 23 unit tests pass
- [x] E2E: 6 tests pass
- [x] All checks: lint, typecheck, format, build, verify-backend.sh, uv lock

### Changed Files

- `backend/app/api/life_os.py` — Habit log fix with IST defaults, habit_id from path, upsert
- `backend/pyproject.toml` — pytz>=2024.1 dependency added
- `src/app/(jarvis)/life-os/page.tsx` — Full Life OS CRUD rewrite (all entities)
- `backend/tests/test_v16_features.py` — 5 habit log regression tests added
- `src/lib/ist-format.ts` — IST date formatting utility
- `backend/app/services/life_os_crud.py` — CRUD services for all entities
- `backend/app/db/models/life_os.py` — ORM models with lazy="selectin" fixes

---

## Ticket 02 — Candidate profile persistence and rendering

**VERIFIED for real-stack Chromium save and conflict.** Next proxied authenticated
requests to FastAPI backed by isolated PostgreSQL. Hard reload and the losing
tab's HTTP 409 and retained draft passed without profile API interception.

### Requirements

- [ ] Verify complete GET → PUT → database persistence → independent GET → hard reload flow
- [x] Implement one frontend profile loader (IMPLEMENTED)
- [x] Separate saved profile state from unsaved form state (IMPLEMENTED)
- [x] Prevent unrelated requests from resetting profile information (IMPLEMENTED)
- [ ] Verify every profile field, including hidden custom answers
- [ ] Test concurrent edits, failed requests, stale responses and authentication failures
- [ ] Verify the original acceptance fixture

### Acceptance Criteria

- [ ] GET `/api/browser/candidate-profile` returns current profile from DB
- [ ] PUT `/api/browser/candidate-profile` persists all fields to database
- [ ] Independent GET after PUT returns persisted values
- [ ] Hard reload preserves profile data
- [ ] All profile fields verified (fullName, email, phone, location, linkedinUrl, githubUrl, portfolioUrl, yearsExperience, currentTitle, noticePeriod, expectedSalary, workAuthorization, targetRoles, preferredLocations, workModes, skills, targetSalaryMin, targetSalaryCurrency, customAnswersJson, version)
- [ ] Concurrent edit conflict detected (409 response)
- [ ] Failed request does not reset profile state
- [ ] Authentication failure properly handled
- [ ] Original acceptance fixture passes

### Verification Status

- IMPLEMENTED — one abortable browser profile loader; separate form draft and
  saved version; saves send the version; unrelated refreshes leave the draft intact.
- IMPLEMENTED — profile writes acquire a PostgreSQL row lock before comparing
  versions; updates preserve hidden answers when omitted.
- IMPLEMENTED — Prisma and Alembic migrations both add the version column.
- VERIFIED (isolated PostgreSQL API test) — fixture GET/PUT round-trip,
  application recreation, concurrent writers with one HTTP 409, hidden answers,
  HTTP 422 for invalid salary and HTTP 401 for unauthenticated requests.
- VERIFIED (Chromium with intercepted API) — hard reload, delayed and obsolete
  GET responses, network faults, provider failure, two-tab conflicts, and draft
  retention without false success messages.

### Changed Files (audit needed)

- `backend/app/api/browser.py` — Candidate profile update with version conflict detection
- `backend/app/db/models/jarvis.py` — version column on CandidateApplyProfile
- `backend/app/services/candidate_profile.py` — serialize includes version
- `prisma/schema.prisma` — version field added
- `backend/alembic/versions/0017_add_version_to_candidate_apply_profile.py` — Alembic migration

### Required Corrective Actions

- [x] Audit existing profile form state management (IMPLEMENTED)
- [x] Separate saved profile state from unsaved form state (IMPLEMENTED)
- [x] Implement one frontend profile loader (IMPLEMENTED)
- [ ] Add persistence verification flow (GET → PUT → DB → GET → reload)
- [ ] Add regression tests for concurrent edits, failures, stale responses, auth failures
- [ ] Verify original acceptance fixture passes

---

## Ticket 03 — Shared execution, progress and approvals

**IN_PROGRESS.** Client reconnect uses stored event cursors. PostgreSQL tests
cover independent cancellation, approval conflicts, expiry and invalidation.
Gmail approvals use a durable queue. Broad transport recovery and original
acceptance coverage remain open.

### Requirements

- [ ] Shared execution lifecycle and unique execution IDs
- [ ] Persistent execution events and result links
- [ ] Live progress streaming and reconnection
- [ ] Independent cancellation of concurrent executions
- [ ] Approval lifecycle with payload validation and expiry
- [ ] Idempotent external actions and action receipts
- [ ] Durable delivery queue and retry mechanism
- [ ] All concurrency, cancellation, approval and failure recovery tests specified in the plan

### Acceptance Criteria

- [ ] Execution events persisted with unique IDs
- [ ] Live progress streaming via SSE or WebSocket
- [ ] Concurrent executions isolated per session
- [ ] Independent cancellation works without affecting other executions
- [ ] Approval lifecycle: propose → validate → expire → execute
- [ ] Idempotent external actions (retry without duplication)
- [ ] Delivery queue with retry mechanism
- [ ] All specified tests pass

### Verification Status

- VERIFIED (isolated PostgreSQL API test) — authenticated per-run event replay
  pages persisted events by sequence and isolates other runs.
- IMPLEMENTED — live stream subscribes before the snapshot. Client reconnect
  replay and the persistent approval, receipt and delivery paths remain open.

- [ ] NOT IMPLEMENTATED — fresh implementation required from scratch
- [ ] No shared execution infrastructure exists
- [ ] No persistent execution events
- [ ] No live progress streaming
- [ ] No approval lifecycle
- [ ] No idempotent action mechanism
- [ ] No durable delivery queue

### Changed Files

- [ ] None yet (fresh implementation required)

### Required Implementation

- [ ] Design execution event schema with unique IDs
- [ ] Implement SSE or WebSocket progress streaming
- [ ] Build approval lifecycle (propose → validate → expire → execute)
- [ ] Create idempotent action receipt system
- [ ] Design and implement durable delivery queue with retry
- [ ] Add concurrency isolation per session
- [ ] Implement independent cancellation
- [ ] Write all specified tests

---

## Ticket 04 — Obsidian, Artifacts and chat continuity

**IN_PROGRESS.** Atomic note writes, distinct capture identities, persisted
conversation research, artifact links, Markdown preview and downloads are
implemented. The dental clinic scenario and indexing recovery remain open.

### Requirements

- [ ] Obsidian note identity, safe storage and atomic writes
- [ ] Timestamped skill execution notes
- [ ] Artifact and Obsidian synchronization
- [ ] Reliable retry and indexing workflows
- [ ] Rendered Markdown, note search, folders, backlinks and editing
- [ ] Enhanced artifact rendering, exports and action controls
- [ ] Persistent conversation references to previous research results
- [ ] Ability to continue working with saved research after page reload
- [ ] Complete the dental clinic research-to-email acceptance scenario using a test adapter

### Acceptance Criteria

- [ ] Obsidian notes have unique identity and safe storage
- [ ] Skill execution notes are timestamped
- [ ] Artifacts sync between Obsidian and backend
- [ ] Reliable retry and indexing workflows
- [ ] Rendered Markdown displays correctly
- [ ] Note search functionality works
- [ ] Folders and backlinks supported
- [ ] Editing notes works atomically
- [ ] Can continue working after page reload
- [ ] Dental clinic research-to-email scenario completes

### Verification Status

- [ ] NOT IMPLEMENTATED — fresh implementation required from scratch
- [ ] No Obsidian integration beyond basic vault
- [ ] No artifact persistence or sync
- [ ] No skill execution note tracking
- [ ] No conversation persistence across reloads

### Changed Files

- [ ] None yet (fresh implementation required)

### Required Implementation

- [ ] Design Obsidian note identity model with safe atomic writes
- [ ] Implement timestamped skill execution note storage
- [ ] Build artifact sync between Obsidian and backend
- [ ] Create reliable retry and indexing workflows
- [ ] Implement rendered Markdown rendering
- [ ] Add note search functionality
- [ ] Support folders and backlinks
- [ ] Enable atomic note editing
- [ ] Implement conversation persistence across page reloads
- [ ] Complete dental clinic research-to-email acceptance scenario

---

## Ticket 05 — Skill Deck and scheduling

### Requirements

- [ ] Skill deck display with filtering and search
- [ ] Scheduling interface for recurring tasks/events
- [ ] Integration with calendar and scheduling services
- [ ] Skill progression tracking
- [ ] Scheduling conflict detection

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] Skill deck UI with all skills and categories
- [ ] Filtering by category/work mode
- [ ] Search across skills
- [ ] Skill progression tracking over time
- [ ] Scheduling interface for recurring events
- [ ] Calendar integration
- [ ] Conflict detection for overlapping schedules

---

## Ticket 06 — Life OS as a practical workspace

### Requirements

- [ ] Full CRUD workflow for all Life OS entities
- [ ] Practical workspace operations (focus mode, pomodoro, goals progress)
- [ ] Integration between Tasks, Projects, Goals, Areas
- [ ] Progress visualization and reporting
- [ ] Daily standup generation

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] All Life OS entities full CRUD (already partially in Ticket 01)
- [ ] Focus mode / pomodoro integration
- [ ] Task ↔ Project ↔ Goal relationships
- [ ] Progress charts/visualization
- [ ] Daily standup generation

---

## Ticket 07 — Google integrations with visible sync health

### Requirements

- [ ] Google Calendar sync with bidirectional updates
- [ ] Google Contacts integration
- [ ] Visible sync health indicators
- [ ] OAuth token management and refresh
- [ ] Sync error handling and recovery
- [ ] Conflict resolution for calendar events

### Verification Status

- [ ] NOT IMPLEMENTATED

### Changed Files (existing)

- Admin settings has GoogleWorkspaceCard but needs full implementation

### Required Implementation

- [ ] Google Calendar bidirectional sync
- [ ] Contacts read and update
- [ ] Sync health indicators in UI
- [ ] OAuth token management and automatic refresh
- [ ] Graceful error handling with user feedback
- [ ] Conflict resolution for calendar events

---

## Ticket 08 — Today and the live Neural Core

### Requirements

- [ ] Real-time Neural Core status display
- [ ] Live query results from Brain/Memory
- [ ] Neural Core health metrics
- [ ] Live voice status and TTS state
- [ ] Today view with agenda, habits, reminders

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] Neural Core status display with health metrics
- [ ] Live Brain query results
- [ ] Voice status showing TTS state and provider
- [ ] Today view with agenda, habits, reminders
- [ ] Real-time updates when data changes

---

## Ticket 09 — Research orchestration and Tavily

### Requirements

- [ ] Tavily search orchestration
- [ ] Multi-provider search fallback
- [ ] Research result caching
- [ ] Query refinement and iteration
- [ ] Research quality scoring

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] Tavily search integration
- [ ] Multi-provider fallback chain
- [ ] Result caching for performance
- [ ] Query refinement on poor results
- [ ] Quality scoring and ranking

---

## Ticket 10 — Automatic provider selection and female-only voice

### Requirements

- [ ] Automatic LLM provider selection based on availability/quota
- [ ] Female-only voice TTS routing
- [ ] Provider cooldown and rate limiting
- [ ] Fallback chains between providers
- [ ] Voice quality metrics and monitoring

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] Automatic provider selection logic
- [ ] Female-only voice TTS enforcement
- [ ] Provider cooldowns respected
- [ ] Fallback chains across all tiers
- [ ] Voice quality metrics tracking

---

## Ticket 11 — Browser sessions, Chrome and playback

### Requirements

- [ ] Persistent Chrome browser sessions
- [ ] Tab management and state
- [ ] Media playback controls
- [ ] Session restoration after crash
- [ ] Cookie vault and vault operations

### Verification Status

- [ ] NOT IMPLEMENTATED

### Changed Files (existing)

- Browser page has some functionality but needs full implementation

### Required Implementation

- [ ] Persistent Chrome sessions across restarts
- [ ] Tab management (add, switch, close)
- [ ] Media playback controls
- [ ] Session restoration after crash
- [ ] Cookie vault import/export/revoke

---

## Ticket 12 — Job Scout, assisted applications and tracker

### Requirements

- [ ] ATS job board discovery (Lever, Greenhouse, Ashby)
- [ ] Job match scoring and rank display
- [ ] Assisted application draft preparation
- [ ] Application tracker with status lifecycle
- [ ] Deduplication and de-dupe hash computation

### Verification Status

- [ ] NOT IMPLEMENTATED

### Changed Files (existing)

- Job workflow has some functions but needs full implementation

### Required Implementation

- [ ] Job discovery across supported ATS boards
- [ ] Match scoring 0-100 with reasons
- [ ] Draft preparation from profile + resume
- [ ] Tracker with status lifecycle (discovered → drafting → awaiting_approval → submitted)
- [ ] Deduplication prevents duplicates
- [ ] Status lifecycle enforcement

---

## Ticket 13 — Brain as a selective personal memory

### Requirements

- [ ] Semantic memory storage and retrieval
- [ ] Selective recall (context-biased retrieval)
- [ ] Memory decay and forgetting curve
- [ ] Cross-session memory persistence
- [ ] Privacy filtering (public vs private memories)

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] Semantic memory storage with embeddings
- [ ] Context-biased retrieval
- [ ] Decay/forgetting curve
- [ ] Cross-session persistence
- [ ] Privacy filtering (isPublic flag)

---

## Ticket 14 — Pinecone plus local Chroma with a reversible rollout

### Requirements

- [ ] Pinecone vector search integration
- [ ] Local ChromaDB as fallback
- [ ] Reversible rollout between cloud and local
- [ ] Embedding model management
- [ ] Search quality and latency monitoring

### Verification Status

- [ ] NOT IMPLEMENTATED

### Note

- Current system uses pgvector instead of Pinecone/Chroma
- May need to implement per spec or document deviation

### Required Implementation

- [ ] Pinecone vector search
- [ ] ChromaDB local fallback
- [ ] Reversible rollout mechanism
- [ ] Embedding model management
- [ ] Search quality and latency monitoring

---

## Ticket 15 — Daily growth, research and study

### Requirements

- [ ] Daily growth agenda generation
- [ ] Research summary and distillation
- [ ] Study topic tracking and recommendations
- [ ] Progress toward personal goals
- [ ] Learning resource suggestions

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] Daily agenda generation with priorities
- [ ] Research summaries from notes
- [ ] Study topic tracking
- [ ] Goal progress visible daily
- [ ] Learning resource suggestions

---

## Ticket 16 — Release and handoff checklist

### Requirements

- [ ] Production deployment verification
- [ ] Database backup and recovery validation
- [ ] All integration tests pass
- [ ] Performance benchmarks documented
- [ ] Handoff documentation complete
- [ ] Known issues and workarounds listed
- [ ] Rollback procedures verified
- [ ] Credential rotation plan in place

### Verification Status

- [ ] NOT IMPLEMENTATED

### Required Implementation

- [ ] Production deployment verified
- [ ] Database backups validated
- [ ] All integration tests pass
- [ ] Performance benchmarks recorded
- [ ] Handoff documentation complete
- [ ] Known issues documented
- [ ] Rollback procedures tested
- [ ] Credential rotation plan exists

---
