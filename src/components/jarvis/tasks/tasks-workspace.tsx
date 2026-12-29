"use client";

/**
 * @file tasks-workspace.tsx
 * @description Dedicated `/tasks` (Agent runs) workspace backed by scoped
 *              `GET /api/jarvis/tasks`, cancel, pause, resume, retry, and rerun
 *              endpoints. Distinct from personal Life OS tasks.
 *
 *              Presentation switches cleanly between `SpatialShell` (when
 *              `.jarvis-spatial` is mounted) and legacy `JarvisHudNav` without
 *              duplicating queries, mutations, or state.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { JarvisHudNav } from "@/components/jarvis/jarvis-hud-nav";
import { ExecutionDagTimeline } from "@/components/jarvis/shared/execution-dag-timeline";
import { StatusPill } from "@/components/jarvis/shared/status-pill";
import { SpatialShell } from "@/components/jarvis/spatial/spatial-shell";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";
import {
  TaskListResponseSchema,
  type TaskSummary,
} from "@/lib/jarvis/contracts";

const TABS = [
  { key: "all", label: "All" },
  { key: "running", label: "Active" },
  { key: "queued", label: "Queued" },
  { key: "paused", label: "Paused" },
  { key: "waiting_input", label: "Waiting" },
  { key: "partial", label: "Partial" },
  { key: "succeeded", label: "Completed" },
  { key: "failed", label: "Failed" },
  { key: "cancelled", label: "Cancelled" },
] as const;

async function fetchTasks(state: string) {
  const qs = state !== "all" ? `?state=${encodeURIComponent(state)}` : "";
  const res = await fetch(`/api/jarvis/tasks${qs}`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Unable to load tasks (HTTP ${res.status})`);
  }
  const raw: unknown = await res.json();
  return TaskListResponseSchema.parse(raw);
}

export function TasksWorkspace() {
  const isSpatial = useIsSpatial();
  const [tab, setTab] = useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [actionError, setActionError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["jarvis", "tasks", tab],
    queryFn: () => fetchTasks(tab),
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
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["jarvis", "tasks"] });
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const retryMutation = useMutation({
    mutationFn: async (taskId: string) => {
      const res = await fetch(
        `/api/jarvis/tasks/${encodeURIComponent(taskId)}/retry`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Retry failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["jarvis", "tasks"] });
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const pauseMutation = useMutation({
    mutationFn: async (taskId: string) => {
      const res = await fetch(
        `/api/jarvis/tasks/${encodeURIComponent(taskId)}/pause`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Pause failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["jarvis", "tasks"] });
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const resumeMutation = useMutation({
    mutationFn: async (task: TaskSummary) => {
      const qs =
        typeof task.checkpointVersion === "number"
          ? `?expectedCheckpointVersion=${encodeURIComponent(String(task.checkpointVersion))}`
          : "";
      const res = await fetch(
        `/api/jarvis/tasks/${encodeURIComponent(task.id)}/resume${qs}`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Resume failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["jarvis", "tasks"] });
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const rerunMutation = useMutation({
    mutationFn: async (taskId: string) => {
      const res = await fetch(
        `/api/jarvis/tasks/${encodeURIComponent(taskId)}/rerun`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Rerun failed (HTTP ${res.status})`);
    },
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["jarvis", "tasks"] });
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const items: TaskSummary[] = useMemo(() => {
    const raw = query.data?.items ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter(
      (task) =>
        task.title.toLowerCase().includes(q) ||
        task.agentId.toLowerCase().includes(q) ||
        task.kind.toLowerCase().includes(q),
    );
  }, [query.data?.items, search]);

  const content = (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5">
      {!isSpatial ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <JarvisHudNav />
          <div className="flex items-center gap-2 font-mono text-xs text-cd-muted">
            <span>Runtime: {query.data?.runtime ?? "—"}</span>
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-sm border border-cd-line bg-cd-surface px-3 text-cd-text hover:bg-cd-surface-2"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Refresh
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <header className="space-y-1">
          {!isSpatial ? (
            <h1 className="text-2xl font-semibold text-cd-text md:text-3xl">
              Background Tasks
            </h1>
          ) : null}
          <p className="text-sm text-cd-muted">
            Durable specialist runs and leases. Personal goals and to-dos live
            in Life OS.
          </p>
        </header>

        <div className="flex w-full items-center gap-2 sm:w-auto">
          <label className="relative flex min-w-0 flex-1 items-center sm:w-64">
            <Search
              className="pointer-events-none absolute left-3 size-3.5 text-cd-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter runs…"
              aria-label="Filter agent runs"
              className="min-h-11 w-full rounded-xl border border-cd-line bg-cd-surface-2 pr-3 pl-9 text-sm text-cd-text placeholder:text-cd-muted"
            />
          </label>
          {isSpatial ? (
            <button
              type="button"
              onClick={() => void query.refetch()}
              aria-label="Refresh agent runs"
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-cd-line bg-cd-surface px-3 text-xs font-medium text-cd-text hover:bg-cd-surface-2"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          ) : null}
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Filter background tasks"
        className="flex flex-wrap gap-2"
      >
        {TABS.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.key)}
              className={`min-h-11 rounded-full border px-4 text-xs font-medium transition-colors ${
                active
                  ? "border-cd-btn-bg bg-cd-btn-bg text-cd-btn-ink"
                  : "border-cd-line bg-cd-surface text-cd-muted hover:text-cd-text"
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-cd-bad/50 bg-cd-surface px-4 py-3 text-sm text-cd-bad"
        >
          {actionError}
        </div>
      )}

      {query.isLoading ? (
        <div className="space-y-3" aria-busy="true">
          <div className="h-24 animate-pulse rounded-2xl border border-cd-line bg-cd-surface/40" />
          <div className="h-24 animate-pulse rounded-2xl border border-cd-line bg-cd-surface/40" />
        </div>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-2xl border border-cd-bad/40 bg-cd-surface p-6 text-sm text-cd-text"
        >
          <p className="font-medium">Unable to load tasks</p>
          <p className="mt-1 text-cd-muted">{query.error.message}</p>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-cd-line bg-cd-surface/60 p-8 text-center">
          <p className="text-base font-medium text-cd-text">
            {search.trim()
              ? "No runs match your filter"
              : "No background tasks here"}
          </p>
          <p className="mt-1 text-sm text-cd-muted">
            {search.trim()
              ? "Try clearing the search box or switching status tabs."
              : "Ask JARVIS in Chat to run research or analysis in the background."}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((task) => {
            const cancellable =
              task.state === "queued" ||
              task.state === "running" ||
              task.state === "paused" ||
              task.state === "waiting_retry" ||
              task.state === "waiting_input" ||
              task.state === "waiting_approval";
            const pausable =
              task.state === "queued" || task.state === "running";
            const resumable =
              (task.state === "paused" ||
                task.state === "waiting_retry" ||
                task.state === "partial") &&
              task.phase !== "reconcile_required" &&
              typeof task.checkpointVersion === "number";
            const rerunnable =
              task.state === "succeeded" ||
              task.state === "partial" ||
              task.state === "failed" ||
              task.state === "cancelled";
            const retryable =
              query.data?.runtime === "v2" &&
              task.kind.startsWith("specialist.") &&
              (task.state === "failed" || task.state === "cancelled") &&
              task.attempt < task.maxAttempts;
            const hasTimeline =
              (task.completedSteps?.length ?? 0) > 0 ||
              (task.remainingSteps?.length ?? 0) > 0 ||
              (task.evidenceCount ?? 0) > 0;

            return (
              <li
                key={task.id}
                className="flex flex-col gap-3 rounded-2xl border border-cd-line bg-cd-surface p-4"
              >
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill state={task.state} />
                      <span className="font-mono text-xs text-cd-muted">
                        {task.agentId}
                      </span>
                      {task.phase && task.phase !== task.state && (
                        <span className="font-mono text-xs text-cd-muted">
                          {task.phase}
                        </span>
                      )}
                      <span className="font-mono text-xs text-cd-faint tabular-nums">
                        attempt {task.attempt}/{task.maxAttempts}
                      </span>
                      {typeof task.checkpointVersion === "number" && (
                        <span className="font-mono text-xs text-cd-faint tabular-nums">
                          ckpt v{task.checkpointVersion}
                        </span>
                      )}
                      {task.partialAvailable && (
                        <span className="rounded-full border border-cd-line px-2 py-0.5 font-mono text-3xs text-cd-muted">
                          Partial results saved
                        </span>
                      )}
                      {task.heartbeatAt && task.state === "running" && (
                        <span className="font-mono text-xs text-cd-faint tabular-nums">
                          heartbeat{" "}
                          {new Date(task.heartbeatAt).toLocaleTimeString(
                            "en-IN",
                            { timeZone: "Asia/Kolkata" },
                          )}{" "}
                          IST
                        </span>
                      )}
                    </div>
                    <p className="text-base font-medium wrap-break-word text-cd-text">
                      {task.title}
                    </p>
                    {task.nextRetryAt && (
                      <p className="font-mono text-xs text-cd-muted tabular-nums">
                        Next retry:{" "}
                        {new Date(task.nextRetryAt).toLocaleTimeString(
                          "en-IN",
                          { timeZone: "Asia/Kolkata" },
                        )}{" "}
                        IST
                      </p>
                    )}
                    {task.errorSummary && (
                      <p className="text-xs text-cd-bad">{task.errorSummary}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {pausable && (
                      <button
                        type="button"
                        aria-label={`Pause ${task.title}`}
                        disabled={pauseMutation.isPending}
                        onClick={() => pauseMutation.mutate(task.id)}
                        className="min-h-11 rounded-full border border-cd-line bg-cd-surface-2 px-4 text-xs font-medium text-cd-text hover:bg-cd-surface-3 disabled:opacity-50"
                      >
                        Pause
                      </button>
                    )}
                    {resumable && (
                      <button
                        type="button"
                        title="Continue unfinished steps from the last valid checkpoint on this same run"
                        aria-label={`Resume ${task.title}`}
                        disabled={resumeMutation.isPending}
                        onClick={() => resumeMutation.mutate(task)}
                        className="min-h-11 rounded-full bg-cd-btn-bg px-4 text-xs font-medium text-cd-btn-ink hover:bg-cd-btn-bg-hover disabled:opacity-50"
                      >
                        Resume
                      </button>
                    )}
                    {cancellable && (
                      <button
                        type="button"
                        aria-label={`Cancel ${task.title}`}
                        disabled={cancelMutation.isPending}
                        onClick={() => cancelMutation.mutate(task.id)}
                        className="min-h-11 rounded-full border border-cd-line bg-cd-surface-2 px-4 text-xs font-medium text-cd-text hover:bg-cd-surface-3 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    )}
                    {retryable && (
                      <button
                        type="button"
                        title="Creates a new linked attempt (retryOfId) rather than resuming the old checkpoint"
                        aria-label={`Retry ${task.title}`}
                        disabled={retryMutation.isPending}
                        onClick={() => retryMutation.mutate(task.id)}
                        className="min-h-11 rounded-full border border-cd-line bg-cd-surface-2 px-4 text-xs font-medium text-cd-text hover:bg-cd-surface-3 disabled:opacity-50"
                      >
                        Retry (new attempt)
                      </button>
                    )}
                    {rerunnable && (
                      <button
                        type="button"
                        title="Create a brand-new run linked to this task"
                        aria-label={`Rerun ${task.title}`}
                        disabled={rerunMutation.isPending}
                        onClick={() => rerunMutation.mutate(task.id)}
                        className="min-h-11 rounded-full border border-cd-line bg-cd-surface-2 px-4 text-xs font-medium text-cd-text hover:bg-cd-surface-3 disabled:opacity-50"
                      >
                        Rerun
                      </button>
                    )}
                  </div>
                </div>

                {hasTimeline ? (
                  <ExecutionDagTimeline
                    completedSteps={task.completedSteps}
                    remainingSteps={task.remainingSteps}
                    state={task.state}
                    evidenceCount={task.evidenceCount}
                  />
                ) : null}

                {task.resultText && (
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium text-cd-text">
                      View research and sources
                    </summary>
                    <p className="mt-2 wrap-break-word whitespace-pre-wrap text-cd-text-soft">
                      {task.resultText}
                    </p>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  if (isSpatial) {
    return <SpatialShell title="Agent runs">{content}</SpatialShell>;
  }

  return (
    <main className="mx-auto w-full max-w-[1680px] p-4 md:p-6">{content}</main>
  );
}
