"use client";

/**
 * @file execution-dag-timeline.tsx
 * @description AF-19 2D execution timeline displaying completed, active,
 *              waiting/blocked, and remaining stages for a background run.
 *              Shows a progress ratio ONLY when completed + remaining yields a
 *              known denominator — never fabricates percentages.
 */

import { CheckCircle2, Circle, Clock, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/cn";

export interface ExecutionTimelineProps {
  completedSteps?: readonly string[];
  remainingSteps?: readonly string[];
  state: string;
  evidenceCount?: number;
  className?: string;
}

export function ExecutionDagTimeline({
  completedSteps = [],
  remainingSteps = [],
  state,
  evidenceCount = 0,
  className,
}: ExecutionTimelineProps) {
  const total = completedSteps.length + remainingSteps.length;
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
        "space-y-2 rounded-xl border border-cd-line bg-cd-bg/60 p-3",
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
              {completedSteps.length} of {total} verified
            </span>
          ) : null}
          {evidenceCount > 0 ? <span>{evidenceCount} evidence</span> : null}
        </div>
      </div>

      {total > 0 ? (
        <>
          <div
            role="progressbar"
            aria-valuenow={completedSteps.length}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-label={`${completedSteps.length} of ${total} steps verified`}
            className="h-1.5 w-full overflow-hidden rounded-full bg-cd-line/60"
          >
            <div
              className={cn(
                "h-full transition-[width] duration-300",
                isWaiting ? "bg-cd-warn" : "bg-cd-ok",
              )}
              style={{
                width: `${Math.round((completedSteps.length / total) * 100)}%`,
              }}
            />
          </div>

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
        </>
      ) : null}
    </div>
  );
}
