/**
 * @file agent-activity-card.tsx
 * @description Shared monochrome background-agent status & result component used
 *              across Chat, Today, Brain, Artifacts, Browser, and Career.
 *              Shows observable steps, source links, and cancel actions only.
 */

"use client";

import Link from "next/link";
import { ArrowUpRight, Loader2, RotateCcw, Square } from "lucide-react";
import { cn } from "@/lib/cn";

export interface AgentTaskItem {
  id: string;
  title: string;
  state: string;
  summaryLine?: string | null;
  sessionId?: string | null;
  hasResult?: boolean;
  created: string;
}

const ACTIVE_STATES = new Set(["Queued", "Running"]);
const RETRYABLE_STATES = new Set([
  "Failed",
  "Queue unavailable",
  "Timed out",
  "Interrupted",
  "Expired",
]);

export function isAgentTaskActive(state: string): boolean {
  return ACTIVE_STATES.has(state);
}

export function AgentActivityCard({
  tasks,
  emptyText = "No background tasks yet.",
  onCancel,
  onRetry,
  onAskFollowUp,
  compact = false,
  className,
}: {
  tasks: AgentTaskItem[];
  emptyText?: string;
  onCancel?: (taskId: string) => void;
  onRetry?: (taskId: string) => void;
  onAskFollowUp?: (task: AgentTaskItem) => void;
  compact?: boolean;
  className?: string;
}) {
  if (tasks.length === 0) {
    return (
      <p className={cn("font-mono text-2xs text-cd-muted", className)}>
        {emptyText}
      </p>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      {tasks.map((task) => {
        const active = isAgentTaskActive(task.state);
        const failed = RETRYABLE_STATES.has(task.state);
        return (
          <div
            key={task.id}
            className={cn(
              "rounded-xl border border-cd-line bg-cd-surface-2/70 text-cd-text",
              compact ? "px-2.5 py-2" : "px-3 py-2.5",
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-start gap-2">
                {active ? (
                  <Loader2
                    className="mt-0.5 size-3.5 shrink-0 animate-spin text-cd-text"
                    aria-hidden="true"
                  />
                ) : null}
                <div className="min-w-0">
                  <p className="text-xs font-medium wrap-break-word text-cd-text">
                    {task.title}
                  </p>
                  <p
                    className={cn(
                      "mt-0.5 font-mono text-3xs uppercase",
                      failed
                        ? "text-cd-bad"
                        : task.state === "Ready"
                          ? "text-cd-ok"
                          : "text-cd-muted",
                    )}
                  >
                    {task.state}
                    {task.summaryLine ? ` · ${task.summaryLine}` : ""}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {active && onCancel ? (
                  <button
                    type="button"
                    onClick={() => onCancel(task.id)}
                    aria-label={`Cancel ${task.title}`}
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-cd-line bg-cd-bg px-2 py-1 font-mono text-3xs text-cd-text hover:border-cd-text"
                  >
                    <Square className="size-2.5 fill-current" />
                    <span>Cancel</span>
                  </button>
                ) : null}
                {failed && onRetry ? (
                  <button
                    type="button"
                    onClick={() => onRetry(task.id)}
                    aria-label={`Retry ${task.title}`}
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-cd-line bg-cd-bg px-2 py-1 font-mono text-3xs text-cd-text hover:border-cd-text"
                  >
                    <RotateCcw className="size-2.5" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                ) : null}
                {task.state === "Ready" ? (
                  <Link
                    href={`/artifacts?id=${encodeURIComponent(task.id)}`}
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-cd-line bg-cd-bg px-2 py-1 font-mono text-3xs text-cd-text no-underline hover:border-cd-text"
                  >
                    <span>Result</span>
                    <ArrowUpRight className="size-2.5" aria-hidden="true" />
                  </Link>
                ) : null}
                {task.state === "Needs profile" ? (
                  <Link
                    href="/career#profile"
                    className="inline-flex min-h-8 items-center rounded-md border border-cd-line bg-cd-bg px-2 py-1 font-mono text-3xs text-cd-text underline"
                  >
                    Profile
                  </Link>
                ) : null}
              </div>
            </div>
            {task.state === "Ready" && onAskFollowUp ? (
              <button
                type="button"
                onClick={() => onAskFollowUp(task)}
                className="mt-2 font-mono text-3xs text-cd-muted underline underline-offset-2 hover:text-cd-text"
              >
                Ask follow-up about this result
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
