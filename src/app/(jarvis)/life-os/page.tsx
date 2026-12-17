/**
 * @file page.tsx
 * @description JARVIS Life OS Dashboard — interactive monochrome workspace for
 *              Goals, Projects, Habits, Tasks, and Finance Ledger.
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
import { formatIstDate } from "@/lib/ist-format";

interface Goal {
  id: string;
  title: string;
  kind: string;
  target: number | null;
  current: number | null;
  horizon: string;
  status: string;
  progressPct?: number;
  driftDays?: number | null;
  area?: string | null;
}

interface Project {
  id: string;
  title: string;
  status: string;
  priority: string;
}

interface Habit {
  id: string;
  name: string;
  cadence: string;
  isActive: boolean;
}

interface Task {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate?: string | null;
  subtasks?: Array<{ id: string; title: string; isCompleted: boolean }>;
}

interface FinanceBudget {
  id: string;
  category: string;
  monthlyLimitPaise: number;
}

interface FinanceEntry {
  id: string;
  amount: number;
  amountPaise: number;
  type: string;
  category: string;
  description: string;
  date: string;
}

interface RecurringCommitment {
  id: string;
  title: string;
  category: string;
  amountPaise: number;
  dayOfMonth: number;
}

export default function LifeOsPage() {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [budgets, setBudgets] = useState<FinanceBudget[]>([]);
  const [entries, setEntries] = useState<FinanceEntry[]>([]);
  const [commitments, setCommitments] = useState<RecurringCommitment[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [nowMs, setNowMs] = useState(0);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [taskFilter, setTaskFilter] = useState<
    "all" | "pending" | "overdue" | "completed"
  >("all");
  const [activeTab, setActiveTab] = useState<
    "tasks" | "habits" | "goals" | "projects" | "finance"
  >("tasks");

  // Quick-add form states
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState("medium");
  const [newHabitName, setNewHabitName] = useState("");
  const [newGoalTitle, setNewGoalTitle] = useState("");
  const [newGoalTarget, setNewGoalTarget] = useState("10");
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [newEntryDesc, setNewEntryDesc] = useState("");
  const [newEntryRupees, setNewEntryRupees] = useState("");
  const [newEntryCategory, setNewEntryCategory] = useState("general");

  const fetchData = useCallback(async () => {
    try {
      const [gtRes, gRes, pRes, hRes, tRes, bRes, eRes, cRes] =
        await Promise.all([
          fetch("/api/life-os/goals/tree", { cache: "no-store" }),
          fetch("/api/life-os/goals", { cache: "no-store" }),
          fetch("/api/life-os/projects", { cache: "no-store" }),
          fetch("/api/life-os/habits", { cache: "no-store" }),
          fetch("/api/life-os/tasks", { cache: "no-store" }),
          fetch("/api/life-os/finance/budgets", { cache: "no-store" }),
          fetch("/api/life-os/finance/entries?limit=25", { cache: "no-store" }),
          fetch("/api/life-os/finance/commitments", { cache: "no-store" }),
        ]);
      setNowMs(Date.now());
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
    } catch {
      setNotice({ tone: "bad", text: "Failed to load Life OS records." });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/life-os/goals/tree", { cache: "no-store" }),
      fetch("/api/life-os/goals", { cache: "no-store" }),
      fetch("/api/life-os/projects", { cache: "no-store" }),
      fetch("/api/life-os/habits", { cache: "no-store" }),
      fetch("/api/life-os/tasks", { cache: "no-store" }),
      fetch("/api/life-os/finance/budgets", { cache: "no-store" }),
      fetch("/api/life-os/finance/entries?limit=25", { cache: "no-store" }),
      fetch("/api/life-os/finance/commitments", { cache: "no-store" }),
    ])
      .then(async ([gtRes, gRes, pRes, hRes, tRes, bRes, eRes, cRes]) => {
        if (!active) return;
        setNowMs(Date.now());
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
        if (cRes.ok)
          setCommitments((await cRes.json()) as RecurringCommitment[]);
      })
      .catch(() => {
        if (active) {
          setNotice({ tone: "bad", text: "Failed to load Life OS records." });
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const createTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const res = await fetch("/api/life-os/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newTaskTitle.trim(),
        priority: newTaskPriority,
        status: "pending",
      }),
    });
    if (res.ok) {
      setNewTaskTitle("");
      setNotice({ tone: "ok", text: "Task created." });
      await fetchData();
    } else {
      setNotice({ tone: "bad", text: "Failed to create task." });
    }
  };

  const toggleTaskStatus = async (task: Task) => {
    const next = task.status === "completed" ? "pending" : "completed";
    const res = await fetch(`/api/life-os/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: next }),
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

  const createHabit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHabitName.trim()) return;
    const res = await fetch("/api/life-os/habits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newHabitName.trim(), cadence: "daily" }),
    });
    if (res.ok) {
      setNewHabitName("");
      setNotice({ tone: "ok", text: "Habit created." });
      await fetchData();
    } else {
      setNotice({ tone: "bad", text: "Could not create habit." });
    }
  };

  const logHabitToday = async (habitId: string, name: string) => {
    const res = await fetch(`/api/life-os/habits/${habitId}/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: true }),
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: `Checked in: ${name}` });
    }
  };

  const createGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGoalTitle.trim()) return;
    const target = Number(newGoalTarget) || 10;
    const res = await fetch("/api/life-os/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newGoalTitle.trim(),
        kind: "personal",
        target,
        current: 0,
        horizon: "short",
      }),
    });
    if (res.ok) {
      setNewGoalTitle("");
      setNotice({ tone: "ok", text: "Goal added." });
      await fetchData();
    }
  };

  const stepGoalProgress = async (goal: Goal) => {
    const current = (goal.current ?? 0) + 1;
    const res = await fetch(`/api/life-os/goals/${goal.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        current,
        status:
          goal.target && current >= goal.target ? "completed" : goal.status,
      }),
    });
    if (res.ok) await fetchData();
  };

  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectTitle.trim()) return;
    const res = await fetch("/api/life-os/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newProjectTitle.trim(),
        status: "active",
        priority: "medium",
      }),
    });
    if (res.ok) {
      setNewProjectTitle("");
      setNotice({ tone: "ok", text: "Project added." });
      await fetchData();
    }
  };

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
        type: "expense",
        category: newEntryCategory,
        description: newEntryDesc.trim(),
      }),
    });
    if (res.ok) {
      setNewEntryDesc("");
      setNewEntryRupees("");
      setNotice({ tone: "ok", text: `Logged ₹${rupees.toFixed(0)} entry.` });
      await fetchData();
    }
  };

  const openTasks = tasks.filter((t) => t.status !== "completed").length;
  const completedTasks = tasks.length - openTasks;
  const totalBudgetRupees =
    budgets.reduce((s, b) => s + b.monthlyLimitPaise, 0) / 100;
  const totalSpentRupees = entries
    .filter((e) => e.type === "expense")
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
      label: "Spend",
      value: `₹${totalSpentRupees.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`,
      sublabel:
        totalBudgetRupees > 0
          ? `of ₹${totalBudgetRupees.toLocaleString("en-IN")} budget`
          : `${entries.length} ledger entries`,
    },
  ];

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Life OS"
        title="Operations & Finance"
        description="Manage tasks, daily habit check-ins, horizon goals, workspace projects, and your paise ledger."
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <StatStrip items={stats} className="mb-6" />

      <Tabs
        value={activeTab}
        onValueChange={(v) =>
          setActiveTab(
            v as "tasks" | "habits" | "goals" | "projects" | "finance",
          )
        }
      >
        <TabsList className="mb-6">
          <TabsTrigger value="tasks">Tasks ({tasks.length})</TabsTrigger>
          <TabsTrigger value="habits">Habits ({habits.length})</TabsTrigger>
          <TabsTrigger value="goals">Goals ({goals.length})</TabsTrigger>
          <TabsTrigger value="projects">
            Projects ({projects.length})
          </TabsTrigger>
          <TabsTrigger value="finance">Finance ({entries.length})</TabsTrigger>
        </TabsList>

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
                placeholder="Add a task…"
                className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value)}
                className="rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" aria-hidden="true" />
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
                    className={`rounded-full border px-2.5 py-1 font-mono text-3xs uppercase transition-colors ${
                      taskFilter === f
                        ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                        : "border-cd-line bg-cd-surface text-cd-muted hover:text-cd-text"
                    }`}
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
                if (isLoading) {
                  return (
                    <div className="p-8 text-center font-mono text-xs text-cd-muted">
                      Loading tasks…
                    </div>
                  );
                }
                if (filteredTasks.length === 0) {
                  return (
                    <EmptyState
                      title="No tasks in this view"
                      description="Add a task above, switch filter, or ask JARVIS in Today or Chat."
                    />
                  );
                }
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
                          className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-cd-surface-2/60"
                        >
                          <button
                            type="button"
                            onClick={() => void toggleTaskStatus(task)}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                          >
                            {done ? (
                              <CheckCircle2
                                className="size-4 shrink-0 text-cd-ok"
                                aria-hidden="true"
                              />
                            ) : (
                              <Circle
                                className="size-4 shrink-0 text-cd-muted"
                                aria-hidden="true"
                              />
                            )}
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
                                  {subs.length > 0 ? (
                                    <span>
                                      {doneSubs}/{subs.length} subtasks
                                    </span>
                                  ) : null}
                                </span>
                              ) : null}
                            </div>
                          </button>
                          <div className="flex shrink-0 items-center gap-2">
                            {isOverdue ? (
                              <Badge tone="bad">overdue</Badge>
                            ) : null}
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
                              onConfirm={() => void deleteTask(task.id)}
                              trigger={
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Delete ${task.title}`}
                                >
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
                placeholder="New daily habit (e.g. Gym, Reading 30m)…"
                className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
              />
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" aria-hidden="true" />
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
                    className="flex flex-col justify-between gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-cd-text">
                          {habit.name}
                        </h3>
                        <span className="font-mono text-3xs text-cd-muted uppercase">
                          {habit.cadence}
                        </span>
                      </div>
                      <Badge dot tone={habit.isActive ? "ok" : "default"}>
                        {habit.isActive ? "Active" : "Paused"}
                      </Badge>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void logHabitToday(habit.id, habit.name)}
                    >
                      <Check className="size-3.5" aria-hidden="true" />
                      <span>Check in today</span>
                    </Button>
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
                className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                aria-label="Goal target"
              />
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" aria-hidden="true" />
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
                      <div className="flex justify-end">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void stepGoalProgress(goal)}
                        >
                          +1 Progress
                        </Button>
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
              <Button type="submit" variant="primary" size="default">
                <Plus className="size-3.5" aria-hidden="true" />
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
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <span className="text-sm font-medium text-cd-text">
                      {p.title}
                    </span>
                    <div className="flex items-center gap-2">
                      <Badge>{p.priority}</Badge>
                      <Badge
                        dot
                        tone={p.status === "active" ? "ok" : "default"}
                      >
                        {p.status}
                      </Badge>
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
                placeholder="Expense description…"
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
              <input
                type="text"
                value={newEntryCategory}
                onChange={(e) => setNewEntryCategory(e.target.value)}
                placeholder="Category"
                className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
              <Button type="submit" variant="primary" size="default">
                <Wallet className="size-3.5" aria-hidden="true" />
                <span>Log Expense</span>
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
                        className="flex items-center justify-between gap-3 py-2.5"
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
                        <span className="shrink-0 font-mono text-xs font-semibold text-cd-text tabular-nums">
                          ₹
                          {(entry.amountPaise
                            ? entry.amountPaise / 100
                            : entry.amount
                          ).toLocaleString("en-IN")}
                        </span>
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
                          <span className="font-mono text-cd-muted tabular-nums">
                            ₹
                            {(b.monthlyLimitPaise / 100).toLocaleString(
                              "en-IN",
                            )}
                          </span>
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
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="truncate text-cd-text">
                            {c.title} (day {c.dayOfMonth})
                          </span>
                          <span className="shrink-0 font-mono text-cd-muted tabular-nums">
                            ₹{(c.amountPaise / 100).toLocaleString("en-IN")}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </JarvisPageShell>
  );
}
