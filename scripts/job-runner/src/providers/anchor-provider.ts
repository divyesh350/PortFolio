/**
 * @file anchor-provider.ts
 * @description Connects the optional VM CDP worker (`pnpm jarvis:worker`) to Anchor Browser
 *              over WebSocket CDP (`chromium.connectOverCDP`). Live URLs and keys stay strictly
 *              in memory and are never logged.
 *
 * @responsibilities
 * - Provision an Anchor CDP session using `anchor-api-key`.
 * - Attach Playwright over CDP without stealth overrides.
 * - Return a unified `BrowserHandle` supporting screenshots, live URL minting, and cleanup.
 *
 * @dependencies
 * - playwright-core: chromium
 * - ./types: BrowserHandle, ConnectInput, LiveUrlMint
 *
 * @usedBy
 * - scripts/job-runner/src/worker.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { chromium } from "playwright-core";
import type { BrowserHandle, ConnectInput, LiveUrlMint } from "./types.js";

const ANCHOR_API_BASE = "https://api.anchorbrowser.io";

export async function connectAnchor(
  input: ConnectInput,
): Promise<BrowserHandle> {
  if (!input.token) {
    throw new Error("Anchor API key missing.");
  }

  const maxMinutes = Math.max(
    2,
    Math.min(20, Math.round(input.timeoutMs / 60_000)),
  );
  const res = await fetch(`${ANCHOR_API_BASE}/v1/sessions`, {
    method: "POST",
    headers: {
      "anchor-api-key": input.token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      session: {
        timeout: { max_duration: maxMinutes, idle_timeout: 5 },
      },
      browser: {
        ...(input.profileName
          ? { profile: { name: input.profileName, persist: true } }
          : {}),
      },
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    data?: { id?: string; cdp_url?: string; live_view_url?: string };
    id?: string;
    cdp_url?: string;
    live_view_url?: string;
  } | null;

  const sessionObj = payload?.data ?? payload;
  if (!res.ok || !sessionObj?.id || !sessionObj?.cdp_url) {
    throw new Error(`Anchor CDP session creation failed (HTTP ${res.status}).`);
  }

  const anchorSessionId = sessionObj.id;
  const anchorLiveUrl = sessionObj.live_view_url ?? null;

  const browser = await chromium.connectOverCDP(sessionObj.cdp_url);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = context.pages()[0] ?? (await context.newPage());

  return {
    page,
    screenshot: () => page.screenshot({ type: "jpeg", quality: 50 }),
    async mintLiveUrl(): Promise<LiveUrlMint | null> {
      if (!anchorLiveUrl) return null;
      return {
        liveURL: anchorLiveUrl,
        liveURLId: anchorSessionId,
      };
    },
    async closeLiveUrl(): Promise<void> {
      // Anchor live view closes when the session closes.
    },
    async saveProfile(): Promise<void> {
      // Handled automatically on session close when persist: true is set.
    },
    async close(): Promise<void> {
      await browser.close().catch(() => {});
      await fetch(
        `${ANCHOR_API_BASE}/v1/sessions/${encodeURIComponent(anchorSessionId)}`,
        {
          method: "DELETE",
          headers: { "anchor-api-key": input.token! },
        },
      ).catch(() => {});
    },
  };
}
