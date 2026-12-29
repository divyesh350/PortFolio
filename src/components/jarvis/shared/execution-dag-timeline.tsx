"use client";

/**
 * @file execution-dag-timeline.tsx
 * @description AF-19 execution timeline displaying either structured DAG nodes
 *              (with real dependency edges, parallel waves, agent labels, and
 *              elapsed times) or flat completed/remaining stages for a run.
 *              Shows a progress ratio ONLY when completed + remaining yields a
 *              known denominator — never fabricates percentages.
 */

import {
  CheckCircle2,
  Circle,
  Clock,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/cn";

export interface ExecutionDagNode {
  id: string;
  label: string;
  agentLabel?: string;
  status: "completed" | "running" | "waiting" | "failed" | "pending";
  dependsOn?: readonly string[];
  elapsedMs?: number;
  evidenceCount?: number;
  receiptUrl?: string;
}

export interface ExecutionTimelineProps {
  completedSteps?: readonly string[];
  remainingSteps?: readonly string[];
  nodes?: readonly ExecutionDagNode[];
  state: string;
  evidenceCount?: number;
  className?: string;
}

function formatElapsed(ms?: number): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function computeWaves(
  nodes: readonly ExecutionDagNode[],
): ExecutionDagNode[][] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const waveOf = new Map<string, number>();

  function depth(id: string, visiting = new Set<string>()): number {
    if (waveOf.has(id)) return waveOf.get(id)!;
    if (visiting.has(id)) return 0; // Guard against malformed cycles
    visiting.add(id);
    const node = byId.get(id);
    const deps = (node?.dependsOn ?? []).filter((d) => byId.has(d));
    const d =
      deps.length === 0
        ? 0
        : 1 + Math.max(...deps.map((dep) => depth(dep, visiting)));
    visiting.delete(id);
    waveOf.set(id, d);
    return d;
  }

  const waves: ExecutionDagNode[][] = [];
  for (const node of nodes) {
    const w = depth(node.id);
    while (waves.length <= w) waves.push([]);
    waves[w]?.push(node);
  }
  return waves;
}

export function ExecutionDagTimeline({
  completedSteps = [],
  remainingSteps = [],
  nodes,
  state,
  evidenceCount = 0,
  className,
}: ExecutionTimelineProps) {
  const hasNodes = Array.isArray(nodes) && nodes.length > 0;
  const total = hasNodes
    ? nodes.length
    : completedSteps.length + remainingSteps.length;
  const doneCount = hasNodes
    ? nodes.filter((n) => n.status === "completed").length
    : completedSteps.length;

  if (total === 0 && evidenceCount === 0) return null;

  const isWaiting =
    state === "waiting_approval" ||
    state === "waiting_input" ||
    state === "waiting_retry" ||
    state === "reconcile_required";
  const isActive = state === "running";

  return (
    <div
      className={cn(
        "space-y-2.5 rounded-xl border border-cd-line bg-cd-bg/60 p-3",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-mono text-3xs font-medium tracking-wider text-cd-muted uppercase">
          Execution progress
        </span>
        <div className="flex items-center gap-3 font-mono text-3xs text-cd-muted tabular-nums">
          {total > 0 ? (
            <span>
              {doneCount} of {total} verified
            </span>
          ) : null}
          {evidenceCount > 0 ? <span>{evidenceCount} evidence</span> : null}
        </div>
      </div>

      {total > 0 ? (
        <div
          role="progressbar"
          aria-valuenow={doneCount}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-label={`${doneCount} of ${total} steps verified`}
          className="h-1.5 w-full overflow-hidden rounded-full bg-cd-line/60"
        >
          <div
            className={cn(
              "h-full transition-[width] duration-300",
              isWaiting ? "bg-cd-warn" : "bg-cd-ok",
            )}
            style={{ width: `${Math.round((doneCount / total) * 100)}%` }}
          />
        </div>
      ) : null}

      {hasNodes ? (
        <div className="space-y-2 pt-1">
          {computeWaves(nodes).map((wave, wIdx) => (
            <div key={`wave-${wIdx}`} className="space-y-1">
              <div className="font-mono text-3xs text-cd-faint uppercase">
                Wave {wIdx + 1}
              </div>
              <ol className="flex flex-wrap gap-2">
                {wave.map((node) => {
                  const elapsed = formatElapsed(node.elapsedMs);
                  const tone =
                    node.status === "completed"
                      ? "border-cd-ok/30 text-cd-text"
                      : node.status === "waiting"
                        ? "border-cd-warn/40 bg-cd-surface-2 text-cd-text"
                        : node.status === "failed"
                          ? "border-cd-line text-cd-text"
                          : node.status === "running"
                            ? "border-cd-text/40 bg-cd-surface-2 text-cd-text"
                            : "border-cd-line text-cd-muted";
                  return (
                    <li
                      key={node.id}
                      className={cn(
                        "inline-flex min-w-0 items-center gap-1.5 rounded-lg border bg-cd-surface px-2.5 py-1.5 text-2xs",
                        tone,
                      )}
                    >
                      {node.status === "completed" ? (
                        <CheckCircle2
                          className="size-3 shrink-0 text-cd-ok"
                          aria-hidden="true"
                        />
                      ) : node.status === "waiting" ? (
                        <ShieldAlert
                          className="size-3 shrink-0 text-cd-warn"
                          aria-hidden="true"
                        />
                      ) : node.status === "failed" ? (
                        <XCircle
                          className="size-3 shrink-0 text-cd-muted"
                          aria-hidden="true"
                        />
                      ) : node.status === "running" ? (
                        <Clock
                          className="size-3 shrink-0 text-cd-text"
                          aria-hidden="true"
                        />
                      ) : (
                        <Circle
                          className="size-3 shrink-0 text-cd-faint"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate font-medium">{node.label}</span>
                      {node.agentLabel ? (
                        <span className="rounded-sm bg-cd-bg px-1 py-0.5 font-mono text-3xs text-cd-muted">
                          {node.agentLabel}
                        </span>
                      ) : null}
                      {elapsed ? (
                        <span className="font-mono text-3xs text-cd-faint tabular-nums">
                          {elapsed}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </div>
      ) : total > 0 ? (
        <ol className="flex flex-wrap gap-2 pt-1">
          {completedSteps.map((step, idx) => (
            <li
              key={`done-${step}-${idx}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-cd-ok/30 bg-cd-surface px-2.5 py-1 text-2xs text-cd-text"
            >
              <CheckCircle2
                className="size-3 shrink-0 text-cd-ok"
                aria-hidden="true"
              />
              <span>{step}</span>
            </li>
          ))}
          {remainingSteps.map((step, idx) => {
            const isCurrent = idx === 0 && (isActive || isWaiting);
            return (
              <li
                key={`rem-${step}-${idx}`}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-2xs",
                  isCurrent && isWaiting
                    ? "border-cd-warn/40 bg-cd-surface-2 text-cd-text"
                    : isCurrent && isActive
                      ? "border-cd-text/40 bg-cd-surface-2 text-cd-text"
                      : "border-cd-line bg-cd-surface text-cd-muted",
                )}
              >
                {isCurrent && isWaiting ? (
                  <ShieldAlert
                    className="size-3 shrink-0 text-cd-warn"
                    aria-hidden="true"
                  />
                ) : isCurrent && isActive ? (
                  <Clock
                    className="size-3 shrink-0 text-cd-text"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle
                    className="size-3 shrink-0 text-cd-faint"
                    aria-hidden="true"
                  />
                )}
                <span>{step}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}
