/**
 * @file browserless-provider.ts
 * @description Server-side capability adapter for Browserless CDP worker sessions.
 *
 * @responsibilities
 * - Expose Browserless capability metadata and configuration availability.
 *
 * @dependencies
 * - ../browserless-secret-service: resolveBrowserlessToken
 * - ./types
 *
 * @usedBy
 * - src/server/jarvis/browser/provider-router.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { resolveBrowserlessToken } from "../browserless-secret-service";
import type { BrowserProviderAdapter } from "./types";

export const browserlessProviderAdapter: BrowserProviderAdapter = {
  capabilities: {
    id: "browserless",
    label: "Browserless Cloud (CDP)",
    supportedModes: ["cdp"],
    defaultMode: "cdp",
    serverlessCapable: false,
    indianIpCapable: false,
    estimatedCostPerMinuteMicros: 25_000,
  },
  async isConfigured() {
    const token = await resolveBrowserlessToken().catch(() => null);
    return Boolean(token);
  },
};
