/**
 * @file command-center.tsx
 * @description Main client-side container for the JARVIS Command Center (/admin/jarvis).
 *              Orchestrates the full-height autonomous chat panel alongside a narrow
 *              instrument column containing debt progress, daily habits, and sprint tasks.
 *
 * @responsibilities
 * - Render command deck layout (full-height chat in primary column, narrow instrument column on right).
 * - Maintain centralized state for habits, tasks, and finance metrics.
 * - Wire synchronization callbacks from autonomous tool executions in CommandChat.
 * - Integrate standardized PageHeader.
 *
 * @dependencies
 * - src/components/admin/page-header.tsx: Standard page header
 * - src/components/admin/jarvis/command-chat.tsx: Autonomous tool-calling chat
 * - src/components/admin/jarvis/metric-bars.tsx: Debt payoff and schedule trackers
 * - src/components/admin/jarvis/habit-card.tsx: Daily habit checklist & streaks
 * - src/components/admin/jarvis/task-card.tsx: Project domain tasks & quick add
 * - src/components/ui/button.tsx: Button UI
 * - next/link: Client routing
 *
 * @usedBy
 * - src/app/admin/(dashboard)/jarvis/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Brain, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/admin/page-header";
import { CommandChat } from "./command-chat";
import { HabitCard } from "./habit-card";
import { MetricBars } from "./metric-bars";
import { TaskCard } from "./task-card";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import type {
  TaskRecord,
  TodayTasksSummary,
} from "@/server/jarvis/task-repository";

export interface CommandCenterInitialData {
  tasksSummary: TodayTasksSummary;
  habits: HabitItemStatus[];
  finance: FinanceSummaryData;
  messages: ChatMessageRecord[];
}

interface CommandCenterProps {
  initialData: CommandCenterInitialData;
}

export function CommandCenter({ initialData }: CommandCenterProps) {
  const [habits, setHabits] = useState<HabitItemStatus[]>(initialData.habits);
  const [tasks, setTasks] = useState<TaskRecord[]>(
    initialData.tasksSummary.tasks,
  );
  const [finance, setFinance] = useState<FinanceSummaryData>(
    initialData.finance,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Center"
        description="Autonomous co-pilot orchestrating real-time task management, habit streaks, and financial liquidation tracking."
        actions={
          <div className="flex items-center gap-2">
            <Link href="/admin/jarvis/finance">
              <Button
                variant="default"
                size="sm"
                className="border-line hover:border-gold/50 text-xs font-mono gap-1.5 focus-visible:outline-2 focus-visible:outline-gold"
              >
                <CreditCard className="size-3.5 text-gold" />
                Finance & Pipeline
                <ArrowUpRight className="size-3 text-mute" />
              </Button>
            </Link>
            <Link href="/admin/brain">
              <Button
                variant="default"
                size="sm"
                className="border-line hover:border-arc/50 text-xs font-mono gap-1.5 focus-visible:outline-2 focus-visible:outline-gold"
              >
                <Brain className="size-3.5 text-arc" />
                Brain & Memory
                <ArrowUpRight className="size-3 text-mute" />
              </Button>
            </Link>
          </div>
        }
      />

      {/* Main Grid: Full-height Chat as primary column, narrow instrument column on right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Autonomous Command Chat (8 cols on desktop, full height) */}
        <div className="lg:col-span-8 flex flex-col">
          <CommandChat
            initialMessages={initialData.messages}
            onHabitsUpdated={setHabits}
            onTasksUpdated={setTasks}
            onFinanceUpdated={setFinance}
          />
        </div>

        {/* Right: Narrow Instrument Column (4 cols on desktop) */}
        <div className="lg:col-span-4 space-y-6">
          {/* Target Progress & Schedule Badges (debt bar) */}
          <MetricBars finance={finance} />

          {/* Daily Habit Compliance Checklist */}
          <HabitCard habits={habits} onHabitsUpdated={setHabits} />

          {/* Domain-Isolated Tasks */}
          <TaskCard tasks={tasks} onTasksUpdated={setTasks} />
        </div>
      </div>
    </div>
  );
}
