/**
 * @file route.ts
 * @description Next.js thin bridge for `/api/admin/preferences/apply-profile/hydrate`.
 */

import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function POST() {
  return proxyLifeOsToFastApi({
    method: "POST",
    path: "/api/admin/preferences/apply-profile/hydrate",
    contextLabel: "POST /api/admin/preferences/apply-profile/hydrate",
  });
}
