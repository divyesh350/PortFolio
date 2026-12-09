/**
 * @file ExecutionTraceAccordion.tsx
 * @description Glass-Box Execution Timeline rendered in `/admin/chat` during live SSE
 *              turns (expanded with pulse dots & thinking deltas) and auto-collapsed
 *              into a compact audit pill above completed assistant messages.
 *
 * @responsibilities
 * - Render `step_start`, `thinking_delta`, and `step_complete` events in real time.
 * - Collapse into a clickable summary pill once the turn completes.
 * - Hydrate persisted `JarvisMessage.metadata.executionTrace` on reload.
 *
 * @dependencies
 * - lucide-react
 * - @/lib/cn
 * - @/server/jarvis/graph/state: ExecutionTraceStep
 *
 * @usedBy
 * - src/components/admin/chat/CommandChatV9.tsx
 *
 * @author Divyesh
 * @created 2026-12-09
 */

"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/cn";
import type { ExecutionTraceStep } from "@/server/jarvis/graph/state";

interface ExecutionTraceAccordionProps {
  steps: ExecutionTraceStep[];
  isStreaming?: boolean;
  totalLatencyMs?: number;
  specialist?: string;
  model?: string;
  className?: string;
}

function formatLatency(ms?: number): string | null {
  if (typeof ms !== "number" || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ExecutionTraceAccordion({
  steps,
  isStreaming = false,
  totalLatencyMs,
  specialist,
  model,
  className,
}: ExecutionTraceAccordionProps) {
  const [userExpanded, setUserExpanded] = useState(false);

  if (!steps || steps.length === 0) return null;

  const isExpanded = isStreaming || userExpanded;
  const computedTotalMs =
    totalLatencyMs ??
    steps.reduce(
      (sum, step) =>
        sum + (typeof step.latencyMs === "number" ? step.latencyMs : 0),
      0,
    );
  const totalLabel = formatLatency(computedTotalMs);
  const specialistLabel = specialist
    ? specialist.charAt(0).toUpperCase() + specialist.slice(1)
    : null;

  const summaryParts = [
    `Completed ${steps.length} step${steps.length === 1 ? "" : "s"}`,
    specialistLabel,
    model,
    totalLabel,
  ].filter(Boolean);

  return (
    <div
      className={cn(
        "rounded-lg border border-cd-line bg-cd-surface px-3 py-2",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => {
          if (!isStreaming) setUserExpanded((prev) => !prev);
        }}
        aria-expanded={isExpanded}
        className={cn(
          "flex w-full items-center gap-1.5 text-left font-mono text-2xs text-cd-muted transition-colors",
          !isStreaming && "cursor-pointer hover:text-cd-text",
        )}
      >
        {isExpanded ? (
          <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">
          {isStreaming
            ? `Working on your request${totalLabel ? ` (${totalLabel})` : ""}`
            : summaryParts.join(" · ")}
        </span>
      </button>

      {isExpanded ? (
        <div className="mt-2 space-y-1.5 border-t border-cd-line pt-2">
          {steps.map((step) => {
            const lat = formatLatency(step.latencyMs);
            return (
              <div key={step.stepId} className="space-y-0.5 font-mono text-2xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {step.status === "running" ? (
                      <span
                        className="size-2 shrink-0 animate-pulse rounded-full bg-cd-text"
                        aria-label="In progress"
                      />
                    ) : step.status === "ok" ? (
                      <Check
                        className="size-3 shrink-0 text-cd-ok"
                        aria-label="Completed"
                      />
                    ) : step.status === "warning" ? (
                      <AlertTriangle
                        className="size-3 shrink-0 text-cd-bad"
                        aria-label="Warning"
                      />
                    ) : (
                      <XCircle
                        className="size-3 shrink-0 text-cd-bad"
                        aria-label="Error"
                      />
                    )}
                    <span className="truncate text-cd-text">{step.title}</span>
                  </div>
                  {lat ? (
                    <span className="shrink-0 text-cd-faint tabular-nums">
                      {lat}
                    </span>
                  ) : null}
                </div>

                {step.summary ? (
                  <p className="pl-5 text-cd-faint">{step.summary}</p>
                ) : null}

                {step.thinkingChunks && step.thinkingChunks.length > 0 ? (
                  <div className="space-y-0.5 pl-5 text-cd-muted">
                    {step.thinkingChunks.map((chunk, idx) => (
                      <p key={`${step.stepId}-t-${idx}`}>{chunk}</p>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
