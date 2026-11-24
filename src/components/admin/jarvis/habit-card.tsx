/**
 * @file habit-card.tsx
 * @description Interactive daily habit checkboxes (Gym, Study, Protein, Spoken English, Micro-confidence)
 *              with live streak tracking and instant server action synchronization.
 *
 * @responsibilities
 * - Render checkboxes for the 5 PRD canonical habits.
 * - Toggle completion state via toggleHabitAction.
 * - Display consecutive completion streak count for each habit.
 * - Provide immediate feedback to parent command center.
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

    // Optimistic update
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

  const getHabitHint = (name: string) => {
    switch (name) {
      case "Gym":
        return "Mon / Wed / Fri / Sat split";
      case "Study":
        return "9:15 PM – 11:15 PM Mon–Fri";
      case "Protein":
        return "Daily muscle recovery target";
      case "Spoken English":
        return "Daily active verbal fluency";
      case "Micro-confidence":
        return "Daily behavioral challenge";
      default:
        return "";
    }
  };

  return (
    <Card className="border-line p-4 space-y-3">
      <div className="flex items-center justify-between border-b border-line pb-2.5">
        <div>
          <h3 className="font-display text-lg font-bold uppercase text-ink">
            Daily Habit Protocol
          </h3>
          <p className="text-[11px] text-mute">
            {completedCount} of {habits.length} habits completed today
          </p>
        </div>
        <Badge
          className={
            completedCount === habits.length
              ? "border-arc/60 bg-arc/10 text-arc font-bold"
              : "border-line text-mute font-mono text-[11px]"
          }
        >
          {completedCount === habits.length
            ? "ALL COMPLETE 🚀"
            : `${completedCount}/${habits.length}`}
        </Badge>
      </div>

      <div className="space-y-2">
        {habits.map((habit) => (
          <div
            key={habit.name}
            onClick={() => !isPending && handleToggle(habit)}
            className={`flex items-center justify-between rounded-md border p-2.5 cursor-pointer transition-colors ${
              habit.completedToday
                ? "border-arc/40 bg-arc/5 hover:bg-arc/10"
                : "border-line bg-surface/40 hover:bg-surface/80"
            }`}
          >
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={habit.completedToday}
                onChange={() => {}} // handled by parent div
                className="h-4 w-4 rounded border-line accent-gold cursor-pointer"
              />
              <div>
                <p
                  className={`text-sm font-semibold leading-none ${
                    habit.completedToday
                      ? "text-ink line-through opacity-80"
                      : "text-ink"
                  }`}
                >
                  {habit.name}
                </p>
                <p className="text-[10px] text-mute font-mono mt-0.5">
                  {getHabitHint(habit.name)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {habit.streak > 0 && (
                <span className="text-[11px] font-mono text-gold font-bold">
                  🔥 {habit.streak}d
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
