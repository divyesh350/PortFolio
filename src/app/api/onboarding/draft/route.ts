/**
 * @file route.ts
 * @description Next.js thin bridge for GET/PUT /api/onboarding/draft.
 *              Persists the 5-stage onboarding wizard draft state server-side
 *              so the user can refresh or resume at any point.
 *
 * @responsibilities
 * - GET: Load draft for authenticated user. Returns null draft if none exists.
 * - PUT: Upsert (create-or-update) draft fields including currentStage and all JSON blobs.
 *
 * Delegates to FastAPI /api/onboarding/draft when FASTAPI_INTERNAL_URL is set;
 * returns a no-op 200 otherwise (draft stored client-side only).
 */
import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/onboarding/draft",
    contextLabel: "GET /api/onboarding/draft",
    fallbackWhenUnconfigured: { draft: null },
  });
}

export async function PUT(req: NextRequest) {
  return proxyLifeOsToFastApi({
    method: "PUT",
    path: "/api/onboarding/draft",
    contextLabel: "PUT /api/onboarding/draft",
    req,
    forwardJsonBody: true,
    fallbackWhenUnconfigured: { ok: true, currentStage: 1 },
  });
}
