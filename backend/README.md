# JARVIS FastAPI backend (`backend/`)

Single Python API for the portfolio CMS and the JARVIS OS. How each feature behaves is [docs/jarvis-system-design.md §22](../docs/jarvis-system-design.md#22-current-product-how-every-feature-works). Hosts: [docs/two-host-production-layout.md](../docs/two-host-production-layout.md).

## Processes

| Process                             | How it starts                      | Role                                                                                    |
| ----------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------- |
| `app.main:app`                      | Compose service `api`, port 8000   | Every HTTP route below                                                                  |
| `app.browser.worker.WorkerSettings` | Compose service `worker` (`arq …`) | `execute_browser_session_job`, `suggest_skill_from_turn_job`, `distill_turn_memory_job` |
| `app.owner_main:app`                | Not in `docker-compose.yml`        | Stub `GET /api/owner/health` only                                                       |

Prisma deploys the shared schema. The aligned Alembic head is **`0020_jarvis_dependable_assistant`** (Prisma migration `20261221000000_jarvis_dependable_assistant`). See [JARVIS database migrations](../docs/JARVIS-DATABASE-MIGRATIONS.md) for ownership, verification, and recovery.

## What the API does

- **Auth** (`app/api/auth.py`): email/password against `ADMIN_EMAIL` / `ADMIN_PASSWORD`, Google OAuth, workspace connect, logout. Cookies: `portfolio_admin_session`, `__Host-jv_t`.
- **Portfolio CMS** (`app/api/cms.py`, `portfolio.py`, `resume.py`): projects, experience, skills, marquee, resume upload/activate, public `GET /api/resume` and public portfolio JSON.
- **Neural Core** (`app/services/orchestrator.py`, `agent_registry.py`, `llm_router.py`): `run_neural_turn()` routes a prompt to specialists, slices tools, calls the free-first model router, and streams telemetry through `telemetry_bus.py`.
- **Chat** (`app/api/jarvis.py`): sessions (temporary/memory toggles, summaries, delete-to-forget), messages (`clientTurnId`, `memoryStatus`, `memoryReceipt`), turns (24,000 Unicode codepoints / 120,000 UTF-8 bytes, scoped idempotency + inflight 409 lock), chunked Private Imports (`POST /api/jarvis/imports`), skills, artifacts, proposals, settings, persona, Gmail attention, run cancel, `GET /events/stream`.
- **Voice** (`app/api/voice.py`, `app/api/unified_voice.py`, `app/services/voice/`): Fish Audio, Murf, ElevenLabs, OpenAI, Azure, Google, Edge TTS, with Groq and Gemini STT. Hinglish locale handling is `speech_locale.py`.
- **Life OS** (`app/api/life_os.py`): goals, projects, tasks, habits, finance, schedules, reminders, notifications.
- **Brain** (`app/api/brain.py`, `app/rag/`): graph, retrieve (scoped before ranking), structured private facts (`GET /api/brain/facts`), Forget with durable tombstones (`POST /api/brain/forget`), embedding retry (`POST /api/brain/memories/{id}/retry`), memories, nightly compaction.
- **Obsidian** (`app/api/obsidian.py`, `app/obsidian/`): vault CRUD, search, backlinks, project link, wiki compile, watchdog indexer.
- **Browser & Jobs** (`app/api/browser.py`, `app/browser/`, `app/services/job_workflow.py`): sessions, providers (local Chromium, Browserless, Anchor, Kernel), Live WebM+VP8+Opus video/audio streaming via virtual Xvfb + PulseAudio + FFmpeg MSE (`app/browser/live_media.py`), cookie vault, copilot chats, candidate career profile, explainable job discovery, draft preparation, and application tracking.
- **Gmail** (`app/services/gmail_monitor.py`): metadata triage into `GmailTriageItem`. Send stays behind `JarvisProposal`.
- **Media & Proactive** (`app/services/media_controller.py`, `app/services/proactive_assistant.py`, `app/services/datetime_parser.py`, `app/services/session_context.py`): YouTube-backed shared music queue/player state, isolated conversational entity memory, timezone/natural-datetime resolution, and deduplicated proactive briefings/reminders with configurable quiet hours.
- **Skills** (`app/services/skill_architect.py`): off-path suggestion after a substantial turn; approved skills land in `JarvisSkill` and `90-Skills/`.
- **Secrets** (`app/api/settings.py`, `app/services/secrets.py`): AES-256-GCM `ProviderSecret` vault keyed by `keyName`.
- **Telegram** (`app/api/telegram.py`): webhook, send, status.
- **Recruiter** (`app/api/recruiter.py`): signed-in Q&A over published CMS rows.
- **Storage** (`app/core/storage_guard.py`, `app/db/neon_sync.py`, `app/services/b2_storage.py`): 1 GB cap, nightly B2 `pg_dump`, Neon import/sync CLIs.

## Directory

```text
backend/
├── alembic/versions/          # 0001 … 0020_jarvis_dependable_assistant
├── app/
│   ├── main.py                # FastAPI app, IST scheduler, router mount
│   ├── owner_main.py          # Health stub, not started by Compose
│   ├── api/                   # auth, cms, jarvis, voice, unified_voice, life_os,
│   │                          # brain, obsidian, browser, settings, telegram,
│   │                          # recruiter, resume, portfolio, skills, artifacts, health
│   ├── browser/               # providers, local_runner, session_manager, copilot, worker
│   ├── core/                  # config, auth, security, utils, storage_guard, redaction
│   ├── db/                    # models, session, neon_sync
│   ├── obsidian/              # vault service, watcher, wiki compiler, mcp server
│   ├── rag/                   # hybrid retriever, memory compactor, session memory
│   └── services/              # orchestrator, llm_router, voice/, gmail, skills, secrets
├── tests/
├── Dockerfile
└── pyproject.toml
```

## Scheduler (`Asia/Kolkata`, inside `api`)

| Id                         | When         | Function                                                |
| -------------------------- | ------------ | ------------------------------------------------------- |
| `storage_guard_daily`      | 02:15        | `check_and_enforce_storage_budget`                      |
| `memory_compactor_nightly` | 02:30        | `run_memory_compactor`                                  |
| `nightly_b2_backup`        | 03:30        | `run_nightly_b2_backup`                                 |
| `gmail_monitor_poll`       | Every 15 min | `sync_and_triage_gmail` when `gmailMonitorEnabled`      |
| `proactive_assistant_tick` | Every 15 min | `run_proactive_tick` (briefings, reminders, follow-ups) |

Neon mirror and the one-time import are CLIs, not cron jobs:

```bash
docker compose exec api python -m app.db.neon_sync import-neon
docker compose exec api python -m app.db.neon_sync sync-neon
docker compose exec api python -m app.db.neon_sync backup-b2
docker compose exec api python -m app.core.storage_guard report
docker compose exec api python -m app.core.storage_guard enforce
```

## Local development

```bash
cd backend
uv sync --frozen --extra dev
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --port 8000
uv run arq app.browser.worker.WorkerSettings
```

From the repo root, `pnpm dev:local` starts Next.js with the API. Checks:

```bash
bash scripts/verify-backend.sh --check
bash scripts/verify-backend.sh --fast
bash scripts/verify-backend.sh --fix
```

## HTTP map

Prefixes mounted in `create_app()`:

| Prefix                                                              | Module                                                    |
| ------------------------------------------------------------------- | --------------------------------------------------------- |
| `/api/health`                                                       | `health.py`                                               |
| `/api/auth`                                                         | `auth.py`                                                 |
| `/api/admin`                                                        | `cms.py`                                                  |
| `/api/portfolio`, `/api/projects`, `/api/experience`, `/api/skills` | `portfolio.py`                                            |
| `/api/resume`                                                       | `resume.py`                                               |
| `/api/jarvis`                                                       | `jarvis.py` (includes `/api/jarvis/voice` via `voice.py`) |
| `/api/voice`                                                        | `unified_voice.py`                                        |
| `/api/brain`                                                        | `brain.py`                                                |
| `/api/settings`                                                     | `settings.py`                                             |
| `/api/life-os`                                                      | `life_os.py`                                              |
| `/api/browser`                                                      | `browser.py`                                              |
| `/api/obsidian`                                                     | `obsidian.py`                                             |
| `/api/telegram`                                                     | `telegram.py`                                             |
| `/api/recruiter`                                                    | `recruiter.py`                                            |

`/api/recruiter` works over published CMS rows via `recruiter.py`. Live skills and artifacts endpoints are mounted directly in `jarvis.py`.
