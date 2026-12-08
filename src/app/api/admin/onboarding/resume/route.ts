/**
 * @file route.ts
 * @description Onboarding Step 1 persistence endpoint. Activates the previewed
 *              ResumeDocument, schedules KnowledgeEmbedding indexing, and updates
 *              User.onboardingStep = 2 (or records skip).
 */

import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  resolveOrEnsureSessionUser,
  updateUserOnboardingStep,
} from "@/server/auth/user-service";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";
import { getPrisma } from "@/server/db/prisma";
import { invalidateProfileHotCache } from "@/server/jarvis/hot-cache";
import {
  embedResumeToBrain,
  resumeExtractSchema,
} from "@/server/jarvis/resume/resume-service";

const onboardingResumeSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("activate"),
    resumeId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("skip"),
  }),
]);

export async function POST(request: NextRequest) {
  let session;
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = onboardingResumeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid onboarding resume action." },
      { status: 400 },
    );
  }

  try {
    const prisma = getPrisma();
    const user = await resolveOrEnsureSessionUser(session, prisma);

    if (parsed.data.action === "skip") {
      await updateUserOnboardingStep(session, 2, prisma);
      return NextResponse.json({ ok: true, step: 2, skipped: true });
    }

    const target = await prisma.resumeDocument.findUnique({
      where: { id: parsed.data.resumeId },
    });
    if (!target) {
      return NextResponse.json(
        { error: "Uploaded resume not found." },
        { status: 404 },
      );
    }

    if (target.userId && target.userId !== user.id && user.role !== "owner") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await prisma.$transaction(async (tx) => {
      await tx.resumeDocument.updateMany({
        where:
          user.role === "owner"
            ? { isActive: true, id: { not: target.id } }
            : { isActive: true, userId: user.id, id: { not: target.id } },
        data: { isActive: false },
      });
      await tx.resumeDocument.update({
        where: { id: target.id },
        data: { isActive: true, userId: user.id },
      });
      if (!user.onboardingCompletedAt) {
        await tx.user.update({
          where: { id: user.id },
          data: { onboardingStep: Math.max(user.onboardingStep, 2) },
        });
      }
    });

    if (user.role === "owner") {
      refreshPortfolioFromRoute();
    }
    await invalidateProfileHotCache().catch(() => {});

    const extracted = resumeExtractSchema.safeParse(target.parsedJson);
    if (extracted.success) {
      after(async () => {
        await embedResumeToBrain({
          id: target.id,
          version: target.version,
          fileName: target.fileName,
          summaryText: target.summaryText,
          parsedJson: extracted.data,
        }).catch(() => {});
      });
    }

    return NextResponse.json({
      ok: true,
      step: 2,
      activatedVersion: target.version,
    });
  } catch (err) {
    console.error("[POST /api/admin/onboarding/resume] Failed:", err);
    return NextResponse.json(
      { error: "Failed to save resume progress." },
      { status: 500 },
    );
  }
}
