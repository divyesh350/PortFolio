"use client";

import { useState } from "react";
import type { OrbJob } from "@/hooks/use-job-orb-stream";

interface ActiveJobsDockProps {
  jobs: OrbJob[];
  onSelectArtifact?: (artifactId: string) => void;
}

export function ActiveJobsDock({
  jobs,
  onSelectArtifact,
}: ActiveJobsDockProps) {
  const [open, setOpen] = useState(true);
  if (jobs.length === 0) return null;

  return (
    <div className="z-command-bar bg-cd-surface-1/95 fixed inset-x-0 bottom-0 border-t border-line backdrop-blur-sm">
      <button
        type="button"
        className="flex h-9 w-full items-center justify-between px-4 text-3xs tracking-wide uppercase"
        onClick={() => setOpen((v) => !v)}
      >
        <span>Active jobs · {jobs.length}</span>
        <span>{open ? "▾" : "▸"}</span>
      </button>
      {open ? (
        <div className="flex flex-wrap gap-2 px-4 pb-2">
          {jobs.map((job) => (
            <button
              key={job.jobId}
              type="button"
              className="rounded-sm border border-line px-2 py-1 text-3xs tabular-nums"
              onClick={() => {
                if (job.artifactId && onSelectArtifact) {
                  onSelectArtifact(job.artifactId);
                }
              }}
            >
              {job.status === "completed" ? "✓" : "●"} {job.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
