/**
 * @file route-trace-pills.tsx
 * @description Renders compact live and persisted JARVIS v4 LangGraph route badges
 *              above Command Center assistant messages (`entry`, specialist agents,
 *              RAG hit metrics, and Live Call TTS engine).
 *
 * @responsibilities
 * - Display agent nodes with live running/done/error states, provider names, and thinking levels.
 * - Display Hybrid RAG chunk counts and SQL latency only when RAG actually ran.
 * - Display Live Call voice provider (`murf` or paired `edge` twin) when `tts` is present.
 * - Strictly use `src/app/globals.css` Tailwind v4 semantic tokens.
 *
 * @dependencies
 * - lucide-react: AlertTriangle, Brain, Check, Cpu, Database, Loader2, Mic
 * - src/components/ui/badge.tsx
 * - src/server/jarvis/graph/state.ts: RouteTrace, ThinkingLevel
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import {
  AlertTriangle,
  Brain,
  Check,
  Database,
  Loader2,
  Mic,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type {
  RouteEntryMode,
  RouteTrace,
  SpecialistAgentName,
} from "@/server/jarvis/graph/state";
import type { ThinkingLevel } from "@/server/jarvis/router/gemini-hydrogen";

export interface LiveStreamingAgentState {
  id: string;
  agent: SpecialistAgentName;
  provider: string;
  model: string;
  thinkingLevel?: ThinkingLevel;
  status: "running" | "done" | "error";
  latencyMs?: number;
}

export interface LiveStreamingRouteState {
  entry: RouteEntryMode;
  planCount: number;
  agents: LiveStreamingAgentState[];
  rag?: {
    chunkCount: number;
    compressedTokens: number;
    sqlLatencyMs: number;
  } | null;
}

function entryBadgeLabel(entry: RouteEntryMode, planCount: number): string {
  if (entry === "pre_router_voice") return "Voice fast-path";
  if (entry === "pre_router_ops") return "Ops fast-path";
  return planCount > 1 ? `Plan · ${planCount} agents` : "Planner · 1 agent";
}

/**
 * Renders persisted `RouteTrace` badges from `JarvisMessage.metadata.route`.
 */
export function RouteTraceBadges({ route }: { route: RouteTrace }) {
  return (
    <div
      data-testid="route-trace-badges"
      className="flex flex-wrap gap-1.5 mb-1.5 max-w-xl"
    >
      <Badge className="border-gold/40 bg-gold/10 text-gold text-[10px] font-mono px-2 py-0.5 gap-1">
        <Brain className="size-2.5" aria-hidden="true" />
        <span>{entryBadgeLabel(route.entry, route.plan.length)}</span>
      </Badge>

      {route.agents.map((agent) => (
        <Badge
          key={`${agent.id}-${agent.agent}`}
          data-testid="route-agent-pill"
          className={
            agent.ok
              ? "border-emerald/45 bg-emerald/10 text-emerald text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
              : "border-danger/45 bg-danger/10 text-danger text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
          }
        >
          {agent.ok ? (
            <Check className="size-2.5" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-2.5" aria-hidden="true" />
          )}
          <span>
            {agent.agent} · {agent.provider}
            {agent.thinkingLevel ? ` · ${agent.thinkingLevel}` : ""}
          </span>
          <span className="opacity-85">{agent.latencyMs}ms</span>
        </Badge>
      ))}

      {route.rag && (
        <Badge
          data-testid="route-rag-pill"
          className="border-arc/40 bg-arc/10 text-arc text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
        >
          <Database className="size-2.5" aria-hidden="true" />
          <span>
            RAG · {route.rag.chunkCount} chunks · {route.rag.sqlLatencyMs}ms
          </span>
        </Badge>
      )}

      {route.tts && (
        <Badge
          data-testid="route-tts-pill"
          className="border-amber/40 bg-amber/10 text-amber text-[10px] font-mono px-2 py-0.5 gap-1"
        >
          <Mic className="size-2.5" aria-hidden="true" />
          <span>
            {route.tts.provider} · {route.tts.voiceId}
          </span>
        </Badge>
      )}
    </div>
  );
}

/**
 * Renders live SSE routing & agent progress badges while a turn is actively streaming.
 */
export function LiveStreamingRouteBadges({
  liveRoute,
}: {
  liveRoute: LiveStreamingRouteState;
}) {
  return (
    <div
      data-testid="route-trace-streaming"
      className="flex flex-wrap gap-1.5 mb-1.5 max-w-xl"
    >
      <Badge className="border-gold/40 bg-gold/10 text-gold text-[10px] font-mono px-2 py-0.5 gap-1">
        <Brain className="size-2.5" aria-hidden="true" />
        <span>{entryBadgeLabel(liveRoute.entry, liveRoute.planCount)}</span>
      </Badge>

      {liveRoute.agents.map((agent) => (
        <Badge
          key={`${agent.id}-${agent.agent}`}
          data-testid="route-agent-pill"
          className={
            agent.status === "done"
              ? "border-emerald/45 bg-emerald/10 text-emerald text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
              : agent.status === "error"
                ? "border-danger/45 bg-danger/10 text-danger text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
                : "border-arc/45 bg-arc/10 text-arc text-[10px] font-mono px-2 py-0.5 gap-1"
          }
        >
          {agent.status === "running" ? (
            <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
          ) : agent.status === "done" ? (
            <Check className="size-2.5" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-2.5" aria-hidden="true" />
          )}
          <span>
            {agent.agent} · {agent.provider}
            {agent.thinkingLevel ? ` · ${agent.thinkingLevel}` : ""}
          </span>
          {typeof agent.latencyMs === "number" && (
            <span className="opacity-85">{agent.latencyMs}ms</span>
          )}
        </Badge>
      ))}

      {liveRoute.rag && (
        <Badge
          data-testid="route-rag-pill"
          className="border-arc/40 bg-arc/10 text-arc text-[10px] font-mono px-2 py-0.5 gap-1 tabular-nums"
        >
          <Database className="size-2.5" aria-hidden="true" />
          <span>
            RAG · {liveRoute.rag.chunkCount} chunks ·{" "}
            {liveRoute.rag.sqlLatencyMs}ms
          </span>
        </Badge>
      )}
    </div>
  );
}
