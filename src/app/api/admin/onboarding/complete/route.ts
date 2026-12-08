/**
 * @file route.ts
 * @description Atomically commits onboarding profile, updates User.onboardingCompletedAt,
 *              re-signs portfolio_admin_session JWT, invalidates hot caches,
 *              and dispatches self_trainer.
 */

import { NextResponse, type NextRequest } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import {
  completeOnboardingForSession,
  type OnboardingCompletePayload,
} from "@/server/jarvis/onboarding/onboarding-service";

export async function POST(request: NextRequest) {
  let session;
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request
    .json()
    .catch(() => ({}))) as OnboardingCompletePayload;
  return completeOnboardingForSession(session, body);
}
