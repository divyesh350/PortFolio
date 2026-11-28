/**
 * @file route.ts
 * @description 1-Click Tailor Interview Prep Kit endpoint (`POST /api/jarvis/jobs/[id]/prep-kit`).
 *              Generates and caches missing keywords, tailoring tips, cold DM, 3-line pitch,
 *              and top 5 interview questions using Gemini 4 Hydrogen (`thinkingLevel: "high"`).
 *
 * @responsibilities
 * - Authenticate admin session via requireAdminSession().
 * - Delegate generation/caching to `generateJobPrepKit()`.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/jobs/prep-kit-service.ts: generateJobPrepKit
 *
 * @usedBy
 * - src/components/admin/jarvis/career-pipeline-panel.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { generateJobPrepKit } from "@/server/jarvis/jobs/prep-kit-service";

export const maxDuration = 60;

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ error: "Job ID is required." }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const forceRegenerate = Boolean(body?.forceRegenerate);

  try {
    const prepKit = await generateJobPrepKit(id, { forceRegenerate });
    return NextResponse.json({ success: true, prepKit });
  } catch (err) {
    console.error("[POST /api/jarvis/jobs/[id]/prep-kit] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate interview prep kit.",
      },
      { status: 500 },
    );
  }
}
