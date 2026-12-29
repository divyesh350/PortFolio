"use client";

/**
 * @file agents-workspace.tsx
 * @description Dedicated `/agents` workspace displaying lead + 7 specialist configurations
 *              and owner-scoped custom agents backed by `GET /api/jarvis/agents`.
 */

import { useQuery } from "@tanstack/react-query";
import { GithubReader } from "./github-reader";
import { McpConnectionsPanel } from "./mcp-connections-panel";
import { JarvisHudNav } from "@/components/jarvis/jarvis-hud-nav";
import { StatusPill } from "@/components/jarvis/shared/status-pill";
import { SpatialShell } from "@/components/jarvis/spatial/spatial-shell";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";
import { AgentListResponseSchema } from "@/lib/jarvis/contracts";

async function fetchAgents() {
  const res = await fetch("/api/jarvis/agents", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Unable to load agents (HTTP ${res.status})`);
  }
  const raw: unknown = await res.json();
  return AgentListResponseSchema.parse(raw);
}

export function AgentsWorkspace() {
  const isSpatial = useIsSpatial();
  const query = useQuery({
    queryKey: ["jarvis", "agents"],
    queryFn: fetchAgents,
  });

  const content = (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-6">
      {!isSpatial ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <JarvisHudNav />
          <span className="font-mono text-xs text-cd-muted">
            Runtime: {query.data?.runtime ?? "—"}
          </span>
        </div>
      ) : null}

      <header className="space-y-1">
        {!isSpatial ? (
          <h1 className="text-2xl font-semibold text-cd-text md:text-3xl">
            Agents
          </h1>
        ) : null}
        <p className="text-sm text-cd-muted">
          Scoped specialist configurations. No agent can widen your account
          permissions or bypass approvals.
        </p>
      </header>
      <GithubReader />
      <McpConnectionsPanel />

      {query.isLoading ? (
        <div
          className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4"
          aria-busy="true"
        >
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-36 animate-pulse rounded-lg border border-cd-line bg-cd-surface/40"
            />
          ))}
        </div>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-lg border border-cd-bad/40 bg-cd-surface p-6 text-sm text-cd-text"
        >
          Unable to load agents: {query.error.message}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          {(query.data?.items ?? []).map((agent) => (
            <article
              key={agent.id}
              className="flex flex-col justify-between gap-3 rounded-lg border border-cd-line bg-cd-surface p-4"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-cd-text">
                    {agent.name}
                  </h2>
                  <StatusPill
                    state={agent.isEnabled ? "enabled" : "disabled"}
                  />
                </div>
                <p className="text-sm text-cd-muted">{agent.purpose}</p>
              </div>
              <div className="flex items-center justify-between border-t border-cd-line pt-2 font-mono text-3xs text-cd-faint uppercase">
                <span>{agent.isBuiltin ? "Built-in" : "Custom"}</span>
                <span>v{agent.version}</span>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );

  if (isSpatial) {
    return <SpatialShell title="Agents">{content}</SpatialShell>;
  }

  return (
    <main className="mx-auto w-full max-w-[1680px] p-4 md:p-6">{content}</main>
  );
}
