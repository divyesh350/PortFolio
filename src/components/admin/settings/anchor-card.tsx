/**
 * @file anchor-card.tsx
 * @description Settings card for Anchor Browser (`anchor_api_key`) encrypted credentials.
 */

"use client";

import { BrowserProviderKeyCard } from "./browser-provider-key-card";

export function AnchorCard() {
  return (
    <BrowserProviderKeyCard
      endpoint="/api/admin/settings/anchor"
      title="Anchor Browser (CDP Worker Fallback)"
      subtitle="Optional secondary cloud browser connected via the CDP worker (`pnpm jarvis:worker`)."
      placeholder="anc_... (stored AES-256-GCM encrypted)"
      probeSuccessMessage="Anchor API reachable."
    />
  );
}
