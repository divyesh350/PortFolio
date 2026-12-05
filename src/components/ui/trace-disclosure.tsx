/**
 * @file trace-disclosure.tsx
 * @description Collapsed-by-default single-line execution trace toggle displayed below
 *              JARVIS Chat replies (`2.4s · Gemini 4 · Ops · 2 tools` or `0.02s · SQL · state-query`).
 *              Expands cleanly on demand to show agent/provider/tool latency & tokens.
 */

"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import type { RouteTrace } from "@/server/jarvis/graph/state";

interface TraceDisclosureProps {
  route?: RouteTrace | null;
  latencyMs?: number;
  provider?: string;
  model?: string;
  toolNames?: string[];
  className?: string;
}

function shortModelName(raw?: string): string {
  if (!raw) return "auto";
  if (raw.includes("gemini-4-hydrogen")) return "Gemini 4";
  if (raw.includes("gpt-oss-120b")) return "GPT-OSS 120B";
  if (raw.includes("gpt-oss-20b")) return "GPT-OSS 20B";
  if (raw.includes("qwen")) return "Qwen 3.8";
  if (raw.includes("mistral")) return "Mistral";
  if (raw === "state-query") return "SQL";
  return raw;
}

export function TraceDisclosure({
  route,
  latencyMs,
  provider,
  model,
  toolNames = [],
  className,
}: TraceDisclosureProps) {
  const [open, setOpen] = useState(false);

  if (!route && !latencyMs && !model) return null;

  const isStateQuery =
    route?.entry === "state_query" ||
    route?.routeClass === "state-query" ||
    model === "state-query";

  const secLabel =
    typeof latencyMs === "number" && latencyMs > 0
      ? latencyMs < 1000
        ? `${latencyMs}ms`
        : `${(latencyMs / 1000).toFixed(1)}s`
      : null;

  const primaryAgent = route?.agents?.[0];
  const agentLabel = isStateQuery
    ? "StateQuery"
    : (primaryAgent?.agent?.replace(/Agent$/, "") ??
      (route?.entry === "pre_router_voice" ? "Voice" : "Auto"));

  const modelLabel = isStateQuery
    ? "SQL"
    : shortModelName(primaryAgent?.model ?? model);

  const toolCount = toolNames.length;
  const parts = [
    secLabel,
    modelLabel,
    agentLabel,
    toolCount > 0 ? `${toolCount} tool${toolCount === 1 ? "" : "s"}` : null,
  ].filter(Boolean);

  return (
    <div className={cn("mt-1.5", className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-1 rounded-sm py-0.5 font-mono text-2xs text-cd-faint transition-colors hover:text-cd-muted"
      >
        <ChevronRight
          className={cn("size-3 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
        <span>{parts.join(" · ") || "Trace"}</span>
      </button>

      {open ? (
        <div className="mt-1.5 space-y-1 rounded-lg border border-cd-line bg-cd-surface px-3 py-2 font-mono text-2xs text-cd-muted">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span>
              route:{" "}
              <strong className="font-medium text-cd-text">
                {route?.routeClass ?? route?.entry ?? "direct"}
              </strong>
            </span>
            {provider ? (
              <span>
                provider:{" "}
                <strong className="font-medium text-cd-text">{provider}</strong>
              </span>
            ) : null}
            {model ? (
              <span>
                model:{" "}
                <strong className="font-medium text-cd-text">{model}</strong>
              </span>
            ) : null}
          </div>

          {route?.agents?.length ? (
            <div className="space-y-0.5 border-t border-cd-line pt-1.5">
              {route.agents.map((ag) => (
                <div
                  key={`${ag.id}-${ag.agent}`}
                  className="flex items-center justify-between gap-2 tabular-nums"
                >
                  <span>
                    {ag.agent} ({ag.provider}/{shortModelName(ag.model)})
                  </span>
                  <span className={ag.ok ? "text-cd-ok" : "text-cd-bad"}>
                    {ag.latencyMs}ms · {ag.inputTokens + ag.outputTokens} tok
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {toolNames.length > 0 ? (
            <div className="border-t border-cd-line pt-1.5">
              tools: {toolNames.join(", ")}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
