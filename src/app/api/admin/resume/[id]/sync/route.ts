/**
 * @file route.ts
 * @description Transactional resume-to-portfolio CMS sync endpoint. Activates the chosen
 *              ResumeDocument, upserts selected Project/Experience/SkillGroup rows without
 *              wiping hand-tuned fields, revalidates /, invalidates hot cache, and embeds
 *              resume sections into KnowledgeEmbedding in Next.js `after()`.
 *
 * @responsibilities
 * - Authenticate admin session via requireAdminSession().
 * - Validate selection payload with Zod.
 * - Execute transactional sync via `syncResumeToPortfolio()`.
 * - Revalidate `/` and portfolio/resume tags.
 * - Schedule `embedResumeToBrain()` inside `after()` superseding prior resume embeddings.
 *
 * @dependencies
 * - next/server: after, NextRequest, NextResponse
 * - zod: Schema validation
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/cache/refresh-portfolio.ts: refreshPortfolioFromRoute
 * - src/server/jarvis/resume/resume-service.ts
 *
 * @usedBy
 * - src/components/admin/resume/resume-manager.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { after, type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";
import { dispatchJarvisJob } from "@/server/jarvis/jobs/execution-router";
import {
  embedResumeToBrain,
  syncResumeToPortfolio,
} from "@/server/jarvis/resume/resume-service";

export const maxDuration = 60;

const syncSelectionSchema = z.object({
  projectKeys: z.array(z.string()).default([]),
  experienceKeys: z.array(z.string()).default([]),
  skillGroupKeys: z.array(z.string()).default([]),
  mergeTargets: z.record(z.string(), z.string()).optional(),
  activatePdf: z.boolean().default(true),
});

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
    return NextResponse.json(
      { error: "Resume document ID is required." },
      { status: 400 },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    rawBody = {};
  }

  const parsed = syncSelectionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid sync payload." },
      { status: 400 },
    );
  }

  try {
    const result = await syncResumeToPortfolio(id, parsed.data);
    refreshPortfolioFromRoute();

    after(async () => {
      await embedResumeToBrain(result.resume).catch((err) => {
        console.warn("[Resume Sync] Brain RAG embedding failed:", err);
      });
      await dispatchJarvisJob("self_trainer", {
        triggerSource: "resume_sync",
        resumeVersion: result.resume.version,
        forceRun: true,
      }).catch((err) => {
        console.warn("[Resume Sync] Self-training dispatch failed:", err);
      });
    });

    return NextResponse.json({
      success: true,
      syncedCounts: result.syncedCounts,
      resume: {
        id: result.resume.id,
        version: result.resume.version,
        fileName: result.resume.fileName,
        isActive: result.resume.isActive,
      },
    });
  } catch (err) {
    console.error("[POST /api/admin/resume/[id]/sync] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to sync resume to portfolio.",
      },
      { status: 500 },
    );
  }
}
