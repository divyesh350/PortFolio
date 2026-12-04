# JARVIS Local MacBook Career-Page Auto-Apply Runner

Isolated local Chrome automation worker for Project JARVIS v5 (`pnpm jarvis:apply`). Executes outside Vercel's serverless bundle on your MacBook over your residential IP using `@browserbasehq/stagehand` (`^4.4.0`).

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
├── package.json            # Standalone @browserbasehq/stagehand ^4.4.0, zod ^4.6.6, tsx ^4.19.0
├── tsconfig.json
├── README.md
└── src/
    ├── index.ts            # CLI entrypoint (`pnpm jarvis:apply` / `--dry-run`)
    ├── runner-client.ts    # Authenticated HTTP client for /api/jarvis/jobs/runner/* & /api/resume
    ├── ats-applicator.ts   # Stagehand localBrowser + CAPTCHA/OTP pause + form fill + JPEG proof
    └── domain-guard.ts     # Strict direct career/ATS allowlist & aggregator blocklist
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
PORTFOLIO_APP_URL="https://your-site.vercel.app" \
JOB_RUNNER_TOKEN="jvr_..." \
pnpm jarvis:apply -- --dry-run

# Standard execution against approved queue
PORTFOLIO_APP_URL="https://your-site.vercel.app" \
JOB_RUNNER_TOKEN="jvr_..." \
pnpm jarvis:apply
```

### Environment Variables

| Variable                  | Required | Description                                                                                         |
| ------------------------- | -------- | --------------------------------------------------------------------------------------------------- |
| `JOB_RUNNER_TOKEN`        | Yes      | `jvr_...` token generated on `/admin/settings` (`ProviderSecret` key `job_runner_token`)            |
| `PORTFOLIO_APP_URL`       | Yes      | Canonical site origin (falls back to `NEXT_PUBLIC_SITE_URL` or `http://localhost:3000`)             |
| `GEMINI_API_KEY`          | Yes      | Local Gemini API key used by Stagehand for `extract()` and `act()` form understanding               |
| `STAGEHAND_CHROME_PATH`   | Optional | Chrome executable path (defaults to `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`) |
| `STAGEHAND_USER_DATA_DIR` | Optional | Chrome profile directory to reuse local ATS session state                                           |

## Ubuntu VM browser worker

The always-on worker runs in Docker on a machine with the public IP you want sites to see. It uses `playwright-core` and does not import Stagehand into the Next.js app.

```bash
cd scripts/job-runner
export PORTFOLIO_APP_URL="https://your-site.vercel.app"
export JOB_RUNNER_TOKEN="jvr_..."
docker compose up -d --build
```

`BROWSER_PROVIDER=local` uses Chromium on that VM. Browserless is selected per session from Preferences. The worker fetches the Browserless token per session and does not write it to disk. Proof is a JPEG, not a recording.

## Verification

```bash
pnpm --dir scripts/job-runner typecheck
```
