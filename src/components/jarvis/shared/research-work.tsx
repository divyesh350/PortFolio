"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { TaskListResponseSchema } from "@/lib/jarvis/contracts";

export function ResearchWork({ conversationId }: { conversationId?: string }) {
  const query = useQuery({
    queryKey: ["jarvis", "tasks", "research", conversationId ?? null],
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
    refetchInterval: 10000,
  });
  const tasks = (query.data?.items ?? []).filter(
    (t) => t.kind === "specialist.research",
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
      {[...active, ...recent].slice(0, 5).map((task) => (
        <div key={task.id} className="mt-2 border-t border-cd-line pt-2">
          <p className="wrap-anywhere">{task.title}</p>
          <p className="text-cd-muted">
            {task.state}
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
            </details>
          )}
        </div>
      ))}
    </section>
  );
}
