/**
 * @file career-dashboard.tsx
 * @description Client dashboard for `/admin/career` (Career Hub).
 *              Hosts `CareerPipelinePanel` (Job Scout rules, Run Scout Now, runner queue
 *              approval toggles, proof screenshot viewer, and Prep Kit drawer) plus recent
 *              Commute Mock Interview scorecards read from `JarvisMessage`.
 *
 * @responsibilities
 * - Render standardized PageHeader for `/admin/career`.
 * - Manage live JobFunnelMetrics state across `CareerPipelinePanel` actions.
 * - Display recent commute mock interview scorecards (date, overall score, verdict)
 *   without printing internal message IDs.
 *
 * @dependencies
 * - react: useState
 * - lucide-react: Award, Mic
 * - src/components/admin/page-header.tsx
 * - src/components/admin/jarvis/career-pipeline-panel.tsx
 * - src/components/ui/*
 * - src/lib/ist-format.ts: formatIstDate
 * - src/server/jarvis/job-repository.ts: types
 * - src/server/jarvis/voice/interview-service.ts: RecentInterviewScorecardItem
 *
 * @usedBy
 * - src/app/admin/(dashboard)/career/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import { Award, Mic } from "lucide-react";
import { BrowserSessionPanel } from "@/components/admin/browser/BrowserSessionPanel";
import { BrowserUsageCard } from "@/components/admin/browser/BrowserUsageCard";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatIstDate } from "@/lib/ist-format";
import type {
  JobApplicationRecord,
  JobFunnelMetrics,
} from "@/server/jarvis/job-repository";
import type { RecentInterviewScorecardItem } from "@/server/jarvis/voice/interview-service";
import { CareerPipelinePanel } from "./career-pipeline-panel";

interface CareerDashboardProps {
  initialFunnelData: {
    metrics: JobFunnelMetrics;
    recentApplications: JobApplicationRecord[];
  };
  initialScorecards: RecentInterviewScorecardItem[];
}

function getScoreBadgeClasses(score: number): string {
  if (score >= 80) {
    return "border-emerald/45 bg-emerald/15 text-emerald";
  }
  if (score >= 60) {
    return "border-line-strong bg-cd-surface-2 text-ink";
  }
  return "border-rose/45 bg-rose/15 text-rose";
}

export function CareerDashboard({
  initialFunnelData,
  initialScorecards,
}: CareerDashboardProps) {
  const [funnelData, setFunnelData] = useState(initialFunnelData);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="LIFE OS"
        title="Career"
        description="Direct career-page Job Scout, MacBook auto-apply runner, tailored prep kits, and commute interview scorecards."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              asChild
              variant="default"
              size="sm"
              className="border-line bg-surface font-mono text-xs text-ink"
            >
              <Link href="/admin/preferences#apply-profile">
                Apply Readiness Profile
              </Link>
            </Button>
            <Button
              asChild
              variant="default"
              size="sm"
              className="font-mono text-xs"
            >
              <Link href="/admin/chat">Open Commute Interview</Link>
            </Button>
          </div>
        }
      />

      <BrowserUsageCard />
      <BrowserSessionPanel />
      <CareerPipelinePanel
        funnelData={funnelData}
        onFunnelUpdated={setFunnelData}
      />

      {/* Recent Commute Interview Scorecards */}
      <Card className="space-y-4 border-line p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <div className="flex items-center gap-2">
            <Award className="size-4 text-ink" aria-hidden="true" />
            <h2 className="font-display text-base font-bold tracking-wider text-ink uppercase">
              Recent Commute Scorecards
            </h2>
          </div>
          <span className="font-mono text-xs text-mute">
            {initialScorecards.length} recorded
          </span>
        </div>

        {initialScorecards.length === 0 ? (
          <div className="space-y-2 rounded-lg border border-dashed border-line/70 bg-bg/50 p-6 text-center">
            <Mic className="mx-auto size-5 text-arc" aria-hidden="true" />
            <p className="font-mono text-xs text-ink-soft">
              No commute mock interview scorecards recorded yet.
            </p>
            <p className="font-mono text-2xs text-mute">
              Run a Commute Interview inside Center Live Call and end the
              session to generate a structured scorecard.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {initialScorecards.map((card) => (
              <article
                key={card.key}
                className="space-y-2.5 rounded-xl border border-line bg-bg/65 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-2xs text-mute">
                    {formatIstDate(card.createdAt) ?? "Recent"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      className={`font-mono text-2xs font-bold tabular-nums ${getScoreBadgeClasses(card.overallScore)}`}
                    >
                      {card.overallScore}/100
                    </Badge>
                    <Badge className="border-line bg-surface font-mono text-3xs text-mute tabular-nums">
                      Clarity {card.clarityScore}/10 · Depth{" "}
                      {card.technicalDepthScore}/10
                    </Badge>
                  </div>
                </div>

                <p className="text-xs/relaxed text-ink-soft">
                  {card.summaryVerdict}
                </p>

                {card.improvements.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 border-t border-line/60 pt-1">
                    {card.improvements.slice(0, 2).map((imp, idx) => (
                      <span
                        key={idx}
                        className="rounded-sm border border-line-strong bg-cd-surface-2 px-2 py-0.5 font-mono text-3xs text-ink"
                      >
                        Focus: {imp}
                      </span>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
