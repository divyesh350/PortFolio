/**
 * @file mobile-telemetry-strip.tsx
 * @description Mobile Today Snapshot wrapper (replaces legacy loan/habit/task carousel).
 */

"use client";

import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import {
  TodaySnapshot,
  type TodaySnapshotGoal,
  type TodaySnapshotTask,
} from "./today-snapshot";

interface MobileTelemetryStripProps {
  goals: TodaySnapshotGoal[];
  habits: HabitItemStatus[];
  tasks: TodaySnapshotTask[];
  onHabitsUpdated?: (habits: HabitItemStatus[]) => void;
  onTaskCompleted?: (taskId: string) => void;
}

export function MobileTelemetryStrip({
  goals,
  habits,
  tasks,
  onHabitsUpdated,
  onTaskCompleted,
}: MobileTelemetryStripProps) {
  return (
    <TodaySnapshot
      className="lg:hidden"
      goals={goals}
      habits={habits}
      tasks={tasks}
      onHabitsUpdated={onHabitsUpdated ?? (() => {})}
      onTaskCompleted={onTaskCompleted}
    />
  );
}
