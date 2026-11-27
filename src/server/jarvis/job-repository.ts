/**
 * @file job-repository.ts
 * @description Data access layer for career job application tracking
 *              and pipeline funnel analytics.
 *
 * @responsibilities
 * - Record job applications with company, role, status, and notes.
 * - Update status transitions (saved -> applied -> interview -> offer -> rejected).
 * - Compute funnel metrics across all pipeline stages.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/categories.ts: JobApplicationStatus types
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/server/db/prisma";
import type { JobApplicationStatus } from "./categories";
import { validateCareerPageUrl } from "./jobs/domain-policy";

export interface JobApplicationRecord {
  id: string;
  company: string;
  role: string;
  status: string;
  appliedAt: Date | null;
  notes: string | null;
  sourceUrl?: string | null;
  atsPlatform?: string | null;
  location?: string | null;
  compensationText?: string | null;
  matchScore?: number | null;
  jdSummary?: string | null;
  draftAnswersJson?: unknown;
  prepKitJson?: unknown;
  applyStatus?: string;
  applyNotes?: string | null;
  proofScreenshotBase64?: string | null;
  proofB2Key?: string | null;
  submittedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface JobFunnelMetrics {
  total: number;
  saved: number;
  applied: number;
  interview: number;
  offer: number;
  rejected: number;
  queued?: number;
  approvedToApply?: number;
  appliedAuto?: number;
  needsAttention?: number;
}

export async function logJobApplicationEntry(input: {
  company: string;
  role: string;
  status?: JobApplicationStatus;
  notes?: string;
  appliedAt?: Date;
  sourceUrl?: string;
  location?: string;
}): Promise<JobApplicationRecord> {
  const company = input.company.trim();
  const role = input.role.trim();

  if (!company) throw new Error("Company name cannot be empty.");
  if (!role) throw new Error("Job role cannot be empty.");

  let validatedUrl: {
    canonicalUrl: string;
    urlHash: string;
    atsPlatform: string;
  } | null = null;
  if (input.sourceUrl?.trim()) {
    const check = validateCareerPageUrl(input.sourceUrl);
    if (!check.allowed) {
      throw new Error(check.reason ?? "Blocked job URL domain.");
    }
    validatedUrl = {
      canonicalUrl: check.canonicalUrl,
      urlHash: check.urlHash,
      atsPlatform: check.atsPlatform,
    };
  }

  const prisma = getPrisma();
  return prisma.jobApplication.create({
    data: {
      company,
      role,
      status: input.status || "applied",
      notes: input.notes?.trim() || null,
      appliedAt: input.appliedAt || new Date(),
      ...(validatedUrl
        ? {
            sourceUrl: validatedUrl.canonicalUrl,
            urlHash: validatedUrl.urlHash,
            atsPlatform: validatedUrl.atsPlatform,
          }
        : {}),
      ...(input.location?.trim() ? { location: input.location.trim() } : {}),
    },
  });
}

export async function updateJobApplicationStatus(
  id: string,
  status: JobApplicationStatus,
): Promise<JobApplicationRecord> {
  const prisma = getPrisma();
  return prisma.jobApplication.update({
    where: { id },
    data: { status },
  });
}

export async function listJobApplications(options?: {
  status?: string;
  take?: number;
}): Promise<JobApplicationRecord[]> {
  const prisma = getPrisma();
  const where: Prisma.JobApplicationWhereInput = {};

  if (options?.status && options.status !== "all") {
    where.status = options.status;
  }

  return prisma.jobApplication.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: options?.take ?? 50,
  });
}

export async function getJobFunnelMetrics(): Promise<{
  metrics: JobFunnelMetrics;
  recentApplications: JobApplicationRecord[];
}> {
  const prisma = getPrisma();
  const allApplications = await prisma.jobApplication.findMany({
    orderBy: { createdAt: "desc" },
  });

  const metrics: JobFunnelMetrics = {
    total: allApplications.length,
    saved: 0,
    applied: 0,
    interview: 0,
    offer: 0,
    rejected: 0,
    queued: 0,
    approvedToApply: 0,
    appliedAuto: 0,
    needsAttention: 0,
  };

  for (const app of allApplications) {
    if (
      app.status === "saved" ||
      app.status === "applied" ||
      app.status === "interview" ||
      app.status === "offer" ||
      app.status === "rejected"
    ) {
      metrics[app.status]++;
    }
    if (app.applyStatus === "queued")
      metrics.queued = (metrics.queued ?? 0) + 1;
    if (app.applyStatus === "approved_to_apply") {
      metrics.approvedToApply = (metrics.approvedToApply ?? 0) + 1;
    }
    if (app.applyStatus === "applied_auto") {
      metrics.appliedAuto = (metrics.appliedAuto ?? 0) + 1;
    }
    if (app.applyStatus === "needs_attention") {
      metrics.needsAttention = (metrics.needsAttention ?? 0) + 1;
    }
  }

  return {
    metrics,
    recentApplications: allApplications.slice(0, 25),
  };
}
