"use client";

import { useEffect, useState } from "react";

type Task = {
  parentId?: string | null;
  parentState?: string | null;
  id: string;
  title: string;
  state: string;
  summaryLine: string | null;
};
const active = new Set(["Running", "Queued"]);
const retryable = new Set([
  "Failed",
  "Interrupted",
  "Timed out",
  "Queue unavailable",
  "Expired",
]);

export default function ExecutionPanel({ version }: { version: number }) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await fetch("/api/jarvis/background", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const rows: Task[] = await response.json();
        if (!Array.isArray(rows)) throw new Error();
        if (controller.signal.aborted) return;
        setTasks(
          rows.sort(
            (a, b) => Number(active.has(b.state)) - Number(active.has(a.state)),
          ),
        );
        setNotice("");
      } catch {
        if (!controller.signal.aborted) setNotice("Could not refresh tasks.");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 30000);
      }
    }
    void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [version, refresh]);
  async function act(task: Task, action: "cancel" | "retry") {
    setPending(task.id);
    try {
      const res = await fetch(
        `/api/jarvis/background/${encodeURIComponent(task.id)}/${action}`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error();
      setRefresh((n) => n + 1);
    } catch {
      setNotice("Task change failed. Refresh and try again.");
    } finally {
      setPending("");
    }
  }
  const groups = new Map<string, Task[]>();
  for (const task of tasks ?? []) {
    const id = task.parentId || task.id;
    const items = groups.get(id) ?? [];
    items.push(task);
    groups.set(id, items);
  }
  const ordered = Array.from(groups.values()).flat();
  return (
    <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 text-xs backdrop-blur-md">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-mono text-3xs tracking-label text-cd-muted uppercase">
          Background tasks
        </h2>
        <button
          className="min-h-8 px-1"
          onClick={() => setRefresh((n) => n + 1)}
        >
          Refresh
        </button>
      </div>
      <p role="status">
        {notice ||
          (tasks === null
            ? "Loading…"
            : !tasks.length
              ? "No recent tasks."
              : "")}
      </p>
      <ul className="max-h-64 divide-y divide-cd-line overflow-y-auto">
        {ordered.map((task, index) => {
          const action = active.has(task.state)
            ? "cancel"
            : retryable.has(task.state)
              ? "retry"
              : null;
          return (
            <li className="py-2 wrap-anywhere" key={task.id}>
              {task.parentId &&
                ordered[index - 1]?.parentId !== task.parentId && (
                  <h3 className="mb-2 font-mono text-2xs text-cd-muted">
                    Parallel tasks · {task.parentState}
                  </h3>
                )}
              <strong>
                {task.parentId ? "↳ " : ""}
                {task.title}
              </strong>
              <div className="flex items-center justify-between gap-2 text-cd-muted">
                <span>{task.state}</span>
                {action && (
                  <button
                    className="min-h-9 rounded-lg border border-cd-line px-3 text-cd-text capitalize disabled:opacity-50"
                    disabled={!!pending}
                    onClick={() => act(task, action)}
                    aria-label={`${action} ${task.title}`}
                  >
                    {pending === task.id ? "…" : action}
                  </button>
                )}
              </div>
              {task.summaryLine && <p>{task.summaryLine}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
