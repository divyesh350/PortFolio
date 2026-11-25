/**
 * @file task-card.tsx
 * @description Task execution management card for JARVIS command center.
 *              Displays pending tasks by projectTag (career, mezudion, fresh-pallet, personal)
 *              with Asia/Kolkata due dates, one-line descriptions, dedicated completion checkboxes,
 *              expandable task details, and quick creation with description and due date.
 *
 * @responsibilities
 * - Render pending tasks with due date (Asia/Kolkata), one-line description, domain tag, and priority.
 * - Complete tasks strictly via the checkbox control; expand details via a separate disclosure button.
 * - Provide inline task creation form with title, description, due date, project tag, and priority.
 *
 * @dependencies
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/button.tsx: Button UI
 * - src/components/ui/input.tsx: Text input
 * - src/components/ui/textarea.tsx: Multi-line description input
 * - src/components/ui/badge.tsx: Badge UI
 * - src/server/actions/jarvis-phase2.actions.ts: Task actions
 * - src/server/jarvis/task-repository.ts: TaskRecord type
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState, useTransition } from "react";
import { Calendar, ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import {
  createTaskFromUiAction,
  toggleTaskCompleteAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { TaskRecord } from "@/server/jarvis/task-repository";
import type { ProjectTag } from "@/server/jarvis/categories";

interface TaskCardProps {
  tasks: TaskRecord[];
  onTasksUpdated: (updatedTasks: TaskRecord[]) => void;
}

function formatIstDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function formatIstDateTime(
  value: Date | string | null | undefined,
): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)} IST`;
}

export function TaskCard({ tasks, onTasksUpdated }: TaskCardProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<
    "low" | "medium" | "high" | "urgent"
  >("medium");
  const [projectTag, setProjectTag] = useState<ProjectTag>("career");
  const [filterTag, setFilterTag] = useState<string>("all");
  const [expandedTaskIds, setExpandedTaskIds] = useState<
    Record<string, boolean>
  >({});

  const [isPending, startTransition] = useTransition();

  const toggleExpanded = (taskId: string) => {
    setExpandedTaskIds((prev) => ({
      ...prev,
      [taskId]: !prev[taskId],
    }));
  };

  const handleToggleComplete = (task: TaskRecord) => {
    const isCompleted = task.status !== "completed";

    // Optimistic update
    const updated = tasks.map((t) =>
      t.id === task.id
        ? { ...t, status: isCompleted ? "completed" : "pending" }
        : t,
    );
    onTasksUpdated(updated);

    startTransition(async () => {
      const res = await toggleTaskCompleteAction(task.id, isCompleted);
      if (res.success && res.tasksSummary) {
        onTasksUpdated(res.tasksSummary.tasks);
      }
    });
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;

    const cleanDesc = description.trim() || undefined;
    const cleanDue = dueDate.trim() || undefined;

    startTransition(async () => {
      const res = await createTaskFromUiAction(
        title.trim(),
        priority,
        projectTag,
        cleanDesc,
        cleanDue,
      );
      if (res.success && res.tasksSummary) {
        onTasksUpdated(res.tasksSummary.tasks);
        setTitle("");
        setDescription("");
        setDueDate("");
        setIsAdding(false);
      }
    });
  };

  const getTagBadgeColor = (tag: string) => {
    switch (tag) {
      case "career":
        return "border-arc/60 bg-arc/10 text-arc";
      case "mezudion":
        return "border-gold/60 bg-gold/10 text-gold";
      case "fresh-pallet":
        return "border-ink/60 bg-ink/10 text-ink";
      default:
        return "border-line text-mute";
    }
  };

  const getPriorityColor = (p: string) => {
    switch (p) {
      case "urgent":
      case "high":
        return "text-red font-bold";
      case "medium":
        return "text-gold";
      default:
        return "text-mute";
    }
  };

  const filteredTasks = tasks.filter((t) => {
    if (filterTag === "all") return true;
    return t.projectTag === filterTag;
  });

  const pendingTasks = filteredTasks.filter((t) => t.status === "pending");

  return (
    <Card className="rounded-xl border-line bg-surface/80 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <span className="block text-[11px] font-mono uppercase tracking-wider text-mute">
            Tasks
          </span>
          <p className="font-display text-2xl font-black text-ink">
            {pendingTasks.length}{" "}
            <span className="text-xs font-mono font-normal text-mute">
              open
            </span>
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => setIsAdding(!isAdding)}
          className="rounded-lg bg-gold text-bg font-mono font-bold hover:bg-gold/90 text-xs h-7 px-3"
        >
          {isAdding ? "Close" : "+ New Task"}
        </Button>
      </div>

      {/* Inline Quick Add Form */}
      {isAdding && (
        <form
          onSubmit={handleCreateSubmit}
          aria-label="Create task"
          className="rounded-md border border-gold/40 bg-gold/5 p-3 space-y-2.5"
        >
          <div className="space-y-1">
            <label
              htmlFor="new-task-title"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Title
            </label>
            <Input
              id="new-task-title"
              name="title"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Implement Prisma pgvector vector similarity queries"
              className="text-xs h-8"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-task-description"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Description
            </label>
            <Textarea
              id="new-task-description"
              name="description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes, scope, or links"
              className="text-xs min-h-14 resize-y"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="space-y-1">
              <label
                htmlFor="new-task-due-date"
                className="block text-[10px] font-mono uppercase tracking-wider text-mute"
              >
                Due date
              </label>
              <input
                id="new-task-due-date"
                name="dueDate"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full h-8 rounded border border-line bg-surface px-2 text-xs text-ink font-mono focus-visible:outline-2 focus-visible:outline-gold"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-task-project"
                className="block text-[10px] font-mono uppercase tracking-wider text-mute"
              >
                Project
              </label>
              <select
                id="new-task-project"
                name="projectTag"
                value={projectTag}
                onChange={(e) => setProjectTag(e.target.value as ProjectTag)}
                className="w-full h-8 rounded border border-line bg-surface px-2 text-xs text-ink"
              >
                <option value="career">Career (AI)</option>
                <option value="mezudion">Mezudion</option>
                <option value="fresh-pallet">Fresh Pallet</option>
                <option value="personal">Personal</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-task-priority"
                className="block text-[10px] font-mono uppercase tracking-wider text-mute"
              >
                Priority
              </label>
              <select
                id="new-task-priority"
                name="priority"
                value={priority}
                onChange={(e) =>
                  setPriority(
                    e.target.value as "low" | "medium" | "high" | "urgent",
                  )
                }
                className="w-full h-8 rounded border border-line bg-surface px-2 text-xs text-ink"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="urgent">Urgent</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end pt-0.5">
            <Button
              type="submit"
              size="sm"
              disabled={isPending || !title.trim()}
              className="bg-gold text-bg font-bold hover:bg-gold/90 text-xs h-7 px-3"
            >
              Add Task
            </Button>
          </div>
        </form>
      )}

      {/* Domain Tag Filter */}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {["all", "career", "mezudion", "fresh-pallet", "personal"].map(
          (tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setFilterTag(tag)}
              className={`rounded px-2 py-0.5 text-[10px] font-mono uppercase transition-colors ${
                filterTag === tag
                  ? "bg-surface font-bold text-gold border border-gold/40"
                  : "text-mute hover:text-ink"
              }`}
            >
              {tag}
            </button>
          ),
        )}
      </div>

      {/* Tasks List */}
      <div className="space-y-1.5 max-h-80 overflow-y-auto">
        {pendingTasks.length === 0 ? (
          <div className="py-6 text-center text-xs text-mute font-mono">
            No pending tasks in this category. Add a task or use chat to
            schedule work.
          </div>
        ) : (
          pendingTasks.map((task) => {
            const isExpanded = Boolean(expandedTaskIds[task.id]);
            const dueLabel = formatIstDate(task.dueDate);
            const createdLabel = formatIstDateTime(task.createdAt);
            const detailId = `task-details-${task.id}`;

            return (
              <div
                key={task.id}
                data-testid="task-row"
                className="rounded-md border border-line bg-surface/50 transition-colors hover:bg-surface"
              >
                <div className="flex items-start gap-2.5 p-2">
                  <input
                    id={`task-check-${task.id}`}
                    type="checkbox"
                    checked={task.status === "completed"}
                    disabled={isPending}
                    onChange={() => handleToggleComplete(task)}
                    aria-label={`Complete task: ${task.title}`}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-line accent-gold cursor-pointer shrink-0"
                  />

                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={detailId}
                    onClick={() => toggleExpanded(task.id)}
                    className="flex-1 min-w-0 text-left space-y-1 cursor-pointer focus-visible:outline-2 focus-visible:outline-gold rounded"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-ink font-medium truncate">
                        {task.title}
                      </span>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {dueLabel && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono text-arc tabular-nums">
                            <Calendar className="size-2.5" aria-hidden="true" />
                            {dueLabel}
                          </span>
                        )}
                        <Badge className={getTagBadgeColor(task.projectTag)}>
                          {task.projectTag.toUpperCase()}
                        </Badge>
                        <span
                          className={`text-[10px] font-mono uppercase ${getPriorityColor(task.priority)}`}
                        >
                          {task.priority}
                        </span>
                        <ChevronDown
                          aria-hidden="true"
                          className={cn(
                            "size-3.5 text-mute transition-transform",
                            isExpanded && "rotate-180 text-ink",
                          )}
                        />
                      </div>
                    </div>

                    {task.description && (
                      <p className="text-[11px] text-mute line-clamp-1">
                        {task.description}
                      </p>
                    )}
                  </button>
                </div>

                <div
                  id={detailId}
                  hidden={!isExpanded}
                  className="border-t border-line/60 bg-bg/40 px-3 py-2 text-[11px] font-mono text-ink-soft space-y-1.5"
                >
                  <p className="font-body text-xs text-ink whitespace-pre-wrap">
                    {task.description || "No description"}
                  </p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-mute tabular-nums">
                    <span>Due: {dueLabel ?? "Unset"}</span>
                    <span>Project: {task.projectTag}</span>
                    <span>Priority: {task.priority}</span>
                    {createdLabel && <span>Created: {createdLabel}</span>}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </Card>
  );
}
