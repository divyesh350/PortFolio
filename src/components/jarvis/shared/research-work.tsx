"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TaskListResponseSchema } from "@/lib/jarvis/contracts";
import { jarvisKeys } from "@/lib/jarvis/query-keys";

function safeSourceUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)>\]]+/g) ?? [];
  return [...new Set(matches)].filter((raw) => {
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  });
}

function formatElapsed(startedAt?: string | null): string | null {
  if (!startedAt) return null;
  const ms = Date.now() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function ResearchWork({ conversationId }: { conversationId?: string }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: jarvisKeys.research(conversationId),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ limit: "50" });
      if (conversationId) params.set("conversationId", conversationId);
      const response = await fetch("/api/jarvis/tasks?" + params, {
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw new Error("Research status unavailable");
      return TaskListResponseSchema.parse(await response.json());
    },
    refetchInterval: 60_000,
  });
  const cancelMutation = useMutation({
    mutationFn: async (taskId: string) => {
      const res = await fetch(
        `/api/jarvis/tasks/${encodeURIComponent(taskId)}/cancel`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Cancel failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: jarvisKeys.tasks() });
    },
  });
  const tasks = (query.data?.items ?? []).filter((t) =>
    t.kind.startsWith("specialist."),
  );
  const active = tasks.filter((t) => ["queued", "running"].includes(t.state));
  const recent = tasks.filter((t) => !active.includes(t)).slice(0, 2);
  if (query.data?.runtime === "v1" && !tasks.length) return null;
  return (
    <section
      aria-label="Research work"
      className="rounded-xl border border-cd-line bg-cd-surface/90 p-3 text-xs text-cd-text"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">
          Research {active.length > 0 && `(${active.length} active)`}
        </h2>
        <Link href="/tasks" className="underline">
          All tasks
        </Link>
      </div>
      {query.isError ? (
        <button
          type="button"
          className="mt-2 underline"
          onClick={() => void query.refetch()}
        >
          Status unavailable · Retry
        </button>
      ) : query.isPending ? (
        <p role="status">Loading research…</p>
      ) : !tasks.length ? (
        <p className="mt-2 text-cd-muted">No research tasks yet.</p>
      ) : null}
      {[...active, ...recent].slice(0, 5).map((task) => {
        const cancellable =
          task.state === "queued" ||
          task.state === "running" ||
          task.state === "waiting_input";
        const elapsed =
          task.state === "running" ? formatElapsed(task.createdAt) : null;
        const urls = task.resultText ? safeSourceUrls(task.resultText) : [];
        return (
          <div key={task.id} className="mt-2 border-t border-cd-line pt-2">
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 wrap-anywhere">{task.title}</p>
              {cancellable && (
                <button
                  type="button"
                  aria-label={`Cancel ${task.title}`}
                  disabled={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate(task.id)}
                  className="shrink-0 rounded-sm border border-cd-line px-2 py-0.5 text-3xs text-cd-text hover:border-cd-text disabled:opacity-50"
                >
                  Cancel
                </button>
              )}
            </div>
            <p className="text-cd-muted">
              {task.state}
              {task.phase && task.phase !== task.state && ` · ${task.phase}`}
              {elapsed && ` · ${elapsed}`}
              {task.heartbeatAt &&
                task.state === "running" &&
                ` · Last update ${new Date(task.heartbeatAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })} IST`}
            </p>
            {task.errorSummary && (
              <p className="text-cd-bad">{task.errorSummary}</p>
            )}
            {task.resultText && (
              <details>
                <summary className="cursor-pointer underline">
                  Read result and sources
                </summary>
                <p className="mt-2 wrap-anywhere whitespace-pre-wrap">
                  {task.resultText}
                </p>
                {urls.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {urls.map((href) => (
                      <li key={href}>
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="wrap-anywhere underline"
                        >
                          {href}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            )}
          </div>
        );
      })}
    </section>
  );
}
