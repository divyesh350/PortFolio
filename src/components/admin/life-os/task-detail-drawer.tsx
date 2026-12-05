/**
 * @file task-detail-drawer.tsx
 * @description Slide-over drawer for inspecting and editing a JarvisTask
 *              and its checkable TaskSubtasks on `/admin/workspace`.
 *
 * @responsibilities
 * - Edit task title, description, 1-click status, priority, dueDate, estimatedMinutes,
 *   linked WorkspaceProject, and linked LifeGoal.
 * - Create, toggle, and delete TaskSubtask rows cleanly.
 * - Support 2-step task deletion.
 *
 * @dependencies
 * - react: useState
 * - lucide-react: Plus, Trash2
 * - src/components/admin/life-os/native-dialog.tsx
 * - src/components/admin/life-os/life-os-tokens.ts
 * - src/components/ui/*
 *
 * @usedBy
 * - src/components/admin/life-os/workspace-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import {
  WORKSPACE_PROJECT_PRIORITIES,
  type NormalizedTaskStatus,
} from "@/server/jarvis/life-os/life-os-schemas";
import type {
  HydratedGoalSummary,
  HydratedWorkspaceProject,
  HydratedWorkspaceTask,
} from "@/server/jarvis/life-os/life-os-service";
import {
  PRIORITY_META,
  TASK_STATUS_COLUMNS,
  toIstDateInputValue,
} from "./life-os-tokens";
import { NativeOverlayDialog } from "./native-dialog";

interface TaskDetailDrawerProps {
  task: HydratedWorkspaceTask | null;
  projects: HydratedWorkspaceProject[];
  goals: HydratedGoalSummary[];
  open: boolean;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

interface TaskDrawerBodyProps {
  task: HydratedWorkspaceTask;
  projects: HydratedWorkspaceProject[];
  goals: HydratedGoalSummary[];
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

function TaskDrawerBody({
  task,
  projects,
  goals,
  onClose,
  onUpdated,
}: TaskDrawerBodyProps) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? "");
  const [status, setStatus] = useState<NormalizedTaskStatus>(task.status);
  const [priority, setPriority] = useState(task.priority);
  const [dueDate, setDueDate] = useState(toIstDateInputValue(task.dueDate));
  const [estimatedMinutes, setEstimatedMinutes] = useState(
    task.estimatedMinutes != null ? String(task.estimatedMinutes) : "",
  );
  const [workspaceProjectId, setWorkspaceProjectId] = useState(
    task.workspaceProjectId ?? "",
  );
  const [goalId, setGoalId] = useState(task.goalId ?? "");

  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [subtaskBusy, setSubtaskBusy] = useState(false);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Task title is required.");
      return;
    }

    let parsedEstimate: number | null = null;
    if (estimatedMinutes.trim() !== "") {
      parsedEstimate = Number.parseInt(estimatedMinutes.trim(), 10);
      if (
        !Number.isFinite(parsedEstimate) ||
        parsedEstimate < 1 ||
        parsedEstimate > 1440
      ) {
        setError("Estimate must be between 1 and 1440 minutes.");
        return;
      }
    }

    setSaving(true);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/admin/life-os/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || null,
          status,
          priority,
          dueDate: dueDate.trim() || null,
          estimatedMinutes: parsedEstimate,
          workspaceProjectId: workspaceProjectId || null,
          goalId: goalId || null,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setError(payload.error || "Failed to update task.");
        setSaving(false);
        return;
      }

      setFeedback("Task saved.");
      await onUpdated();
    } catch {
      setError("Network error while saving task.");
    } finally {
      setSaving(false);
    }
  };

  const handleQuickStatusChange = async (nextStatus: NormalizedTaskStatus) => {
    setStatus(nextStatus);
    setError(null);
    try {
      const res = await fetch(`/api/admin/life-os/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        await onUpdated();
      }
    } catch {
      setError("Could not update task status.");
    }
  };

  const handleDeleteTask = async () => {
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/life-os/tasks/${task.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(payload.error || "Failed to delete task.");
        setDeleting(false);
        return;
      }
      await onUpdated();
      onClose();
    } catch {
      setError("Network error while deleting task.");
      setDeleting(false);
    }
  };

  const handleAddSubtask = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = newSubtaskTitle.trim();
    if (!cleanTitle) return;

    setSubtaskBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/life-os/tasks/${task.id}/subtasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: cleanTitle,
          sortOrder: task.subtasks.length,
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(payload.error || "Failed to add subtask.");
        setSubtaskBusy(false);
        return;
      }
      setNewSubtaskTitle("");
      await onUpdated();
    } catch {
      setError("Network error while adding subtask.");
    } finally {
      setSubtaskBusy(false);
    }
  };

  const handleToggleSubtask = async (
    subtaskId: string,
    isCompleted: boolean,
  ) => {
    setSubtaskBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/admin/life-os/tasks/${task.id}/subtasks/${subtaskId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isCompleted }),
        },
      );
      if (res.ok) {
        await onUpdated();
      }
    } finally {
      setSubtaskBusy(false);
    }
  };

  const handleDeleteSubtask = async (subtaskId: string) => {
    setSubtaskBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/admin/life-os/tasks/${task.id}/subtasks/${subtaskId}`,
        {
          method: "DELETE",
        },
      );
      if (res.ok) {
        await onUpdated();
      }
    } finally {
      setSubtaskBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1-Click Status Bar */}
      <div className="space-y-1.5">
        <p className="font-mono text-3xs tracking-wider text-mute uppercase">
          Status (1-click move)
        </p>
        <div className="grid grid-cols-4 gap-1.5">
          {TASK_STATUS_COLUMNS.map((col) => {
            const active = status === col.status;
            return (
              <button
                key={col.status}
                type="button"
                onClick={() => handleQuickStatusChange(col.status)}
                aria-pressed={active}
                className={cn(
                  "cursor-pointer rounded-lg border p-2 font-mono text-2xs transition-colors focus-visible:outline-2 focus-visible:outline-ink",
                  active
                    ? "border-line-strong bg-ink/10 font-bold text-ink"
                    : "border-line bg-bg/50 text-mute hover:text-ink",
                )}
              >
                {col.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-danger/45 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {error}
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className="rounded-lg border border-emerald/45 bg-emerald/10 px-3 py-2 text-xs text-emerald"
        >
          {feedback}
        </div>
      )}

      <form
        id="task-inspector-form"
        onSubmit={handleSave}
        className="space-y-3.5"
      >
        <div className="space-y-1">
          <label
            htmlFor="task-drawer-title"
            className="block font-mono text-3xs tracking-wider text-mute uppercase"
          >
            Title
          </label>
          <Input
            id="task-drawer-title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="text-sm"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="task-drawer-description"
            className="block font-mono text-3xs tracking-wider text-mute uppercase"
          >
            Description
          </label>
          <Textarea
            id="task-drawer-description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Implementation notes, links, or checklist details..."
            className="min-h-20 text-xs"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label
              htmlFor="task-drawer-priority"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Priority
            </label>
            <select
              id="task-drawer-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
            >
              {WORKSPACE_PROJECT_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_META[p]?.label ?? p}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="task-drawer-due-date"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Due Date
            </label>
            <input
              id="task-drawer-due-date"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-ink"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="task-drawer-estimate"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Estimate (min)
            </label>
            <Input
              id="task-drawer-estimate"
              type="number"
              min={1}
              max={1440}
              value={estimatedMinutes}
              onChange={(e) => setEstimatedMinutes(e.target.value)}
              placeholder="30"
              className="font-mono text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor="task-drawer-project"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Workspace Project
            </label>
            <select
              id="task-drawer-project"
              value={workspaceProjectId}
              onChange={(e) => setWorkspaceProjectId(e.target.value)}
              className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
            >
              <option value="">No Project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="task-drawer-goal"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Linked Goal
            </label>
            <select
              id="task-drawer-goal"
              value={goalId}
              onChange={(e) => setGoalId(e.target.value)}
              className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
            >
              <option value="">No Linked Goal</option>
              {goals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </div>
        </div>
      </form>

      {/* Checkable Subtasks */}
      <section className="space-y-2.5 border-t border-line/70 pt-2">
        <div className="flex items-center justify-between">
          <h2 className="font-mono text-xs font-bold tracking-wider text-ink-soft uppercase">
            Subtasks
          </h2>
          <span className="font-mono text-2xs text-mute tabular-nums">
            {task.completedSubtaskCount}/{task.subtaskCount} done
          </span>
        </div>

        <form onSubmit={handleAddSubtask} className="flex gap-2">
          <label htmlFor="new-subtask-title" className="sr-only">
            New subtask title
          </label>
          <Input
            id="new-subtask-title"
            value={newSubtaskTitle}
            onChange={(e) => setNewSubtaskTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              }
            }}
            placeholder="Add a subtask..."
            className="h-9 text-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={subtaskBusy || !newSubtaskTitle.trim()}
            className="h-9 shrink-0 px-3 font-mono text-xs"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Add
          </Button>
        </form>

        {task.subtasks.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-2.5 font-mono text-xs text-mute">
            No subtasks yet. Subtasks contribute weighted completion to parent
            projects.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {task.subtasks.map((sub) => (
              <li
                key={sub.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/45 px-3 py-2"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={sub.isCompleted}
                    disabled={subtaskBusy}
                    onChange={(e) =>
                      handleToggleSubtask(sub.id, e.target.checked)
                    }
                    className="size-4 shrink-0 cursor-pointer rounded-sm border-line accent-ink"
                  />
                  <span
                    className={cn(
                      "truncate text-xs",
                      sub.isCompleted ? "text-mute line-through" : "text-ink",
                    )}
                  >
                    {sub.title}
                  </span>
                </label>

                <button
                  type="button"
                  disabled={subtaskBusy}
                  onClick={() => handleDeleteSubtask(sub.id)}
                  aria-label={`Delete subtask ${sub.title}`}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-sm text-mute transition-colors hover:bg-danger/10 hover:text-danger"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        {!confirmDelete ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setConfirmDelete(true)}
            className="font-mono text-xs text-danger hover:bg-danger/10 hover:text-danger"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            Delete Task
          </Button>
        ) : (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={deleting}
              onClick={handleDeleteTask}
              className="font-mono text-xs"
            >
              {deleting ? "Deleting..." : "Confirm Delete"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmDelete(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
          </div>
        )}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="font-mono text-xs"
          >
            Close
          </Button>
          <Button
            type="submit"
            form="task-inspector-form"
            size="sm"
            disabled={saving}
            className="bg-cd-btn-bg font-mono font-bold text-bg hover:bg-white"
          >
            {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function TaskDetailDrawer({
  task,
  projects,
  goals,
  open,
  onClose,
  onUpdated,
}: TaskDetailDrawerProps) {
  return (
    <NativeOverlayDialog
      open={open}
      onClose={onClose}
      title={task ? task.title : "Task Details"}
      eyebrow="TASK INSPECTOR"
      variant="drawer"
    >
      {task ? (
        <TaskDrawerBody
          key={`${task.id}:${open ? "open" : "closed"}`}
          task={task}
          projects={projects}
          goals={goals}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      ) : (
        <p className="text-sm text-mute">Select a task to inspect.</p>
      )}
    </NativeOverlayDialog>
  );
}
