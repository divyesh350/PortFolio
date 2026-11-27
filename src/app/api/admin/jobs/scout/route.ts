/**
 * @file route.ts
 * @description Admin Career Page Job Scout & Runner Queue Control API (`/api/admin/jobs/scout`).
 *              Supports fetching current scout config, updating target roles/locations/threshold,
 *              triggering an immediate Job Scout sweep, and toggling `applyStatus` (`approved_to_apply`
 *              vs `queued`) while strictly enforcing career-page domain policies.
 *
 * @responsibilities
 * - Enforce admin JWT authentication via `requireAdminSession()`.
 * - Update `JarvisSettings.jobScoutConfig`.
 * - Trigger `runCareerPageJobScout({ forceRun: true })` manually from Finance/Pipeline hub.
 * - Validate `sourceUrl` via `validateCareerPageUrl` before approving any job for local Stagehand runner.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Payload validation
 * - src/server/auth/session: requireAdminSession
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/jobs/domain-policy: validateCareerPageUrl
 * - src/server/jarvis/jobs/job-scout: runCareerPageJobScout
 * - src/server/jarvis/voice-settings-repository: getJarvisSettings, updateJobScoutConfig
 *
 * @usedBy
 * - src/components/admin/jarvis/finance-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { getJobFunnelMetrics } from "@/server/jarvis/job-repository";
import { validateCareerPageUrl } from "@/server/jarvis/jobs/domain-policy";
import { dispatchJarvisJob } from "@/server/jarvis/jobs/execution-router";
import {
  DEFAULT_JOB_SCOUT_CONFIG,
  getJarvisSettings,
  updateJobScoutConfig,
} from "@/server/jarvis/voice-settings-repository";

export const maxDuration = 60;

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const [settings, funnel] = await Promise.all([
      getJarvisSettings(),
      getJobFunnelMetrics(),
    ]);
    return NextResponse.json({
      config: settings.jobScoutConfig ?? DEFAULT_JOB_SCOUT_CONFIG,
      funnel,
    });
  } catch (err) {
    console.error("[GET /api/admin/jobs/scout] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load Job Scout data." },
      { status: 500 },
    );
  }
}

const postScoutSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("run_scout"),
  }),
  z.object({
    action: z.literal("update_config"),
    targetRoles: z.array(z.string().trim().min(1)).min(1),
    locations: z.array(z.string().trim().min(1)).min(1),
    minMatchScore: z.number().int().min(30).max(99),
    dailyMaxQueued: z.number().int().min(1).max(25),
  }),
  z.object({
    action: z.literal("set_apply_status"),
    id: z.string().min(1),
    applyStatus: z.enum(["manual", "queued", "approved_to_apply"]),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = postScoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid Job Scout payload.",
      },
      { status: 400 },
    );
  }

  try {
    const payload = parsed.data;
    if (payload.action === "update_config") {
      const updatedSettings = await updateJobScoutConfig({
        targetRoles: payload.targetRoles,
        locations: payload.locations,
        minMatchScore: payload.minMatchScore,
        dailyMaxQueued: payload.dailyMaxQueued,
      });
      return NextResponse.json({
        success: true,
        config: updatedSettings.jobScoutConfig,
      });
    }

    if (payload.action === "set_apply_status") {
      const prisma = getPrisma();
      const job = await prisma.jobApplication.findUnique({
        where: { id: payload.id },
      });
      if (!job) {
        return NextResponse.json(
          { error: "Job application not found." },
          { status: 404 },
        );
      }

      if (payload.applyStatus === "approved_to_apply") {
        if (!job.sourceUrl) {
          return NextResponse.json(
            {
              error:
                "A direct career page or ATS sourceUrl is required to approve for Local Runner.",
            },
            { status: 400 },
          );
        }
        const check = validateCareerPageUrl(job.sourceUrl);
        if (!check.allowed) {
          return NextResponse.json(
            { error: check.reason ?? "Blocked aggregator URL." },
            { status: 400 },
          );
        }
      }

      await prisma.jobApplication.update({
        where: { id: payload.id },
        data: { applyStatus: payload.applyStatus },
      });
      const funnel = await getJobFunnelMetrics();
      return NextResponse.json({ success: true, funnel });
    }

    const dispatched = await dispatchJarvisJob("job_scout", {
      triggerSource: "manual",
      forceRun: true,
    });
    const funnel = await getJobFunnelMetrics();
    return NextResponse.json({
      success: true,
      queued: dispatched.engine === "inngest",
      engine: dispatched.engine,
      scoutResult: dispatched.inlineResult ?? null,
      funnel,
    });
  } catch (err) {
    console.error("[POST /api/admin/jobs/scout] Failed:", err);
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Job Scout action failed.",
      },
      { status: 500 },
    );
  }
}
