/**
 * @file command-center.tsx
 * @description Main client-side container for the JARVIS Command Center (/admin/jarvis).
 *              Orchestrates the autonomous chat panel, live metric indicators, daily habit tracking,
 *              and domain-isolated task execution with synchronized state across all widgets.
 *
 * @responsibilities
 * - Render command center responsive grid layout (chat on left, metrics/habits/tasks on right).
 * - Maintain centralized state for habits, tasks, and finance metrics.
 * - Wire synchronization callbacks from autonomous tool executions in CommandChat.
 * - Provide direct navigation to /admin/jarvis/finance and /admin/brain.
 *
 * @dependencies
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
import { ArrowUpRight, Brain, CreditCard, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CommandChat } from "./command-chat";
import { HabitCard } from "./habit-card";
import { MetricBars } from "./metric-bars";
import { TaskCard } from "./task-card";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import type { TaskRecord, TodayTasksSummary } from "@/server/jarvis/task-repository";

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
  const [tasks, setTasks] = useState<TaskRecord[]>(initialData.tasksSummary.tasks);
  const [finance, setFinance] = useState<FinanceSummaryData>(initialData.finance);

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-display text-2xl font-bold uppercase tracking-wider text-ink">
              JARVIS Command Center
            </h1>
            <span className="flex items-center gap-1 rounded-full border border-arc/40 bg-arc/10 px-2 py-0.5 text-[10px] font-mono font-bold uppercase tracking-widest text-arc">
              <Sparkles className="size-3" /> Autonomous
            </span>
          </div>
          <p className="text-xs text-mute mt-1">
            4-hop autonomous tool orchestrator with real-time task management, habit streaks, and financial liquidation tracking.
          </p>
        </div>

        {/* Quick Nav Links */}
        <div className="flex items-center gap-2">
          <Link href="/admin/jarvis/finance">
            <Button
              variant="default"
              size="sm"
              className="border-line hover:border-gold/50 text-xs font-mono gap-1.5"
            >
              <CreditCard className="size-3.5 text-gold" />
              Finance & Career Pipeline
              <ArrowUpRight className="size-3 text-mute" />
            </Button>
          </Link>
          <Link href="/admin/brain">
            <Button
              variant="default"
              size="sm"
              className="border-line hover:border-arc/50 text-xs font-mono gap-1.5"
            >
              <Brain className="size-3.5 text-arc" />
              Brain & Memory
              <ArrowUpRight className="size-3 text-mute" />
            </Button>
          </Link>
        </div>
      </div>

      {/* Main Grid: Chat on Left, Metric Cards on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Autonomous Command Chat (7 cols on desktop) */}
        <div className="lg:col-span-7">
          <CommandChat
            initialMessages={initialData.messages}
            onHabitsUpdated={setHabits}
            onTasksUpdated={setTasks}
            onFinanceUpdated={setFinance}
          />
        </div>

        {/* Right: Operational Panels (5 cols on desktop) */}
        <div className="lg:col-span-5 space-y-6">
          {/* Target Progress & Schedule Badges */}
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
