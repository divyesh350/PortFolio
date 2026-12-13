"use client";

import { useEffect, useState } from "react";

export interface OrbJob {
  jobId: string;
  name: string;
  slug?: string;
  status: string;
  kind?: string;
  startedAt?: number;
  artifactId?: string;
}

export function useJobOrbStream(enabled = true) {
  const [jobs, setJobs] = useState<OrbJob[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    const es = new EventSource("/api/jarvis/jobs/stream");

    const onSnapshot = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(String(ev.data)) as { jobs?: OrbJob[] };
        if (data.jobs) setJobs(data.jobs.slice(0, 4));
      } catch {
        /* ignore */
      }
    };

    const onUpdate = (ev: MessageEvent) => {
      try {
        const job = JSON.parse(String(ev.data)) as OrbJob;
        setJobs((prev) => {
          const next = prev.filter((j) => j.jobId !== job.jobId);
          if (job.status !== "completed" && job.status !== "failed") {
            next.unshift(job);
          }
          return next.slice(0, 4);
        });
      } catch {
        /* ignore */
      }
    };

    es.addEventListener("snapshot", onSnapshot);
    es.addEventListener("job_orb_update", onUpdate);
    return () => {
      closed = true;
      es.removeEventListener("snapshot", onSnapshot);
      es.removeEventListener("job_orb_update", onUpdate);
      es.close();
      void closed;
    };
  }, [enabled]);

  return jobs;
}
