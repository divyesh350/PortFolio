/**
 * @file project-detail-drawer.tsx
 * @description Slide-over drawer for inspecting and editing a WorkspaceProject
 *              from `/admin/workspace`, viewing its progress and project tasks,
 *              and quick-adding a task directly into the project.
 *
 * @responsibilities
 * - Edit project title, summary, status, priority, targetDate, areaId, and goalId.
 * - Display computed project progress bar and task list with 1-click completion.
 * - Support inline task creation inside the project and 2-step project deletion.
 *
 * @dependencies
 * - react: useState
 * - lucide-react: CheckCircle2, Circle, Plus, Trash2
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
import { CheckCircle2, Circle, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import type { LifeAreaRecord } from "@/server/jarvis/life-os/life-os-repository";
import {
  WORKSPACE_PROJECT_PRIORITIES,
  WORKSPACE_PROJECT_STATUSES,
} from "@/server/jarvis/life-os/life-os-schemas";
import type {
  HydratedGoalSummary,
  HydratedWorkspaceProject,
  HydratedWorkspaceTask,
} from "@/server/jarvis/life-os/life-os-service";
import {
  PRIORITY_META,
  PROJECT_STATUS_META,
  toIstDateInputValue,
} from "./life-os-tokens";
import { NativeOverlayDialog } from "./native-dialog";

interface ProjectDetailDrawerProps {
  project: HydratedWorkspaceProject | null;
  projectTasks: HydratedWorkspaceTask[];
  areas: LifeAreaRecord[];
  goals: HydratedGoalSummary[];
  open: boolean;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

interface ProjectDrawerBodyProps {
  project: HydratedWorkspaceProject;
  projectTasks: HydratedWorkspaceTask[];
  areas: LifeAreaRecord[];
  goals: HydratedGoalSummary[];
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

function ProjectDrawerBody({
  project,
  projectTasks,
  areas,
  goals,
  onClose,
  onUpdated,
}: ProjectDrawerBodyProps) {
  const [title, setTitle] = useState(project.title);
  const [summary, setSummary] = useState(project.summary ?? "");
  const [status, setStatus] = useState(project.status);
  const [priority, setPriority] = useState(project.priority);
  const [targetDate, setTargetDate] = useState(
    toIstDateInputValue(project.targetDate),
  );
  const [areaId, setAreaId] = useState(project.areaId ?? "");
  const [goalId, setGoalId] = useState(project.goalId ?? "");

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [quickTaskTitle, setQuickTaskTitle] = useState("");
  const [taskBusy, setTaskBusy] = useState(false);

  const statusMeta =
    PROJECT_STATUS_META[project.status] ?? PROJECT_STATUS_META.active!;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Project title is required.");
      return;
    }

    setSaving(true);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/admin/life-os/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          summary: summary.trim() || null,
          status,
          priority,
          targetDate: targetDate.trim() || null,
          areaId: areaId || null,
          goalId: goalId || null,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setError(payload.error || "Failed to save project.");
        setSaving(false);
        return;
      }

      setFeedback("Project updated.");
      await onUpdated();
    } catch {
      setError("Network error while saving project.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/life-os/projects/${project.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(payload.error || "Failed to delete project.");
        setDeleting(false);
        return;
      }
      await onUpdated();
      onClose();
    } catch {
      setError("Network error while deleting project.");
      setDeleting(false);
    }
  };

  const handleToggleTask = async (task: HydratedWorkspaceTask) => {
    setTaskBusy(true);
    try {
      const res = await fetch(`/api/admin/life-os/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: task.status === "completed" ? "todo" : "completed",
        }),
      });
      if (res.ok) {
        await onUpdated();
      }
    } finally {
      setTaskBusy(false);
    }
  };

  const handleAddProjectTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTaskTitle.trim()) return;
    setTaskBusy(true);
    try {
      const res = await fetch("/api/admin/life-os/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: quickTaskTitle.trim(),
          status: "todo",
          priority: "medium",
          workspaceProjectId: project.id,
          goalId: project.goalId,
        }),
      });
      if (res.ok) {
        setQuickTaskTitle("");
        await onUpdated();
      }
    } finally {
      setTaskBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-line bg-bg/60 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <Badge className={cn("text-[10px] font-mono", statusMeta.classes)}>
            {statusMeta.label}
          </Badge>
          <span className="text-xs font-mono text-ink-soft tabular-nums">
            {project.completedTaskCount}/{project.taskCount} tasks done ·{" "}
            {project.progressPct}%
          </span>
        </div>
        <progress
          className="jarvis-progress"
          value={project.progressPct}
          max={100}
          aria-label={`${project.title} completion`}
        />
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
        id="project-inspector-form"
        onSubmit={handleSave}
        className="space-y-3.5"
      >
        <div className="space-y-1">
          <label
            htmlFor="drawer-project-title"
            className="block text-[10px] font-mono uppercase tracking-wider text-mute"
          >
            Title
          </label>
          <Input
            id="drawer-project-title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="text-sm"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="drawer-project-summary"
            className="block text-[10px] font-mono uppercase tracking-wider text-mute"
          >
            Summary
          </label>
          <Textarea
            id="drawer-project-summary"
            rows={2}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Outcome, scope, or deliverables..."
            className="text-xs min-h-16"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="drawer-project-status"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Status
            </label>
            <select
              id="drawer-project-status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
            >
              {WORKSPACE_PROJECT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PROJECT_STATUS_META[s]?.label ?? s}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="drawer-project-priority"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Priority
            </label>
            <select
              id="drawer-project-priority"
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
              htmlFor="drawer-project-date"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Due Date
            </label>
            <input
              id="drawer-project-date"
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink focus-visible:outline-2 focus-visible:outline-gold"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="drawer-project-area"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Life Area
            </label>
            <select
              id="drawer-project-area"
              value={areaId}
              onChange={(e) => setAreaId(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
            >
              <option value="">Unassigned</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="drawer-project-goal"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Parent Goal
            </label>
            <select
              id="drawer-project-goal"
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

      <section className="space-y-2.5 pt-2 border-t border-line/70">
        <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-ink-soft">
          Project Tasks ({projectTasks.length})
        </h2>

        <form onSubmit={handleAddProjectTask} className="flex gap-2">
          <label htmlFor="project-quick-task" className="sr-only">
            Add task to project
          </label>
          <Input
            id="project-quick-task"
            value={quickTaskTitle}
            onChange={(e) => setQuickTaskTitle(e.target.value)}
            placeholder="Add a task to this project..."
            className="h-9 text-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={taskBusy || !quickTaskTitle.trim()}
            className="h-9 px-3 text-xs font-mono shrink-0"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Add
          </Button>
        </form>

        {projectTasks.length === 0 ? (
          <p className="text-xs font-mono text-mute rounded-lg border border-dashed border-line px-3 py-2.5">
            No tasks in this project yet.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {projectTasks.map((t) => {
              const done = t.status === "completed";
              return (
                <li
                  key={t.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/40 px-3 py-2"
                >
                  <button
                    type="button"
                    disabled={taskBusy}
                    onClick={() => handleToggleTask(t)}
                    className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer focus-visible:outline-2 focus-visible:outline-gold rounded"
                    aria-label={
                      done ? `Reopen ${t.title}` : `Complete ${t.title}`
                    }
                  >
                    {done ? (
                      <CheckCircle2
                        className="size-4 text-emerald shrink-0"
                        aria-hidden="true"
                      />
                    ) : (
                      <Circle
                        className="size-4 text-mute shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    <span
                      className={cn(
                        "text-xs truncate",
                        done ? "line-through text-mute" : "text-ink",
                      )}
                    >
                      {t.title}
                    </span>
                  </button>
                  <span className="text-[10px] font-mono text-mute shrink-0">
                    {t.subtaskCount > 0
                      ? `${t.completedSubtaskCount}/${t.subtaskCount}`
                      : t.priority}
                  </span>
                </li>
              );
            })}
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
            Delete Project
          </Button>
        ) : (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={deleting}
              onClick={handleDelete}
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
            form="project-inspector-form"
            size="sm"
            disabled={saving}
            className="bg-gold text-bg font-mono font-bold hover:bg-gold/90"
          >
            {saving ? "Saving..." : "Save Project"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ProjectDetailDrawer({
  project,
  projectTasks,
  areas,
  goals,
  open,
  onClose,
  onUpdated,
}: ProjectDetailDrawerProps) {
  return (
    <NativeOverlayDialog
      open={open}
      onClose={onClose}
      title={project ? project.title : "Project Details"}
      eyebrow="WORKSPACE PROJECT"
      variant="drawer"
    >
      {project ? (
        <ProjectDrawerBody
          key={project.id}
          project={project}
          projectTasks={projectTasks}
          areas={areas}
          goals={goals}
          onClose={onClose}
          onUpdated={onUpdated}
        />
      ) : (
        <p className="text-sm text-mute">Select a project to inspect.</p>
      )}
    </NativeOverlayDialog>
  );
}
