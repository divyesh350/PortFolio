import { cn } from "@/lib/cn";
import { useState } from "react";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
import type { Task } from "./life-os-model";

const control =
  "min-h-9 max-w-full rounded-lg border border-cd-line bg-cd-bg px-2 py-1 text-xs";
type Props = Pick<
  LifeOsWorkspace,
  "tasks" | "updateTask" | "fetchData" | "setNotice"
>;
type Plan = {
  capacity: number;
  estimated: number;
  plan: { day: string; id: string; minutes: number }[];
  unscheduled: { id: string; reason: string }[];
};
export function TaskViews({
  view,
  visible,
  tasks,
  updateTask,
  fetchData,
  setNotice,
}: Props & { view: string; visible: Task[] }) {
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<Plan>();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  async function request(path: string, method: string, body: unknown) {
    setBusy(true);
    try {
      const res = await fetch("/api/life-os/tasks/" + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok)
        throw Error(
          res.status === 409
            ? "That dependency would create a cycle."
            : "Could not save or preview. Check the dates and task details.",
        );
      if (method === "PUT") await fetchData("tasks");
      else setPlan(await res.json());
    } catch (err) {
      setNotice({
        tone: "bad",
        text: err instanceof Error ? err.message : "Unable to update.",
      });
    } finally {
      setBusy(false);
    }
  }
  function card(task: Task) {
    return (
      <article
        key={task.id}
        className="space-y-2 rounded-lg border border-cd-line bg-cd-bg p-3 text-sm wrap-anywhere"
      >
        <h4>{task.title}</h4>
        <p className="text-xs text-cd-muted">
          {task.priority} · {task.estimatedMinutes ?? "—"} min ·{" "}
          {task.dueDate?.slice(0, 10) ?? "No due date"}
        </p>
        <select
          className={control}
          id={"task-status-" + task.id}
          name={"task-status-" + task.id}
          aria-label={"Status for " + task.title}
          value={task.status}
          onChange={(e) => void updateTask(task, "status", e.target.value)}
        >
          {Array.from(
            new Set(["pending", "in_progress", "completed", task.status]),
          ).map((status) => (
            <option key={status} value={status}>
              {status.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </article>
    );
  }
  if (view === "Board")
    return (
      <div className="grid gap-3 p-3 md:grid-cols-3">
        {Array.from(
          new Set([
            "pending",
            "in_progress",
            "completed",
            ...visible.map((task) => task.status),
          ]),
        ).map((status) => {
          const column = visible.filter((task) => task.status === status);
          return (
            <section className="min-w-0 space-y-2" key={status}>
              <h3 className="text-sm capitalize">
                {status.replaceAll("_", " ")} ({column.length})
              </h3>
              {column.map(card)}
            </section>
          );
        })}
      </div>
    );
  if (view === "Calendar")
    return (
      <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from(
          new Set(visible.map((t) => t.dueDate?.slice(0, 10) ?? "Unscheduled")),
        )
          .sort()
          .map((day) => (
            <section className="min-w-0 space-y-2" key={day}>
              <h3 className="font-mono text-xs">{day}</h3>
              {visible
                .filter(
                  (t) => (t.dueDate?.slice(0, 10) ?? "Unscheduled") === day,
                )
                .map(card)}
            </section>
          ))}
      </div>
    );
  if (view === "Capacity")
    return (
      <section className="space-y-3 p-4 text-sm">
        <p>
          Preview all open tasks. Add estimates and prerequisites in Table. This
          preview leaves your calendar unchanged.
        </p>
        <form
          className="flex flex-wrap items-end gap-3"
          onChange={() => setPlan(undefined)}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void request("plan", "POST", {
              start: data.get("start"),
              end: data.get("end"),
              daily: Number(data.get("daily")),
              blocked: String(data.get("blocked") || "")
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            });
          }}
        >
          <label>
            Start
            <input
              required
              className={cn("block", control)}
              type="date"
              id="planStart"
              name="start"
            />
          </label>
          <label>
            End
            <input
              required
              className={cn("block", control)}
              type="date"
              id="planEnd"
              name="end"
            />
          </label>
          <label>
            Minutes per day
            <input
              required
              className={cn("block", control)}
              type="number"
              id="planDaily"
              name="daily"
              min={1}
              max={1440}
              defaultValue={60}
            />
          </label>
          <label>
            Skip dates
            <input
              id="planBlocked"
              name="blocked"
              className={cn("block", control)}
              placeholder="YYYY-MM-DD, …"
            />
          </label>
          <button className={control} disabled={busy}>
            {busy ? "Planning…" : "Preview"}
          </button>
        </form>
        {plan && (
          <>
            <p role="status">
              {plan.estimated} minutes estimated · {plan.capacity} available
            </p>
            {plan.unscheduled.map((row) => (
              <p key={row.id}>
                {byId.get(row.id)?.title} · {row.reason}
              </p>
            ))}
            <ol className="max-h-96 divide-y divide-cd-line overflow-auto">
              {plan.plan.map((row) => (
                <li className="py-2" key={row.id + row.day}>
                  {row.day} · {byId.get(row.id)?.title} · {row.minutes} min
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    );
  return (
    <div className="overflow-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr>
            {["Task", "Start", "Due", "Minutes", "Prerequisites"].map(
              (label) => (
                <th key={label} className="p-3">
                  {label}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {visible.map((t) => (
            <tr key={t.id} className="border-t border-cd-line [&_td]:p-3">
              <td>{t.title}</td>
              {(["startAt", "dueDate"] as const).map((field) => (
                <td key={field}>
                  <input
                    aria-label={field + " for " + t.title}
                    className={control}
                    id={field + "-" + t.id}
                    name={field + "-" + t.id}
                    type="date"
                    value={t[field]?.slice(0, 10) ?? ""}
                    onChange={(e) =>
                      void updateTask(
                        t,
                        field,
                        e.target.value ? e.target.value + "T00:00:00Z" : null,
                      )
                    }
                  />
                </td>
              ))}
              <td>
                <input
                  aria-label={"Minutes for " + t.title}
                  className={cn(control, "w-24")}
                  id={"minutes-" + t.id}
                  name={"minutes-" + t.id}
                  type="number"
                  min={1}
                  max={525600}
                  defaultValue={t.estimatedMinutes ?? ""}
                  onBlur={(e) => {
                    const value = e.target.value
                      ? Number(e.target.value)
                      : null;
                    if (
                      e.target.validity.valid &&
                      value !== (t.estimatedMinutes ?? null)
                    )
                      void updateTask(t, "estimatedMinutes", value);
                  }}
                />
              </td>
              <td>
                <details>
                  <summary>{t.dependsOn?.length ?? 0} selected</summary>
                  <div className="max-h-40 min-w-48 overflow-auto">
                    {tasks
                      .filter((u) => u.id !== t.id)
                      .map((u) => {
                        const ids = t.dependsOn ?? [];
                        return (
                          <label className="block py-1" key={u.id}>
                            <input
                              type="checkbox"
                              id={"dep-" + t.id + "-" + u.id}
                              name={"dep-" + t.id + "-" + u.id}
                              disabled={busy}
                              checked={ids.includes(u.id)}
                              onChange={(e) =>
                                void request(
                                  encodeURIComponent(t.id) + "/dependencies",
                                  "PUT",
                                  {
                                    ids: e.target.checked
                                      ? [...ids, u.id]
                                      : ids.filter((id) => id !== u.id),
                                  },
                                )
                              }
                            />{" "}
                            {u.title}
                          </label>
                        );
                      })}
                  </div>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
