/**
 * @file route.ts
 * @description Next.js bridge for GET/PATCH /api/admin/preferences/behavior.
 *
 * @responsibilities
 * - GET: Return current behavior preference values from JarvisSettings.
 * - PATCH: Persist updated behavior preference fields and invalidate hot caches.
 *
 * Mounts in both the 5-stage onboarding wizard (Stage 2) and /admin/preferences page.
 * Delegates to FastAPI /api/admin/preferences/behavior when FASTAPI_INTERNAL_URL is set.
 */
import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

const DEFAULT_BEHAVIOR_PREFS = {
  aiKeyMode: "byok",
  behaviorStyleTone: "efficient",
  behaviorWarmth: "default",
  behaviorEnthusiasm: "default",
  behaviorEmoji: "default",
  behaviorVisualAnswers: "default",
  behaviorHeadersLists: "default",
  browserLaunchDefault: "ask",
} as const;

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/admin/preferences/behavior",
    contextLabel: "GET /api/admin/preferences/behavior",
    fallbackWhenUnconfigured: DEFAULT_BEHAVIOR_PREFS,
  });
}

export async function PATCH(req: NextRequest) {
  return proxyLifeOsToFastApi({
    method: "PATCH",
    path: "/api/admin/preferences/behavior",
    contextLabel: "PATCH /api/admin/preferences/behavior",
    req,
    forwardJsonBody: true,
    unconfiguredMessage:
      "FastAPI backend (FASTAPI_INTERNAL_URL) is required for behavior preference writes.",
  });
}
