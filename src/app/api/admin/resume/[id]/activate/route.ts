/**
 * @file route.ts
 * @description 1-click resume version activation / rollback endpoint.
 *              Atomically marks the selected ResumeDocument active for public PDF download
 *              and refreshes portfolio + Brain resume embeddings.
 *
 * @responsibilities
 * - Enforce admin session via requireAdminSession().
 * - Atomically swap `isActive` on `ResumeDocument` inside `prisma.$transaction`.
 * - Revalidate `/` and `resume` cache tag; refresh Brain resume embeddings in `after()`.
 *
 * @dependencies
 * - next/server: after, NextRequest, NextResponse
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/cache/refresh-portfolio.ts: refreshPortfolioFromRoute
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/hot-cache.ts: invalidateProfileHotCache
 * - src/server/jarvis/resume/resume-service.ts
 *
 * @usedBy
 * - src/components/admin/resume/resume-manager.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { after, type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";
import { getPrisma } from "@/server/db/prisma";
import { invalidateProfileHotCache } from "@/server/jarvis/hot-cache";
import {
  embedResumeToBrain,
  resumeExtractSchema,
} from "@/server/jarvis/resume/resume-service";

export async function POST(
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
    return NextResponse.json(
      { error: "Resume ID is required." },
      { status: 400 },
    );
  }

  try {
    const prisma = getPrisma();
    const target = await prisma.resumeDocument.findUnique({ where: { id } });
    if (!target) {
      return NextResponse.json(
        { error: "Resume version not found." },
        { status: 404 },
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.resumeDocument.updateMany({
        where: { isActive: true, id: { not: id } },
        data: { isActive: false },
      });
      await tx.resumeDocument.update({
        where: { id },
        data: { isActive: true },
      });
    });

    refreshPortfolioFromRoute();
    await invalidateProfileHotCache().catch(() => {});

    const parsed = resumeExtractSchema.safeParse(target.parsedJson);
    if (parsed.success) {
      after(async () => {
        await embedResumeToBrain({
          id: target.id,
          version: target.version,
          fileName: target.fileName,
          summaryText: target.summaryText,
          parsedJson: parsed.data,
        }).catch(() => {});
      });
    }

    return NextResponse.json({
      success: true,
      activatedVersion: target.version,
    });
  } catch (err) {
    console.error("[POST /api/admin/resume/[id]/activate] Failed:", err);
    return NextResponse.json(
      { error: "Failed to activate resume version." },
      { status: 500 },
    );
  }
}
