/**
 * @file route.ts
 * @description Next.js bridge for POST /api/onboarding/voice-extract.
 *              Maps spoken onboarding answers into typed JSON form patches
 *              via LLM extraction in the FastAPI backend.
 *
 * @responsibilities
 * - Accepts { stage, transcript, currentDraft } and delegates to FastAPI.
 * - FastAPI returns { ok, patch, stage } where patch is a partial JSON
 *   form patch that the wizard applies to the current draft state.
 * - Non-fatal: on FastAPI error, returns { ok: false, patch: {} }.
 */
import type { NextRequest } from "next/server";
import { proxyLifeOsToFastApi } from "@/server/jarvis/life-os/api-helpers";

export async function POST(req: NextRequest) {
  return proxyLifeOsToFastApi({
    method: "POST",
    path: "/api/onboarding/voice-extract",
    contextLabel: "POST /api/onboarding/voice-extract",
    req,
    forwardJsonBody: true,
    fallbackWhenUnconfigured: { ok: false, patch: {}, stage: 2 },
  });
}
