/**
 * @file route.ts
 * @description Next.js thin bridge for `/api/admin/preferences/apply-profile`.
 *              Delegates cleanly to FastAPI (`FASTAPI_INTERNAL_URL`) when configured.
 */

import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function GET() {
  return proxyLifeOsToFastApi({
    path: "/api/admin/preferences/apply-profile",
    contextLabel: "GET /api/admin/preferences/apply-profile",
    fallbackWhenUnconfigured: { profile: null, requiresFastApi: true },
  });
}

export async function PUT(req: NextRequest) {
  return proxyLifeOsToFastApi({
    method: "PUT",
    path: "/api/admin/preferences/apply-profile",
    contextLabel: "PUT /api/admin/preferences/apply-profile",
    req,
    forwardJsonBody: true,
    unconfiguredMessage:
      "FastAPI backend (FASTAPI_INTERNAL_URL) is required for Apply Profile writes.",
  });
}
