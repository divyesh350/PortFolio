"use client";

import type { OrbJob } from "@/hooks/use-job-orb-stream";

interface OrbJobNodesProps {
  jobs: OrbJob[];
}

export function OrbJobNodes({ jobs }: OrbJobNodesProps) {
  if (jobs.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-0">
      {jobs.map((job, index) => {
        const angle = (index / Math.max(jobs.length, 1)) * Math.PI * 2;
        const x = 50 + Math.cos(angle) * 42;
        const y = 50 + Math.sin(angle) * 42;
        return (
          <div
            key={job.jobId}
            className="absolute"
            style={{
              left: `${x}%`,
              top: `${y}%`,
              transform: "translate(-50%, -50%)",
            }}
          >
            <div className="bg-cd-surface-1/90 flex items-center gap-1 rounded-sm border border-line px-2 py-0.5 text-3xs tracking-wide uppercase tabular-nums">
              <span className="bg-cd-ink size-1.5 animate-pulse rounded-full" />
              {job.name}
            </div>
          </div>
        );
      })}
    </div>
  );
}
