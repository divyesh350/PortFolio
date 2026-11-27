/**
 * @file route.ts
 * @description Admin MacBook Runner Token management endpoint (`/api/admin/settings/runner-token`).
 *              Lets the admin inspect status, mint a fresh encrypted `jvr_...` token with 1 click,
 *              or revoke the stored token safely.
 *
 * @responsibilities
 * - Enforce admin session via requireAdminSession().
 * - GET: return masked runner token status (`source`, `lastFour`, `updatedAt`).
 * - POST: generate & store encrypted `job_runner_token` and return plaintext ONCE to copy into MacBook env.
 * - DELETE: revoke stored DB runner token cleanly.
 *
 * @dependencies
 * - next/server: NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/jobs/runner-token-service.ts
 *
 * @usedBy
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import {
  generateAndSaveJobRunnerToken,
  getJobRunnerTokenStatus,
  revokeJobRunnerToken,
} from "@/server/jarvis/jobs/runner-token-service";

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const status = await getJobRunnerTokenStatus();
  return NextResponse.json({ status });
}

export async function POST() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const generated = await generateAndSaveJobRunnerToken();
    return NextResponse.json({
      success: true,
      token: generated.token,
      status: {
        source: "database",
        lastFour: generated.lastFour,
        updatedAt: generated.updatedAt,
      },
    });
  } catch (err) {
    console.error("[POST /api/admin/settings/runner-token] Failed:", err);
    return NextResponse.json(
      { error: "Failed to generate runner token." },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await revokeJobRunnerToken();
    const status = await getJobRunnerTokenStatus();
    return NextResponse.json({ success: true, status });
  } catch (err) {
    console.error("[DELETE /api/admin/settings/runner-token] Failed:", err);
    return NextResponse.json(
      { error: "Failed to revoke runner token." },
      { status: 500 },
    );
  }
}
