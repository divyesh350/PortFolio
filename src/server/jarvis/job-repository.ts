/**
 * @file job-repository.ts
 * @description Data access layer for AI Engineer career job application tracking
 *              and pipeline funnel analytics.
 *
 * @responsibilities
 * - Record job applications with company, role, status, and notes.
 * - Update status transitions (saved -> applied -> interview -> offer -> rejected).
 * - Compute funnel metrics across all pipeline stages.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/life-targets.ts: JobApplicationStatus types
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
import type { JobApplicationStatus } from "./life-targets";

export interface JobApplicationRecord {
  id: string;
  company: string;
  role: string;
  status: string;
  appliedAt: Date | null;
  notes: string | null;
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
}

export async function logJobApplicationEntry(input: {
  company: string;
  role: string;
  status?: JobApplicationStatus;
  notes?: string;
  appliedAt?: Date;
}): Promise<JobApplicationRecord> {
  const company = input.company.trim();
  const role = input.role.trim();

  if (!company) throw new Error("Company name cannot be empty.");
  if (!role) throw new Error("Job role cannot be empty.");

  const prisma = getPrisma();
  return prisma.jobApplication.create({
    data: {
      company,
      role,
      status: input.status || "applied",
      notes: input.notes?.trim() || null,
      appliedAt: input.appliedAt || new Date(),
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
  };

  for (const app of allApplications) {
    if (app.status in metrics) {
      metrics[app.status as keyof JobFunnelMetrics]++;
    }
  }

  return {
    metrics,
    recentApplications: allApplications.slice(0, 10),
  };
}
