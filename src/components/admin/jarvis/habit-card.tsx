/**
 * @file habit-card.tsx
 * @description Interactive daily habit checkboxes driven by user-defined HabitDefinition rows
 *              with live streak tracking and server action synchronization.
 *
 * @responsibilities
 * - Render checkboxes strictly for habits defined by the user in HabitDefinition.
 * - Display an explicit empty state when no habits have been configured yet.
 * - Toggle completion state via toggleHabitAction.
 * - Display consecutive completion streak count for each habit.
 *
 * @dependencies
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/badge.tsx: Badge UI
 * - src/server/actions/jarvis-phase2.actions.ts: toggleHabitAction
 * - src/server/jarvis/habit-repository.ts: HabitItemStatus contract
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { toggleHabitAction } from "@/server/actions/jarvis-phase2.actions";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";

interface HabitCardProps {
  habits: HabitItemStatus[];
  onHabitsUpdated: (updatedHabits: HabitItemStatus[]) => void;
}

export function HabitCard({ habits, onHabitsUpdated }: HabitCardProps) {
  const [isPending, startTransition] = useTransition();

  const handleToggle = (habit: HabitItemStatus) => {
    const nextCompleted = !habit.completedToday;

    const updated = habits.map((h) =>
      h.name === habit.name ? { ...h, completedToday: nextCompleted } : h,
    );
    onHabitsUpdated(updated);

    startTransition(async () => {
      const res = await toggleHabitAction(habit.name, nextCompleted);
      if (res.success && res.habits) {
        onHabitsUpdated(res.habits);
      }
    });
  };

  const completedCount = habits.filter((h) => h.completedToday).length;
  const allCompleted = habits.length > 0 && completedCount === habits.length;

  return (
    <Card className="border-line p-4 space-y-3">
      <div className="flex items-center justify-between border-b border-line pb-2.5">
        <div>
          <h3 className="font-display text-lg font-bold uppercase text-ink">
            Daily Habits
          </h3>
          <p className="text-[11px] text-mute">
            {habits.length === 0
              ? "No habits configured yet"
              : `${completedCount} of ${habits.length} completed today`}
          </p>
        </div>
        <Badge
          className={
            allCompleted
              ? "border-arc/60 bg-arc/10 text-arc font-bold"
              : "border-line text-mute font-mono text-[11px]"
          }
        >
          {habits.length === 0
            ? "Unset"
            : allCompleted
              ? "ALL COMPLETE"
              : `${completedCount}/${habits.length}`}
        </Badge>
      </div>

      {habits.length === 0 ? (
        <p className="py-4 text-center text-xs font-mono text-mute">
          Tell JARVIS in chat which habits you want to track and they will
          appear here.
        </p>
      ) : (
        <div className="space-y-2">
          {habits.map((habit) => {
            const checkboxId = `habit-check-${habit.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
            return (
              <label
                key={habit.name}
                htmlFor={checkboxId}
                className={`flex items-center justify-between rounded-md border p-2.5 cursor-pointer transition-colors ${
                  habit.completedToday
                    ? "border-arc/40 bg-arc/5 hover:bg-arc/10"
                    : "border-line bg-surface/40 hover:bg-surface/80"
                }`}
              >
                <div className="flex items-center gap-3">
                  <input
                    id={checkboxId}
                    type="checkbox"
                    checked={habit.completedToday}
                    disabled={isPending}
                    onChange={() => handleToggle(habit)}
                    className="h-4 w-4 rounded border-line accent-gold cursor-pointer"
                  />
                  <div>
                    <span
                      className={`block text-sm font-semibold leading-none ${
                        habit.completedToday
                          ? "text-ink line-through opacity-80"
                          : "text-ink"
                      }`}
                    >
                      {habit.name}
                    </span>
                    {habit.description && (
                      <span className="block text-[10px] text-mute font-mono mt-0.5">
                        {habit.description}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {habit.streak > 0 && (
                    <span className="text-[11px] font-mono text-gold font-bold">
                      🔥 {habit.streak}d
                    </span>
                  )}
                </div>
              </label>
            );
          })}
        </div>
      )}
    </Card>
  );
}
