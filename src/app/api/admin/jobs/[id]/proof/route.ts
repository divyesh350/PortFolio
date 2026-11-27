/**
 * @file route.ts
 * @description Authenticated job application submission proof JPEG endpoint
 *              (`GET /api/admin/jobs/[id]/proof`). Reads from Backblaze B2 (`proofB2Key`)
 *              with graceful dual-read fallback to legacy `proofScreenshotBase64`.
 *
 * @responsibilities
 * - Enforce admin session via requireAdminSession().
 * - Resolve proof screenshot bytes via B2 first or legacy base64 column fallback.
 * - Return `image/jpeg` response cleanly or 404 when absent.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/storage/b2-client.ts: getB2ObjectBytes
 *
 * @usedBy
 * - src/components/admin/jarvis/career-pipeline-panel.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import {
  getB2ObjectBytes,
  type B2OperationDeps,
} from "@/server/jarvis/storage/b2-client";

export async function resolveJobProofBytes(
  job: {
    proofB2Key: string | null;
    proofScreenshotBase64: string | null;
  },
  b2Deps?: B2OperationDeps,
): Promise<Buffer | null> {
  if (job.proofB2Key) {
    try {
      const bytes = await getB2ObjectBytes(job.proofB2Key, b2Deps);
      if (bytes.byteLength > 0) return bytes;
    } catch (err) {
      console.warn(
        `[ProofRoute] Failed fetching ${job.proofB2Key} from B2, checking fallback:`,
        err,
      );
    }
  }

  if (job.proofScreenshotBase64?.trim()) {
    const clean = job.proofScreenshotBase64
      .trim()
      .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "");
    const buf = Buffer.from(clean, "base64");
    if (buf.byteLength > 0) return buf;
  }

  return null;
}

export async function GET(
  _req: NextRequest,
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

  try {
    const job = await getPrisma().jobApplication.findUnique({
      where: { id },
      select: {
        proofB2Key: true,
        proofScreenshotBase64: true,
      },
    });

    if (!job) {
      return NextResponse.json(
        { error: "Job application not found." },
        { status: 404 },
      );
    }

    const bytes = await resolveJobProofBytes(job);
    if (!bytes) {
      return NextResponse.json(
        { error: "No proof screenshot recorded for this application." },
        { status: 404 },
      );
    }

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (err) {
    console.error("[GET /api/admin/jobs/[id]/proof] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load proof screenshot." },
      { status: 500 },
    );
  }
}
