/**
 * @file local-chromium-provider.ts
 * @description Persistent Chromium on the Ubuntu VM. No stealth flags and no proxy
 *              unit cost. Login state stays in the per-site profile directory.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { BrowserHandle, ConnectInput } from "./types.js";

export async function connectLocalChromium(
  input: ConnectInput,
): Promise<BrowserHandle> {
  const profileDir = join(input.profileDir, input.profileName || "default");
  await mkdir(profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    args: ["--disable-dev-shm-usage"],
    ...(input.proxy ? { proxy: { server: input.proxy } } : {}),
  });
  const page = context.pages()[0] ?? (await context.newPage());
  return {
    page,
    screenshot: () => page.screenshot({ type: "jpeg", quality: 50 }),
    mintLiveUrl: async () => null,
    closeLiveUrl: async () => undefined,
    saveProfile: async () => undefined,
    close: () => context.close(),
  };
}
