/**
 * @file route.ts
 * @description Admin resume listing endpoint returning version history (excluding raw PDF bytes)
 *              and a live portfolio CMS diff for the selected or latest ResumeDocument.
 *
 * @responsibilities
 * - Enforce admin session via requireAdminSession().
 * - Return version history sorted newest-first alongside computed portfolio diff.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/resume/resume-service.ts: computeResumePortfolioDiff, resumeExtractSchema
 *
 * @usedBy
 * - src/app/admin/(dashboard)/resume/page.tsx
 * - src/components/admin/resume/resume-manager.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import {
  computeResumePortfolioDiff,
  resumeExtractSchema,
} from "@/server/jarvis/resume/resume-service";

export async function GET(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const prisma = getPrisma();
    const versions = await prisma.resumeDocument.findMany({
      orderBy: { version: "desc" },
      select: {
        id: true,
        version: true,
        fileName: true,
        mimeType: true,
        fileSize: true,
        summaryText: true,
        parsedJson: true,
        isActive: true,
        createdAt: true,
      },
    });

    const requestedId = req.nextUrl.searchParams.get("resumeId")?.trim();
    const target =
      (requestedId ? versions.find((v) => v.id === requestedId) : null) ??
      versions.find((v) => v.isActive) ??
      versions[0] ??
      null;

    let diff = null;
    if (target) {
      const parsed = resumeExtractSchema.safeParse(target.parsedJson);
      if (parsed.success) {
        diff = await computeResumePortfolioDiff(parsed.data);
      }
    }

    return NextResponse.json({
      versions,
      selectedResume: target,
      diff,
    });
  } catch (err) {
    console.error("[GET /api/admin/resume] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load resume versions." },
      { status: 500 },
    );
  }
}
