/**
 * @file kernel-card.tsx
 * @description Settings card for Kernel (`kernel_api_key`) encrypted credentials.
 */

"use client";

import { BrowserProviderKeyCard } from "./browser-provider-key-card";

export function KernelCard() {
  return (
    <BrowserProviderKeyCard
      endpoint="/api/admin/settings/kernel"
      title="Kernel Browser (Primary Serverless `remote_exec`)"
      subtitle="Runs Playwright snippets directly in serverless Inngest steps with stealth disabled."
      placeholder="knl_... (stored AES-256-GCM encrypted)"
      probeSuccessMessage="Kernel API reachable."
    />
  );
}
