/**
 * @file route.ts
 * @description Local MacBook Stagehand Runner queue endpoint (`GET /api/jarvis/jobs/runner/queue`).
 *              Authenticates via `Authorization: Bearer <JOB_RUNNER_TOKEN>` (`timingSafeEqual`),
 *              filters approved jobs strictly through `validateCareerPageUrl` (no banned aggregators),
 *              and returns ready-to-apply payloads alongside active Resume profile context.
 *
 * @responsibilities
 * - Enforce `verifyJobRunnerBearerToken` with constant-time check.
 * - Query `JobApplication` rows where `applyStatus = "approved_to_apply"`.
 * - Enforce `validateCareerPageUrl` on every `sourceUrl` before returning to Stagehand runner.
 * - Return active Resume structured JSON & public `/api/resume` download path.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/jobs/domain-policy.ts: validateCareerPageUrl
 * - src/server/jarvis/jobs/runner-token-service.ts: verifyJobRunnerBearerToken
 *
 * @usedBy
 * - scripts/job-runner/src/runner-client.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/server/db/prisma";
import { validateCareerPageUrl } from "@/server/jarvis/jobs/domain-policy";
import { verifyJobRunnerBearerToken } from "@/server/jarvis/jobs/runner-token-service";

export async function GET(req: NextRequest) {
  const authorized = await verifyJobRunnerBearerToken(
    req.headers.get("authorization"),
  );
  if (!authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const prisma = getPrisma();
    const [approvedJobs, activeResume] = await Promise.all([
      prisma.jobApplication.findMany({
        where: { applyStatus: "approved_to_apply" },
        orderBy: [{ matchScore: "desc" }, { createdAt: "desc" }],
        take: 25,
      }),
      prisma.resumeDocument.findFirst({
        where: { isActive: true },
        orderBy: { version: "desc" },
        select: {
          id: true,
          version: true,
          fileName: true,
          summaryText: true,
          parsedJson: true,
        },
      }),
    ]);

    const rejectedByPolicy: Array<{ id: string; reason: string }> = [];
    const safeQueue = approvedJobs.filter((job) => {
      if (!job.sourceUrl) {
        rejectedByPolicy.push({
          id: job.id,
          reason: "Missing sourceUrl",
        });
        return false;
      }
      const check = validateCareerPageUrl(job.sourceUrl);
      if (!check.allowed) {
        rejectedByPolicy.push({
          id: job.id,
          reason: check.reason ?? "Blocked by domain policy",
        });
        return false;
      }
      return true;
    });

    return NextResponse.json({
      jobs: safeQueue.map((j) => ({
        id: j.id,
        company: j.company,
        role: j.role,
        sourceUrl: j.sourceUrl,
        atsPlatform: j.atsPlatform,
        location: j.location,
        matchScore: j.matchScore,
        jdSummary: j.jdSummary,
        draftAnswersJson: j.draftAnswersJson,
      })),
      rejectedByPolicy,
      resume: activeResume
        ? {
            version: activeResume.version,
            fileName: activeResume.fileName,
            downloadPath: "/api/resume",
            summaryText: activeResume.summaryText,
            parsedJson: activeResume.parsedJson,
          }
        : null,
    });
  } catch (err) {
    console.error("[GET /api/jarvis/jobs/runner/queue] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load runner queue." },
      { status: 500 },
    );
  }
}
