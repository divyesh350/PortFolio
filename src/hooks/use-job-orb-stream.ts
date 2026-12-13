"use client";

import { useSyncExternalStore } from "react";

export interface OrbJob {
  jobId: string;
  name: string;
  slug?: string;
  status: string;
  kind?: string;
  startedAt?: number;
  artifactId?: string;
  sessionId?: string;
}

const STREAM_URL = "/api/jarvis/jobs/stream";
const EMPTY: OrbJob[] = [];

let jobsState: OrbJob[] = EMPTY;
let source: EventSource | null = null;
let subscribers = 0;
let retryMs = 2000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit(next: OrbJob[]) {
  jobsState = next;
  listeners.forEach((l) => l());
}

function connect() {
  if (source || typeof EventSource === "undefined") return;
  const es = new EventSource(STREAM_URL);
  source = es;
  es.onopen = () => {
    retryMs = 2000;
  };
  es.addEventListener("snapshot", (ev) => {
    try {
      const data = JSON.parse(String((ev as MessageEvent).data)) as {
        jobs?: OrbJob[];
      };
      if (data.jobs) emit(data.jobs.slice(0, 4));
    } catch {
      /* ignore malformed frame */
    }
  });
  es.addEventListener("job_orb_update", (ev) => {
    try {
      const job = JSON.parse(String((ev as MessageEvent).data)) as OrbJob;
      const next = jobsState.filter((j) => j.jobId !== job.jobId);
      if (job.status !== "completed" && job.status !== "failed") {
        next.unshift(job);
      }
      emit(next.slice(0, 4));
    } catch {
      /* ignore malformed frame */
    }
  });
  es.onerror = () => {
    es.close();
    source = null;
    if (subscribers === 0 || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (subscribers > 0) connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 10000);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  subscribers += 1;
  connect();
  return () => {
    listeners.delete(listener);
    subscribers -= 1;
    if (subscribers <= 0) {
      subscribers = 0;
      source?.close();
      source = null;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    }
  };
}

const noopSubscribe = () => () => {};

/** Singleton SSE-backed jobs store (one EventSource shared by all consumers). */
export function useJobOrbStream(enabled = true): OrbJob[] {
  return useSyncExternalStore(
    enabled ? subscribe : noopSubscribe,
    () => (enabled ? jobsState : EMPTY),
    () => EMPTY,
  );
}
