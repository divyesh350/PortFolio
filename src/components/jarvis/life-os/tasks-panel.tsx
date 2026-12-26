import { useState } from "react";
import { TaskViews } from "./task-views";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { formatIstDate } from "@/lib/ist-format";
import { CheckCircle2, Circle, Plus, Trash2 } from "lucide-react";
import { PRIORITY_OPTIONS } from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function TasksPanel({
  createTask,
  fetchData,
  setNotice,
  newTaskTitle,
  setNewTaskTitle,
  newTaskDescription,
  setNewTaskDescription,
  newTaskDueDate,
  setNewTaskDueDate,
  newTaskPriority,
  setNewTaskPriority,
  newTaskProject,
  setNewTaskProject,
  projects,
  newTaskGoal,
  setNewTaskGoal,
  goals,
  setTaskFilter,
  taskFilter,
  tasks,
  focusedRecordId,
  nowMs,
  isLoading,
  updateTask,
  deleteTask,
}: LifeOsWorkspace) {
  const [view, setView] = useState("List");
  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {["List", "Board", "Table", "Calendar", "Capacity"].map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={view === item}
              className="min-h-10 rounded-lg border border-cd-line px-3 text-xs aria-pressed:bg-cd-btn-bg aria-pressed:text-cd-btn-ink"
              onClick={() => setView(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <form
          onSubmit={createTask}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="taskTitle"
            name="taskTitle"
            aria-label="Task title"
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            placeholder="Task title…"
            className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="text"
            id="taskDescription"
            name="taskDescription"
            aria-label="Description"
            value={newTaskDescription}
            onChange={(e) => setNewTaskDescription(e.target.value)}
            placeholder="Description (optional)"
            className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="date"
            id="taskDueDate"
            name="taskDueDate"
            aria-label="Due date"
            value={newTaskDueDate}
            onChange={(e) => setNewTaskDueDate(e.target.value)}
            className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          />
          <select
            id="taskPriority"
            name="taskPriority"
            aria-label="Priority"
            value={newTaskPriority}
            onChange={(e) => setNewTaskPriority(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <select
            id="taskProject"
            name="taskProject"
            aria-label="Project"
            value={newTaskProject}
            onChange={(e) => setNewTaskProject(e.target.value)}
            className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            <option value="">No project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <select
            id="taskGoal"
            name="taskGoal"
            aria-label="Goal"
            value={newTaskGoal}
            onChange={(e) => setNewTaskGoal(e.target.value)}
            className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            <option value="">No goal</option>
            {goals.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="default">
            <Plus className="size-3.5" />
            <span>Add Task</span>
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          {(["all", "pending", "overdue", "completed"] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={taskFilter === f}
              onClick={() => setTaskFilter(f)}
              className={`rounded-full border px-2.5 py-1 font-mono text-3xs uppercase transition-colors ${taskFilter === f ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink" : "border-cd-line bg-cd-surface text-cd-muted hover:text-cd-text"}`}
            >
              {f}
            </button>
          ))}
        </div>

        <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
          {(() => {
            const filteredTasks = tasks.filter((task) => {
              const done = task.status === "completed";
              const isOver =
                !done &&
                nowMs > 0 &&
                Boolean(task.dueDate) &&
                new Date(task.dueDate!).getTime() < nowMs;
              if (taskFilter === "pending") return !done;
              if (taskFilter === "overdue") return isOver;
              if (taskFilter === "completed") return done;
              return true;
            });
            if (isLoading)
              return (
                <div className="p-8 text-center font-mono text-xs text-cd-muted">
                  Loading tasks…
                </div>
              );
            if (view !== "List")
              return (
                <TaskViews
                  view={view}
                  visible={filteredTasks}
                  tasks={tasks}
                  updateTask={updateTask}
                  fetchData={fetchData}
                  setNotice={setNotice}
                />
              );
            if (filteredTasks.length === 0)
              return (
                <EmptyState
                  title="No tasks in this view"
                  description="Add a task above, switch filter, or ask JARVIS in Today or Chat."
                />
              );
            return (
              <ul className="divide-y divide-cd-line">
                {filteredTasks.map((task) => {
                  const focused = focusedRecordId === task.id;
                  const done = task.status === "completed";
                  const isOverdue =
                    !done &&
                    nowMs > 0 &&
                    Boolean(task.dueDate) &&
                    new Date(task.dueDate!).getTime() < nowMs;
                  const subs = task.subtasks ?? [];
                  const doneSubs = subs.filter((s) => s.isCompleted).length;
                  return (
                    <li
                      key={task.id}
                      className={`flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${focused ? "bg-cd-btn-bg/10" : ""}`}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() =>
                            updateTask(
                              task,
                              "status",
                              done ? "pending" : "completed",
                            )
                          }
                        >
                          {done ? (
                            <CheckCircle2 className="size-4 text-cd-ok" />
                          ) : (
                            <Circle className="size-4 text-cd-muted" />
                          )}
                        </Button>
                        <div className="min-w-0">
                          <span
                            className={
                              done
                                ? "block truncate text-sm text-cd-muted line-through"
                                : "block truncate text-sm font-medium text-cd-text"
                            }
                          >
                            {task.title}
                          </span>
                          {task.description && (
                            <p className="mt-0.5 line-clamp-1 text-xs text-cd-muted">
                              {task.description}
                            </p>
                          )}
                          {task.dueDate || subs.length > 0 ? (
                            <span className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                              {task.dueDate ? (
                                <span
                                  className={isOverdue ? "text-cd-bad" : ""}
                                >
                                  {isOverdue ? "Overdue · " : "Due "}
                                  {formatIstDate(task.dueDate) ?? task.dueDate}
                                </span>
                              ) : null}
                              {subs.length > 0 && (
                                <span>
                                  {doneSubs}/{subs.length} subtasks
                                </span>
                              )}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge
                          tone={
                            task.priority === "high"
                              ? "bad"
                              : task.priority === "medium"
                                ? "signal"
                                : "default"
                          }
                        >
                          {task.priority}
                        </Badge>
                        <ConfirmDialog
                          title="Delete task"
                          description={`Delete "${task.title}" permanently?`}
                          onConfirm={() => deleteTask(task.id)}
                          trigger={
                            <Button variant="ghost" size="sm">
                              <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                            </Button>
                          }
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            );
          })()}
        </div>
      </div>
    </>
  );
}
