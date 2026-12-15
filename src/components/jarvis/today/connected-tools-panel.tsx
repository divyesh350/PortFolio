/**
 * @file connected-tools-panel.tsx
 * @description Live Connected Tools Matrix inside the Today HUD. Shows every
 *              connected tool/integration, its health, 24h runs, and live active
 *              pulse whenever it is executing.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { useMemo, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, PlugZap } from "lucide-react";
import type {
  ConnectedToolDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";
import { cn } from "@/lib/cn";

interface ConnectedToolsPanelProps {
  connectors: ConnectedToolDto[];
  activeToolIds: ReadonlySet<string>;
  recentEvents: ToolCallEventDto[];
  selectedToolId: string | null;
  onSelectTool: (tool: ConnectedToolDto) => void;
}

type ToolFilter = "all" | "running" | "issues";

export function ConnectedToolsPanel({
  connectors,
  activeToolIds,
  recentEvents,
  selectedToolId,
  onSelectTool,
}: ConnectedToolsPanelProps) {
  const [filter, setFilter] = useState<ToolFilter>("all");

  // Merge live SSE running state & latest summary onto backend snapshot
  const enriched = useMemo(() => {
    const latestByTool = new Map<string, ToolCallEventDto>();
    for (let i = recentEvents.length - 1; i >= 0; i--) {
      const ev = recentEvents[i];
      if (ev?.toolId && !latestByTool.has(ev.toolId)) {
        latestByTool.set(ev.toolId, ev);
      }
    }

    return connectors.map((c) => {
      const liveEv = latestByTool.get(c.id);
      const isRunningNow = activeToolIds.has(c.id) || c.isRunning;
      const status = isRunningNow ? "running" : c.status;
      return {
        ...c,
        status,
        isRunning: isRunningNow,
        liveToolName: isRunningNow
          ? (liveEv?.toolName ?? c.activeToolName)
          : null,
        liveSummary: liveEv?.summary ?? c.activeSummary ?? c.lastSummary,
      };
    });
  }, [connectors, activeToolIds, recentEvents]);

  const filtered = useMemo(() => {
    if (filter === "running") {
      return enriched.filter((c) => c.isRunning || c.runsToday > 0);
    }
    if (filter === "issues") {
      return enriched.filter(
        (c) => c.status === "degraded" || c.status === "unconfigured",
      );
    }
    return enriched;
  }, [enriched, filter]);

  const runningCount = enriched.filter((c) => c.isRunning).length;
  const connectedCount = enriched.filter(
    (c) => c.status === "connected" || c.status === "running",
  ).length;

  return (
    <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Connected Tools
          </span>
          <span className="rounded-full border border-cd-line bg-cd-surface-2 px-1.5 py-0.5 font-mono text-3xs text-cd-text">
            {connectedCount}/{enriched.length}
          </span>
          {runningCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-cd-ok/40 bg-cd-ok/15 px-1.5 py-0.5 font-mono text-3xs text-cd-ok">
              <span className="size-1.5 animate-pulse rounded-full bg-cd-ok" />
              {runningCount} live
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          {(["all", "running", "issues"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={cn(
                "rounded-sm px-1.5 py-0.5 font-mono text-3xs tracking-wider uppercase transition-colors",
                filter === tab
                  ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "text-cd-faint hover:text-cd-text",
              )}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <div className="max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
        {filtered.length === 0 ? (
          <p className="py-3 text-center font-mono text-2xs text-cd-faint">
            No tools match this filter.
          </p>
        ) : (
          filtered.map((tool) => {
            const isSelected = selectedToolId === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onSelectTool(tool)}
                className={cn(
                  "w-full rounded-lg border px-2.5 py-2 text-left transition-colors",
                  tool.isRunning
                    ? "border-cd-ok/50 bg-cd-ok/10"
                    : isSelected
                      ? "border-cd-line-strong bg-cd-surface-2"
                      : "border-cd-line/70 bg-cd-bg/50 hover:border-cd-line-strong hover:bg-cd-surface-2/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {tool.isRunning ? (
                      <Activity
                        className="size-3.5 shrink-0 animate-pulse text-cd-ok"
                        aria-hidden="true"
                      />
                    ) : tool.status === "connected" ? (
                      <CheckCircle2
                        className="size-3.5 shrink-0 text-cd-text"
                        aria-hidden="true"
                      />
                    ) : tool.status === "degraded" ? (
                      <AlertTriangle
                        className="text-cd-warn size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                    ) : (
                      <PlugZap
                        className="size-3.5 shrink-0 text-cd-faint"
                        aria-hidden="true"
                      />
                    )}
                    <span className="truncate text-xs font-medium text-cd-text">
                      {tool.name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {tool.runsToday > 0 ? (
                      <span className="font-mono text-3xs text-cd-muted">
                        {tool.runsToday}×
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        "rounded-sm px-1.5 py-0.5 font-mono text-3xs uppercase",
                        tool.isRunning
                          ? "bg-cd-ok font-semibold text-cd-btn-ink"
                          : tool.status === "connected"
                            ? "border border-cd-line text-cd-text-soft"
                            : tool.status === "degraded"
                              ? "border-cd-warn/40 text-cd-warn border"
                              : "border border-cd-line text-cd-faint",
                      )}
                    >
                      {tool.isRunning ? "running" : tool.metricLabel}
                    </span>
                  </div>
                </div>

                <p className="mt-1 truncate font-mono text-3xs text-cd-muted">
                  {tool.isRunning && tool.liveSummary
                    ? `▶ ${tool.liveToolName ? `${tool.liveToolName}: ` : ""}${tool.liveSummary}`
                    : tool.healthDetail}
                </p>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
