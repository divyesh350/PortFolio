/**
 * @file today-snapshot.tsx
 * @description Collapsible Today Snapshot rail for JARVIS Center (goals, habits, tasks).
 */

"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ChevronDown, Check } from "lucide-react";
import { cn } from "@/lib/cn";
import { GoalProgressRing } from "@/components/admin/life-os/goal-progress-ring";
import {
  toggleHabitAction,
  toggleWorkspaceTaskCompleteAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";

export interface TodaySnapshotGoal {
  title: string;
  progressPct: number;
}

export interface TodaySnapshotTask {
  id: string;
  title: string;
  projectTitle: string | null;
}

interface TodaySnapshotProps {
  goals: TodaySnapshotGoal[];
  habits: HabitItemStatus[];
  tasks: TodaySnapshotTask[];
  onHabitsUpdated: (habits: HabitItemStatus[]) => void;
  onTaskCompleted?: (taskId: string) => void;
  className?: string;
}

export function TodaySnapshot({
  goals,
  habits,
  tasks,
  onHabitsUpdated,
  onTaskCompleted,
  className,
}: TodaySnapshotProps) {
  const [open, setOpen] = useState(true);
  const [isPending, startTransition] = useTransition();

  const topGoals = goals.slice(0, 3);
  const topTasks = tasks.filter((t) => t.title).slice(0, 3);

  const handleHabitTap = (habit: HabitItemStatus) => {
    const next = !habit.completedToday;
    onHabitsUpdated(
      habits.map((h) =>
        h.name === habit.name ? { ...h, completedToday: next } : h,
      ),
    );
    startTransition(async () => {
      const res = await toggleHabitAction(habit.name, next);
      if (res.success && res.habits) onHabitsUpdated(res.habits);
    });
  };

  const handleTaskComplete = (taskId: string) => {
    startTransition(async () => {
      const res = await toggleWorkspaceTaskCompleteAction(taskId, true);
      if (res.success) {
        onTaskCompleted?.(taskId);
      }
    });
  };

  return (
    <section
      data-testid="today-snapshot"
      className={cn(
        "rounded-xl border border-line bg-surface/80 overflow-hidden",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left hover:bg-bg/40 transition-colors focus-visible:outline-2 focus-visible:outline-arc"
        aria-expanded={open}
      >
        <div>
          <span className="text-[10px] font-mono uppercase tracking-wider text-mute">
            Today Snapshot
          </span>
          <p className="font-display text-sm font-bold text-ink">
            Goals · Habits · Tasks
          </p>
        </div>
        <ChevronDown
          className={cn(
            "size-4 text-mute transition-transform",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>

      {open && (
        <div className="border-t border-line/70 px-4 py-3 space-y-4">
          <SnapshotBlock
            title="Active goals"
            href="/admin/goals"
            empty="No active goals yet."
            isEmpty={topGoals.length === 0}
          >
            {topGoals.map((g) => (
              <SnapshotRow key={g.title} className="gap-2.5">
                <GoalProgressRing
                  progressPct={g.progressPct}
                  size="sm"
                  accentCssVar="var(--color-gold)"
                />
                <span className="text-xs font-medium text-ink line-clamp-2">
                  {g.title}
                </span>
              </SnapshotRow>
            ))}
          </SnapshotBlock>

          <SnapshotBlock
            title="Today's habits"
            href="/admin/habits"
            empty="No habits configured."
            isEmpty={habits.length === 0}
          >
            <div className="flex flex-wrap gap-1.5">
              {habits.slice(0, 8).map((h) => (
                <button
                  key={h.name}
                  type="button"
                  disabled={isPending}
                  onClick={() => handleHabitTap(h)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[10px] font-mono uppercase tracking-wide transition-colors",
                    h.completedToday
                      ? "border-arc/50 bg-arc/10 text-arc"
                      : "border-line bg-bg/50 text-mute hover:border-gold/40",
                  )}
                >
                  {h.completedToday ? "✓ " : ""}
                  {h.name}
                </button>
              ))}
            </div>
          </SnapshotBlock>

          <SnapshotBlock
            title="Open tasks"
            href="/admin/workspace"
            empty="No open tasks."
            isEmpty={topTasks.length === 0}
          >
            <ul className="space-y-2">
              {topTasks.map((t) => (
                <li key={t.id} className="flex items-start gap-2">
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => handleTaskComplete(t.id)}
                    className="mt-0.5 size-4 shrink-0 rounded border border-line flex items-center justify-center hover:border-arc focus-visible:outline-2 focus-visible:outline-arc"
                    aria-label={`Complete ${t.title}`}
                  >
                    <Check className="size-2.5 text-arc opacity-0 hover:opacity-100" />
                  </button>
                  <div className="min-w-0">
                    <p className="text-xs text-ink leading-snug truncate">
                      {t.title}
                    </p>
                    {t.projectTitle ? (
                      <p className="text-[10px] font-mono text-mute truncate">
                        {t.projectTitle}
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </SnapshotBlock>
        </div>
      )}
    </section>
  );
}

function SnapshotBlock({
  title,
  href,
  empty,
  isEmpty,
  children,
}: {
  title: string;
  href: string;
  empty: string;
  isEmpty: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-mono uppercase tracking-wider text-mute">
          {title}
        </span>
        <Link
          href={href}
          className="text-[10px] font-mono text-arc hover:underline"
        >
          Open →
        </Link>
      </div>
      {isEmpty ? <p className="text-[11px] text-mute">{empty}</p> : children}
    </div>
  );
}

function SnapshotRow({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={cn("flex items-center", className)}>{children}</div>;
}
