/**
 * @file route.ts
 * @description Post-call Commute Mock Interview Scorecard endpoint
 *              (`POST /api/jarvis/interview/scorecard`).
 *              Analyzes spoken interview turns with Gemini 4 Hydrogen and saves a formatted
 *              scorecard summary directly into `JarvisMessage`.
 *
 * @responsibilities
 * - Enforce admin session via `requireAdminSession()`.
 * - Validate transcript turns array with Zod.
 * - Generate scorecard via `generateInterviewScorecard()` and return Markdown + structured scores.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Schema validation
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/voice/interview-service.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/live-call-drawer.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { generateInterviewScorecard } from "@/server/jarvis/voice/interview-service";

export const maxDuration = 60;

const scorecardRequestSchema = z.object({
  turns: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1),
      }),
    )
    .min(2),
  jobTitle: z.string().trim().max(160).nullable().optional(),
});

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = scorecardRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "At least 2 interview turns are required to score." },
      { status: 400 },
    );
  }

  try {
    const res = await generateInterviewScorecard(parsed.data.turns, {
      jobTitle: parsed.data.jobTitle ?? null,
    });
    return NextResponse.json({
      success: true,
      ...res,
    });
  } catch (err) {
    console.error("[POST /api/jarvis/interview/scorecard] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate interview scorecard.",
      },
      { status: 500 },
    );
  }
}
