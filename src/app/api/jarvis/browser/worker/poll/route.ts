/**
 * @file route.ts
 * @description Worker poll. Bearer job-runner token only. The payload has job
 *              instructions and commands, never the Browserless token or a live URL.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { type NextRequest, NextResponse } from "next/server";
import { verifyJobRunnerBearerToken } from "@/server/jarvis/jobs/runner-token-service";
import { pollBrowserWorker } from "@/server/jarvis/browser/session-service";

export async function GET(req: NextRequest) {
  const allowed = await verifyJobRunnerBearerToken(
    req.headers.get("authorization"),
  );
  if (!allowed) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await pollBrowserWorker();
  return NextResponse.json(result);
}
