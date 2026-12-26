import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import { parseLifeOsSearch, type LifeOsTab } from "@/lib/life-os-deep-link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import type {
  Area,
  FinanceBudget,
  FinanceEntry,
  Goal,
  Habit,
  Notification,
  Project,
  RecurringCommitment,
  Reminder,
  Schedule,
  Task,
} from "./life-os-model";

import { QueryClient, useQuery } from "@tanstack/react-query";
import { readRecords } from "./records";

type RecordsByName = {
  areas: Area;
  goals: Goal;
  projects: Project;
  habits: Habit;
  tasks: Task;
  budgets: FinanceBudget;
  entries: FinanceEntry;
  commitments: RecurringCommitment;
  schedules: Schedule;
  reminders: Reminder;
  notifications: Notification;
};
const paths = {
  areas: "areas",
  goals: "goals",
  projects: "projects",
  habits: "habits?active_only=false",
  tasks: "tasks",
  budgets: "finance/budgets",
  entries: "finance/entries?limit=50",
  commitments: "finance/commitments",
  schedules: "schedules",
  reminders: "reminders?limit=50",
  notifications: "notifications?limit=50",
} satisfies Record<keyof RecordsByName, string>;
type Resource = keyof RecordsByName;
function useRecords<K extends Resource>(client: QueryClient, name: K) {
  return useQuery(
    {
      queryKey: ["life-os", name],
      queryFn: ({ signal }) =>
        readRecords<RecordsByName[K]>(paths[name], signal),
      staleTime: 30000,
      retry: false,
      refetchOnMount: "always",
      refetchOnWindowFocus: true,
    },
    client,
  );
}

export function useLifeData() {
  // Scope private records to this mounted workspace, including across sign-out.
  const [client] = useState(() => new QueryClient());
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  useEffect(() => {
    const refetchVisible = () => {
      if (document.visibilityState === "visible") {
        void client.invalidateQueries({ queryKey: ["life-os"] });
      }
    };
    document.addEventListener("visibilitychange", refetchVisible);
    return () =>
      document.removeEventListener("visibilitychange", refetchVisible);
  }, [client]);
  const [taskFilter, setTaskFilter] = useState<
    "all" | "pending" | "overdue" | "completed"
  >("all");
  const searchParams = useSearchParams();
  const searchKey = searchParams.toString();
  const link = parseLifeOsSearch(searchKey);
  const [tabOverride, setTabOverride] = useState<LifeOsTab | null>(null);
  const [seenSearch, setSeenSearch] = useState(searchKey);
  if (seenSearch !== searchKey) {
    setSeenSearch(searchKey);
    setTabOverride(null);
  }
  const activeTab = tabOverride ?? link.tab ?? "tasks";
  const focusedRecordId = link.id;
  const setActiveTab = (tab: LifeOsTab) => setTabOverride(tab);

  const areasQuery = useRecords(client, "areas");
  const areas = areasQuery.data ?? [];
  const goalsQuery = useRecords(client, "goals");
  const goals = goalsQuery.data ?? [];
  const projectsQuery = useRecords(client, "projects");
  const projects = projectsQuery.data ?? [];
  const habitsQuery = useRecords(client, "habits");
  const habits = habitsQuery.data ?? [];
  const tasksQuery = useRecords(client, "tasks");
  const tasks = tasksQuery.data ?? [];
  const budgetsQuery = useRecords(client, "budgets");
  const budgets = budgetsQuery.data ?? [];
  const entriesQuery = useRecords(client, "entries");
  const entries = entriesQuery.data ?? [];
  const commitmentsQuery = useRecords(client, "commitments");
  const commitments = commitmentsQuery.data ?? [];
  const schedulesQuery = useRecords(client, "schedules");
  const schedules = schedulesQuery.data ?? [];
  const remindersQuery = useRecords(client, "reminders");
  const reminders = remindersQuery.data ?? [];
  const notificationsQuery = useRecords(client, "notifications");
  const notifications = notificationsQuery.data ?? [];

  const queries = [
    areasQuery,
    goalsQuery,
    projectsQuery,
    habitsQuery,
    tasksQuery,
    budgetsQuery,
    entriesQuery,
    commitmentsQuery,
    schedulesQuery,
    remindersQuery,
    notificationsQuery,
  ];
  const isLoading = queries.some((q) => q.isPending);
  const nowMs = Math.max(...queries.map((q) => q.dataUpdatedAt));
  const failed = queries.filter((q) => q.isError);
  const fetchData = async (...resources: Resource[]) => {
    await Promise.all(
      resources.map((name) =>
        client.invalidateQueries({ queryKey: ["life-os", name] }),
      ),
    );
  };
  return {
    setNotice,
    failedCount: failed.length,
    retryFailed: () => Promise.all(failed.map((q) => q.refetch())),
    fetchData,
    tasks,
    entries,
    habits,
    goals,
    projects,
    notice,
    activeTab,
    setActiveTab,
    focusedRecordId,
    areas,
    schedules,
    reminders,
    notifications,
    setTaskFilter,
    taskFilter,
    nowMs,
    isLoading,
    budgets,
    commitments,
  };
}
