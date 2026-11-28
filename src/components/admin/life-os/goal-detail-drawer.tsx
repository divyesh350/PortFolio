/**
 * @file goal-detail-drawer.tsx
 * @description Right slide-over Goal Inspector drawer for `/admin/goals`.
 *              Supports editing title, horizon, type, status, area, parent goal,
 *              metric targets, and deadline; viewing linked projects and direct tasks;
 *              and invoking the Goal Architect decompose stub.
 *
 * @responsibilities
 * - Render accessible native slide-over `<dialog>` inspector for any selected LifeGoal.
 * - Exclude the goal itself and all descendants from the Parent Goal selector.
 * - Call `POST /api/admin/life-os/goals/[id]/decompose` and show its honest status message.
 * - Allow toggling or quick-adding direct tasks linked to the inspected goal.
 *
 * @dependencies
 * - react: useState
 * - next/link: Link
 * - lucide-react: ArrowUpRight, CheckCircle2, Circle, FolderKanban, Plus, Sparkles, Trash2
 * - src/components/admin/life-os/native-dialog.tsx
 * - src/components/admin/life-os/goal-progress-ring.tsx
 * - src/components/admin/life-os/life-os-tokens.ts
 * - src/components/ui/*
 * - src/lib/ist-format.ts
 * - src/server/jarvis/life-os/life-os-service.ts (types only)
 *
 * @usedBy
 * - src/components/admin/life-os/goals-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  CheckCircle2,
  Circle,
  FolderKanban,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";
import type { LifeAreaRecord } from "@/server/jarvis/life-os/life-os-repository";
import {
  GOAL_HORIZONS,
  GOAL_STATUSES,
  GOAL_TYPES,
} from "@/server/jarvis/life-os/life-os-schemas";
import type {
  HydratedGoalNode,
  HydratedGoalSummary,
} from "@/server/jarvis/life-os/life-os-service";
import { GoalProgressRing } from "./goal-progress-ring";
import {
  formatDriftBadge,
  getAreaColorTheme,
  getEligibleParentGoals,
  GOAL_STATUS_LABELS,
  GOAL_TYPE_LABELS,
  HORIZON_LABELS,
  toIstDateInputValue,
} from "./life-os-tokens";
import { NativeOverlayDialog } from "./native-dialog";

interface GoalDetailDrawerProps {
  goal: HydratedGoalNode | null;
  areas: LifeAreaRecord[];
  allGoals: HydratedGoalSummary[];
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

interface GoalInspectorBodyProps {
  goal: HydratedGoalNode;
  areas: LifeAreaRecord[];
  allGoals: HydratedGoalSummary[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}

function GoalInspectorBody({
  goal,
  areas,
  allGoals,
  onClose,
  onSaved,
}: GoalInspectorBodyProps) {
  const [title, setTitle] = useState(goal.title);
  const [horizon, setHorizon] = useState<string>(goal.horizon);
  const [goalType, setGoalType] = useState<string>(goal.goalType);
  const [status, setStatus] = useState<string>(goal.status);
  const [areaId, setAreaId] = useState<string>(goal.areaId ?? "");
  const [parentGoalId, setParentGoalId] = useState<string>(
    goal.parentGoalId ?? "",
  );
  const [target, setTarget] = useState<string>(
    goal.target != null ? String(goal.target) : "",
  );
  const [current, setCurrent] = useState<string>(
    goal.current != null ? String(goal.current) : "",
  );
  const [unit, setUnit] = useState<string>(goal.unit ?? "");
  const [targetDate, setTargetDate] = useState<string>(
    toIstDateInputValue(goal.targetDate),
  );
  const [note, setNote] = useState<string>(goal.note ?? "");

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [decomposeLoading, setDecomposeLoading] = useState(false);
  const [decomposeMessage, setDecomposeMessage] = useState<string | null>(null);

  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [taskBusy, setTaskBusy] = useState(false);

  const areaTheme = getAreaColorTheme(goal.area?.colorToken);
  const driftBadge = formatDriftBadge(goal.status, goal.driftDays);
  const eligibleParents = getEligibleParentGoals(goal.id, allGoals);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Goal title is required.");
      return;
    }

    setSaving(true);
    setError(null);
    setFeedback(null);

    try {
      const parsedTarget = target.trim() === "" ? null : Number(target.trim());
      const parsedCurrent =
        current.trim() === "" ? null : Number(current.trim());

      if (parsedTarget !== null && !Number.isFinite(parsedTarget)) {
        setError("Target metric must be a valid number.");
        setSaving(false);
        return;
      }
      if (parsedCurrent !== null && !Number.isFinite(parsedCurrent)) {
        setError("Current metric must be a valid number.");
        setSaving(false);
        return;
      }

      const res = await fetch(`/api/admin/life-os/goals/${goal.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          horizon,
          goalType,
          status,
          areaId: areaId || null,
          parentGoalId: parentGoalId || null,
          target: parsedTarget,
          current: parsedCurrent,
          unit: unit.trim() || null,
          targetDate: targetDate.trim() || null,
          note: note.trim() || null,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setError(payload.error || "Failed to update goal.");
        setSaving(false);
        return;
      }

      setFeedback("Goal changes saved.");
      await onSaved();
    } catch {
      setError("Network error while updating goal.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setError(null);

    try {
      const res = await fetch(`/api/admin/life-os/goals/${goal.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(payload.error || "Failed to delete goal.");
        setDeleting(false);
        return;
      }
      await onSaved();
      onClose();
    } catch {
      setError("Network error while deleting goal.");
      setDeleting(false);
    }
  };

  const handleDecompose = async () => {
    setDecomposeLoading(true);
    setDecomposeMessage(null);
    setError(null);

    try {
      const res = await fetch(`/api/admin/life-os/goals/${goal.id}/decompose`, {
        method: "POST",
      });
      const payload = (await res.json().catch(() => ({}))) as {
        queued?: boolean;
        summary?: string;
        card?: string;
        error?: string;
      };
      if (payload.queued && payload.summary) {
        setDecomposeMessage(`Queued for approval: ${payload.summary}`);
      } else {
        setDecomposeMessage(
          payload.error || "Goal Architect could not queue a blueprint.",
        );
      }
    } catch {
      setDecomposeMessage("Could not reach Goal Architect endpoint.");
    } finally {
      setDecomposeLoading(false);
    }
  };

  const handleToggleDirectTask = async (
    taskId: string,
    currentlyCompleted: boolean,
  ) => {
    setTaskBusy(true);
    try {
      const res = await fetch(`/api/admin/life-os/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: currentlyCompleted ? "todo" : "completed",
        }),
      });
      if (res.ok) {
        await onSaved();
      }
    } finally {
      setTaskBusy(false);
    }
  };

  const handleAddDirectTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    setTaskBusy(true);
    try {
      const res = await fetch("/api/admin/life-os/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTaskTitle.trim(),
          status: "todo",
          priority: "medium",
          goalId: goal.id,
        }),
      });
      if (res.ok) {
        setNewTaskTitle("");
        await onSaved();
      }
    } finally {
      setTaskBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Rollup & Goal Architect Trigger */}
      <div className="rounded-xl border border-line bg-bg/60 p-4 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <GoalProgressRing
              progressPct={goal.progressPct}
              accentCssVar={areaTheme.cssVar}
              size="lg"
            />
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge className="text-[10px] font-mono uppercase border-gold/40 bg-gold/10 text-gold">
                  {GOAL_TYPE_LABELS[goal.goalType] ?? goal.goalType}
                </Badge>
                <Badge
                  className={cn("text-[10px] font-mono", driftBadge.classes)}
                >
                  {driftBadge.label}
                </Badge>
              </div>
              <p className="text-xs font-mono text-mute">
                Target Date:{" "}
                <span className="text-ink-soft">
                  {formatIstDate(goal.targetDate) ?? "No deadline set"}
                </span>
              </p>
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            onClick={handleDecompose}
            disabled={decomposeLoading}
            className="border-arc/40 bg-arc/10 text-arc hover:bg-arc/20 font-mono text-xs shrink-0"
          >
            <Sparkles className="size-3.5" aria-hidden="true" />
            {decomposeLoading ? "Checking..." : "Break Down with JARVIS"}
          </Button>
        </div>

        {decomposeMessage && (
          <div
            role="status"
            className="rounded-lg border border-arc/35 bg-arc/10 px-3 py-2 text-xs text-ink-soft"
          >
            <p className="font-mono text-[10px] uppercase tracking-wider text-arc mb-0.5">
              Goal Architect · Milestone 4
            </p>
            <p>{decomposeMessage}</p>
          </div>
        )}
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

      {/* Editable Goal Attributes */}
      <form
        id="goal-inspector-form"
        onSubmit={handleSave}
        className="space-y-3.5"
      >
        <div className="space-y-1">
          <label
            htmlFor="inspector-goal-title"
            className="block text-[10px] font-mono uppercase tracking-wider text-mute"
          >
            Title
          </label>
          <Input
            id="inspector-goal-title"
            name="title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="text-sm"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-horizon"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Horizon
            </label>
            <select
              id="inspector-goal-horizon"
              name="horizon"
              value={horizon}
              onChange={(e) => setHorizon(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
            >
              {GOAL_HORIZONS.map((h) => (
                <option key={h} value={h}>
                  {HORIZON_LABELS[h]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-type"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Type
            </label>
            <select
              id="inspector-goal-type"
              name="goalType"
              value={goalType}
              onChange={(e) => setGoalType(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
            >
              {GOAL_TYPES.map((t) => (
                <option key={t} value={t}>
                  {GOAL_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-status"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Status
            </label>
            <select
              id="inspector-goal-status"
              name="status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
            >
              {GOAL_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {GOAL_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-area"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Life Area
            </label>
            <select
              id="inspector-goal-area"
              name="areaId"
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
              htmlFor="inspector-goal-parent"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Parent Goal
            </label>
            <select
              id="inspector-goal-parent"
              name="parentGoalId"
              value={parentGoalId}
              onChange={(e) => setParentGoalId(e.target.value)}
              className="jarvis-select w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink"
            >
              <option value="">Top-Level (No Parent)</option>
              {eligibleParents.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-current"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Current
            </label>
            <Input
              id="inspector-goal-current"
              name="current"
              type="number"
              step="any"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              placeholder="0"
              className="text-xs font-mono"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-target"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Target
            </label>
            <Input
              id="inspector-goal-target"
              name="target"
              type="number"
              step="any"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="100"
              className="text-xs font-mono"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-unit"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Unit
            </label>
            <Input
              id="inspector-goal-unit"
              name="unit"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              placeholder="INR / %"
              className="text-xs font-mono"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="inspector-goal-deadline"
              className="block text-[10px] font-mono uppercase tracking-wider text-mute"
            >
              Deadline
            </label>
            <input
              id="inspector-goal-deadline"
              name="targetDate"
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="w-full h-10 rounded-md border border-line bg-surface px-2.5 text-xs font-mono text-ink focus-visible:outline-2 focus-visible:outline-gold"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="inspector-goal-note"
            className="block text-[10px] font-mono uppercase tracking-wider text-mute"
          >
            Notes &amp; Criteria
          </label>
          <Textarea
            id="inspector-goal-note"
            name="note"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Definition of done, constraints, or milestones..."
            className="text-xs min-h-20"
          />
        </div>
      </form>

      {/* Linked Workspace Projects */}
      <section className="space-y-2.5 pt-2 border-t border-line/70">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-ink-soft flex items-center gap-1.5">
            <FolderKanban className="size-3.5 text-gold" aria-hidden="true" />
            Linked Projects ({goal.projects.length})
          </h2>
          <Link
            href="/admin/workspace"
            className="inline-flex items-center gap-1 text-[11px] font-mono text-arc hover:underline"
          >
            Open Workspace{" "}
            <ArrowUpRight className="size-3" aria-hidden="true" />
          </Link>
        </div>

        {goal.projects.length === 0 ? (
          <p className="text-xs font-mono text-mute rounded-lg border border-dashed border-line px-3 py-2.5">
            No Workspace projects linked to this goal yet.
          </p>
        ) : (
          <div className="space-y-2">
            {goal.projects.map((proj) => (
              <div
                key={proj.id}
                className="rounded-lg border border-line bg-bg/50 px-3 py-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink truncate">
                    {proj.title}
                  </span>
                  <span className="text-[11px] font-mono text-mute tabular-nums shrink-0">
                    {proj.completedTaskCount}/{proj.taskCount} done ·{" "}
                    {proj.progressPct}%
                  </span>
                </div>
                <progress
                  className="jarvis-progress h-1.5"
                  value={proj.progressPct}
                  max={100}
                  aria-label={`${proj.title} completion`}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Direct Goal Tasks */}
      <section className="space-y-2.5 pt-2 border-t border-line/70">
        <h2 className="text-xs font-mono font-bold uppercase tracking-wider text-ink-soft">
          Direct Tasks ({goal.directTasks.length})
        </h2>

        <form onSubmit={handleAddDirectTask} className="flex gap-2">
          <label htmlFor="inspector-new-task" className="sr-only">
            Add direct task for this goal
          </label>
          <Input
            id="inspector-new-task"
            value={newTaskTitle}
            onChange={(e) => setNewTaskTitle(e.target.value)}
            placeholder="Add a direct task linked to this goal..."
            className="h-9 text-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={taskBusy || !newTaskTitle.trim()}
            className="h-9 px-3 text-xs font-mono shrink-0"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Add
          </Button>
        </form>

        {goal.directTasks.length === 0 ? (
          <p className="text-xs font-mono text-mute rounded-lg border border-dashed border-line px-3 py-2.5">
            No direct tasks attached to this goal.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {goal.directTasks.map((task) => {
              const done = task.status === "completed";
              return (
                <li
                  key={task.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/40 px-3 py-2"
                >
                  <button
                    type="button"
                    disabled={taskBusy}
                    onClick={() => handleToggleDirectTask(task.id, done)}
                    className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer focus-visible:outline-2 focus-visible:outline-gold rounded"
                    aria-label={
                      done
                        ? `Reopen task ${task.title}`
                        : `Complete task ${task.title}`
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
                      {task.title}
                    </span>
                  </button>
                  <span className="text-[10px] font-mono uppercase text-mute shrink-0">
                    {task.priority}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Footer Actions inside form scope */}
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
            Delete Goal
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
            form="goal-inspector-form"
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

export function GoalDetailDrawer({
  goal,
  areas,
  allGoals,
  open,
  onClose,
  onSaved,
}: GoalDetailDrawerProps) {
  return (
    <NativeOverlayDialog
      open={open}
      onClose={onClose}
      title={goal ? goal.title : "Goal Inspector"}
      eyebrow={
        goal
          ? `GOAL INSPECTOR · ${HORIZON_LABELS[goal.horizon] ?? goal.horizon}`
          : "LIFE OS"
      }
      variant="drawer"
    >
      {goal ? (
        <GoalInspectorBody
          key={goal.id}
          goal={goal}
          areas={areas}
          allGoals={allGoals}
          onClose={onClose}
          onSaved={onSaved}
        />
      ) : (
        <p className="text-sm text-mute">Select a goal to inspect details.</p>
      )}
    </NativeOverlayDialog>
  );
}
