/**
 * @file route.ts
 * @description 1-Click Tailor Interview Prep Kit endpoint (`POST /api/jarvis/jobs/[id]/prep-kit`).
 *              Generates and caches missing keywords, tailoring tips, cold DM, 3-line pitch,
 *              and top 5 interview questions using Gemini 4 Hydrogen (`thinkingLevel: "high"`).
 *
 * @responsibilities
 * - Authenticate admin session cleanly via `guardAdminSessionResponse()`.
 * - Validate optional JSON options via `parseJsonBody()` with `allowEmpty: true`.
 * - Delegate generation/caching to `generateJobPrepKit()`.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: z
 * - @/server/http/api-route: guardAdminSessionResponse, parseJsonBody
 * - @/server/jarvis/jobs/prep-kit-service: generateJobPrepKit
 *
 * @usedBy
 * - src/components/admin/jarvis/career-pipeline-panel.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  guardAdminSessionResponse,
  parseJsonBody,
} from "@/server/http/api-route";
import { generateJobPrepKit } from "@/server/jarvis/jobs/prep-kit-service";

export const maxDuration = 60;

const prepKitRequestSchema = z.object({
  forceRegenerate: z.boolean().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const unauthorized = await guardAdminSessionResponse();
  if (unauthorized) return unauthorized;

  const { id } = await context.params;
  if (!id || id.length > 64) {
    return NextResponse.json({ error: "Invalid job ID." }, { status: 400 });
  }

  const parsed = await parseJsonBody(req, prepKitRequestSchema, {
    maxBytes: 8 * 1024,
    allowEmpty: true,
  });
  if (!parsed.ok) return parsed.response;

  try {
    const prepKit = await generateJobPrepKit(id, {
      forceRegenerate: Boolean(parsed.data.forceRegenerate),
    });
    return NextResponse.json({ success: true, prepKit });
  } catch (err) {
    console.error("[POST /api/jarvis/jobs/[id]/prep-kit] Failed:", err);
    return NextResponse.json(
      { error: "Failed to generate interview prep kit." },
      { status: 500 },
    );
  }
}
