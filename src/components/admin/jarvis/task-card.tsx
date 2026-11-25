/**
 * @file task-card.tsx
 * @description Task execution management card for JARVIS command center.
 *              Displays pending tasks by projectTag (career, mezudion, fresh-pallet, personal),
 *              supports one-click completion, and quick task creation.
 *
 * @responsibilities
 * - Render pending tasks with project domain and priority tags.
 * - Toggle task completion via toggleTaskCompleteAction.
 * - Provide inline task creation form.
 * - Enforce domain tag isolation between career vs agency side-projects.
 *
 * @dependencies
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/button.tsx: Button UI
 * - src/components/ui/input.tsx: Text input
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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

export function TaskCard({ tasks, onTasksUpdated }: TaskCardProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<
    "low" | "medium" | "high" | "urgent"
  >("medium");
  const [projectTag, setProjectTag] = useState<ProjectTag>("career");
  const [filterTag, setFilterTag] = useState<string>("all");

  const [isPending, startTransition] = useTransition();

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

    startTransition(async () => {
      const res = await createTaskFromUiAction(
        title.trim(),
        priority,
        projectTag,
      );
      if (res.success && res.tasksSummary) {
        onTasksUpdated(res.tasksSummary.tasks);
        setTitle("");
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
          className="rounded-md border border-gold/40 bg-gold/5 p-3 space-y-2.5"
        >
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Implement Prisma pgvector vector similarity queries"
            className="text-xs h-8"
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <select
                value={projectTag}
                onChange={(e) => setProjectTag(e.target.value as ProjectTag)}
                className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
              >
                <option value="career">Career (AI)</option>
                <option value="mezudion">Mezudion</option>
                <option value="fresh-pallet">Fresh Pallet</option>
                <option value="personal">Personal</option>
              </select>

              <select
                value={priority}
                onChange={(e) =>
                  setPriority(
                    e.target.value as "low" | "medium" | "high" | "urgent",
                  )
                }
                className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="urgent">Urgent</option>
                <option value="low">Low</option>
              </select>
            </div>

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
      <div className="space-y-1.5 max-h-72 overflow-y-auto">
        {pendingTasks.length === 0 ? (
          <div className="py-6 text-center text-xs text-mute font-mono">
            No pending tasks in this category. Add a task or use chat to
            schedule work.
          </div>
        ) : (
          pendingTasks.map((task) => (
            <div
              key={task.id}
              onClick={() => !isPending && handleToggleComplete(task)}
              className="flex items-center justify-between rounded-md border border-line bg-surface/50 p-2 hover:bg-surface transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <input
                  type="checkbox"
                  checked={task.status === "completed"}
                  onChange={() => {}}
                  className="h-3.5 w-3.5 rounded border-line accent-gold cursor-pointer shrink-0"
                />
                <span className="text-xs text-ink truncate font-medium">
                  {task.title}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 ml-2">
                <Badge className={getTagBadgeColor(task.projectTag)}>
                  {task.projectTag.toUpperCase()}
                </Badge>
                <span
                  className={`text-[10px] font-mono uppercase ${getPriorityColor(task.priority)}`}
                >
                  {task.priority}
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}
