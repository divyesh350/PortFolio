"use client";

/**
 * @file mcp-connections-panel.tsx
 * @description Minimal monochrome MCP + Composio plugin management panel for `/agents`.
 *              Connect, refresh, toggle active/degraded, manage risk policy, and revoke.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { StatusPill } from "@/components/jarvis/shared/status-pill";
import { McpConnectionListResponseSchema } from "@/lib/jarvis/contracts";

async function fetchConnections() {
  const res = await fetch("/api/jarvis/connections/mcp", { cache: "no-store" });
  if (!res.ok)
    throw new Error(`Unable to load connections (HTTP ${res.status})`);
  const raw: unknown = await res.json();
  return McpConnectionListResponseSchema.parse(raw);
}

export function McpConnectionsPanel() {
  const queryClient = useQueryClient();
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [transport, setTransport] = useState<"streamable_http" | "composio">(
    "streamable_http",
  );
  const [endpointUrl, setEndpointUrl] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["jarvis", "mcp-connections"],
    queryFn: fetchConnections,
  });

  const invalidate = () =>
    void queryClient.invalidateQueries({
      queryKey: ["jarvis", "mcp-connections"],
    });

  const connectMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/jarvis/connections/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, displayName, transport, endpointUrl }),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(body || `Connect failed (HTTP ${res.status})`);
      }
    },
    onSuccess: () => {
      setErrorMsg(null);
      setSlug("");
      setDisplayName("");
      setEndpointUrl("");
      invalidate();
    },
    onError: (err: Error) => setErrorMsg(err.message),
  });

  const refreshMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(
        `/api/jarvis/connections/mcp/${encodeURIComponent(id)}/refresh`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Refresh failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      setErrorMsg(null);
      invalidate();
    },
    onError: (err: Error) => setErrorMsg(err.message),
  });

  const policyMutation = useMutation({
    mutationFn: async (args: {
      id: string;
      status: "connected" | "degraded";
    }) => {
      const res = await fetch(
        `/api/jarvis/connections/mcp/${encodeURIComponent(args.id)}/policy`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: args.status }),
        },
      );
      if (!res.ok) throw new Error(`Policy update failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      setErrorMsg(null);
      invalidate();
    },
    onError: (err: Error) => setErrorMsg(err.message),
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(
        `/api/jarvis/connections/mcp/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error(`Revoke failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      setErrorMsg(null);
      invalidate();
    },
    onError: (err: Error) => setErrorMsg(err.message),
  });

  return (
    <section className="space-y-4 rounded-lg border border-cd-line bg-cd-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-cd-text">
            MCP &amp; Plugin Connections
          </h2>
          <p className="text-xs text-cd-muted">
            Connect direct Streamable-HTTP MCP servers or Composio integrations.
            Unclassified remote tools remain blocked until approved.
          </p>
        </div>
        <StatusPill state={query.data?.enabled ? "enabled" : "disabled"} />
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-sm border border-cd-bad/50 bg-cd-surface-2 px-3 py-2 text-xs text-cd-bad"
        >
          {errorMsg}
        </div>
      )}

      <form
        className="grid grid-cols-1 gap-2 md:grid-cols-5"
        onSubmit={(e) => {
          e.preventDefault();
          connectMutation.mutate();
        }}
      >
        <input
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          placeholder="slug (e.g. jira)"
          required
          className="min-h-10 rounded-sm border border-cd-line bg-cd-surface-2 px-3 font-mono text-xs text-cd-text"
        />
        <input
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          placeholder="Display name"
          required
          className="min-h-10 rounded-sm border border-cd-line bg-cd-surface-2 px-3 text-xs text-cd-text"
        />
        <select
          value={transport}
          onChange={(e) =>
            setTransport(e.target.value as "streamable_http" | "composio")
          }
          className="min-h-10 rounded-sm border border-cd-line bg-cd-surface-2 px-3 text-xs text-cd-text"
        >
          <option value="streamable_http">Direct MCP (HTTPS)</option>
          <option value="composio">Composio MCP</option>
        </select>
        <input
          value={endpointUrl}
          onChange={(e) => setEndpointUrl(e.target.value)}
          placeholder="https://mcp.example/v1"
          required
          className="min-h-10 rounded-sm border border-cd-line bg-cd-surface-2 px-3 font-mono text-xs text-cd-text"
        />
        <button
          type="submit"
          disabled={connectMutation.isPending || !query.data?.enabled}
          className="min-h-10 rounded-sm border border-cd-line bg-cd-btn-bg px-4 text-xs font-medium text-cd-btn-ink hover:bg-cd-btn-bg-hover disabled:opacity-50"
        >
          Connect
        </button>
      </form>

      {(query.data?.items ?? []).length === 0 ? (
        <p className="text-xs text-cd-muted">
          No dynamic MCP connections configured yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {(query.data?.items ?? []).map((conn) => (
            <li
              key={conn.id}
              className="flex flex-col gap-2 rounded-sm border border-cd-line bg-cd-surface-2 p-3 md:flex-row md:items-center md:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-cd-text">
                    {conn.displayName}
                  </span>
                  <StatusPill state={conn.status} />
                  <span className="font-mono text-xs text-cd-muted">
                    {conn.transport}
                  </span>
                  <span className="font-mono text-xs text-cd-faint">
                    gen {conn.activeGeneration} · {conn.discoveredToolCount}{" "}
                    tools
                  </span>
                </div>
                <p className="truncate font-mono text-xs text-cd-faint">
                  {conn.endpointUrl}
                </p>
                {conn.lastErrorCode && (
                  <p className="font-mono text-xs text-cd-bad">
                    {conn.lastErrorCode}
                  </p>
                )}
              </div>
              {conn.status !== "revoked" && (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={refreshMutation.isPending}
                    onClick={() => refreshMutation.mutate(conn.id)}
                    className="inline-flex min-h-9 items-center gap-1 rounded-sm border border-cd-line bg-cd-surface px-3 text-xs text-cd-text hover:bg-cd-surface-3 disabled:opacity-50"
                  >
                    <RefreshCw className="size-3" aria-hidden="true" />
                    Refresh Tools
                  </button>
                  <button
                    type="button"
                    disabled={policyMutation.isPending}
                    onClick={() =>
                      policyMutation.mutate({
                        id: conn.id,
                        status:
                          conn.status === "connected"
                            ? "degraded"
                            : "connected",
                      })
                    }
                    className="min-h-9 rounded-sm border border-cd-line bg-cd-surface px-3 text-xs text-cd-text hover:bg-cd-surface-3 disabled:opacity-50"
                  >
                    {conn.status === "connected" ? "Disable" : "Enable"}
                  </button>
                  <button
                    type="button"
                    disabled={revokeMutation.isPending}
                    onClick={() => revokeMutation.mutate(conn.id)}
                    className="min-h-9 rounded-sm border border-cd-line bg-cd-surface px-3 text-xs text-cd-bad hover:bg-cd-surface-3 disabled:opacity-50"
                  >
                    Revoke
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
