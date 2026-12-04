/**
 * @file route.ts
 * @description One-session Browserless config for the VM worker.
 *              The token is returned only to a valid runner bearer and is never logged.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { verifyJobRunnerBearerToken } from "@/server/jarvis/jobs/runner-token-service";
import { readWorkerBrowserConfig } from "@/server/jarvis/browser/session-service";

export async function GET(req: NextRequest) {
  const allowed = await verifyJobRunnerBearerToken(
    req.headers.get("authorization"),
  );
  if (!allowed) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const sessionId = req.nextUrl.searchParams.get("sessionId") || "";
  if (!sessionId) {
    return NextResponse.json(
      { error: "sessionId is required." },
      { status: 400 },
    );
  }
  try {
    const config = await readWorkerBrowserConfig(sessionId);
    return NextResponse.json(config);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Config unavailable." },
      { status: 404 },
    );
  }
}
