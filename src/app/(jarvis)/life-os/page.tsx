/**
 * @file page.tsx
 * @description JARVIS Life OS Dashboard — interactive monochrome workspace for
 *              Areas, Goals, Projects, Tasks, Habits, Finance, Schedules, Reminders, Notifications.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Check,
  CheckCircle2,
  Circle,
  Plus,
  Trash2,
  Wallet,
  RotateCcw,
  Archive,
  ExternalLink,
} from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ProgressLine } from "@/components/ui/progress-line";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { formatIstDate } from "@/lib/ist-format";

interface Area {
  id: string;
  slug: string;
  name: string;
  icon: string;
  colorToken: string;
  description?: string | null;
  sortOrder: number;
  isArchived: boolean;
}

interface Goal {
  id: string;
  title: string;
  kind: string;
  target: number | null;
  current: number | null;
  unit?: string | null;
  note?: string | null;
  horizon: string;
  goalType: string;
  status: string;
  targetDate?: string | null;
  areaId?: string | null;
  parentGoalId?: string | null;
  progressPct?: number;
  driftDays?: number | null;
  area?: string | null;
}

interface Project {
  id: string;
  title: string;
  summary?: string | null;
  status: string;
  priority: string;
  targetDate?: string | null;
  areaId?: string | null;
  goalId?: string | null;
}

interface Habit {
  id: string;
  name: string;
  description?: string | null;
  targetDays: number;
  cadence: string;
  scheduledDays: string[];
  targetPerWeek: number;
  areaId?: string | null;
  goalId?: string | null;
  isActive: boolean;
  sortOrder: number;
}

interface Task {
  id: string;
  title: string;
  description?: string | null;
  status: string;
  priority: string;
  projectTag: string;
  dueDate?: string | null;
  estimatedMinutes?: number | null;
  workspaceProjectId?: string | null;
  goalId?: string | null;
  subtasks?: Array<{
    id: string;
    title: string;
    isCompleted: boolean;
    sortOrder: number;
  }>;
}

interface FinanceBudget {
  id: string;
  category: string;
  monthlyLimitPaise: number;
  isActive: boolean;
}

interface FinanceEntry {
  id: string;
  amount: number;
  amountPaise: number;
  type: string;
  category: string;
  description: string;
  date: string;
  voidedAt?: string | null;
  voidReason?: string | null;
}

interface RecurringCommitment {
  id: string;
  title: string;
  category: string;
  amountPaise: number;
  dayOfMonth: number;
  isActive: boolean;
  note?: string | null;
}

interface Schedule {
  id: string;
  name: string;
  kind: string;
  weekdays: string[];
  startTime: string;
  endTime?: string | null;
  isActive: boolean;
  isPaused: boolean;
  voiceBriefing: boolean;
  rationale?: string | null;
  skillSlug?: string | null;
  skillEffort?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: string | null;
}

interface Reminder {
  id: string;
  title: string;
  message?: string | null;
  dueAt: string;
  recurrence: string;
  isCompleted: boolean;
  isPaused: boolean;
  rationale?: string | null;
  category: string;
  relatedTaskId?: string | null;
  relatedHabitName?: string | null;
  lastDispatchedAt?: string | null;
}

interface Notification {
  id: string;
  dedupeKey: string;
  kind: string;
  title: string;
  body: string;
  priority: string;
  actionHref?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  aiGenerated: boolean;
  webReadAt?: string | null;
  webDismissedAt?: string | null;
  telegramSentAt?: string | null;
  telegramError?: string | null;
  metadataJson?: Record<string, unknown> | null;
}

const WEEKDAY_OPTIONS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const KIND_OPTIONS = ["personal", "career", "health", "finance", "learning"];
const HORIZON_OPTIONS = ["short", "mid", "long"];
const GOAL_TYPE_OPTIONS = ["numeric", "milestone"];
const PROJECT_STATUS_OPTIONS = ["active", "on_hold", "completed", "archived"];
const PRIORITY_OPTIONS = ["low", "medium", "high"];
const CADENCE_OPTIONS = ["daily", "weekly", "custom"];
const SCHEDULE_KIND_OPTIONS = ["briefing", "skill", "review"];
const REMINDER_RECURRENCE_OPTIONS = ["once", "daily", "weekly", "monthly"];
const ENTRY_TYPE_OPTIONS = ["expense", "income"];
const ENTRY_CATEGORY_OPTIONS = [
  "food",
  "transport",
  "shopping",
  "health",
  "education",
  "entertainment",
  "general",
];
const ICON_OPTIONS = [
  "compass",
  "heart",
  "briefcase",
  "book-open",
  "dollar-sign",
  "brain",
  "target",
  "home",
];
const COLOR_OPTIONS = ["gold", "red", "blue", "green", "purple", "orange"];

export default function LifeOsPage() {
  const [areas, setAreas] = useState<Area[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [budgets, setBudgets] = useState<FinanceBudget[]>([]);
  const [entries, setEntries] = useState<FinanceEntry[]>([]);
  const [commitments, setCommitments] = useState<RecurringCommitment[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [nowMs, setNowMs] = useState(0);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [taskFilter, setTaskFilter] = useState<
    "all" | "pending" | "overdue" | "completed"
  >("all");
  const [activeTab, setActiveTab] = useState<
    | "tasks"
    | "habits"
    | "goals"
    | "projects"
    | "finance"
    | "areas"
    | "schedules"
    | "reminders"
    | "notifications"
  >("tasks");

  // Quick-add form states
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDescription, setNewTaskDescription] = useState("");
  const [newTaskDueDate, setNewTaskDueDate] = useState("");
  const [newTaskProject, setNewTaskProject] = useState("");
  const [newTaskGoal, setNewTaskGoal] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState("medium");
  const [newHabitName, setNewHabitName] = useState("");
  const [newHabitDescription, setNewHabitDescription] = useState("");
  const [newHabitCadence, setNewHabitCadence] = useState("daily");
  const [newHabitTargetDays, setNewHabitTargetDays] = useState("7");
  const [newHabitTargetPerWeek, setNewHabitTargetPerWeek] = useState("7");
  const [newGoalTitle, setNewGoalTitle] = useState("");
  const [newGoalTarget, setNewGoalTarget] = useState("10");
  const [newGoalKind, setNewGoalKind] = useState("personal");
  const [newGoalHorizon, setNewGoalHorizon] = useState("short");
  const [newGoalType, setNewGoalType] = useState("numeric");
  const [newGoalUnit, setNewGoalUnit] = useState("");
  const [newGoalArea, setNewGoalArea] = useState("");
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [newProjectSummary, setNewProjectSummary] = useState("");
  const [newProjectStatus, setNewProjectStatus] = useState("active");
  const [newProjectPriority, setNewProjectPriority] = useState("medium");
  const [newProjectArea, setNewProjectArea] = useState("");
  const [newProjectGoal, setNewProjectGoal] = useState("");
  const [newEntryDesc, setNewEntryDesc] = useState("");
  const [newEntryRupees, setNewEntryRupees] = useState("");
  const [newEntryCategory, setNewEntryCategory] = useState("general");
  const [newEntryType, setNewEntryType] = useState("expense");
  const [newAreaSlug, setNewAreaSlug] = useState("");
  const [newAreaName, setNewAreaName] = useState("");
  const [newAreaIcon, setNewAreaIcon] = useState("compass");
  const [newAreaColor, setNewAreaColor] = useState("gold");
  const [newAreaDescription, setNewAreaDescription] = useState("");
  const [newScheduleName, setNewScheduleName] = useState("");
  const [newScheduleKind, setNewScheduleKind] = useState("briefing");
  const [newScheduleWeekdays, setNewScheduleWeekdays] = useState<string[]>([]);
  const [newScheduleStartTime, setNewScheduleStartTime] = useState("08:30");
  const [newScheduleVoiceBriefing, setNewScheduleVoiceBriefing] =
    useState(false);
  const [newScheduleSkill, setNewScheduleSkill] = useState("");
  const [newReminderTitle, setNewReminderTitle] = useState("");
  const [newReminderMessage, setNewReminderMessage] = useState("");
  const [newReminderDueAt, setNewReminderDueAt] = useState("");
  const [newReminderRecurrence, setNewReminderRecurrence] = useState("once");

  const fetchData = useCallback(async () => {
    try {
      const [
        aRes,
        gtRes,
        gRes,
        pRes,
        hRes,
        tRes,
        bRes,
        eRes,
        cRes,
        sRes,
        rRes,
        nRes,
      ] = await Promise.all([
        fetch("/api/life-os/areas", { cache: "no-store" }),
        fetch("/api/life-os/goals/tree", { cache: "no-store" }),
        fetch("/api/life-os/goals", { cache: "no-store" }),
        fetch("/api/life-os/projects", { cache: "no-store" }),
        fetch("/api/life-os/habits", { cache: "no-store" }),
        fetch("/api/life-os/tasks", { cache: "no-store" }),
        fetch("/api/life-os/finance/budgets", { cache: "no-store" }),
        fetch("/api/life-os/finance/entries?limit=50", { cache: "no-store" }),
        fetch("/api/life-os/finance/commitments", { cache: "no-store" }),
        fetch("/api/life-os/schedules", { cache: "no-store" }),
        fetch("/api/life-os/reminders?limit=50", { cache: "no-store" }),
        fetch("/api/life-os/notifications?limit=50", { cache: "no-store" }),
      ]);
      setNowMs(Date.now());
      if (aRes.ok) setAreas((await aRes.json()) as Area[]);
      if (gtRes.ok) {
        const treeData = (await gtRes.json()) as { flatGoals?: Goal[] };
        if (Array.isArray(treeData.flatGoals)) {
          setGoals(treeData.flatGoals);
        } else if (gRes.ok) {
          setGoals((await gRes.json()) as Goal[]);
        }
      } else if (gRes.ok) {
        setGoals((await gRes.json()) as Goal[]);
      }
      if (pRes.ok) setProjects((await pRes.json()) as Project[]);
      if (hRes.ok) setHabits((await hRes.json()) as Habit[]);
      if (tRes.ok) setTasks((await tRes.json()) as Task[]);
      if (bRes.ok) setBudgets((await bRes.json()) as FinanceBudget[]);
      if (eRes.ok) setEntries((await eRes.json()) as FinanceEntry[]);
      if (cRes.ok) setCommitments((await cRes.json()) as RecurringCommitment[]);
      if (sRes.ok) setSchedules((await sRes.json()) as Schedule[]);
      if (rRes.ok) setReminders((await rRes.json()) as Reminder[]);
      if (nRes.ok) setNotifications((await nRes.json()) as Notification[]);
    } catch {
      setNotice({ tone: "bad", text: "Failed to load Life OS records." });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
  }, [fetchData]);

  // ==================== CRUD Operations ====================

  // --- Areas ---
  const createArea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAreaSlug.trim() || !newAreaName.trim()) return;
    const res = await fetch("/api/life-os/areas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: newAreaSlug.trim(),
        name: newAreaName.trim(),
        icon: newAreaIcon,
        colorToken: newAreaColor,
        description: newAreaDescription.trim() || undefined,
      }),
    });
    if (res.ok) {
      setNewAreaSlug("");
      setNewAreaName("");
      setNewAreaDescription("");
      setNotice({ tone: "ok", text: "Area created." });
      await fetchData();
    } else {
      setNotice({ tone: "bad", text: "Failed to create area." });
    }
  };

  const updateArea = async (
    area: Area,
    field: keyof Area,
    value: string | number | boolean,
  ) => {
    const res = await fetch(`/api/life-os/areas/${area.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  const deleteArea = async (id: string) => {
    const res = await fetch(`/api/life-os/areas/${id}`, { method: "DELETE" });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Area deleted." });
      await fetchData();
    }
  };

  // --- Goals ---
  const createGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGoalTitle.trim()) return;
    const target = Number(newGoalTarget) || 10;
    const res = await fetch("/api/life-os/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newGoalTitle.trim(),
        kind: newGoalKind,
        target,
        current: 0,
        unit: newGoalUnit || undefined,
        horizon: newGoalHorizon,
        goalType: newGoalType,
        areaId: newGoalArea || undefined,
      }),
    });
    if (res.ok) {
      setNewGoalTitle("");
      setNewGoalTarget("10");
      setNewGoalUnit("");
      setNotice({ tone: "ok", text: "Goal added." });
      await fetchData();
    }
  };

  const updateGoal = async (
    goal: Goal,
    field: keyof Goal,
    value: string | number | boolean | null,
  ) => {
    const res = await fetch(`/api/life-os/goals/${goal.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  const deleteGoal = async (id: string) => {
    const res = await fetch(`/api/life-os/goals/${id}`, { method: "DELETE" });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Goal deleted." });
      await fetchData();
    }
  };

  const stepGoalProgress = async (goal: Goal) => {
    const current = (goal.current ?? 0) + 1;
    await updateGoal(goal, "current", current);
    if (goal.target && current >= goal.target) {
      await updateGoal(goal, "status", "completed");
    }
  };

  // --- Projects ---
  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectTitle.trim()) return;
    const res = await fetch("/api/life-os/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newProjectTitle.trim(),
        summary: newProjectSummary.trim() || undefined,
        status: newProjectStatus,
        priority: newProjectPriority,
        areaId: newProjectArea || undefined,
        goalId: newProjectGoal || undefined,
      }),
    });
    if (res.ok) {
      setNewProjectTitle("");
      setNewProjectSummary("");
      setNotice({ tone: "ok", text: "Project added." });
      await fetchData();
    }
  };

  const updateProject = async (
    project: Project,
    field: keyof Project,
    value: string | number | boolean | null,
  ) => {
    const res = await fetch(`/api/life-os/projects/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  const deleteProject = async (id: string) => {
    const res = await fetch(`/api/life-os/projects/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Project deleted." });
      await fetchData();
    }
  };

  // --- Tasks ---
  const createTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const res = await fetch("/api/life-os/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newTaskTitle.trim(),
        description: newTaskDescription.trim() || undefined,
        priority: newTaskPriority,
        status: "pending",
        dueDate: newTaskDueDate || undefined,
        workspaceProjectId: newTaskProject || undefined,
        goalId: newTaskGoal || undefined,
      }),
    });
    if (res.ok) {
      setNewTaskTitle("");
      setNewTaskDescription("");
      setNewTaskDueDate("");
      setNewTaskProject("");
      setNewTaskGoal("");
      setNotice({ tone: "ok", text: "Task created." });
      await fetchData();
    } else {
      setNotice({ tone: "bad", text: "Failed to create task." });
    }
  };

  const updateTask = async (
    task: Task,
    field: keyof Task,
    value: string | number | boolean | null,
  ) => {
    const res = await fetch(`/api/life-os/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  const deleteTask = async (id: string) => {
    const res = await fetch(`/api/life-os/tasks/${id}`, { method: "DELETE" });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Task deleted." });
      await fetchData();
    }
  };

  // --- Habits ---
  const createHabit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHabitName.trim()) return;
    const res = await fetch("/api/life-os/habits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newHabitName.trim(),
        description: newHabitDescription.trim() || undefined,
        cadence: newHabitCadence,
        targetDays: Number(newHabitTargetDays) || 7,
        targetPerWeek: Number(newHabitTargetPerWeek) || 7,
      }),
    });
    if (res.ok) {
      setNewHabitName("");
      setNewHabitDescription("");
      setNewHabitTargetDays("7");
      setNewHabitTargetPerWeek("7");
      setNotice({ tone: "ok", text: "Habit created." });
      await fetchData();
    } else {
      setNotice({ tone: "bad", text: "Could not create habit." });
    }
  };

  const updateHabit = async (
    habit: Habit,
    field: keyof Habit,
    value: string | number | boolean | string[],
  ) => {
    const res = await fetch(`/api/life-os/habits/${habit.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  const deleteHabit = async (id: string) => {
    const res = await fetch(`/api/life-os/habits/${id}`, { method: "DELETE" });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Habit deleted." });
      await fetchData();
    }
  };

  const logHabitToday = async (habitId: string, name: string) => {
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istDate = new Date(now.getTime() + istOffset);
    const logDate = istDate.toISOString().split("T")[0];

    const res = await fetch(`/api/life-os/habits/${habitId}/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ logDate, completed: true }),
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: `Checked in: ${name}` });
      await fetchData();
    } else {
      setNotice({ tone: "bad", text: "Failed to log habit check-in." });
    }
  };

  // --- Finance Budgets ---
  const updateBudget = async (
    budget: FinanceBudget,
    field: keyof FinanceBudget,
    value: string | number | boolean,
  ) => {
    const res = await fetch(`/api/life-os/finance/budgets/${budget.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  // --- Finance Entries ---
  const createFinanceEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const rupees = Number(newEntryRupees);
    if (!newEntryDesc.trim() || !Number.isFinite(rupees) || rupees <= 0) return;
    const res = await fetch("/api/life-os/finance/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: rupees,
        amountPaise: Math.round(rupees * 100),
        type: newEntryType,
        category: newEntryCategory,
        description: newEntryDesc.trim(),
      }),
    });
    if (res.ok) {
      setNewEntryDesc("");
      setNewEntryRupees("");
      setNotice({
        tone: "ok",
        text: `Logged ₹${rupees.toFixed(0)} ${newEntryType}.`,
      });
      await fetchData();
    }
  };

  const deleteFinanceEntry = async (id: string) => {
    const res = await fetch(`/api/life-os/finance/entries/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Entry deleted." });
      await fetchData();
    }
  };

  // --- Finance Commitments ---
  const updateCommitment = async (
    commitment: RecurringCommitment,
    field: keyof RecurringCommitment,
    value: string | number | boolean,
  ) => {
    const res = await fetch(
      `/api/life-os/finance/commitments/${commitment.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      },
    );
    if (res.ok) await fetchData();
  };

  // --- Schedules ---
  const createSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newScheduleName.trim()) return;
    const res = await fetch("/api/life-os/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newScheduleName.trim(),
        kind: newScheduleKind,
        weekdays: newScheduleWeekdays,
        startTime: newScheduleStartTime,
        voiceBriefing: newScheduleVoiceBriefing,
        skillSlug: newScheduleSkill || undefined,
      }),
    });
    if (res.ok) {
      setNewScheduleName("");
      setNewScheduleWeekdays([]);
      setNewScheduleSkill("");
      setNotice({ tone: "ok", text: "Schedule created." });
      await fetchData();
    }
  };

  const updateSchedule = async (
    schedule: Schedule,
    field: keyof Schedule,
    value: string | number | boolean | string[],
  ) => {
    const res = await fetch(`/api/life-os/schedules/${schedule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  const deleteSchedule = async (id: string) => {
    const res = await fetch(`/api/life-os/schedules/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Schedule deleted." });
      await fetchData();
    }
  };

  const runSchedule = async (schedule: Schedule) => {
    const res = await fetch(`/api/life-os/schedules/${schedule.id}/run`, {
      method: "POST",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Schedule triggered." });
      await fetchData();
    }
  };

  // --- Reminders ---
  const createReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newReminderTitle.trim() || !newReminderDueAt) return;
    const res = await fetch("/api/life-os/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newReminderTitle.trim(),
        message: newReminderMessage.trim() || undefined,
        dueAt: newReminderDueAt,
        recurrence: newReminderRecurrence,
      }),
    });
    if (res.ok) {
      setNewReminderTitle("");
      setNewReminderMessage("");
      setNewReminderDueAt("");
      setNewReminderRecurrence("once");
      setNotice({ tone: "ok", text: "Reminder created." });
      await fetchData();
    }
  };

  const updateReminder = async (
    reminder: Reminder,
    field: keyof Reminder,
    value: string | number | boolean,
  ) => {
    const res = await fetch(`/api/life-os/reminders/${reminder.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData();
  };

  const deleteReminder = async (id: string) => {
    const res = await fetch(`/api/life-os/reminders/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Reminder deleted." });
      await fetchData();
    }
  };

  // --- Notifications ---
  const dismissNotification = async (id: string) => {
    const res = await fetch(`/api/life-os/notifications/${id}/dismiss`, {
      method: "POST",
    });
    if (res.ok) await fetchData();
  };

  // ==================== Computed Values ====================

  const openTasks = tasks.filter((t) => t.status !== "completed").length;
  const completedTasks = tasks.length - openTasks;
  const totalSpentRupees = entries
    .filter((e) => e.type === "expense")
    .reduce((s, e) => s + (e.amountPaise ? e.amountPaise / 100 : e.amount), 0);
  const totalIncomeRupees = entries
    .filter((e) => e.type === "income")
    .reduce((s, e) => s + (e.amountPaise ? e.amountPaise / 100 : e.amount), 0);

  const stats: StatStripItem[] = [
    {
      id: "tasks",
      label: "Tasks",
      value: `${completedTasks}/${tasks.length}`,
      sublabel: `${openTasks} open`,
      tone: openTasks === 0 && tasks.length > 0 ? "ok" : "default",
    },
    {
      id: "habits",
      label: "Habits",
      value: habits.filter((h) => h.isActive).length,
      sublabel: `${habits.length} defined`,
    },
    {
      id: "goals",
      label: "Goals",
      value: goals.filter((g) => g.status === "active").length,
      sublabel: `${projects.length} active projects`,
    },
    {
      id: "finance",
      label: "Net",
      value: `₹${(totalIncomeRupees - totalSpentRupees).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`,
      sublabel: `Income: ₹${totalIncomeRupees.toLocaleString("en-IN")} · Expense: ₹${totalSpentRupees.toLocaleString("en-IN")}`,
    },
  ];

  // ==================== Render ====================

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Life OS"
        title="Operations & Finance"
        description="Manage areas, goals, projects, tasks, habits, finance, schedules, reminders, and notifications."
      />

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
          <TabsTrigger value="finance">Finance ({entries.length})</TabsTrigger>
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
          <div className="space-y-4">
            <form
              onSubmit={createArea}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newAreaSlug}
                onChange={(e) => setNewAreaSlug(e.target.value)}
                placeholder="Slug (e.g. health)"
                className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="text"
                value={newAreaName}
                onChange={(e) => setNewAreaName(e.target.value)}
                placeholder="Name"
                className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <select
                value={newAreaIcon}
                onChange={(e) => setNewAreaIcon(e.target.value)}
                className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {ICON_OPTIONS.map((icon) => (
                  <option key={icon} value={icon}>
                    {icon}
                  </option>
                ))}
              </select>
              <select
                value={newAreaColor}
                onChange={(e) => setNewAreaColor(e.target.value)}
                className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {COLOR_OPTIONS.map((color) => (
                  <option key={color} value={color}>
                    {color}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" />
                <span>Add Area</span>
              </Button>
            </form>

            {areas.length === 0 ? (
              <EmptyState
                title="No areas defined"
                description="Create life areas to organize goals, projects, and habits."
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {areas.map((area) => (
                  <div
                    key={area.id}
                    className="flex flex-col gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-mono text-3xs text-cd-muted uppercase">
                          {area.slug}
                        </span>
                        <h3 className="mt-0.5 text-sm font-semibold text-cd-text">
                          {area.name}
                        </h3>
                        {area.description && (
                          <p className="mt-1 line-clamp-2 text-xs text-cd-muted">
                            {area.description}
                          </p>
                        )}
                      </div>
                      <Badge dot tone={area.isArchived ? "default" : "ok"}>
                        {area.isArchived ? "Archived" : "Active"}
                      </Badge>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateArea(area, "isArchived", !area.isArchived)
                        }
                      >
                        {area.isArchived ? (
                          <RotateCcw className="size-3.5" />
                        ) : (
                          <Archive className="size-3.5" />
                        )}
                      </Button>
                      <ConfirmDialog
                        title="Delete area"
                        description={`Delete "${area.name}" permanently?`}
                        onConfirm={() => deleteArea(area.id)}
                        trigger={
                          <Button variant="ghost" size="sm">
                            <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                          </Button>
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Goals */}
        <TabsContent value="goals">
          <div className="space-y-4">
            <form
              onSubmit={createGoal}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newGoalTitle}
                onChange={(e) => setNewGoalTitle(e.target.value)}
                placeholder="New goal title…"
                className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="number"
                min="1"
                value={newGoalTarget}
                onChange={(e) => setNewGoalTarget(e.target.value)}
                className="w-20 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                aria-label="Target"
              />
              <input
                type="text"
                value={newGoalUnit}
                onChange={(e) => setNewGoalUnit(e.target.value)}
                placeholder="Unit (e.g. km, hrs)"
                className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <select
                value={newGoalKind}
                onChange={(e) => setNewGoalKind(e.target.value)}
                className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <select
                value={newGoalHorizon}
                onChange={(e) => setNewGoalHorizon(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {HORIZON_OPTIONS.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
              <select
                value={newGoalType}
                onChange={(e) => setNewGoalType(e.target.value)}
                className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {GOAL_TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <select
                value={newGoalArea}
                onChange={(e) => setNewGoalArea(e.target.value)}
                className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="">None</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" />
                <span>Add Goal</span>
              </Button>
            </form>

            {goals.length === 0 ? (
              <EmptyState
                title="No goals yet"
                description="Track numeric or milestone goals across short, mid, and long horizons."
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {goals.map((goal) => {
                  const pct =
                    typeof goal.progressPct === "number"
                      ? Math.min(100, Math.max(0, goal.progressPct))
                      : goal.target && goal.current !== null
                        ? Math.min(
                            100,
                            Math.round((goal.current / goal.target) * 100),
                          )
                        : 0;
                  return (
                    <div
                      key={goal.id}
                      className="space-y-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="font-mono text-3xs text-cd-muted uppercase">
                            {goal.kind} · {goal.horizon}
                          </span>
                          <h3 className="mt-0.5 text-sm font-semibold text-cd-text">
                            {goal.title}
                          </h3>
                          {goal.unit && (
                            <span className="font-mono text-3xs text-cd-muted">
                              Unit: {goal.unit}
                            </span>
                          )}
                        </div>
                        <Badge
                          dot
                          tone={goal.status === "completed" ? "ok" : "signal"}
                        >
                          {goal.status}
                        </Badge>
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between font-mono text-3xs text-cd-muted">
                          <span>Progress</span>
                          <span>
                            {goal.current ?? 0}/{goal.target ?? "—"} ({pct}%)
                          </span>
                        </div>
                        <ProgressLine value={pct} />
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => stepGoalProgress(goal)}
                        >
                          +1 Progress
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            updateGoal(
                              goal,
                              "status",
                              goal.status === "completed"
                                ? "active"
                                : "completed",
                            )
                          }
                        >
                          {goal.status === "completed" ? "Reopen" : "Complete"}
                        </Button>
                        <ConfirmDialog
                          title="Delete goal"
                          description={`Delete "${goal.title}" permanently?`}
                          onConfirm={() => deleteGoal(goal.id)}
                          trigger={
                            <Button variant="ghost" size="sm">
                              <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                            </Button>
                          }
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Projects */}
        <TabsContent value="projects">
          <div className="space-y-4">
            <form
              onSubmit={createProject}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newProjectTitle}
                onChange={(e) => setNewProjectTitle(e.target.value)}
                placeholder="New workspace project…"
                className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="text"
                value={newProjectSummary}
                onChange={(e) => setNewProjectSummary(e.target.value)}
                placeholder="Summary (optional)"
                className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <select
                value={newProjectStatus}
                onChange={(e) => setNewProjectStatus(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {PROJECT_STATUS_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <select
                value={newProjectPriority}
                onChange={(e) => setNewProjectPriority(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {PRIORITY_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <select
                value={newProjectArea}
                onChange={(e) => setNewProjectArea(e.target.value)}
                className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="">None</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <select
                value={newProjectGoal}
                onChange={(e) => setNewProjectGoal(e.target.value)}
                className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="">None</option>
                {goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" />
                <span>Add Project</span>
              </Button>
            </form>

            {projects.length === 0 ? (
              <EmptyState
                title="No workspace projects"
                description="Create projects to group related tasks and Brain goals."
              />
            ) : (
              <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
                {projects.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex flex-col gap-1">
                      <span className="text-sm font-medium text-cd-text">
                        {p.title}
                      </span>
                      {p.summary && (
                        <p className="line-clamp-1 text-xs text-cd-muted">
                          {p.summary}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                        {p.areaId && (
                          <span>
                            Area: {areas.find((a) => a.id === p.areaId)?.name}
                          </span>
                        )}
                        {p.goalId && (
                          <span>
                            Goal: {goals.find((g) => g.id === p.goalId)?.title}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge>{p.priority}</Badge>
                      <Badge
                        dot
                        tone={p.status === "active" ? "ok" : "default"}
                      >
                        {p.status}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateProject(
                            p,
                            "status",
                            p.status === "completed" ? "active" : "completed",
                          )
                        }
                      >
                        {p.status === "completed" ? "Reopen" : "Complete"}
                      </Button>
                      <ConfirmDialog
                        title="Delete project"
                        description={`Delete "${p.title}" permanently?`}
                        onConfirm={() => deleteProject(p.id)}
                        trigger={
                          <Button variant="ghost" size="sm">
                            <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                          </Button>
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Tasks */}
        <TabsContent value="tasks">
          <div className="space-y-4">
            <form
              onSubmit={createTask}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Task title…"
                className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="text"
                value={newTaskDescription}
                onChange={(e) => setNewTaskDescription(e.target.value)}
                placeholder="Description (optional)"
                className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="date"
                value={newTaskDueDate}
                onChange={(e) => setNewTaskDueDate(e.target.value)}
                className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {PRIORITY_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <select
                value={newTaskProject}
                onChange={(e) => setNewTaskProject(e.target.value)}
                className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="">None</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              <select
                value={newTaskGoal}
                onChange={(e) => setNewTaskGoal(e.target.value)}
                className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="">None</option>
                {goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" />
                <span>Add Task</span>
              </Button>
            </form>

            <div className="flex flex-wrap items-center gap-1.5">
              {(["all", "pending", "overdue", "completed"] as const).map(
                (f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setTaskFilter(f)}
                    className={`rounded-full border px-2.5 py-1 font-mono text-3xs uppercase transition-colors ${taskFilter === f ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink" : "border-cd-line bg-cd-surface text-cd-muted hover:text-cd-text"}`}
                  >
                    {f}
                  </button>
                ),
              )}
            </div>

            <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
              {(() => {
                const filteredTasks = tasks.filter((task) => {
                  const done = task.status === "completed";
                  const isOver =
                    !done &&
                    nowMs > 0 &&
                    Boolean(task.dueDate) &&
                    new Date(task.dueDate!).getTime() < nowMs;
                  if (taskFilter === "pending") return !done;
                  if (taskFilter === "overdue") return isOver;
                  if (taskFilter === "completed") return done;
                  return true;
                });
                if (isLoading)
                  return (
                    <div className="p-8 text-center font-mono text-xs text-cd-muted">
                      Loading tasks…
                    </div>
                  );
                if (filteredTasks.length === 0)
                  return (
                    <EmptyState
                      title="No tasks in this view"
                      description="Add a task above, switch filter, or ask JARVIS in Today or Chat."
                    />
                  );
                return (
                  <ul className="divide-y divide-cd-line">
                    {filteredTasks.map((task) => {
                      const done = task.status === "completed";
                      const isOverdue =
                        !done &&
                        nowMs > 0 &&
                        Boolean(task.dueDate) &&
                        new Date(task.dueDate!).getTime() < nowMs;
                      const subs = task.subtasks ?? [];
                      const doneSubs = subs.filter((s) => s.isCompleted).length;
                      return (
                        <li
                          key={task.id}
                          className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-3">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() =>
                                updateTask(
                                  task,
                                  "status",
                                  done ? "pending" : "completed",
                                )
                              }
                            >
                              {done ? (
                                <CheckCircle2 className="size-4 text-cd-ok" />
                              ) : (
                                <Circle className="size-4 text-cd-muted" />
                              )}
                            </Button>
                            <div className="min-w-0">
                              <span
                                className={
                                  done
                                    ? "block truncate text-sm text-cd-muted line-through"
                                    : "block truncate text-sm font-medium text-cd-text"
                                }
                              >
                                {task.title}
                              </span>
                              {task.description && (
                                <p className="mt-0.5 line-clamp-1 text-xs text-cd-muted">
                                  {task.description}
                                </p>
                              )}
                              {task.dueDate || subs.length > 0 ? (
                                <span className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                                  {task.dueDate ? (
                                    <span
                                      className={isOverdue ? "text-cd-bad" : ""}
                                    >
                                      {isOverdue ? "Overdue · " : "Due "}
                                      {formatIstDate(task.dueDate) ??
                                        task.dueDate}
                                    </span>
                                  ) : null}
                                  {subs.length > 0 && (
                                    <span>
                                      {doneSubs}/{subs.length} subtasks
                                    </span>
                                  )}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Badge
                              tone={
                                task.priority === "high"
                                  ? "bad"
                                  : task.priority === "medium"
                                    ? "signal"
                                    : "default"
                              }
                            >
                              {task.priority}
                            </Badge>
                            <ConfirmDialog
                              title="Delete task"
                              description={`Delete "${task.title}" permanently?`}
                              onConfirm={() => deleteTask(task.id)}
                              trigger={
                                <Button variant="ghost" size="sm">
                                  <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                                </Button>
                              }
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                );
              })()}
            </div>
          </div>
        </TabsContent>

        {/* Habits */}
        <TabsContent value="habits">
          <div className="space-y-4">
            <form
              onSubmit={createHabit}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newHabitName}
                onChange={(e) => setNewHabitName(e.target.value)}
                placeholder="New habit (e.g. Gym, Reading 30m)…"
                className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="text"
                value={newHabitDescription}
                onChange={(e) => setNewHabitDescription(e.target.value)}
                placeholder="Description (optional)"
                className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <select
                value={newHabitCadence}
                onChange={(e) => setNewHabitCadence(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {CADENCE_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min="1"
                max="30"
                value={newHabitTargetDays}
                onChange={(e) => setNewHabitTargetDays(e.target.value)}
                className="w-20 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                aria-label="Target days"
              />
              <input
                type="number"
                min="1"
                max="7"
                value={newHabitTargetPerWeek}
                onChange={(e) => setNewHabitTargetPerWeek(e.target.value)}
                className="w-20 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                aria-label="Target per week"
              />
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" />
                <span>Add Habit</span>
              </Button>
            </form>

            {habits.length === 0 ? (
              <EmptyState
                title="No habits tracked yet"
                description="Define recurring daily habits for JARVIS nudges and Today pulse."
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {habits.map((habit) => (
                  <div
                    key={habit.id}
                    className="flex flex-col gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-cd-text">
                          {habit.name}
                        </h3>
                        {habit.description && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-cd-muted">
                            {habit.description}
                          </p>
                        )}
                        <span className="font-mono text-3xs text-cd-muted uppercase">
                          {habit.cadence} · {habit.targetPerWeek}/wk ·{" "}
                          {habit.targetDays}d target
                        </span>
                      </div>
                      <Badge dot tone={habit.isActive ? "ok" : "default"}>
                        {habit.isActive ? "Active" : "Paused"}
                      </Badge>
                    </div>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => logHabitToday(habit.id, habit.name)}
                      >
                        <Check className="size-3.5" />
                        <span>Check in</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateHabit(habit, "isActive", !habit.isActive)
                        }
                      >
                        {habit.isActive ? "Pause" : "Resume"}
                      </Button>
                      <ConfirmDialog
                        title="Delete habit"
                        description={`Delete "${habit.name}" permanently?`}
                        onConfirm={() => deleteHabit(habit.id)}
                        trigger={
                          <Button variant="ghost" size="sm">
                            <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                          </Button>
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Finance */}
        <TabsContent value="finance">
          <div className="space-y-4">
            <form
              onSubmit={createFinanceEntry}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newEntryDesc}
                onChange={(e) => setNewEntryDesc(e.target.value)}
                placeholder="Description…"
                className="min-w-[180px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="number"
                min="1"
                step="1"
                value={newEntryRupees}
                onChange={(e) => setNewEntryRupees(e.target.value)}
                placeholder="₹ Amount"
                className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
              <select
                value={newEntryCategory}
                onChange={(e) => setNewEntryCategory(e.target.value)}
                className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {ENTRY_CATEGORY_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={newEntryType}
                onChange={(e) => setNewEntryType(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {ENTRY_TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" size="default">
                <Wallet className="size-3.5" />
                <span>Log Entry</span>
              </Button>
            </form>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:col-span-2">
                <h3 className="mb-3 font-mono text-3xs tracking-label text-cd-muted uppercase">
                  Recent ledger entries
                </h3>
                {entries.length === 0 ? (
                  <p className="py-6 text-center font-mono text-xs text-cd-faint">
                    No entries recorded yet.
                  </p>
                ) : (
                  <ul className="divide-y divide-cd-line text-xs">
                    {entries.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-cd-text">
                            {entry.description}
                          </div>
                          <div className="font-mono text-3xs text-cd-muted">
                            {entry.category} ·{" "}
                            {formatIstDate(entry.date) ?? entry.date}
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <span className="shrink-0 font-mono text-xs font-semibold text-cd-text tabular-nums">
                            {entry.type === "income" ? "+" : "-"}₹
                            {(entry.amountPaise
                              ? entry.amountPaise / 100
                              : entry.amount
                            ).toLocaleString("en-IN")}
                          </span>
                          <ConfirmDialog
                            title="Delete entry"
                            description={`Delete "${entry.description}" permanently?`}
                            onConfirm={() => deleteFinanceEntry(entry.id)}
                            trigger={
                              <Button variant="ghost" size="sm">
                                <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                              </Button>
                            }
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-4">
                <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
                  <h3 className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
                    Monthly budgets ({budgets.length})
                  </h3>
                  {budgets.length === 0 ? (
                    <p className="font-mono text-xs text-cd-faint">
                      No category budgets configured.
                    </p>
                  ) : (
                    <ul className="space-y-2 text-xs">
                      {budgets.map((b) => (
                        <li
                          key={b.id}
                          className="flex items-center justify-between"
                        >
                          <span className="text-cd-text capitalize">
                            {b.category}
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-cd-muted tabular-nums">
                              ₹
                              {(b.monthlyLimitPaise / 100).toLocaleString(
                                "en-IN",
                              )}
                            </span>
                            <Switch
                              checked={b.isActive}
                              onCheckedChange={(c) =>
                                updateBudget(b, "isActive", c)
                              }
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
                  <h3 className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
                    Commitments ({commitments.length})
                  </h3>
                  {commitments.length === 0 ? (
                    <p className="font-mono text-xs text-cd-faint">
                      No recurring commitments.
                    </p>
                  ) : (
                    <ul className="space-y-2 text-xs">
                      {commitments.map((c) => (
                        <li
                          key={c.id}
                          className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <span className="truncate text-cd-text">
                            {c.title} (day {c.dayOfMonth})
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="shrink-0 font-mono text-cd-muted tabular-nums">
                              ₹{(c.amountPaise / 100).toLocaleString("en-IN")}
                            </span>
                            <Switch
                              checked={c.isActive}
                              onCheckedChange={(checked) =>
                                updateCommitment(c, "isActive", checked)
                              }
                            />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>

        {/* Schedules */}
        <TabsContent value="schedules">
          <div className="space-y-4">
            <form
              onSubmit={createSchedule}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newScheduleName}
                onChange={(e) => setNewScheduleName(e.target.value)}
                placeholder="Schedule name…"
                className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <select
                value={newScheduleKind}
                onChange={(e) => setNewScheduleKind(e.target.value)}
                className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {SCHEDULE_KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap gap-1">
                {WEEKDAY_OPTIONS.map((day) => (
                  <label
                    key={day}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-cd-line bg-cd-surface px-2 py-1 text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={newScheduleWeekdays.includes(day)}
                      onChange={(e) =>
                        e.target.checked
                          ? setNewScheduleWeekdays([
                              ...newScheduleWeekdays,
                              day,
                            ])
                          : setNewScheduleWeekdays(
                              newScheduleWeekdays.filter((d) => d !== day),
                            )
                      }
                      className="size-3.5"
                    />
                    <span className="font-mono">{day.slice(0, 3)}</span>
                  </label>
                ))}
              </div>
              <input
                type="time"
                value={newScheduleStartTime}
                onChange={(e) => setNewScheduleStartTime(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-cd-line bg-cd-surface px-2 py-1 text-xs">
                <input
                  type="checkbox"
                  checked={newScheduleVoiceBriefing}
                  onChange={(e) =>
                    setNewScheduleVoiceBriefing(e.target.checked)
                  }
                  className="size-3.5"
                />
                <span className="font-mono">Voice</span>
              </label>
              <input
                type="text"
                value={newScheduleSkill}
                onChange={(e) => setNewScheduleSkill(e.target.value)}
                placeholder="Skill slug (optional)"
                className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" />
                <span>Add Schedule</span>
              </Button>
            </form>

            {schedules.length === 0 ? (
              <EmptyState
                title="No schedules"
                description="Create scheduled briefings, skill runs, or reviews."
              />
            ) : (
              <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
                {schedules.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex flex-col gap-1">
                      <span className="text-sm font-medium text-cd-text">
                        {s.name}
                      </span>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                        <span>{s.kind}</span>
                        <span>{s.weekdays.join(", ")}</span>
                        <span>
                          {s.startTime}
                          {s.endTime ? `–${s.endTime}` : ""}
                        </span>
                        {s.skillSlug && <span>Skill: {s.skillSlug}</span>}
                        {s.voiceBriefing && (
                          <Badge dot tone="signal">
                            Voice
                          </Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge
                        dot
                        tone={
                          s.isPaused ? "default" : s.isActive ? "ok" : "default"
                        }
                      >
                        {s.isPaused
                          ? "Paused"
                          : s.isActive
                            ? "Active"
                            : "Inactive"}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateSchedule(s, "isPaused", !s.isPaused)
                        }
                      >
                        {s.isPaused ? "Resume" : "Pause"}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => runSchedule(s)}
                      >
                        Run Now
                      </Button>
                      <ConfirmDialog
                        title="Delete schedule"
                        description={`Delete "${s.name}" permanently?`}
                        onConfirm={() => deleteSchedule(s.id)}
                        trigger={
                          <Button variant="ghost" size="sm">
                            <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                          </Button>
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Reminders */}
        <TabsContent value="reminders">
          <div className="space-y-4">
            <form
              onSubmit={createReminder}
              className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
            >
              <input
                type="text"
                value={newReminderTitle}
                onChange={(e) => setNewReminderTitle(e.target.value)}
                placeholder="Reminder title…"
                className="min-w-[180px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="text"
                value={newReminderMessage}
                onChange={(e) => setNewReminderMessage(e.target.value)}
                placeholder="Message (optional)"
                className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <input
                type="datetime-local"
                value={newReminderDueAt}
                onChange={(e) => setNewReminderDueAt(e.target.value)}
                className="w-40 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
              <select
                value={newReminderRecurrence}
                onChange={(e) => setNewReminderRecurrence(e.target.value)}
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {REMINDER_RECURRENCE_OPTIONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" />
                <span>Add Reminder</span>
              </Button>
            </form>

            {reminders.length === 0 ? (
              <EmptyState
                title="No reminders"
                description="Create reminders for tasks, habits, or custom events."
              />
            ) : (
              <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
                {reminders.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex flex-col gap-1">
                      <span className="text-sm font-medium text-cd-text">
                        {r.title}
                      </span>
                      {r.message && (
                        <p className="line-clamp-1 text-xs text-cd-muted">
                          {r.message}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                        <span>Due: {formatIstDate(r.dueAt) ?? r.dueAt}</span>
                        <span>{r.recurrence}</span>
                        {r.relatedTaskId && (
                          <span>
                            Task:{" "}
                            {tasks.find((t) => t.id === r.relatedTaskId)?.title}
                          </span>
                        )}
                        {r.relatedHabitName && (
                          <span>Habit: {r.relatedHabitName}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge
                        dot
                        tone={
                          r.isCompleted
                            ? "ok"
                            : r.isPaused
                              ? "default"
                              : "signal"
                        }
                      >
                        {r.isCompleted
                          ? "Done"
                          : r.isPaused
                            ? "Paused"
                            : "Pending"}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateReminder(r, "isCompleted", !r.isCompleted)
                        }
                      >
                        {r.isCompleted ? "Undo" : "Complete"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateReminder(r, "isPaused", !r.isPaused)
                        }
                      >
                        {r.isPaused ? "Resume" : "Pause"}
                      </Button>
                      <ConfirmDialog
                        title="Delete reminder"
                        description={`Delete "${r.title}" permanently?`}
                        onConfirm={() => deleteReminder(r.id)}
                        trigger={
                          <Button variant="ghost" size="sm">
                            <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                          </Button>
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* Notifications */}
        <TabsContent value="notifications">
          <div className="space-y-4">
            {notifications.length === 0 ? (
              <EmptyState
                title="No notifications"
                description="Notifications will appear here from system events and AI activities."
              />
            ) : (
              <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
                {notifications.map((n) => (
                  <div
                    key={n.id}
                    className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-cd-text">
                          {n.title}
                        </span>
                        <Badge
                          tone={
                            n.priority === "high"
                              ? "bad"
                              : n.priority === "low"
                                ? "default"
                                : "signal"
                          }
                        >
                          {n.priority}
                        </Badge>
                        <Badge tone="default" className="font-mono text-3xs">
                          {n.kind}
                        </Badge>
                      </div>
                      <p className="text-xs text-cd-muted">{n.body}</p>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                        <span>
                          {n.sourceType
                            ? `${n.sourceType}:${n.sourceId}`
                            : "System"}
                        </span>
                        {n.webReadAt ? (
                          <span>Read</span>
                        ) : (
                          <span className="text-cd-signal">Unread</span>
                        )}
                        {n.webDismissedAt && <span>Dismissed</span>}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {!n.webDismissedAt && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => dismissNotification(n.id)}
                        >
                          Dismiss
                        </Button>
                      )}
                      {n.actionHref && (
                        <a
                          href={n.actionHref}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <Button variant="ghost" size="sm">
                            <ExternalLink className="size-3.5" />
                          </Button>
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </JarvisPageShell>
  );
}
