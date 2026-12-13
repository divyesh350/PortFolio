"use client";

import { memo, useEffect, useState } from "react";
import type { OrbJob } from "@/hooks/use-job-orb-stream";

interface OrbJobNodesProps {
  jobs: OrbJob[];
  onSelectJob?: (job: OrbJob) => void;
}

const MAX_NODES = 4;
// Upper arc positions (degrees from 12 o'clock), within the r=192 orbit.
const ARC_ANGLES = [-60, -20, 20, 60];
const ORBIT = 192;
const VIEW = 440;

function formatElapsed(startedAt: number | undefined, now: number) {
  const secs = Math.max(0, Math.floor((now - (startedAt ?? now)) / 1000));
  const mm = String(Math.floor(secs / 60)).padStart(2, "0");
  const ss = String(secs % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

/** Own 1s tick so only this leaf re-renders while jobs run. */
function Elapsed({ startedAt }: { startedAt?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return <span className="tabular-nums">{formatElapsed(startedAt, now)}</span>;
}

function OrbJobNodesImpl({ jobs, onSelectJob }: OrbJobNodesProps) {
  if (jobs.length === 0) return null;
  const nodes = jobs.slice(0, MAX_NODES);
  return (
    <div className="absolute inset-0">
      <svg
        viewBox={`0 0 ${VIEW} ${VIEW}`}
        className="pointer-events-none absolute inset-0 size-full"
        aria-hidden
      >
        {nodes.map((job, index) => {
          const rad = ((ARC_ANGLES[index] ?? 0) * Math.PI) / 180;
          const x = VIEW / 2 + Math.sin(rad) * ORBIT;
          const y = VIEW / 2 - Math.cos(rad) * ORBIT;
          return (
            <line
              key={job.jobId}
              x1={VIEW / 2}
              y1={VIEW / 2}
              x2={x}
              y2={y}
              className="stroke-line"
              strokeWidth={1}
              strokeDasharray="2 4"
            />
          );
        })}
      </svg>
      {nodes.map((job, index) => {
        const rad = ((ARC_ANGLES[index] ?? 0) * Math.PI) / 180;
        const left = ((VIEW / 2 + Math.sin(rad) * ORBIT) / VIEW) * 100;
        const top = ((VIEW / 2 - Math.cos(rad) * ORBIT) / VIEW) * 100;
        return (
          <button
            key={job.jobId}
            type="button"
            onClick={() => onSelectJob?.(job)}
            className="bg-cd-surface-1/90 absolute flex -translate-1/2 items-center gap-1 rounded-sm border border-line px-2 py-0.5 text-3xs tracking-wide whitespace-nowrap uppercase hover:border-line-strong"
            style={{ left: `${left}%`, top: `${top}%` }}
          >
            <span className="bg-cd-ink size-1.5 animate-pulse rounded-full" />
            {job.name} · <Elapsed startedAt={job.startedAt} />
          </button>
        );
      })}
    </div>
  );
}

export const OrbJobNodes = memo(OrbJobNodesImpl);
