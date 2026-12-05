/**
 * @file jarvis-v10-e2e.test.ts
 * @description Playwright E2E test suite verifying real headless browser execution
 *              against local HTML harnesses for JARVIS v10:
 *              - State parity UI rendering (15% loan progress + disabled Paid button)
 *              - Kernel remote_exec two-stage apply playbook fill -> review pause -> Submit -> proof
 *              - LinkedIn assist-only policy (never clicks Apply/Submit)
 *
 * @responsibilities
 * - Spin up an ephemeral local HTTP server serving realistic mock ATS, LinkedIn,
 *   and Command Deck state views.
 * - Execute real Chromium (or skip gracefully if no browser binary is installed).
 *
 * @dependencies
 * - node:test, node:assert/strict, node:http, node:fs, node:module
 * - scripts/job-runner/node_modules/playwright-core
 * - src/server/jarvis/browser/remote-playbooks
 * - src/server/jarvis/state-selectors
 *
 * @usedBy
 * - `pnpm test:e2e`
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import {
  buildPortalFillCode,
  buildPortalSubmitCode,
} from "../../src/server/jarvis/browser/remote-playbooks";
import { computeLoanState } from "../../src/server/jarvis/state-selectors";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
].filter((p): p is string => Boolean(p && fs.existsSync(p)));

let server: http.Server;
let baseUrl = "";
let submittedCount = 0;

interface HarnessLocator {
  textContent: () => Promise<string | null>;
  inputValue: () => Promise<string>;
  isDisabled: () => Promise<boolean>;
}

interface HarnessPage {
  goto: (
    url: string,
    opts?: { waitUntil?: "domcontentloaded" | "load" | "networkidle" },
  ) => Promise<unknown>;
  locator: (selector: string) => HarnessLocator;
  evaluate: <T>(pageFunction: () => T) => Promise<T>;
}

interface HarnessContext {
  newPage: () => Promise<HarnessPage>;
  close: () => Promise<void>;
}

interface HarnessBrowser {
  newContext: () => Promise<HarnessContext>;
  close: () => Promise<void>;
}

function loadPlaywrightChromium(): {
  launch: (opts: {
    executablePath?: string;
    headless?: boolean;
  }) => Promise<HarnessBrowser>;
} | null {
  try {
    const req = createRequire(import.meta.url);
    const pw = req(
      "../../scripts/job-runner/node_modules/playwright-core/index.js",
    );
    return pw?.chromium ?? null;
  } catch {
    return null;
  }
}

before(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/state-deck") {
      const loan = computeLoanState({
        initialPrincipalRupees: 66000,
        totalPaidRupees: 10000,
        storedRemainingRupees: 55000, // deliberately stale remaining to prove ledger-based parity
      });
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html>
<html>
<body style="background:#0b0b0c;color:#e9e9e7;font-family:sans-serif">
  <div data-testid="loan-pct">${loan.paidPct}%</div>
  <div data-testid="loan-rem">${loan.remainingRupees}</div>
  <button data-testid="paid-btn" disabled>Paid</button>
</body>
</html>`);
      return;
    }

    if (url === "/ats-apply") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html>
<html>
<head><title>Senior AI Engineer - Acme ATS</title></head>
<body>
  <form id="apply-form">
    <input name="fullName" placeholder="Full Name" />
    <input name="email" placeholder="Email" />
    <textarea name="whyAcme"></textarea>
    <button type="submit" id="submit-btn">Submit Application</button>
  </form>
  <div id="status">Draft</div>
  <script>
    document.getElementById('apply-form').addEventListener('submit', function(e) {
      e.preventDefault();
      fetch('/ats-submitted', { method: 'POST' }).then(function() {
        document.getElementById('status').textContent = 'Application Submitted';
      });
    });
  </script>
</body>
</html>`);
      return;
    }

    if (url === "/ats-submitted" && req.method === "POST") {
      submittedCount += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
      return;
    }

    if (url === "/linkedin-job") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html>
<html>
<head><title>Staff AI Engineer | LinkedIn</title></head>
<body>
  <button type="submit" onclick="window.__clicked=true">Easy Apply</button>
</body>
</html>`);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("JARVIS v10 E2E Browser & State Parity Suite", () => {
  it("renders 15% loan progress + disabled Paid button and runs two-stage apply cleanly", async (t) => {
    const chromium = loadPlaywrightChromium();
    const executablePath = CHROME_CANDIDATES[0];
    if (!chromium || !executablePath) {
      t.skip("No headless Chrome binary or playwright-core available on host");
      return;
    }

    submittedCount = 0;
    const browser = await chromium.launch({
      executablePath,
      headless: true,
    });

    try {
      // 1. State Deck parity check
      const deckCtx = await browser.newContext();
      const deckPage = await deckCtx.newPage();
      await deckPage.goto(`${baseUrl}/state-deck`, {
        waitUntil: "domcontentloaded",
      });
      const pctText = await deckPage
        .locator('[data-testid="loan-pct"]')
        .textContent();
      const remText = await deckPage
        .locator('[data-testid="loan-rem"]')
        .textContent();
      const paidDisabled = await deckPage
        .locator('[data-testid="paid-btn"]')
        .isDisabled();
      assert.equal(pctText?.trim(), "15%");
      assert.equal(remText?.trim(), "56000");
      assert.equal(paidDisabled, true);
      await deckCtx.close();

      // 2. Two-stage ATS playbook execution (fill -> pause for review -> submit)
      const atsCtx = await browser.newContext();
      const atsPage = await atsCtx.newPage();
      const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;

      const fillCode = buildPortalFillCode({
        site: "ats",
        sourceUrl: `${baseUrl}/ats-apply`,
        cookiesJson: "[]",
        answers: {
          fullName: "Divyesh Bakaraniya",
          email: "divyesh@example.com",
          whyAcme: "Built LangGraph multi-agent orchestration.",
        },
      });
      const fillResult = await new AsyncFn("page", "context", fillCode)(
        atsPage,
        atsCtx,
      );
      assert.match(fillResult.title, /Acme ATS/);
      assert.ok(
        typeof fillResult.screenshotBase64 === "string" &&
          fillResult.screenshotBase64.length > 100,
      );
      // Confirm review pause did NOT submit yet!
      assert.equal(submittedCount, 0);
      assert.equal(
        await atsPage.locator('input[name="fullName"]').inputValue(),
        "Divyesh Bakaraniya",
      );

      // Simulate approved stage-2 submit gate
      const submitCode = buildPortalSubmitCode("ats");
      const submitResult = await new AsyncFn("page", "context", submitCode)(
        atsPage,
        atsCtx,
      );
      assert.ok(
        typeof submitResult.screenshotBase64 === "string" &&
          submitResult.screenshotBase64.length > 100,
      );
      assert.equal(submittedCount, 1);
      assert.equal(
        (await atsPage.locator("#status").textContent())?.trim(),
        "Application Submitted",
      );
      await atsCtx.close();

      // 3. LinkedIn assist-only zero-submit verification
      const liCtx = await browser.newContext();
      const liPage = await liCtx.newPage();
      const liFillCode = buildPortalFillCode({
        site: "linkedin",
        sourceUrl: `${baseUrl}/linkedin-job`,
        cookiesJson: "[]",
      });
      const liRes = await new AsyncFn("page", "context", liFillCode)(
        liPage,
        liCtx,
      );
      assert.equal(liRes.site, "linkedin");
      const clicked = await liPage.evaluate(() =>
        Boolean((globalThis as { __clicked?: boolean }).__clicked),
      );
      assert.equal(clicked, false);
      assert.throws(() => buildPortalSubmitCode("linkedin"), /assist-only/i);
      await liCtx.close();
    } finally {
      await browser.close();
    }
  });
});
