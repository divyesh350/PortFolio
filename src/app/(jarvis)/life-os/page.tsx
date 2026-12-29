"use client";
import { Suspense } from "react";
import { PageHeader } from "@/components/jarvis/spatial/workspace-page-header";
import {
  JarvisPageShell,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { StatStrip } from "@/components/ui/stat-strip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import TasksPanel from "@/components/jarvis/life-os/tasks-panel";
import { useLifeOsWorkspace } from "@/components/jarvis/life-os/use-life-os-workspace";
import { PanelLoading } from "@/components/ui/tabs";
import dynamic from "next/dynamic";
const AreasPanel = dynamic(
  () => import("@/components/jarvis/life-os/areas-panel"),
  {
    loading: PanelLoading,
  },
);
const GoalsPanel = dynamic(
  () => import("@/components/jarvis/life-os/goals-panel"),
  {
    loading: PanelLoading,
  },
);
const ProjectsPanel = dynamic(
  () => import("@/components/jarvis/life-os/projects-panel"),
  {
    loading: PanelLoading,
  },
);
const HabitsPanel = dynamic(
  () => import("@/components/jarvis/life-os/habits-panel"),
  {
    loading: PanelLoading,
  },
);
const FinancePanel = dynamic(
  () => import("@/components/jarvis/life-os/finance-panel"),
  {
    loading: PanelLoading,
  },
);
const SchedulesPanel = dynamic(
  () => import("@/components/jarvis/life-os/schedules-panel"),
  {
    loading: PanelLoading,
  },
);
const RemindersPanel = dynamic(
  () => import("@/components/jarvis/life-os/reminders-panel"),
  {
    loading: PanelLoading,
  },
);
const NotificationsPanel = dynamic(
  () => import("@/components/jarvis/life-os/notifications-panel"),
  {
    loading: PanelLoading,
  },
);
export default function LifeOsPage() {
  return (
    <Suspense fallback={<PanelLoading />}>
      <LifeOsPageInner />
    </Suspense>
  );
}

function LifeOsPageInner() {
  const workspace = useLifeOsWorkspace();
  const {
    notice,
    setNotice,
    stats,
    activeTab,
    setActiveTab,
    areas,
    goals,
    projects,
    tasks,
    habits,
    entries,
    budgets,
    commitments,
    schedules,
    reminders,
    notifications,
  } = workspace;
  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Life OS"
        title="Operations & Finance"
        description="Manage areas, goals, projects, tasks, habits, finance, schedules, reminders, and notifications."
      />

      {workspace.failedCount > 0 && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-cd-line bg-cd-surface px-4 py-2 text-sm"
        >
          <span>Some records could not load. Totals may be incomplete.</span>
          <button
            className="min-h-11 shrink-0 underline"
            onClick={() => void workspace.retryFailed()}
          >
            Retry
          </button>
        </div>
      )}
      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <StatStrip items={stats} className="mb-6" />

      <Tabs
        value={activeTab}
        onValueChange={(v) =>
          setActiveTab(
            v as
              | "tasks"
              | "habits"
              | "goals"
              | "projects"
              | "finance"
              | "areas"
              | "schedules"
              | "reminders"
              | "notifications",
          )
        }
      >
        <TabsList className="mb-6">
          <TabsTrigger value="areas">Areas ({areas.length})</TabsTrigger>
          <TabsTrigger value="goals">Goals ({goals.length})</TabsTrigger>
          <TabsTrigger value="projects">
            Projects ({projects.length})
          </TabsTrigger>
          <TabsTrigger value="tasks">Tasks ({tasks.length})</TabsTrigger>
          <TabsTrigger value="habits">Habits ({habits.length})</TabsTrigger>
          <TabsTrigger value="finance">
            Finance · {entries.length} transactions · {budgets.length} budgets ·{" "}
            {commitments.length} commitments · Planning stays off-ledger
          </TabsTrigger>
          <TabsTrigger value="schedules">
            Schedules ({schedules.length})
          </TabsTrigger>
          <TabsTrigger value="reminders">
            Reminders ({reminders.length})
          </TabsTrigger>
          <TabsTrigger value="notifications">
            Notifications ({notifications.length})
          </TabsTrigger>
        </TabsList>

        {/* Areas */}
        <TabsContent value="areas">
          <AreasPanel {...workspace} />
        </TabsContent>

        {/* Goals */}
        <TabsContent value="goals">
          <GoalsPanel {...workspace} />
        </TabsContent>

        {/* Projects */}
        <TabsContent value="projects">
          <ProjectsPanel {...workspace} />
        </TabsContent>

        {/* Tasks */}
        <TabsContent value="tasks">
          <TasksPanel {...workspace} />
        </TabsContent>

        {/* Habits */}
        <TabsContent value="habits">
          <HabitsPanel {...workspace} />
        </TabsContent>

        {/* Finance */}
        <TabsContent value="finance">
          <FinancePanel {...workspace} />
        </TabsContent>

        {/* Schedules */}
        <TabsContent value="schedules">
          <SchedulesPanel {...workspace} />
        </TabsContent>

        {/* Reminders */}
        <TabsContent value="reminders">
          <RemindersPanel {...workspace} />
        </TabsContent>

        {/* Notifications */}
        <TabsContent value="notifications">
          <NotificationsPanel {...workspace} />
        </TabsContent>
      </Tabs>
    </JarvisPageShell>
  );
}
