# JARVIS job runner

Two isolated programs live in this package. Neither is imported by `src/app` or `src/server`, and the folder is excluded from the root `tsconfig.json`.

Set `PORTFOLIO_APP_URL` to the **tenant app host** (`APP_HOST`, e.g. `https://jarvis.mezudion.com`) so Bearer routes hit `api:8000` (`/api/jarvis/jobs/runner/*`, `/api/jarvis/browser/worker/*`). Do not use the public portfolio or Owner HQ hostname for runner traffic.

- **`pnpm jarvis:apply`** — MacBook Stagehand (`@browserbasehq/stagehand` `^4.4.0`) for direct company career pages. It still refuses LinkedIn, Naukri, Apna, Indeed, Glassdoor, and Internshala.
- **`pnpm jarvis:worker`** — always-on Browserless, Anchor, or VM Chromium worker (`playwright-core` `1.49.1`) for an approved v9.1/v10 browser session (`Kernel` runs remotely via `remote_exec` on Inngest `jarvis/browser.apply`). See [docs/jarvis-v9.1-addendum-a.md](../../docs/jarvis-v9.1-addendum-a.md).

> [!IMPORTANT]
> **Bundle Size Isolation:** This package is intentionally **not** imported anywhere in `src/app/` or `src/server/` and is excluded from the root `tsconfig.json`. Do not add `@browserbasehq/stagehand` or `playwright` to the root `package.json` — Vercel Hobby enforces a strict 250 MB uncompressed serverless function limit.

## Responsibilities

- Poll approved direct company career-page jobs (`applyStatus = "approved_to_apply"`) via `GET /api/jarvis/jobs/runner/queue` using `Authorization: Bearer <JOB_RUNNER_TOKEN>`.
- Download your active Resume PDF from `GET /api/resume` to a temporary file for native file-input upload.
- Re-enforce the aggregator blocklist (`src/domain-guard.ts`) — strictly refusing `linkedin.com`, `naukri.com`, `apna.co`, `indeed.com`, `glassdoor.com`, and `internshala.com`.
- Launch visible macOS Chrome via Stagehand `localBrowser.launch()`, inspect for CAPTCHAs, bot challenges, or SMS/OTP login gates _before_ filling and _before_ submitting (never attempting bypasses — capturing proof screenshots and marking `needs_attention`), fill application fields with active Resume summary & drafted screening answers, submit (unless `--dry-run`), and upload JPEG confirmation proof (`<= 150 KB`) to `POST /api/jarvis/jobs/runner/[id]/report`.

## Directory Structure

```plaintext
scripts/job-runner/
├── package.json            # stagehand, playwright-core 1.49.1, zod, tsx
├── Dockerfile              # mcr.microsoft.com/playwright:v1.49.1-jammy
├── docker-compose.yml
├── tsconfig.json
├── README.md
└── src/
    ├── index.ts            # pnpm jarvis:apply / --dry-run
    ├── worker.ts           # pnpm jarvis:worker
    ├── worker-client.ts    # Bearer client for /api/jarvis/browser/worker/*
    ├── runner-client.ts    # Bearer client for /api/jarvis/jobs/runner/* and /api/resume
    ├── ats-applicator.ts   # Stagehand fill, CAPTCHA/OTP pause, JPEG proof
    ├── domain-guard.ts     # Scout/MacBook blocklist plus approved-session host check
    ├── human-gate.ts       # CAPTCHA / OTP / login detection (no solver)
    ├── providers/          # Anchor CDP, Browserless CDP, and local Chromium
    └── playbooks/          # ATS, Naukri, Instahyre, Hirist, and LinkedIn assist
```

## Setup & Usage

1. Install dependencies strictly inside this isolated folder (without merging into the root pnpm workspace):

```bash
pnpm --dir scripts/job-runner install --ignore-workspace
```

2. Open `/admin/settings` → **MacBook Job Runner**, click **Generate Runner Token** (`jvr_...`), and copy the generated token.

3. Ensure jobs are approved (`applyStatus = "approved_to_apply"`) via Telegram `[Queue for MacBook Apply]` or on `/admin/jarvis/finance`.

4. Run locally on your MacBook:

```bash
# Optional dry-run first (populates fields + uploads PDF + pauses right before Submit)
PORTFOLIO_APP_URL="https://jarvis.mezudion.com" \
JOB_RUNNER_TOKEN="jvr_..." \
pnpm jarvis:apply -- --dry-run

# Standard execution against approved queue
PORTFOLIO_APP_URL="https://jarvis.mezudion.com" \
JOB_RUNNER_TOKEN="jvr_..." \
pnpm jarvis:apply
```

### Environment Variables

| Variable                  | Required | Description                                                                                                    |
| ------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `JOB_RUNNER_TOKEN`        | Yes      | `jvr_...` token generated on `/admin/settings` (`ProviderSecret` key `job_runner_token`)                       |
| `PORTFOLIO_APP_URL`       | Yes      | Tenant `APP_HOST` origin for `/api/jarvis/*` (falls back to `NEXT_PUBLIC_SITE_URL` or `http://localhost:3000`) |
| `GEMINI_API_KEY`          | Yes      | Local Gemini API key used by Stagehand for `extract()` and `act()` form understanding                          |
| `STAGEHAND_CHROME_PATH`   | Optional | Chrome executable path (defaults to `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`)            |
| `STAGEHAND_USER_DATA_DIR` | Optional | Chrome profile directory to reuse local ATS session state                                                      |

## Ubuntu VM browser worker

The always-on worker runs in Docker on a machine with the public IP you want sites to see. It uses `playwright-core` only. The Next.js app never imports Playwright or Stagehand.

Save **Browserless** and/or **Anchor** credentials on `/admin/settings` → **Browser** first (and manage 24h site logins on `/admin/settings/browser-logins`; **Kernel** executes remotely via Inngest without needing this worker). Set per-site mode, daily cap, and provider on `/admin/preferences`. Direct company career pages may use `auto_with_review`. Naukri, Instahyre, Hirist, and LinkedIn require explicit risk acknowledgement. LinkedIn stays assist-only and never clicks Apply or Submit.

```bash
cd scripts/job-runner
export PORTFOLIO_APP_URL="https://your-site.vercel.app"
export JOB_RUNNER_TOKEN="jvr_..."
docker compose up -d --build
```

| Variable              | Required | Description                                                                |
| --------------------- | -------- | -------------------------------------------------------------------------- |
| `PORTFOLIO_APP_URL`   | Yes      | Site origin the worker polls                                               |
| `JOB_RUNNER_TOKEN`    | Yes      | Same `jvr_...` token as the MacBook runner                                 |
| `BROWSER_PROVIDER`    | No       | `local` forces VM Chromium. Otherwise the session's saved provider is used |
| `BROWSER_PROFILE_DIR` | No       | Persistent Chromium profile for `local`                                    |
| `BROWSER_POLL_MS`     | No       | Poll interval                                                              |

The worker fetches the Browserless token per session from `GET /api/jarvis/browser/worker/config` and does not write it to disk. Proof is a JPEG. A live URL is posted to the events route and stored in Redis. It is not logged here. `SIGTERM` asks the open session to stop. A session that passes its timeout is reported as `expired`.

## Verification

```bash
pnpm --dir scripts/job-runner exec tsc --noEmit
```
