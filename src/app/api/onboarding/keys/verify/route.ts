/**
 * @file route.ts
 * @description Next.js thin bridge for POST /api/onboarding/keys/verify.
 *
 * @responsibilities
 * - Accepts { provider, value } and delegates live key validation to FastAPI.
 * - FastAPI validates prefix format, runs live API probe, encrypts with AES-256-GCM,
 *   persists into ProviderSecret, and returns { valid, latencyMs, errorHint, lastFour }.
 * - Requires authenticated admin session.
 */
import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function POST(req: NextRequest) {
  return proxyLifeOsToFastApi({
    method: "POST",
    path: "/api/onboarding/keys/verify",
    contextLabel: "POST /api/onboarding/keys/verify",
    req,
    forwardJsonBody: true,
    unconfiguredMessage:
      "FastAPI backend (FASTAPI_INTERNAL_URL) is required for live key verification.",
  });
}
