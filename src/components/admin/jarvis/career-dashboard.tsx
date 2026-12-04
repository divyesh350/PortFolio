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
    return "border-amber/45 bg-amber/15 text-amber";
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
          <Button
            asChild
            variant="default"
            size="sm"
            className="font-mono text-xs"
          >
            <Link href="/admin/jarvis">Open Commute Interview</Link>
          </Button>
        }
      />

      <BrowserUsageCard />
      <BrowserSessionPanel />
      <CareerPipelinePanel
        funnelData={funnelData}
        onFunnelUpdated={setFunnelData}
      />

      {/* Recent Commute Interview Scorecards */}
      <Card className="border-line p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <div className="flex items-center gap-2">
            <Award className="size-4 text-gold" aria-hidden="true" />
            <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
              Recent Commute Scorecards
            </h2>
          </div>
          <span className="text-xs font-mono text-mute">
            {initialScorecards.length} recorded
          </span>
        </div>

        {initialScorecards.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line/70 bg-bg/50 p-6 text-center space-y-2">
            <Mic className="size-5 text-arc mx-auto" aria-hidden="true" />
            <p className="text-xs font-mono text-ink-soft">
              No commute mock interview scorecards recorded yet.
            </p>
            <p className="text-[11px] font-mono text-mute">
              Run a Commute Interview inside Center Live Call and end the
              session to generate a structured scorecard.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {initialScorecards.map((card) => (
              <article
                key={card.key}
                className="rounded-xl border border-line bg-bg/65 p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-mute">
                    {formatIstDate(card.createdAt) ?? "Recent"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      className={`font-mono text-[11px] font-bold tabular-nums ${getScoreBadgeClasses(card.overallScore)}`}
                    >
                      {card.overallScore}/100
                    </Badge>
                    <Badge className="border-line bg-surface text-mute font-mono text-[10px] tabular-nums">
                      Clarity {card.clarityScore}/10 · Depth{" "}
                      {card.technicalDepthScore}/10
                    </Badge>
                  </div>
                </div>

                <p className="text-xs leading-relaxed text-ink-soft">
                  {card.summaryVerdict}
                </p>

                {card.improvements.length > 0 && (
                  <div className="pt-1 border-t border-line/60 flex flex-wrap gap-1.5">
                    {card.improvements.slice(0, 2).map((imp, idx) => (
                      <span
                        key={idx}
                        className="rounded border border-amber/35 bg-amber/10 px-2 py-0.5 text-[10px] font-mono text-amber"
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
