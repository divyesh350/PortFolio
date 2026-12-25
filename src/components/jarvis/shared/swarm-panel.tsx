"use client";

import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/cn";

export interface SwarmStepDto {
  key: string;
  agentId: string;
  status: string;
  attempt: number;
  dependsOn: string[];
  objective?: string | null;
  brief?: string | null;
  model?: string | null;
  output?: string | null;
  error?: string | null;
  errorMessage?: string | null;
  sources?: string[] | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

export interface SwarmRunDto {
  id: string;
  sessionId?: string | null;
  title: string;
  status: string;
  canonicalStatus?: string | null;
  progress?: { completed: number; total: number } | null;
  phase?: string | null;
  errorMessage?: string | null;
  steps: SwarmStepDto[];
  finalAnswer?: string | null;
}

const ACTIVE = new Set(["queued", "running", "paused"]);

function elapsedLabel(step: SwarmStepDto): string {
  if (!step.startedAt) return "";
  const start = Date.parse(step.startedAt);
  const end = step.completedAt ? Date.parse(step.completedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  const sec = Math.max(0, Math.round((end - start) / 1000));
  return `${sec}s`;
}

export function SwarmPanel({
  sessionId,
  version = 0,
  compact = false,
}: {
  sessionId?: string | null;
  version?: number;
  compact?: boolean;
}) {
  const [swarms, setSwarms] = useState<SwarmRunDto[]>([]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState("");

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const qs = new URLSearchParams();
      if (sessionId) qs.set("sessionId", sessionId);
      const res = await fetch(`/api/jarvis/swarms?${qs.toString()}`, {
        cache: "no-store",
        signal,
      });
      if (!res.ok) throw new Error("swarm list failed");
      const rows = (await res.json()) as SwarmRunDto[];
      if (Array.isArray(rows) && !signal?.aborted) setSwarms(rows);
    },
    [sessionId],
  );

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        await load(controller.signal);
        if (!controller.signal.aborted) setNotice("");
      } catch {
        if (!controller.signal.aborted) setNotice("Could not refresh swarm.");
      }
    }
    void refresh();
    return () => controller.abort();
  }, [load, version]);

  async function cancel(id: string) {
    setPending(id);
    try {
      const res = await fetch(
        `/api/jarvis/swarms/${encodeURIComponent(id)}/cancel`,
        {
          method: "POST",
        },
      );
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setNotice("Could not cancel swarm.");
    } finally {
      setPending("");
    }
  }

  async function retry(id: string, stepKey: string) {
    setPending(`${id}:${stepKey}`);
    try {
      const res = await fetch(
        `/api/jarvis/swarms/${encodeURIComponent(id)}/steps/${encodeURIComponent(stepKey)}/retry`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setNotice("Could not retry that step.");
    } finally {
      setPending("");
    }
  }

  const visible = compact
    ? swarms.filter((row) => ACTIVE.has(row.status)).slice(0, 3)
    : swarms.slice(0, 4);
  if (visible.length === 0) return null;

  return (
    <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md">
      <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
        Swarm
      </div>
      {notice ? <p className="mb-2 text-xs text-cd-muted">{notice}</p> : null}
      <div className="space-y-3">
        {visible.map((swarm) => (
          <article key={swarm.id} className="space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-cd-text">{swarm.title}</p>
                <p className="font-mono text-3xs text-cd-muted uppercase">
                  {swarm.canonicalStatus || swarm.status}
                  {swarm.progress
                    ? ` · ${swarm.progress.completed}/${swarm.progress.total}`
                    : ` · ${swarm.steps.filter((step) => step.status === "completed").length}/${swarm.steps.length}`}
                  {swarm.phase ? ` · ${swarm.phase}` : ""}
                </p>
              </div>
              {ACTIVE.has(swarm.status) ? (
                <button
                  type="button"
                  disabled={pending === swarm.id}
                  onClick={() => void cancel(swarm.id)}
                  className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-muted uppercase hover:border-cd-text hover:text-cd-text"
                >
                  Cancel
                </button>
              ) : null}
            </div>
            <ul className="space-y-1.5">
              {swarm.steps.map((step) => {
                const id = `${swarm.id}:${step.key}`;
                const open = openKey === id;
                return (
                  <li
                    key={id}
                    className="rounded-lg border border-cd-line/80 bg-cd-bg/60 px-2.5 py-2"
                  >
                    <button
                      type="button"
                      onClick={() => setOpenKey(open ? null : id)}
                      className="flex w-full items-center justify-between gap-2 text-left"
                    >
                      <span className="text-xs text-cd-text">
                        {step.key} · {step.agentId}
                      </span>
                      <span className="font-mono text-3xs text-cd-muted uppercase">
                        {step.status}
                        {step.model ? ` · ${step.model}` : ""}
                        {elapsedLabel(step) ? ` · ${elapsedLabel(step)}` : ""}
                      </span>
                    </button>
                    <p className="mt-1 text-xs text-cd-text-soft">
                      {step.objective || step.brief}
                    </p>
                    {step.status === "failed" &&
                    (step.errorMessage || step.error) ? (
                      <p className="mt-1 font-mono text-3xs text-cd-muted uppercase">
                        {step.errorMessage || step.error}
                      </p>
                    ) : null}
                    {step.sources?.length ? (
                      <p className="mt-1 font-mono text-3xs text-cd-faint">
                        {step.sources.join(" · ")}
                      </p>
                    ) : null}
                    {open && step.output && step.status !== "failed" ? (
                      <pre
                        className={cn(
                          "mt-2 max-h-40 overflow-auto font-mono text-3xs whitespace-pre-wrap text-cd-muted",
                        )}
                      >
                        {step.output}
                      </pre>
                    ) : null}
                    {open && step.status === "failed" && step.output ? (
                      <details className="mt-2">
                        <summary className="cursor-pointer font-mono text-3xs text-cd-muted uppercase">
                          Last attempt
                        </summary>
                        <pre className="mt-1 max-h-40 overflow-auto font-mono text-3xs whitespace-pre-wrap text-cd-muted">
                          {step.output}
                        </pre>
                      </details>
                    ) : null}
                    {step.status === "failed" || step.status === "cancelled" ? (
                      <button
                        type="button"
                        disabled={pending === id}
                        onClick={() => void retry(swarm.id, step.key)}
                        className="mt-2 rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-muted uppercase hover:border-cd-text hover:text-cd-text"
                      >
                        Retry step
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}
