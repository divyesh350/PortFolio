/**
 * @file route.ts
 * @description 5-stage onboarding atomic commit route.
 *
 * @responsibilities
 * - Delegates full Life OS write to FastAPI /api/onboarding/commit.
 * - On FastAPI success, calls completeOnboardingForSession() to re-sign the JWT
 *   with onboardingComplete=true (identical to the existing v11.1 complete route).
 * - On FastAPI unavailable, falls back to the existing v11.1 complete handler directly.
 *
 * @dependencies
 * - src/server/jarvis/onboarding/onboarding-service: completeOnboardingForSession
 * - src/lib/fastapi-bridge: getFastApiBaseUrl, fetchFastApiJson
 * - src/server/auth/session: requireAdminSession
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { cookies } from "next/headers";
import {
  completeOnboardingForSession,
  type OnboardingCompletePayload,
} from "@/server/jarvis/onboarding/onboarding-service";

const SESSION_COOKIE = "portfolio_admin_session";

export async function POST(request: NextRequest) {
  let session;
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request
    .json()
    .catch(() => ({}))) as OnboardingCompletePayload & Record<string, unknown>;

  const fastApiBase = getFastApiBaseUrl();

  if (fastApiBase) {
    // Attempt to write all Life OS tables via FastAPI first
    try {
      const cookieStore = await cookies();
      const token = cookieStore.get(SESSION_COOKIE)?.value;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (token) {
        headers["cookie"] = `${SESSION_COOKIE}=${token}`;
      }

      const resp = await fetch(`${fastApiBase}/api/onboarding/commit`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        cache: "no-store",
      });

      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as {
          detail?: string;
        };
        return NextResponse.json(
          { error: errBody.detail ?? "Commit failed on FastAPI" },
          { status: resp.status },
        );
      }
    } catch (err) {
      // FastAPI unavailable — fall through to Next.js handler
      void err;
    }
  }

  // Final step: re-sign JWT with onboardingComplete=true (always via Next.js)
  return completeOnboardingForSession(
    session,
    body as OnboardingCompletePayload,
  );
}
