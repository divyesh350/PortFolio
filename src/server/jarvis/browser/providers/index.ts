/**
 * @file index.ts
 * @description Registry mapping `BrowserProviderId` to adapters.
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { anchorProviderAdapter } from "./anchor-provider";
import { browserlessProviderAdapter } from "./browserless-provider";
import { kernelProviderAdapter } from "./kernel-provider";
import { localProviderAdapter } from "./local-provider";
import type { BrowserProviderAdapter, BrowserProviderId } from "./types";

export * from "./types";
export { createAnchorProviderAdapter } from "./anchor-provider";
export { createKernelProviderAdapter } from "./kernel-provider";

export const BROWSER_PROVIDER_ADAPTERS: Record<
  BrowserProviderId,
  BrowserProviderAdapter
> = {
  kernel: kernelProviderAdapter,
  anchor: anchorProviderAdapter,
  browserless: browserlessProviderAdapter,
  local: localProviderAdapter,
};
