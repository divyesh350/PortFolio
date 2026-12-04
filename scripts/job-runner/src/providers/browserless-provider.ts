/**
 * @file browserless-provider.ts
 * @description Connects the worker to Browserless over CDP. Does not enable stealth
 *              or CAPTCHA solving. The websocket URL is never logged.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { chromium, type CDPSession } from "playwright-core";
import type { BrowserHandle, ConnectInput, LiveUrlMint } from "./types.js";

interface BrowserlessCdp {
  send(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}

export async function connectBrowserless(
  input: ConnectInput,
): Promise<BrowserHandle> {
  if (!input.token) throw new Error("Browserless token missing.");
  const endpoint = new URL(
    `wss://production-${input.region || "lon"}.browserless.io`,
  );
  endpoint.searchParams.set("token", input.token);
  endpoint.searchParams.set("timeout", String(input.timeoutMs));
  if (input.profileName)
    endpoint.searchParams.set("profile", input.profileName);
  if (input.proxy) {
    endpoint.searchParams.set(
      "launch",
      JSON.stringify({ args: [`--proxy-server=${input.proxy}`] }),
    );
  }
  const browser = await chromium.connectOverCDP(endpoint.toString());
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = context.pages()[0] ?? (await context.newPage());

  async function cdp(): Promise<BrowserlessCdp> {
    return (await context.newCDPSession(
      page,
    )) as CDPSession as unknown as BrowserlessCdp;
  }

  return {
    page,
    screenshot: () => page.screenshot({ type: "jpeg", quality: 50 }),
    async mintLiveUrl({
      interactable,
      timeoutMs,
      instructions,
    }): Promise<LiveUrlMint | null> {
      const result = await (
        await cdp()
      ).send("Browserless.liveURL", {
        interactable,
        resizable: false,
        showBrowserInterface: true,
        timeout: timeoutMs,
        ...(instructions ? { instructions } : {}),
      });
      const liveURL = typeof result.liveURL === "string" ? result.liveURL : "";
      const liveURLId =
        typeof result.liveURLId === "string" ? result.liveURLId : "";
      if (!liveURL || !liveURLId) return null;
      return { liveURL, liveURLId };
    },
    async closeLiveUrl(liveURLId) {
      await (await cdp()).send("Browserless.closeLiveURL", { liveURLId });
    },
    async saveProfile(name) {
      await (
        await cdp()
      ).send("Browserless.saveProfile", { name, overwrite: true });
    },
    close: () => browser.close(),
  };
}
