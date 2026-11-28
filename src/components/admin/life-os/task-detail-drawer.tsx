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
        <p className="text-[10px] font-mono uppercase tracking-wider text-mute">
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
                  "rounded-lg border px-2 py-2 text-[11px] font-mono transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-gold",
                  active
                    ? "border-gold bg-gold/15 text-gold font-bold"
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
            className="block text-[10px] font-mono uppercase tracking-wider text-mute"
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
            className="block text-[10px] font-mono uppercase tracking-wider text-mute"
          >
            Description
          </label>
          <Textarea
            id="task-drawer-description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Implementation notes, links, or checklist details..."
            className="text-xs min-h-20"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="task-drawer-priority"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Priority
            </label>
            <select
              id="task-drawer-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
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
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Due Date
            </label>
            <input
              id="task-drawer-due-date"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink focus-visible:outline-2 focus-visible:outline-gold"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="task-drawer-estimate"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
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
              className="text-xs font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="task-drawer-project"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Workspace Project
            </label>
            <select
              id="task-drawer-project"
              value={workspaceProjectId}
              onChange={(e) => setWorkspaceProjectId(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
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
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Linked Goal
            </label>
            <select
              id="task-drawer-goal"
              value={goalId}
              onChange={(e) => setGoalId(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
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
      <section className="space-y-2.5 pt-2 border-t border-line/70">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-ink-soft">
            Subtasks
          </h2>
          <span className="text-[11px] font-mono text-mute tabular-nums">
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
            className="h-9 px-3 text-xs font-mono shrink-0"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Add
          </Button>
        </form>

        {task.subtasks.length === 0 ? (
          <p className="text-xs font-mono text-mute rounded-lg border border-dashed border-line px-3 py-2.5">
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
                <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sub.isCompleted}
                    disabled={subtaskBusy}
                    onChange={(e) =>
                      handleToggleSubtask(sub.id, e.target.checked)
                    }
                    className="size-4 rounded border-line accent-gold cursor-pointer shrink-0"
                  />
                  <span
                    className={cn(
                      "text-xs truncate",
                      sub.isCompleted ? "line-through text-mute" : "text-ink",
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
                  className="inline-flex size-7 items-center justify-center rounded text-mute hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer shrink-0"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-line">
        {!confirmDelete ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setConfirmDelete(true)}
            className="text-danger hover:text-danger hover:bg-danger/10 font-mono text-xs"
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
            className="bg-gold text-bg font-mono font-bold hover:bg-gold/90"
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
