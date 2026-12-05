/**
 * @file local-provider.ts
 * @description Server-side capability adapter representing the always-on local/VM
 *              Indian-IP Chromium worker (`pnpm jarvis:worker`).
 *
 * @responsibilities
 * - Advertise `indianIpCapable: true` and zero per-minute cloud unit cost.
 *
 * @dependencies
 * - ./types
 *
 * @usedBy
 * - src/server/jarvis/browser/provider-router.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import type { BrowserProviderAdapter } from "./types";

export const localProviderAdapter: BrowserProviderAdapter = {
  capabilities: {
    id: "local",
    label: "Local / Indian-IP Worker",
    supportedModes: ["cdp"],
    defaultMode: "cdp",
    serverlessCapable: false,
    indianIpCapable: true,
    estimatedCostPerMinuteMicros: 0,
  },
  async isConfigured() {
    return true;
  },
};
