/**
 * @file execution-trace-panel.tsx
 * @description Glass-Box Live Execution Trace component for JARVIS Chat — displays
 *              real-time backend SSE steps (routing, RAG, tool calls, timings,
 *              receipts, and expandable sanitized payloads).
 *
 *              AF-19 fixes:
 *              - Uses true wall-clock elapsed time instead of summing parallel latencies.
 *              - Uses explicit status icon/label mapping instead of defaulting unknown
 *                statuses to a green check mark.
 */

"use client";

import { useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Loader2,
  PauseCircle,
  ShieldAlert,
  Slash,
} from "lucide-react";
import type { ToolCallEventDto } from "@/components/jarvis/types";
import { getSpatialStatusMeta } from "@/components/jarvis/spatial/primitives/status-badge";
import { cn } from "@/lib/cn";

/**
 * Computes true wall-clock elapsed milliseconds across a sorted or unsorted set
 * of execution events. Avoids over-counting parallel work by summing latencies.
 */
export function computeWallClockElapsedMs(
  events: readonly ToolCallEventDto[],
): number | null {
  const timestamps = events
    .map((ev) => (ev.createdAt ? Date.parse(ev.createdAt) : Number.NaN))
    .filter(Number.isFinite);
  if (timestamps.length < 2) {
    // Only one timestamp available: fall back to single-event latency when present
    if (events.length === 1 && typeof events[0]?.latencyMs === "number") {
      return Math.max(0, events[0].latencyMs);
    }
    return null;
  }
  return Math.max(0, Math.max(...timestamps) - Math.min(...timestamps));
}

function StepStatusIcon({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  const meta = getSpatialStatusMeta(normalized);
  if (normalized === "running") {
    return (
      <Loader2
        className="mt-0.5 size-3 shrink-0 animate-spin text-cd-text"
        aria-hidden="true"
      />
    );
  }
  if (normalized === "paused") {
    return (
      <PauseCircle
        className="mt-0.5 size-3 shrink-0 text-cd-muted"
        aria-hidden="true"
      />
    );
  }
  if (normalized === "cancelled") {
    return (
      <Slash
        className="mt-0.5 size-3 shrink-0 text-cd-muted"
        aria-hidden="true"
      />
    );
  }
  if (meta.tone === "ok") {
    return (
      <CheckCircle2
        className="mt-0.5 size-3 shrink-0 text-cd-ok"
        aria-hidden="true"
      />
    );
  }
  if (meta.tone === "review") {
    return (
      <ShieldAlert
        className="mt-0.5 size-3 shrink-0 text-cd-warn"
        aria-hidden="true"
      />
    );
  }
  if (meta.tone === "bad") {
    return (
      <AlertCircle
        className="mt-0.5 size-3 shrink-0 text-cd-bad"
        aria-hidden="true"
      />
    );
  }
  return (
    <Clock
      className="mt-0.5 size-3 shrink-0 text-cd-muted"
      aria-hidden="true"
    />
  );
}

interface ExecutionTracePanelProps {
  events: ToolCallEventDto[];
  isLive?: boolean;
  connected?: boolean;
  defaultExpanded?: boolean;
}

export function ExecutionTracePanel({
  events,
  isLive = false,
  connected = true,
  defaultExpanded = false,
}: ExecutionTracePanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded || isLive);
  const [openPayloadId, setOpenPayloadId] = useState<string | null>(null);

  if (!isLive && events.length === 0) return null;

  const sorted = [...events].sort((a, b) => a.sequence - b.sequence);
  const elapsedMs = computeWallClockElapsedMs(sorted);

  return (
    <div className="my-2 rounded-xl border border-cd-line bg-cd-bg/70 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-cd-surface/40"
      >
        <div className="flex min-w-0 items-center gap-2">
          {isLive ? (
            <Loader2
              className="size-3.5 shrink-0 animate-spin text-cd-ok"
              aria-hidden="true"
            />
          ) : (
            <Activity
              className="size-3.5 shrink-0 text-cd-muted"
              aria-hidden="true"
            />
          )}
          <span className="font-mono text-3xs font-semibold tracking-wider text-cd-text uppercase">
            {isLive ? "Live Activity" : "Activity Trace"}
          </span>
          <span className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted tabular-nums">
            {sorted.length} {sorted.length === 1 ? "step" : "steps"}
          </span>
          {elapsedMs !== null && elapsedMs > 0 ? (
            <span
              className="font-mono text-3xs text-cd-faint tabular-nums"
              title="Wall-clock elapsed time"
            >
              {elapsedMs}ms elapsed
            </span>
          ) : null}
          {isLive ? (
            <span
              className={cn(
                "font-mono text-3xs",
                connected ? "text-cd-ok" : "text-cd-muted",
              )}
            >
              · {connected ? "Live" : "Reconnecting…"}
            </span>
          ) : null}
        </div>
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0 text-cd-muted" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-cd-muted" />
        )}
      </button>

      {expanded ? (
        <div className="divide-y divide-cd-line/60 border-t border-cd-line px-3 py-1.5">
          {sorted.length === 0 && isLive ? (
            <div className="flex items-center gap-2 py-2 font-mono text-3xs text-cd-muted">
              <Cpu className="size-3 animate-pulse" aria-hidden="true" />
              <span>Dispatching turn to Neural Core router &amp; RAG…</span>
            </div>
          ) : (
            sorted.map((ev) => {
              const statusMeta = getSpatialStatusMeta(ev.status);
              const hasPayload =
                ev.payload && Object.keys(ev.payload).length > 0;
              const payloadOpen = openPayloadId === ev.id;

              return (
                <div key={ev.id} className="py-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <StepStatusIcon status={ev.status} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-sm border border-cd-line bg-cd-surface px-1.5 py-0.5 font-mono text-3xs text-cd-text uppercase">
                            {ev.regionId}
                          </span>
                          {ev.toolName ? (
                            <span className="font-mono text-3xs text-cd-text-soft">
                              {ev.toolName}
                            </span>
                          ) : (
                            <span className="font-mono text-3xs text-cd-muted">
                              {ev.eventType}
                            </span>
                          )}
                          <span className="font-mono text-3xs text-cd-muted">
                            {statusMeta.label}
                          </span>
                        </div>
                        <p className="mt-0.5 text-2xs/snug text-cd-text">
                          {ev.eventType === "decision" && ev.payload
                            ? `Decider ${String((ev.payload as { provider?: string }).provider ?? "")} · ${String(((ev.payload as { selectedAgents?: string[] }).selectedAgents ?? []).join(", ") || "conversation")}`
                            : ev.summary}
                        </p>
                        {ev.receiptId ? (
                          <p className="mt-0.5 font-mono text-3xs text-cd-muted">
                            receipt {ev.receiptId}
                            {ev.phase ? ` · ${ev.phase}` : ""}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {ev.latencyMs !== null && ev.latencyMs !== undefined ? (
                        <span className="font-mono text-3xs text-cd-faint tabular-nums">
                          {ev.latencyMs}ms
                        </span>
                      ) : null}
                      {hasPayload ? (
                        <button
                          type="button"
                          onClick={() =>
                            setOpenPayloadId(payloadOpen ? null : ev.id)
                          }
                          className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted hover:border-cd-text hover:text-cd-text"
                        >
                          {payloadOpen ? "Hide" : "Data"}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {payloadOpen && ev.payload ? (
                    <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg border border-cd-line bg-cd-surface/80 p-2 font-mono text-3xs text-cd-text-soft">
                      {JSON.stringify(ev.payload, null, 2)}
                    </pre>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}
