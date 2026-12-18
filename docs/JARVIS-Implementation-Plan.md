# JARVIS Implementation Plan (Tickets 00-16)

**Repository:** `/Users/apple/Documents/Hobby/PortFolio`
**Feature Branch:** `impl/jarvis-tickets-00-16`
**Base Commit:** `8eab39e`
**Current Date:** Fri Dec 18 2026

---

## Ticket 00 — Establish the baseline

### Requirements

- Create feature branch from main at the appropriate commit
- Ensure Docker Postgres is running for development
- Apply all Prisma migrations (head at 0016_jarvis_complete_platform)
- Seed the database with reference content
- Verify all checks pass before proceeding:
  - `pnpm test` (frontend unit tests)
  - `pnpm test:e2e` (end-to-end tests)
  - `pnpm lint`
  - `pnpm typecheck`
  - `pnpm format:check`
  - `pnpm build`
  - `bash scripts/verify-backend.sh --check`
  - `uv lock --check`

### Acceptance Criteria

- [ ] Feature branch created and checked out
- [ ] Docker Postgres container running with jarvis user/database
- [ ] All 33 Prisma migrations + Alembic 0016 applied
- [ ] Database seeded successfully
- [ ] All verification commands pass with 0 failures

### Already Implemented (audit required)

- Feature branch `impl/jarvis-tickets-00-16` created from main
- Docker Postgres running
- All migrations applied (0016 head)
- Database seeded
- All checks pass: 23 frontend tests, 6 e2e tests, 98+ backend pytest, lint, typecheck, format, build, verify-backend.sh, uv lock

### Changed Files (need audit)

- `src/app/(jarvis)/life-os/page.tsx` — major rewrite with all Life OS CRUD
- `backend/app/api/life_os.py` — habit log fix with IST timezone
- `backend/pyproject.toml` — pytz dependency added
- `backend/tests/test_v16_features.py` — 5 habit log regression tests
- `src/lib/ist-format.ts` — IST date formatting utility

---

## Ticket 01 — Repair manual Life OS before adding fields

### Requirements

- Fix habit log endpoint (`POST /api/life-os/habits/{id}/log`):
  - Defaults `logDate` to today IST (Asia/Kolkata) when not provided
  - Ignores `habitName` in payload (uses `habit_id` from path as authoritative)
  - Implements upsert behavior for toggle on/off (same day updates existing log)
  - Returns saved log with proper serialization
- Fix duplicate initialization in frontend: removed redundant useEffect, single fetchData call
- Fix UI to send proper `logDate` in IST timezone
- Add 5 regression tests for habit logging
- Add `pytz` dependency to backend `pyproject.toml`

### Acceptance Criteria

- [ ] `POST /api/life-os/habits/{id}/log` defaults logDate to today in IST
- [ ] Payload `habitName` is ignored; `habit_id` from path is authoritative
- [ ] Same habit/date triggers upsert (toggle existing log on/off)
- [ ] 5 regression tests pass
- [ ] All existing checks still pass

### Already Implemented

- Habit log endpoint fixed with IST defaults, habit_id from path, upsert behavior
- Duplicate useEffect removed from life-os/page.tsx
- UI sends proper logDate in IST timezone
- 5 regression tests added in test_v16_features.py
- pytz added to backend pyproject.toml
- Comprehensive CRUD UI for all Life OS entities (Areas, Goals, Projects, Tasks, Habits, Finance Budgets/Entries/Commitments, Schedules, Reminders, Notifications)
- Select components replaced with native HTML select elements
- All checks pass: lint, typecheck, format, build, verify-backend.sh, uv lock

### Changed Files

- `backend/app/api/life_os.py` — Habit log fix
- `backend/pyproject.toml` — pytz dependency
- `src/app/(jarvis)/life-os/page.tsx` — Full Life OS CRUD rewrite
- `backend/tests/test_v16_features.py` — 5 habit log regression tests
- `src/lib/ist-format.ts` — IST formatting utility

---

## Ticket 02 — Candidate profile persistence and rendering

### Requirements

- Verify complete GET → PUT → database persistence → independent GET → hard reload flow
- Implement one frontend profile loader
- Separate saved profile state from unsaved form state
- Prevent unrelated requests from resetting profile information
- Verify every profile field, including hidden custom answers
- Test concurrent edits, failed requests, stale responses and authentication failures
- Verify the original acceptance fixture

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

### Currently Implemented (NEEDS AUDIT/REWORK)

- `version` field with optimistic locking added to `CandidateApplyProfile`
- Prisma schema updated with version column
- Alembic migration 0017 created for version column
- `CandidateProfileUpdate` model has `version: int = Field(default=1, ge=1)`
- `serialize_candidate_profile` includes version
- `update_candidate_profile` endpoint has version conflict detection (409)
- Test `test_job_workflow_draft_missing_preference_fields` added (actually Ticket 03 work)
- Browser profile form exists but needs proper state management separation

### Changed Files (partial audit needed)

- `backend/app/api/browser.py` — Candidate profile update with version
- `backend/app/db/models/jarvis.py` — version column on CandidateApplyProfile
- `backend/app/services/candidate_profile.py` — serialize includes version
- `prisma/schema.prisma` — version field added
- `backend/alembic/versions/0017_add_version_to_candidate_apply_profile.py` — Alembic migration

---

## Ticket 03 — Shared execution, progress and approvals

### Requirements

- Shared execution lifecycle and unique execution IDs
- Persistent execution events and result links
- Live progress streaming and reconnection
- Independent cancellation of concurrent executions
- Approval lifecycle with payload validation and expiry
- Idempotent external actions and action receipts
- Durable delivery queue and retry mechanism
- All concurrency, cancellation, approval and failure recovery tests specified in the plan

### Acceptance Criteria

- [ ] Execution events persisted with unique IDs
- [ ] Live progress streaming via SSE or WebSocket
- [ ] Concurrent executions isolated per session
- [ ] Independent cancellation works without affecting other executions
- [ ] Approval lifecycle: propose → validate → expire → execute
- [ ] Idempotent external actions (retry without duplication)
- [ ] Delivery queue with retry mechanism
- [ ] All specified tests pass

### Currently Not Implemented

- No shared execution infrastructure exists yet
- No persistent execution events
- No live progress streaming
- No approval lifecycle
- No idempotent action mechanism
- No durable delivery queue

### Changed Files

- None yet (fresh implementation required)

---

## Ticket 04 — Obsidian, Artifacts and chat continuity

### Requirements

- Obsidian note identity, safe storage and atomic writes
- Timestamped skill execution notes
- Artifact and Obsidian synchronization
- Reliable retry and indexing workflows
- Rendered Markdown, note search, folders, backlinks and editing
- Enhanced artifact rendering, exports and action controls
- Persistent conversation references to previous research results
- Ability to continue working with saved research after page reload
- Complete the dental clinic research-to-email acceptance scenario using a test adapter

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

### Currently Not Implemented

- No Obsidian integration beyond basic vault
- No artifact persistence or sync
- No skill execution note tracking
- No conversation persistence across reloads

### Changed Files

- None yet (fresh implementation required)

---

## Ticket 05 — Skill Deck and scheduling

### Requirements

- Skill deck display with filtering and search
- Scheduling interface for recurring tasks/events
- Integration with calendar and scheduling services
- Skill progression tracking
- Scheduling conflict detection

### Acceptance Criteria

- [ ] Skill deck displays all skills with categories
- [ ] Filtering by category/work mode works
- [ ] Search across skills functions
- [ ] Skill progression tracked over time
- [ ] Scheduling interface works for recurring events
- [ ] Calendar integration persists data
- [ ] Conflict detection flags overlapping schedules

### Currently Not Implemented

- Skill deck UI exists but needs full implementation
- No scheduling interface beyond basic Life OS schedules
- No skill progression tracking

### Changed Files

- None yet

---

## Ticket 06 — Life OS as a practical workspace

### Requirements

- Full CRUD workflow for all Life OS entities
- Practical workspace operations (focus mode, pomodoro, goals progress)
- Integration between Tasks, Projects, Goals, Areas
- Progress visualization and reporting
- Daily standup generation

### Acceptance Criteria

- [ ] All Life OS entities have full CRUD
- [ ] Focus mode / pomodoro integration works
- [ ] Task ↔ Project ↔ Goal relationships functional
- [ ] Progress charts/visualization working
- [ ] Daily standup can be generated

### Currently Not Implemented

- Full workspace operations not yet implemented
- Progress visualization limited
- Standup generation not implemented

### Changed Files

- None yet

---

## Ticket 07 — Google integrations with visible sync health

### Requirements

- Google Calendar sync with bidirectional updates
- Google Contacts integration
- Visible sync health indicators
- OAuth token management and refresh
- Sync error handling and recovery
- Conflict resolution for calendar events

### Acceptance Criteria

- [ ] Google Calendar bidirectional sync
- [ ] Contacts can be read and updated
- [ ] Sync health shown in UI (last sync, errors, warnings)
- [ ] OAuth tokens managed and refreshed automatically
- [ ] Errors handled gracefully with user feedback
- [ ] Conflict resolution for overlapping events

### Currently Not Implemented

- Google Calendar integration exists in admin settings but needs full sync
- No visible sync health indicators
- No OAuth token refresh logic beyond initial flow

### Changed Files

- None yet (admin settings have GoogleWorkspaceCard but needs implementation)

---

## Ticket 08 — Today and the live Neural Core

### Requirements

- Real-time Neural Core status display
- Live query results from Brain/Memory
- Neural Core health metrics
- Live voice status and TTS state
- Today view with agenda, habits, reminders

### Acceptance Criteria

- [ ] Neural Core status shows health metrics
- [ ] Live Brain query results display
- [ ] Voice status shows TTS state and provider
- [ ] Today view has agenda, habits, reminders
- [ ] Real-time updates when data changes

### Currently Not Implemented

- Neural Core status display exists but needs live updates
- Today view exists but needs real-time data
- Live query results not implemented

### Changed Files

- None yet

---

## Ticket 09 — Research orchestration and Tavily

### Requirements

- Tavily search orchestration
- Multi-provider search fallback
- Research result caching
- Query refinement and iteration
- Research quality scoring

### Acceptance Criteria

- [ ] Tavily search returns results for given queries
- [ ] Multi-provider fallback works when primary fails
- [ ] Results cached for performance
- [ ] Query refinement iterates on poor results
- [ ] Quality scoring ranks results appropriately

### Currently Not Implemented

- Tavily integration exists but needs full orchestration
- No multi-provider fallback
- No caching or quality scoring

### Changed Files

- None yet

---

## Ticket 10 — Automatic provider selection and female-only voice

### Requirements

- Automatic LLM provider selection based on availability/quota
- Female-only voice TTS routing
- Provider cooldown and rate limiting
- Fallback chains between providers
- Voice quality metrics and monitoring

### Acceptance Criteria

- [ ] Automatic provider selection works
- [ ] Female-only voice TTS always used
- [ ] Provider cooldowns respected
- [ ] Fallback chains work across all tiers
- [ ] Voice quality metrics tracked

### Currently Not Implemented

- Provider selection exists but needs full automatic logic
- Voice routing needs female-only enforcement
- Cooldown and rate limiting not fully implemented

### Changed Files

- None yet

---

## Ticket 11 — Browser sessions, Chrome and playback

### Requirements

- Persistent Chrome browser sessions
- Tab management and state
- Media playback controls
- Session restoration after crash
- Cookie vault and vault operations

### Acceptance Criteria

- [ ] Chrome sessions persist across restarts
- [ ] Tab management works (add, switch, close)
- [ ] Media playback controls functional
- [ ] Session restoration after crash works
- [ ] Cookie vault operations (import/export/revoke) work

### Currently Not Implemented

- Browser session persistence needs improvement
- Tab state management incomplete
- Session restoration not fully implemented

### Changed Files

- None yet (browser page exists with some functionality)

---

## Ticket 12 — Job Scout, assisted applications and tracker

### Requirements

- ATS job board discovery (Lever, Greenhouse, Ashby)
- Job match scoring and rank display
- Assisted application draft preparation
- Application tracker with status lifecycle
- Deduplication and de-dupe hash computation

### Acceptance Criteria

- [ ] Job discovery across supported ATS boards
- [ ] Match scoring displays 0-100 with reasons
- [ ] Draft preparation from profile + resume
- [ ] Tracker shows all applied jobs with status
- [ ] Deduplication prevents duplicate entries
- [ ] Status lifecycle: discovered → drafting → awaiting_approval → submitted

### Currently Not Implemented

- Job discovery works partially
- Match scoring exists but needs full implementation
- Tracker needs status lifecycle enforcement
- Draft preparation needs profile completeness checks

### Changed Files

- None yet (job workflow exists but needs full implementation)

---

## Ticket 13 — Brain as a selective personal memory

### Requirements

- Semantic memory storage and retrieval
- Selective recall (context-biased retrieval)
- Memory decay and forgetting curve
- Cross-session memory persistence
- Privacy filtering (public vs private memories)

### Acceptance Criteria

- [ ] Memories stored with semantic embeddings
- [ ] Context-biased retrieval works
- [ ] Decay/forgetting curve applied
- [ ] Cross-session persistence verified
- [ ] Privacy filtering (isPublic flag works)

### Currently Not Implemented

- Semantic memory storage/retrieval needs full implementation
- Decay curve not implemented
- Cross-session persistence limited

### Changed Files

- None yet (pgvector embeddings exist but need memory system)

---

## Ticket 14 — Pinecone plus local Chroma with a reversible rollout

### Requirements

- Pinecone vector search integration
- Local ChromaDB as fallback
- Reversible rollout between cloud and local
- Embedding model management
- Search quality and latency monitoring

### Acceptance Criteria

- [ ] Pinecone vector search works
- [ ] ChromaDB fallback when Pinecone unavailable
- [ ] Reversible rollback between cloud/local
- [ ] Embedding models managed and versioned
- [ ] Search latency monitored and optimized

### Currently Not Implemented

- Pinecone integration not implemented
- ChromaDB exists locally but not as fallback
- No reversible rollout mechanism

### Changed Files

- None yet (pgvector used instead of Pinecone/Chroma)

---

## Ticket 15 — Daily growth, research and study

### Requirements

- Daily growth agenda generation
- Research summary and distillation
- Study topic tracking and recommendations
- Progress toward personal goals
- Learning resource suggestions

### Acceptance Criteria

- [ ] Daily agenda generated with priorities
- [ ] Research summaries distilled from notes
- [ ] Study topics tracked with progress
- [ ] Goal progress visible daily
- [ ] Learning resources suggested based on interests

### Currently Not Implemented

- Daily agenda generation limited
- No research summarization
- No study topic tracking

### Changed Files

- None yet

---

## Ticket 16 — Release and handoff checklist

### Requirements

- Production deployment verification
- Database backup and recovery validation
- All integration tests pass
- Performance benchmarks documented
- Handoff documentation complete
- Known issues and workarounds listed
- Rollback procedures verified
- Credential rotation plan in place

### Acceptance Criteria

- [ ] Production deployment verified
- [ ] Database backups validated
- [ ] All integration tests pass
- [ ] Performance benchmarks recorded
- [ ] Handoff documentation complete
- [ ] Known issues documented
- [ ] Rollback procedures tested
- [ ] Credential rotation plan exists

### Currently Not Implemented

- Release process not fully verified
- Handoff documentation incomplete
- Rollback procedures need testing

### Changed Files

- None yet

---

## Implementation Tracker

**Please update this tracker after each ticket implementation.**

| Ticket | Status         | Completed Files                  | Remaining Work                                | Verification                                                                 |
| ------ | -------------- | -------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------- |
| 00     | ✅ DONE        | feature branch, migrations, seed | Verify all checks                             | pnpm test, test:e2e, lint, typecheck, format, build, verify-backend, uv lock |
| 01     | ✅ DONE        | life-os page, habit log, tests   | Verify all checks                             | All checks pass                                                              |
| 02     | ⚠️ AUDIT       | version field, profile form      | State management separation, persistence flow | Needs rework per spec                                                        |
| 03     | ❌ NOT_STARTED | —                                | Full implementation from scratch              | Shared execution, progress, approvals                                        |
| 04     | ❌ NOT_STARTED | —                                | Full implementation from scratch              | Obsidian, artifacts, chat continuity                                         |
| 05     | ❌ NOT_STARTED | —                                | Skill deck and scheduling                     | —                                                                            |
| 06     | ❌ NOT_STARTED | —                                | Life OS workspace                             | —                                                                            |
| 07     | ❌ NOT_STARTED | —                                | Google integrations                           | —                                                                            |
| 08     | ❌ NOT_STARTED | —                                | Today and Neural Core                         | —                                                                            |
| 09     | ❌ NOT_STARTED | —                                | Research orchestration                        | —                                                                            |
| 10     | ❌ NOT_STARTED | —                                | Provider selection and voice                  | —                                                                            |
| 11     | ❌ NOT_STARTED | —                                | Browser sessions and playback                 | —                                                                            |
| 12     | ❌ NOT_STARTED | —                                | Job Scout and tracker                         | —                                                                            |
| 13     | ❌ NOT_STARTED | —                                | Brain as personal memory                      | —                                                                            |
| 14     | ❌ NOT_STARTED | —                                | Pinecone/Chroma rollout                       | —                                                                            |
| 15     | ❌ NOT_STARTED | —                                | Daily growth and research                     | —                                                                            |
| 16     | ❌ NOT_STARTED | —                                | Release and handoff                           | —                                                                            |

---
