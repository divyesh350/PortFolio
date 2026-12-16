# Product Requirements Document (PRD): Project JARVIS v6

> **Historical snapshot.** This file records that release. How the product works on 16 Dec 2026 is [system design §22](./jarvis-system-design.md#22-current-product-how-every-feature-works).

**Backblaze B2 S3 Storage, QStash + Inngest Single-Deploy Pipelines & Living Self-Training Vault**

> [!NOTE]
> **Implementation Status:** Milestones **M1 – M3** plus **Admin Inngest Credential Management** (`/admin/settings` → Integrations → `InngestKeysCard`) are implemented across Next.js App Router, `prisma/migrations/20261128000000_jarvis_v6_b2_inngest_training`, and unit suites `tests/jarvis-v6-m1.test.ts` through `tests/jarvis-v6-m3.test.ts` + `tests/jarvis-inngest-keys.test.ts`. Implement strictly on top of the shipped v5 codebase ([docs/jarvis-system-design.md](./jarvis-system-design.md), [AGENTS.md](../AGENTS.md)) without rebuilding existing v5 features or breaking Vercel Hobby's 250 MB serverless limit, `sin1` region pinning, or `tests/jarvis-*.test.ts`. Browser proof JPEGs from v9.1 use the same private B2 prefix family (`job-proofs/`). The always-on browser worker is [jarvis-v9.1-addendum-a.md](./jarvis-v9.1-addendum-a.md), not a second Inngest deploy.

---

## Technical Stack & Boundaries

| Field                  | Specification                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Baseline Codebase**  | Shipped JARVIS v5 (Next.js 16.4.6, React 19.3.0, Prisma 7.10.1, Neon `aws-ap-southeast-1`, Vercel `sin1`, Singapore Upstash Redis, Upstash QStash `*/15`, LangGraph, `gemini-4-hydrogen`, Groq, Murf Falcon 2.1, Firecrawl MCP) |
| **New Storage Layer**  | Backblaze B2 S3-Compatible API (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) — private bucket, zero per-object ACLs                                                                                                   |
| **New Durable Engine** | Inngest (`inngest`) served at `/api/inngest` inside Next.js (50,000 free executions/mo, step-memoized retries, single Vercel deploy)                                                                                            |
| **New Root Packages**  | `inngest`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`                                                                                                                                                                |
| **Strictly Excluded**  | Trigger.dev (no separate worker deploy), `@browserbasehq/stagehand` imports inside `src/` (remains isolated in `scripts/job-runner/`)                                                                                           |

---

## 1. Additive Schema & Redis Keyspace (`prisma/schema.prisma`)

Create a single backward-compatible additive migration (`20261128000000_jarvis_v6_b2_inngest_training`) so zero existing v5 rows break.

### 1.1 New Model: `TrainingArtifact`

```prisma
model TrainingArtifact {
  id                String   @id @default(cuid())
  version           Int      @unique
  dossierB2Key      String?  // training/snapshots/v{N}/jarvis-master-dossier.md
  sftB2Key          String?  // training/snapshots/v{N}/jarvis-sft-dataset.jsonl
  dpoB2Key          String?  // training/snapshots/v{N}/jarvis-dpo-pairs.jsonl
  dossierTokenCount Int
  sftExampleCount   Int
  dpoPairCount      Int
  dossierText       String   // Full compiled dossier (DB fallback if B2 unavailable & fast hydration)
  isLatest          Boolean  @default(false)
  createdAt         DateTime @default(now())

  @@index([isLatest])
}
```

### 1.2 Additive Column Updates on Existing v5 Tables

- **`ResumeDocument`**:
  - Make `fileBytes Bytes?` (nullable for new B2-backed uploads while keeping legacy rows readable).
  - Add `b2ObjectKey String? @unique`.
- **`JobApplication`**:
  - Keep `proofScreenshotBase64 String?` for backward-compatible reads.
  - Add `proofB2Key String?`.
- **`KnowledgeEmbedding`**:
  - Add `b2ObjectKey String?` (links chunk back to original uploaded file archived in Backblaze B2).
  - Add `ingestStatus String @default("ready")` (`"processing" | "ready" | "error"`).
- **`CronRunLog`**:
  - Add `engine String @default("qstash")` (`"qstash" | "inngest" | "manual"`).
- **`JarvisSettings`**:
  - Extend `systemJobStates` JSON type to include `selfTrainerPaused?: boolean` (default `false`).

### 1.3 New Singapore Redis Keys (`ap-southeast-1`)

- `jarvis:hot:dossier:v1` (`1800s` TTL) — latest compiled `jarvis-master-dossier.md` text; invalidated whenever `TrainingArtifact` compiles. Do not bloat `VoiceAgent` or `OpsAgent` prompts with this key; fetch only for high-context agents (`StrategyAgent`, `BrainAgent`, Commute Mock Interviewer, Job Scout, and on-demand `readSelfDossier` tool).
- `jobs:usage:inngest:<IST YYYY-MM>` (`65d` TTL) — monthly Inngest step execution counter for the 85% (`42,500`) quota failover guard.

---

## 2. Milestone 1: Backblaze B2 Object Storage & Zero-Downtime Binary Offload

### 2.1 Encrypted B2 Credentials (`/admin/settings` → Integrations Tab)

Follow the exact isolation pattern used for `job_runner_token` (`runner-token-service.ts`) so `CachedProviderKeys` stays compact and typed.

Create `src/server/jarvis/storage/b2-secret-service.ts` managing five AES-256-GCM `ProviderSecret` entries (DB wins over `.env` fallback):

- `b2_endpoint` (e.g., `https://s3.us-west-004.backblazeb2.com` or `https://s3.eu-central-003.backblazeb2.com`)
- `b2_region` (e.g., `us-west-004`)
- `b2_bucket`
- `b2_key_id`
- `b2_app_key`

Add a **Backblaze B2 Storage** card on `/admin/settings` (Integrations tab) with **Save**, **Clear**, **Test B2 Connection** (`HeadBucketCommand`), and a 1-click **Migrate Existing Neon Files to B2** button.

### 2.2 S3 Client (`src/server/jarvis/storage/b2-client.ts`)

Private bucket layout:

```plaintext
s3://<b2-bucket>/
├── resumes/v{N}/Divyesh-Bakaraniya-Resume.pdf
├── brain-docs/{docGroupId}/{sanitizedFileName}
├── job-proofs/{jobId}/confirmation.jpg
└── training/
    ├── latest/jarvis-master-dossier.md
    ├── latest/jarvis-sft-dataset.jsonl
    ├── latest/jarvis-dpo-pairs.jsonl
    └── snapshots/v{N}/...
```

> [!CAUTION]
> **Critical Backblaze B2 Invariant:** Never pass an `ACL` header in `PutObjectCommand` (B2 rejects per-object ACL overrides on S3 API). Keep the bucket private.

Export typed helpers:

- `isB2Configured()`
- `testB2Connection()`
- `uploadB2Object({ key, body, contentType })`
- `getB2ObjectBytes(key)` / `getB2ObjectText(key)`
- `getB2PresignedDownloadUrl(key, expiresInSec = 300)`
- `deleteB2Object(key)` (fail-safe best-effort on missing key)

### 2.3 Wire Existing v5 Binary Paths to B2 (Graceful Dual-Read Fallback)

- **Resumes (`resume-service.ts` + `GET /api/resume`)**:
  - `POST /api/admin/resume/upload`: If B2 is configured, upload PDF to `resumes/v{N}/Divyesh-Bakaraniya-Resume.pdf`, save `b2ObjectKey` on `ResumeDocument`, and set `fileBytes: null`. If B2 is not configured yet, fall back cleanly to `fileBytes` in Neon.
  - `GET /api/resume`: If active `ResumeDocument.b2ObjectKey` exists, fetch stream/bytes from B2 and return with `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="Divyesh-Bakaraniya-Resume.pdf"`, and `Cache-Control: public, s-maxage=3600`. Otherwise fall back to `fileBytes`.
- **Job Runner Proof Screenshots (`POST /api/jarvis/jobs/runner/[id]/report` + `GET /api/admin/jobs/[id]/proof`)**:
  - On report submission: decode incoming JPEG screenshot; if B2 is configured, upload to `job-proofs/{jobId}/confirmation.jpg`, save `proofB2Key`, and set `proofScreenshotBase64: null` (keeping Neon lean).
  - Add authenticated `GET /api/admin/jobs/[id]/proof` returning the JPEG (from B2 via `getB2ObjectBytes` or legacy `proofScreenshotBase64`) and update `CareerPipelinePanel`'s Proof Screenshot modal to display either `proofB2Key` (via `/api/admin/jobs/[id]/proof`) or legacy `proofScreenshotBase64`.
- **Brain Uploaded Files (`brain-ingest-service.ts` + `DELETE /api/admin/brain/ingest`)**:
  - Archive raw uploaded `PDF/DOCX/TXT/MD` files to `brain-docs/{docGroupId}/{sanitizedFileName}` when B2 is configured and store `b2ObjectKey` on resulting `KnowledgeEmbedding` chunks.
  - Deleting a file's chunks in Brain cleans up the B2 object when no active chunks reference that `b2ObjectKey`.
- **One-Time Neon-to-B2 Backfill (`POST /api/admin/settings/b2/migrate`)**:
  - Migrates any legacy `ResumeDocument` rows with non-null `fileBytes` and `JobApplication` rows with non-null `proofScreenshotBase64` into Backblaze B2, verifies the upload, sets `b2ObjectKey` / `proofB2Key`, and nulls out the heavy Neon column.

---

## 3. Milestone 2: Inngest Single-Deploy Setup + 2-Engine Job Execution Router

### 3.1 Inngest App Router Endpoint (`src/inngest/client.ts` & `src/app/api/inngest/route.ts`) & Encrypted Admin Keys

- Instantiate `export const inngest = new Inngest({ id: "jarvis-command-deck" })`.
- Serve `GET`, `POST`, `PUT` at `src/app/api/inngest/route.ts` with `export const maxDuration = 60`, lazily hydrating `inngest` via `resolveInngestConfigCached()` / `applyInngestConfigToClient()` and memoizing `serve()` handlers per config fingerprint so database-managed keys stay active ahead of `.env`.
- **Proxy Verification (`src/proxy.ts`)**: Confirm `/api/inngest` is strictly outside the admin cookie matcher so Inngest Cloud verifies requests natively via `INNGEST_SIGNING_KEY` (and `INNGEST_EVENT_KEY` via DB secret or Vercel env fallback). Verified by unit test in `tests/jarvis-v6-m2.test.ts`.
- **Admin Inngest Keys UI (`/admin/settings` → Integrations Tab)**: `src/server/jarvis/jobs/inngest-secret-service.ts` manages AES-256-GCM encrypted `ProviderSecret` entries (`inngest_event_key`, `inngest_signing_key`, `inngest_signing_key_fallback`, `inngest_dev`) isolated from `CachedProviderKeys` (DB wins over `.env`), backed by `/api/admin/settings/inngest` and `<InngestKeysCard />` (copyable Serve URL, Save, Clear, live `jarvis/health.ping` Event Key test, 60s cache + instant invalidation on save/clear).

### 3.2 Unified 2-Engine Execution Router (`src/server/jarvis/jobs/execution-router.ts`)

Centralize background job dispatch behind `dispatchJarvisJob(jobType, payload)` with Redis quota tracking (`jobs:usage:inngest:YYYY-MM`):

| Job Type                                                        | Primary Engine                      | Auto-Failover Condition                                                                              | Trigger Source                                                  |
| --------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `qstash_tick` (15m briefings, due reminders, proactive nudges)  | Upstash QStash (`*/15`)             | Always QStash (`<10s`, ~96/1000 daily msgs)                                                          | QStash schedule                                                 |
| `job_scout` (daily 08:30 IST or manual)                         | Inngest (`jarvis/jobs.scout`)       | Falls back to bounded inline/QStash run if Inngest unconfigured or `>= 85%` (`42,500`) monthly steps | QStash 08:30 IST tick OR `/admin/schedules` Run Now             |
| `memory_compactor` (nightly 02:30 IST or manual)                | Inngest (`jarvis/brain.compact`)    | Falls back to bounded inline run if unconfigured or `>= 85%` quota                                   | QStash 02:30 IST tick OR `/admin/schedules` Run Now             |
| `brain_ingest` (PDF/DOCX/URL/GitHub ingestion)                  | Inngest (`jarvis/brain.ingest`)     | Falls back to inline `brain-ingest-service.ts` if Inngest unconfigured                               | `POST /api/admin/brain/ingest`                                  |
| `self_trainer` (nightly 03:00 IST, post-resume-sync, or manual) | Inngest (`jarvis/training.compile`) | Falls back to inline run if unconfigured or `>= 85%` quota                                           | QStash 03:00 IST tick, Resume Sync, OR `/admin/brain` Recompile |

**Why QStash Triggers Inngest (Single Schedule Source of Truth):** Keep the single existing Upstash QStash `*/15` tick hitting `/api/cron/jarvis`. When the IST clock matches `02:30–02:44` (Memory Compactor), `03:00–03:14` (Self-Trainer), or `08:30–08:44` (Job Scout), `/api/cron/jarvis` checks `systemJobStates.*Paused` and dispatches via `dispatchJarvisJob(...)` in `<50ms`—returning `200 OK` immediately while Inngest executes the multi-step pipeline durably with zero 60s timeout risk.

### 3.3 Step-Memoized Inngest Functions (`src/inngest/functions/*`)

Refactor existing heavy services into thin step-memoized Inngest wrappers (each step `<12s`, auto-retried independently, incrementing `jobs:usage:inngest:YYYY-MM` and recording `CronRunLog` with `engine: "inngest"`):

- `src/inngest/functions/job-scout.ts` (`jarvis/jobs.scout`):
  - `step.run("load-context")` → loads active resume, cached dossier, `jobScoutConfig`, and existing `urlHash` set.
  - `step.run("discover-urls")` → runs Firecrawl `webSearch` + `domain-policy.ts` strict filter.
  - `for (const candidate of urls)` → `step.run("score-jd-${i}")` scrapes 1 JD + scores with `gemini-4-hydrogen` + upserts `JobApplication` (`applyStatus: "queued"`).
  - `step.run("notify-telegram")` → sends morning shortlist with `job:approve:<id>` / `job:skip:<id>` buttons and logs `CronRunLog`.
- `src/inngest/functions/memory-compactor.ts` (`jarvis/brain.compact`):
  - `step.run("find-clusters")` → partitions strictly by `(category, isPublic)` and identifies clusters with cosine `>= 0.82` (max 10 clusters).
  - `for (const cluster of clusters)` → `step.run("merge-cluster-${i}")` merges via `gemini-4-hydrogen`, re-embeds via `gemini-embedding-2`, and supersedes members atomically.
  - `step.run("log-run")` → writes `CronRunLog` (`engine: "inngest"`).
- `src/inngest/functions/brain-ingest.ts` (`jarvis/brain.ingest`):
  - Accepts `{ sourceType, title, category, isPublic, b2ObjectKey?, url?, repoSlug?, rawText? }`.
  - `step.run("extract-content")` → reads file from B2 (PDF via Gemini / DOCX via `mammoth`) or scrapes URL/GitHub.
  - `step.run("chunk-and-embed")` → chunks (`800` chars, `120` overlap) and embeds in batches of 5 chunks per step via `gemini-embedding-2`, setting `ingestStatus: "ready"`.
- `src/inngest/functions/self-trainer.ts` (`jarvis/training.compile`): Defined in Milestone 3 below.

### 3.4 Schedules Hub UI Upgrades (`/admin/schedules`)

- Add **Engine Badge** (`QStash` | `Inngest` | `Manual`) on every job card and `CronRunLog` entry.
- Add the 5th System Automation Job card: **Living Self-Training Compiler** (Inngest, daily at `03:00 IST`, pausable via `systemJobStates.selfTrainerPaused`, with **Run Now** button).
- Add a compact **Execution Engines Meter** in the header showing QStash daily pulse count + Inngest monthly step usage (`X / 50,000 steps`, amber badge at `>= 85%`).

---

## 4. Milestone 3: Living Self-Training Vault (Live LLM Reference + Portable AI Datasets)

### 4.1 Self-Training Compiler (`src/server/jarvis/rag/training-compiler.ts` + `src/inngest/functions/self-trainer.ts`)

Runs nightly at `03:00 IST`, automatically after `POST /api/admin/resume/[id]/sync`, or manually via **Recompile Now** on `/admin/brain`:

- `step.run("gather-sources")`: Loads:
  - Active `PersonaConfig` + all active `PersonaRule` rows
  - Active `ResumeDocument.summaryText` + `parsedJson` highlights
  - Top deduplicated active `KnowledgeEmbedding` rows grouped by category (`career`, `finance`, `habit`, `venture`, `personal`)
  - All `AgentFeedback` rows (`rating === 1` and `rating === -1` with correction) joined with their triggering user + assistant `JarvisMessage` pairs
- `step.run("compile-master-dossier")` (`jarvis-master-dossier.md`):
  - Uses `gemini-4-hydrogen` (`thinkingLevel: "xhigh"`) to synthesize a dense, contradiction-free Markdown dossier (`1,500–2,500` tokens) with strict sections: `# Identity & Operating Rules`, `# Career, Stack & Verified Metrics`, `# Active Projects & Ventures`, `# Habits, Routines & Guardrails`, `# Learned Do's and Don'ts`.
  - Passes output through `redactSecrets()` before persistence.
- `step.run("compile-sft-and-dpo")` (`jarvis-sft-dataset.jsonl` & `jarvis-dpo-pairs.jsonl`):
  - **SFT JSONL** (ChatML / OpenAI & Gemini Fine-Tuning format): `{"messages":[{"role":"system","content":"..."},{"role":"user","content":"..."},{"role":"assistant","content":"..."}]}` assembled from:
    - Verified 👍 turns (`AgentFeedback.rating === 1`).
    - Golden rewrites of 👎 turns: uses `gemini-4-hydrogen` (`medium`) to rewrite the rejected reply according to `AgentFeedback.correction`.
    - Synthetic instruction-following pairs (2 per active `PersonaRule`) so any future fine-tuned model internalizes Divyesh's exact rules.
  - **DPO JSONL** (Preference Alignment format): `{"prompt":"...","chosen":"<golden_corrected_reply>","rejected":"<original_bad_reply>"}` for every 👎 + correction pair.
  - **Mandatory Security Pass:** Every single JSONL record runs through `redactSecrets()` prior to serialization.
- `step.run("publish-to-b2-and-cache")`:
  - Uploads all 3 files to Backblaze B2 under `training/snapshots/v{N}/...` and overwrites `training/latest/...` (gracefully stores `dossierText` in Postgres even if B2 is unconfigured).
  - Atomically inserts `TrainingArtifact` (`isLatest: true`, unsetting prior `isLatest`).
  - Writes compiled dossier to Singapore Redis (`jarvis:hot:dossier:v1`, `1800s` TTL) and logs `system:self_trainer` to `CronRunLog`.

### 4.2 Live LLM Reference Integration (Using the Dossier Inside JARVIS)

- Create `getCachedMasterDossier()` (`src/server/jarvis/rag/dossier-cache.ts`): checks `jarvis:hot:dossier:v1`, falls back to latest `TrainingArtifact.dossierText` in Neon, and re-populates Redis.
- **Automatic Stable Prefix Injection** (exploits `gemini-4-hydrogen` Implicit Context Caching):
  - Inject `[COMPILED MASTER DOSSIER]` into `StrategyAgent`, `BrainAgent`, Commute Mock Interviewer (`interview-service.ts`), and Career-Page Job Scout (`job-scout.ts`).
  - Keep `VoiceAgent` and `OpsAgent` fast and lean (do not auto-inject 2,000 tokens on short voice/habit turns).
- **On-Demand Tool (`readSelfDossier`)**: Add a read-only `readSelfDossier` tool to `tool-definitions.ts` / `tool-slice.ts` (`OpsAgent`, `FinanceAgent`, `BrainAgent`) so any agent can pull the compiled dossier only when a user asks broad self-context questions.

### 4.3 Brain UI: Self-Training Vault (`/admin/brain`)

Add `TrainingVaultCard` (`src/components/admin/brain/training-vault-card.tsx`) on `/admin/brain` (above the 4-tab Knowledge Uploader):

- Displays active version (`vN`), `dossierTokenCount`, `sftExampleCount`, `dpoPairCount`, `Last compiled` timestamp, and `Privacy Redacted ✓` badge.
- **Sanitized Export Toggle**: When enabled, strips raw rupee/paise figures (`₹...`, `INR ...`, loan/salary amounts) on-the-fly before streaming downloads so the `.md` / `.jsonl` files are safe to paste into external AI tools.
- Action buttons: **Recompile Now** (`POST /api/admin/brain/training`), **Preview Dossier** modal, **Download Dossier `.md`**, **Download SFT `.jsonl`**, and **Download DPO `.jsonl`** (`GET /api/admin/brain/training/download?artifact=dossier|sft|dpo&sanitized=1`).

---

## 5. New & Updated File Map

```plaintext
prisma/schema.prisma                                      # TrainingArtifact + nullable ResumeDocument.fileBytes, b2ObjectKey, proofB2Key, ingestStatus, CronRunLog.engine
prisma/migrations/20261128000000_jarvis_v6_b2_inngest_training/migration.sql

src/inngest/
├── client.ts                                             # Inngest client ("jarvis-command-deck")
└── functions/
    ├── index.ts                                          # Registered function array
    ├── job-scout.ts                                      # Step-per-JD Career-Page Job Scout
    ├── memory-compactor.ts                               # Step-per-cluster (category, isPublic) Compactor
    ├── brain-ingest.ts                                   # Async B2 file / URL / GitHub chunk & embed pipeline
    └── self-trainer.ts                                   # Nightly 03:00 IST Dossier + SFT + DPO compiler

src/server/jarvis/
├── storage/
│   ├── b2-secret-service.ts                              # AES-256-GCM B2 creds (isolated from CachedProviderKeys)
│   └── b2-client.ts                                      # S3Client for Backblaze B2 (private bucket, zero per-object ACLs)
├── jobs/
│   ├── execution-router.ts                               # 2-engine QStash + Inngest dispatcher, DB key hydration & 85% Redis quota failover
│   └── inngest-secret-service.ts                         # AES-256-GCM Inngest keys (DB > .env), 60s cache + invalidation, ping probe
└── rag/
    ├── dossier-cache.ts                                  # jarvis:hot:dossier:v1 Redis + DB fallback + sanitizer
    └── training-compiler.ts                              # Dossier Markdown + ChatML SFT + DPO JSONL builder + redactSecrets

src/app/api/
├── inngest/route.ts                                      # GET, POST, PUT Inngest serve() handler w/ fingerprint cache (outside src/proxy.ts)
├── admin/
│   ├── settings/b2/route.ts                              # GET/POST/DELETE B2 secrets + Test Connection
│   ├── settings/b2/migrate/route.ts                      # One-time Neon fileBytes/base64 -> B2 backfill
│   ├── settings/inngest/route.ts                         # GET/POST/DELETE encrypted Inngest keys + Event Key ping test
│   ├── jobs/[id]/proof/route.ts                          # Authenticated proof JPEG stream (B2 or legacy base64)
│   └── brain/training/
│       ├── route.ts                                      # GET latest TrainingArtifact metadata + POST Recompile Now
│       └── download/route.ts                             # Authenticated download (dossier|sft|dpo, optional sanitized=1)
└── (Updated) resume/route.ts, admin/resume/upload/route.ts, admin/resume/[id]/sync/route.ts,
              jarvis/jobs/runner/[id]/report/route.ts, admin/brain/ingest/route.ts,
              admin/schedules/route.ts, cron/jarvis/route.ts

src/components/admin/
├── settings/b2-storage-card.tsx                          # B2 creds, Test Connection & Migrate Neon -> B2 UI
├── settings/inngest-keys-card.tsx                        # Inngest Event/Signing/Dev keys, Copy Serve URL & Ping Test UI
├── brain/training-vault-card.tsx                         # Self-Training Vault card, Preview Modal & Sanitized Downloads
└── (Updated) schedules/schedules-dashboard.tsx, jarvis/career-pipeline-panel.tsx, settings/settings-dashboard.tsx

tests/
├── jarvis-v6-m1.test.ts                                  # B2 key generation, no-ACL S3 guard, dual-read resume/proof fallback
├── jarvis-v6-m2.test.ts                                  # /api/inngest proxy bypass, execution-router 85% failover logic
├── jarvis-v6-m3.test.ts                                  # SFT/DPO JSONL schema validation, redaction, rupee sanitization, dossier cache
└── jarvis-inngest-keys.test.ts                           # DB-over-.env Inngest precedence, client.options sync, cache invalidation, ping probe
```

---

## 6. Verification Gates

| Milestone | Scope                                                                                                                                                                                | Verification Gate                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| **M1**    | B2 encrypted secrets, S3 client (no ACL), B2 Settings UI + Neon backfill, dual-read Resumes/Proofs/Brain docs                                                                        | `tests/jarvis-v6-m1.test.ts`, `pnpm typecheck`, `pnpm lint`, `pnpm test`                                      |
| **M2**    | Inngest endpoint outside `src/proxy.ts`, 2-engine router + 85% quota failover, step-memoized functions, `/api/cron/jarvis` dispatch, `/admin/schedules` badges & meter, DB Key UI    | `tests/jarvis-v6-m2.test.ts`, `tests/jarvis-inngest-keys.test.ts`, `pnpm typecheck`, `pnpm lint`, `pnpm test` |
| **M3**    | Self-Training compiler (Dossier + SFT + DPO) + B2 snapshots + `TrainingArtifact`, `dossier-cache.ts` + prefix injection + `readSelfDossier`, Training Vault UI & sanitized downloads | `tests/jarvis-v6-m3.test.ts`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`                        |
