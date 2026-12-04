/**
 * @file route.ts
 * @description Worker progress events. Live URLs are lifted into Redis before
 *              the row is saved. feedback text is stored as a plain step, never as HTML.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyJobRunnerBearerToken } from "@/server/jarvis/jobs/runner-token-service";
import { applyWorkerEvent } from "@/server/jarvis/browser/session-service";

const eventSchema = z.object({
  sessionId: z.string().trim().min(1),
  status: z.string().trim().optional(),
  stage: z.string().trim().max(80).optional(),
  errorKind: z.string().trim().max(40).optional(),
  step: z.string().trim().max(240).optional(),
  feedback: z.string().trim().max(500).optional(),
  fieldSummary: z.record(z.string(), z.unknown()).optional(),
  screenshotBase64: z.string().max(2_000_000).optional(),
  liveURL: z.string().url().optional(),
  liveUrlTtlSeconds: z.number().int().positive().optional(),
  unitsEstimate: z.number().int().nonnegative().optional(),
});

export async function POST(req: NextRequest) {
  const allowed = await verifyJobRunnerBearerToken(
    req.headers.get("authorization"),
  );
  if (!allowed) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = eventSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid worker event." },
      { status: 400 },
    );
  }
  const step = [parsed.data.step, parsed.data.feedback]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  try {
    const result = await applyWorkerEvent({
      ...parsed.data,
      step: step || undefined,
    });
    return NextResponse.json({ ok: true, storedLiveUrl: result.storedLiveUrl });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Event rejected." },
      { status: 400 },
    );
  }
}
