/**
 * @file command-center.tsx
 * @description Main client-side container for the JARVIS Command Center (/admin/jarvis).
 *              Orchestrates the streaming SSE chat workspace (with inline pending proposals
 *              and `<lg` telemetry swipe strip) alongside a desktop telemetry column (`lg+`).
 *
 * @responsibilities
 * - Render command deck layout (`lg:grid-cols-12`, chat primary column, desktop telemetry rail).
 * - Keep desktop loan, habit, and task cards mounted while Live Call drawer is active.
 * - Synchronize centralized state for habits, tasks, finance, goals, schedules, and proposals.
 * - Integrate standardized PageHeader.
 *
 * @dependencies
 * - src/components/admin/page-header.tsx
 * - src/components/admin/jarvis/command-chat.tsx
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
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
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
import type { WebReminderNotice } from "@/server/jarvis/web-reminder-inbox";
import { CommandChat } from "./command-chat";
import {
  TodaySnapshot,
  type TodaySnapshotCalendarEvent,
  type TodaySnapshotGoal,
  type TodaySnapshotTask,
} from "./today-snapshot";

export interface CommandCenterInitialData {
  tasksSummary: TodayTasksSummary;
  habits: HabitItemStatus[];
  finance: FinanceSummaryData;
  messages: ChatMessageRecord[];
  proposals: JarvisProposalRecord[];
  scheduleWindows: ScheduleWindowRecord[];
  goals: LifeGoalRecord[];
  webReminders?: WebReminderNotice[];
  lifeOsActiveGoals?: TodaySnapshotGoal[];
  workspaceOpenTasks?: TodaySnapshotTask[];
  googleCalendarConnected?: boolean;
  todayCalendarEvents?: TodaySnapshotCalendarEvent[];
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
  const [lifeOsGoals] = useState<TodaySnapshotGoal[]>(
    initialData.lifeOsActiveGoals ?? [],
  );
  const [workspaceTasks, setWorkspaceTasks] = useState<TodaySnapshotTask[]>(
    initialData.workspaceOpenTasks ?? [],
  );
  const [calendarEvents, setCalendarEvents] = useState<
    TodaySnapshotCalendarEvent[]
  >(initialData.todayCalendarEvents ?? []);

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
        description="Streaming transcript, inline approvals, and live command telemetry."
        actions={
          <div className="flex items-center gap-2">
            <Link href="/admin/finance">
              <Button
                variant="default"
                size="sm"
                className="rounded-lg border-line hover:border-amber/50 text-xs font-mono gap-1.5 focus-visible:outline-2 focus-visible:outline-arc"
              >
                <CreditCard
                  className="size-3.5 text-amber"
                  aria-hidden="true"
                />
                Finance
                <ArrowUpRight className="size-3 text-mute" aria-hidden="true" />
              </Button>
            </Link>
            <Link href="/admin/brain">
              <Button
                variant="default"
                size="sm"
                className="rounded-lg border-line hover:border-arc/50 text-xs font-mono gap-1.5 focus-visible:outline-2 focus-visible:outline-arc"
              >
                <Brain className="size-3.5 text-arc" aria-hidden="true" />
                Brain & Memory
                <ArrowUpRight className="size-3 text-mute" aria-hidden="true" />
              </Button>
            </Link>
          </div>
        }
      />

      {/* Main Grid: Streaming Chat + Inline Proposals on left, Desktop Telemetry Column on right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 flex flex-col">
          <CommandChat
            initialMessages={initialData.messages}
            initialWebReminders={initialData.webReminders ?? []}
            proposals={proposals}
            finance={finance}
            habits={habits}
            tasks={tasks}
            lifeOsGoals={lifeOsGoals}
            workspaceOpenTasks={workspaceTasks}
            onHabitsUpdated={setHabits}
            onTasksUpdated={setTasks}
            onWorkspaceTasksUpdated={setWorkspaceTasks}
            onFinanceUpdated={setFinance}
            onProposalsUpdated={setProposals}
            onProfileUpdated={handleProfileUpdated}
          />
        </div>

        {/* Right: Desktop Telemetry Cards (hidden below lg where MobileTelemetryStrip appears inside chat) */}
        <div
          data-testid="desktop-telemetry-column"
          className="hidden lg:block lg:col-span-4 space-y-3.5"
        >
          <TodaySnapshot
            goals={lifeOsGoals}
            habits={habits}
            tasks={workspaceTasks}
            googleCalendarConnected={
              initialData.googleCalendarConnected ?? false
            }
            calendarEvents={calendarEvents}
            onCalendarEventsUpdated={setCalendarEvents}
            onHabitsUpdated={setHabits}
            onTaskCompleted={(taskId) =>
              setWorkspaceTasks((prev) => prev.filter((t) => t.id !== taskId))
            }
          />
        </div>
      </div>
    </div>
  );
}
