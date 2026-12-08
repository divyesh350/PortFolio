/**
 * @file route.ts
 * @description Adaptive AI personality & operating calibration endpoint for
 *              Step 2 of the JARVIS onboarding wizard.
 */

import { NextResponse, type NextRequest } from "next/server";
import {
  requireAdminSession,
  type AdminSessionPayload,
} from "@/server/auth/session";
import {
  runOnboardingInterviewTurn,
  type OnboardingInterviewDeps,
  type OnboardingProfileDraft,
  type OnboardingTurn,
} from "@/server/jarvis/onboarding/onboarding-service";

export async function processOnboardingInterviewRequest(
  session: AdminSessionPayload,
  body: {
    turnIndex?: number;
    history?: OnboardingTurn[];
    resumeSummary?: string;
    currentDraft?: Partial<OnboardingProfileDraft>;
    assistantName?: string;
  },
  deps?: OnboardingInterviewDeps,
): Promise<NextResponse> {
  const result = await runOnboardingInterviewTurn(session, body, deps);
  if ("httpStatus" in result && result.httpStatus === 400) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json(result);
}

export async function POST(request: NextRequest) {
  let session;
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    turnIndex?: number;
    history?: OnboardingTurn[];
    resumeSummary?: string;
    currentDraft?: Partial<OnboardingProfileDraft>;
    assistantName?: string;
  };

  return processOnboardingInterviewRequest(session, body);
}
