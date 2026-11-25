/**
 * @file command-center.tsx
 * @description Main client-side container for the JARVIS Command Center (/admin/jarvis).
 *              Orchestrates the autonomous chat panel, pending proposal queue under chat,
 *              and a narrow instrument column with stored targets, daily habits, and tasks.
 *
 * @responsibilities
 * - Render command deck layout (chat + proposal queue in primary column, instrument column on right).
 * - Maintain centralized state for habits, tasks, finance, goals, schedules, and proposals.
 * - Wire synchronization callbacks across CommandChat, ProposalQueue, and sibling panels.
 * - Integrate standardized PageHeader.
 *
 * @dependencies
 * - src/components/admin/page-header.tsx
 * - src/components/admin/jarvis/command-chat.tsx
 * - src/components/admin/jarvis/proposal-queue.tsx
 * - src/components/admin/jarvis/metric-bars.tsx
 * - src/components/admin/jarvis/habit-card.tsx
 * - src/components/admin/jarvis/task-card.tsx
 * - src/components/ui/button.tsx
 * - next/link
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
import { ProposalQueue } from "./proposal-queue";
import { TaskCard } from "./task-card";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import type {
  LifeGoalRecord,
  ScheduleWindowRecord,
} from "@/server/jarvis/profile-repository";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import type {
  TaskRecord,
  TodayTasksSummary,
} from "@/server/jarvis/task-repository";

export interface CommandCenterInitialData {
  tasksSummary: TodayTasksSummary;
  habits: HabitItemStatus[];
  finance: FinanceSummaryData;
  messages: ChatMessageRecord[];
  proposals: JarvisProposalRecord[];
  scheduleWindows: ScheduleWindowRecord[];
  goals: LifeGoalRecord[];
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
  const [proposals, setProposals] = useState<JarvisProposalRecord[]>(
    initialData.proposals,
  );
  const [scheduleWindows, setScheduleWindows] = useState<
    ScheduleWindowRecord[]
  >(initialData.scheduleWindows);
  const [goals, setGoals] = useState<LifeGoalRecord[]>(initialData.goals);

  const handleProfileUpdated = (
    nextGoals: LifeGoalRecord[],
    nextScheduleWindows: ScheduleWindowRecord[],
  ) => {
    setGoals(nextGoals);
    setScheduleWindows(nextScheduleWindows);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Center"
        description="Autonomous co-pilot orchestrating tasks, user-defined habits, gated financial actions, and stored life targets."
        actions={
          <div className="flex items-center gap-2">
            <Link href="/admin/jarvis/finance">
              <Button
                variant="default"
                size="sm"
                className="border-line hover:border-gold/50 text-xs font-mono gap-1.5 focus-visible:outline-2 focus-visible:outline-gold"
              >
                <CreditCard className="size-3.5 text-gold" aria-hidden="true" />
                Finance & Pipeline
                <ArrowUpRight className="size-3 text-mute" aria-hidden="true" />
              </Button>
            </Link>
            <Link href="/admin/brain">
              <Button
                variant="default"
                size="sm"
                className="border-line hover:border-arc/50 text-xs font-mono gap-1.5 focus-visible:outline-2 focus-visible:outline-gold"
              >
                <Brain className="size-3.5 text-arc" aria-hidden="true" />
                Brain & Memory
                <ArrowUpRight className="size-3 text-mute" aria-hidden="true" />
              </Button>
            </Link>
          </div>
        }
      />

      {/* Main Grid: Chat + Approval Queue as primary column, narrow instrument column on right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 flex flex-col space-y-5">
          <CommandChat
            initialMessages={initialData.messages}
            onHabitsUpdated={setHabits}
            onTasksUpdated={setTasks}
            onFinanceUpdated={setFinance}
            onProposalsUpdated={setProposals}
            onProfileUpdated={handleProfileUpdated}
          />

          <ProposalQueue
            proposals={proposals}
            onProposalsUpdated={setProposals}
            onTasksUpdated={setTasks}
            onHabitsUpdated={setHabits}
            onFinanceUpdated={setFinance}
            onProfileUpdated={handleProfileUpdated}
          />
        </div>

        {/* Right: Narrow Instrument Column (4 cols on desktop) */}
        <div className="lg:col-span-4 space-y-6">
          <MetricBars
            finance={finance}
            scheduleWindows={scheduleWindows}
            goals={goals}
          />

          <HabitCard habits={habits} onHabitsUpdated={setHabits} />

          <TaskCard tasks={tasks} onTasksUpdated={setTasks} />
        </div>
      </div>
    </div>
  );
}
