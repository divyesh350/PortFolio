/**
 * @file page.tsx
 * @description Server Component route for `/admin/career` (Career Hub).
 *              Authenticates admin session, loads job pipeline metrics via `getJobFunnelMetrics()`
 *              and recent Commute Mock Interview scorecards from `JarvisMessage`, and renders
 *              `CareerDashboard`.
 *
 * @responsibilities
 * - Enforce admin authentication via `requireAdminSession()`.
 * - Load `getJobFunnelMetrics()` and `listRecentInterviewScorecards()` on the server.
 * - Render `CareerDashboard` client studio.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/job-repository.ts: getJobFunnelMetrics
 * - src/server/jarvis/voice/interview-service.ts: listRecentInterviewScorecards
 * - src/components/admin/jarvis/career-dashboard.tsx: CareerDashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/career)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { CareerDashboard } from "@/components/admin/jarvis/career-dashboard";
import { requireAdminSession } from "@/server/auth/session";
import {
  getJobFunnelMetrics,
  type JobApplicationRecord,
  type JobFunnelMetrics,
} from "@/server/jarvis/job-repository";
import {
  listRecentInterviewScorecards,
  type RecentInterviewScorecardItem,
} from "@/server/jarvis/voice/interview-service";

export const metadata = {
  title: "Career | JARVIS Life OS",
};

export default async function AdminCareerPage() {
  await requireAdminSession();

  let funnelData: {
    metrics: JobFunnelMetrics;
    recentApplications: JobApplicationRecord[];
  } | null = null;
  let scorecards: RecentInterviewScorecardItem[] = [];
  let loadError: string | null = null;

  try {
    const [funnel, recentScorecards] = await Promise.all([
      getJobFunnelMetrics(),
      listRecentInterviewScorecards(8).catch(() => []),
    ]);
    funnelData = funnel;
    scorecards = recentScorecards;
  } catch (err) {
    loadError =
      err instanceof Error ? err.message : "Failed to load Career Hub.";
  }

  if (loadError || !funnelData) {
    return (
      <div className="rounded-lg border border-red/40 bg-red/10 p-6 text-red">
        <h2 className="mb-2 font-display text-xl font-bold uppercase">
          Failed to load Career Hub
        </h2>
        <p className="text-sm">{loadError ?? "Career data unavailable."}</p>
      </div>
    );
  }

  return (
    <CareerDashboard
      initialFunnelData={funnelData}
      initialScorecards={scorecards}
    />
  );
}
