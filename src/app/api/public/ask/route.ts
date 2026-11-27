/**
 * @file route.ts
 * @description Unauthenticated public Recruiter AI Q&A endpoint (`POST /api/public/ask`).
 *              Protected by strict Upstash Redis IP rate limiting (15 req/hr), 300-char
 *              input cap, 250-token output cap, and strict `isPublic = true` data isolation.
 *
 * @responsibilities
 * - Extract visitor IP safely and enforce 15 req/hr rate limit (`429` when exceeded).
 * - Validate question <= 300 characters with Zod.
 * - Delegate grounded answer generation to `generatePublicRecruiterAnswer()`.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Input validation
 * - src/server/jarvis/public-recruiter-service.ts
 *
 * @usedBy
 * - src/components/portfolio/recruiter-ai-widget.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  checkPublicAskRateLimit,
  generatePublicRecruiterAnswer,
  PUBLIC_ASK_MAX_CHARS,
} from "@/server/jarvis/public-recruiter-service";

export const maxDuration = 30;

const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, "Ask a question (at least 2 characters).")
    .max(
      PUBLIC_ASK_MAX_CHARS,
      `Questions must be ${PUBLIC_ASK_MAX_CHARS} characters or shorter.`,
    ),
});

function getClientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    return xff.split(",")[0]?.trim() || "unknown";
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rate = await checkPublicAskRateLimit(ip);

  if (!rate.allowed) {
    return NextResponse.json(
      {
        error:
          "Hourly recruiter assistant quota (15 questions/hour) reached. Please email Divyesh directly or try again in an hour.",
      },
      {
        status: 429,
        headers: {
          "X-RateLimit-Remaining": "0",
        },
      },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = askSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid question payload.",
      },
      { status: 400 },
    );
  }

  try {
    const result = await generatePublicRecruiterAnswer(parsed.data.question);
    return NextResponse.json(
      {
        answer: result.answer,
        provider: result.provider,
        hasResumePdf: result.hasResumePdf,
        remaining: rate.remaining,
      },
      {
        headers: {
          "X-RateLimit-Remaining": String(rate.remaining),
        },
      },
    );
  } catch (err) {
    console.error("[POST /api/public/ask] Failed:", err);
    return NextResponse.json(
      {
        error:
          "Unable to answer right now. Please download the resume or email Divyesh directly.",
      },
      { status: 503 },
    );
  }
}
