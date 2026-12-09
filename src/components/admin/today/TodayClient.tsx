/**
 * @file TodayClient.tsx
 * @description Command Deck v9 Today screen (`/admin`): zero telemetry noise, editorial
 *              serif greeting, single primary New task CTA + inline `/` command bar,
 *              4-stat StatStrip, optimistic Tasks & Habits checkboxes, ProgressLine Goals,
 *              and dynamic Finish setup card.
 *
 * @author Divyesh
 * @created 2026-12-02
 */

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  CheckCircle2,
  CornerDownLeft,
  Flame,
  Plus,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { NewTaskSheet } from "@/components/admin/today/NewTaskSheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ProgressLine } from "@/components/ui/progress-line";
import { Segmented } from "@/components/ui/segmented";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { Checkbox } from "@/components/ui/toggle";
import { useToast } from "@/components/ui/toast";
import { useAssistantName } from "@/context/assistant-name-context";
import { cn } from "@/lib/cn";
import { ADMIN_FOCUS_COMMAND_EVENT, ADMIN_NEW_TASK_EVENT } from "@/lib/hotkeys";
import { formatINR } from "@/server/jarvis/money";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";

interface TodayClientProps {
  initialSummary: StateSummaryPayload | null;
  initialError?: string | null;
}

type TaskFilter = "open" | "due" | "done";

const PRIORITY_DOT: Record<string, string> = {
  urgent: "bg-cd-bad",
  high: "bg-cd-text",
  medium: "bg-cd-muted",
  low: "bg-cd-faint",
};

function formatGoalValue(
  current: number | null,
  target: number | null,
  unit: string | null,
  kind: string,
): string {
  const isRupee =
    unit === "INR" ||
    unit === "₹" ||
    kind === "loan_principal" ||
    kind === "monthly_loan_target" ||
    kind === "income" ||
    kind === "family_support";
  const fmt = (val: number) =>
    isRupee ? formatINR(val) : `${val}${unit ? ` ${unit}` : ""}`;
  if (current !== null && target !== null) {
    return `${fmt(current)} / ${fmt(target)}`;
  }
  if (target !== null) return `Target ${fmt(target)}`;
  if (current !== null) return fmt(current);
  return "Active";
}

export function TodayClient({
  initialSummary,
  initialError = null,
}: TodayClientProps) {
  const { assistantName } = useAssistantName();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const commandInputRef = useRef<HTMLInputElement>(null);

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [commandInput, setCommandInput] = useState("");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("open");

  const {
    data: summary,
    isError,
    isFetching,
    refetch,
  } = useQuery<StateSummaryPayload>({
    queryKey: ["admin-state-summary", "today"],
    queryFn: async () => {
      const res = await fetch("/api/admin/state/summary?includeHealth=false", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed loading Today summary");
      return res.json();
    },
    initialData: initialSummary ?? undefined,
    staleTime: 15_000,
  });

  useEffect(() => {
    const onFocusCmd = (e: Event) => {
      e.preventDefault();
      commandInputRef.current?.focus();
    };
    const onNewTask = () => {
      setNewTaskOpen(true);
    };
    window.addEventListener(ADMIN_FOCUS_COMMAND_EVENT, onFocusCmd);
    window.addEventListener(ADMIN_NEW_TASK_EVENT, onNewTask);
    return () => {
      window.removeEventListener(ADMIN_FOCUS_COMMAND_EVENT, onFocusCmd);
      window.removeEventListener(ADMIN_NEW_TASK_EVENT, onNewTask);
    };
  }, []);

  const toggleTaskMutation = useMutation({
    mutationFn: async (vars: { taskId: string; complete: boolean }) => {
      const res = await fetch("/api/jarvis/actions/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: vars.complete ? "task_complete" : "task_not_done",
          taskId: vars.taskId,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        statusLabel?: string;
      };
      if (!res.ok || json.ok === false) {
        throw new Error(json.error || "Could not update task.");
      }
      return json;
    },
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ["admin-state-summary"] });
      const prev = queryClient.getQueryData<StateSummaryPayload>([
        "admin-state-summary",
        "today",
      ]);
      if (prev && vars.complete) {
        const hit = prev.tasks.open.find((t) => t.id === vars.taskId);
        if (hit) {
          queryClient.setQueryData<StateSummaryPayload>(
            ["admin-state-summary", "today"],
            {
              ...prev,
              tasks: {
                ...prev.tasks,
                openCount: Math.max(0, prev.tasks.openCount - 1),
                completedCount: prev.tasks.completedCount + 1,
                dueTodayCount: hit.isDueToday
                  ? Math.max(0, prev.tasks.dueTodayCount - 1)
                  : prev.tasks.dueTodayCount,
                overdueCount: hit.isOverdue
                  ? Math.max(0, prev.tasks.overdueCount - 1)
                  : prev.tasks.overdueCount,
                open: prev.tasks.open.filter((t) => t.id !== vars.taskId),
                recentlyCompleted: [
                  {
                    id: hit.id,
                    title: hit.title,
                    updatedAt: new Date().toISOString(),
                  },
                  ...prev.tasks.recentlyCompleted,
                ].slice(0, 5),
              },
            },
          );
        }
      }
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(["admin-state-summary", "today"], ctx.prev);
      }
      pushToast({
        title: "Task update failed",
        description: err instanceof Error ? err.message : "Retry in a moment.",
        tone: "bad",
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-state-summary"] });
    },
  });

  const toggleHabitMutation = useMutation({
    mutationFn: async (vars: { habitName: string; completed: boolean }) => {
      const res = await fetch("/api/jarvis/actions/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: vars.completed ? "habit_mark" : "habit_unmark",
          habitName: vars.habitName,
          date: summary?.istDateKey,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || json.ok === false) {
        throw new Error(json.error || "Could not update habit.");
      }
      return json;
    },
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ["admin-state-summary"] });
      const prev = queryClient.getQueryData<StateSummaryPayload>([
        "admin-state-summary",
        "today",
      ]);
      if (prev) {
        const nextItems = prev.habits.items.map((h) => {
          if (h.name !== vars.habitName) return h;
          return {
            ...h,
            completedToday: vars.completed,
            streak: vars.completed
              ? h.streak + (h.completedToday ? 0 : 1)
              : Math.max(0, h.streak - (h.completedToday ? 1 : 0)),
          };
        });
        const doneToday = nextItems.filter((h) => h.completedToday).length;
        queryClient.setQueryData<StateSummaryPayload>(
          ["admin-state-summary", "today"],
          {
            ...prev,
            habits: {
              ...prev.habits,
              doneToday,
              pendingToday: Math.max(0, nextItems.length - doneToday),
              items: nextItems,
            },
          },
        );
      }
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(["admin-state-summary", "today"], ctx.prev);
      }
      pushToast({
        title: "Habit update failed",
        description: err instanceof Error ? err.message : "Retry in a moment.",
        tone: "bad",
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-state-summary"] });
    },
  });

  if (!summary && (isError || initialError)) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-cd-bad/40 bg-cd-surface p-6 text-center">
        <p className="text-sm font-medium text-cd-text">
          Could not load Today state summary.
        </p>
        <p className="mt-1 text-xs text-cd-muted">
          {initialError ?? "The state summary query returned an error."}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={() => void refetch()}
        >
          <RefreshCw className="size-3.5" />
          Retry
        </Button>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="animate-pulse space-y-6">
        <div className="h-20 rounded-xl bg-cd-surface" />
        <div className="h-11 rounded-xl bg-cd-surface" />
        <div className="h-24 rounded-xl bg-cd-surface" />
      </div>
    );
  }

  const openTasks = Array.isArray(summary.tasks?.open)
    ? summary.tasks.open
    : [];
  const completedTasks = Array.isArray(summary.tasks?.recentlyCompleted)
    ? summary.tasks.recentlyCompleted
    : [];
  const habitItems = Array.isArray(summary.habits?.items)
    ? summary.habits.items
    : [];
  const goalItems = Array.isArray(summary.goals?.items)
    ? summary.goals.items
    : [];
  const setupItems = Array.isArray(summary.setup?.items)
    ? summary.setup.items
    : [];
  const openCount = summary.tasks?.openCount ?? openTasks.length;
  const completedCount = summary.tasks?.completedCount ?? completedTasks.length;
  const dueTodayCount = summary.tasks?.dueTodayCount ?? 0;
  const overdueCount = summary.tasks?.overdueCount ?? 0;
  const habitsTotal = summary.habits?.total ?? habitItems.length;
  const habitsDoneToday = summary.habits?.doneToday ?? 0;
  const habitsPendingToday = summary.habits?.pendingToday ?? 0;
  const goalsTotal = summary.goals?.total ?? goalItems.length;
  const goalsActiveCount = summary.goals?.activeCount ?? goalItems.length;
  const setupRemainingCount =
    summary.setup?.remainingCount ?? setupItems.length;
  const money = summary.money ?? {
    loanConfigured: false,
    loanPrincipalRupees: null,
    loanPaidRupees: 0,
    loanRemainingRupees: null,
    loanPercentPaid: null,
    monthlyLoanTargetRupees: null,
    monthlyIncomeTargetRupees: null,
    monthlyLoggedIncomeRupees: 0,
    monthlyExpensesRupees: 0,
    monthlySavingsRupees: null,
    familyMonthlyTargetRupees: null,
  };

  const subtitleParts = [
    `${openCount} open task${openCount === 1 ? "" : "s"}`,
    habitsTotal > 0
      ? `${habitsPendingToday} habit${habitsPendingToday === 1 ? "" : "s"} remaining`
      : null,
    goalsActiveCount > 0
      ? `${goalsActiveCount} active goal${goalsActiveCount === 1 ? "" : "s"}`
      : null,
  ].filter(Boolean);

  const topStreak = habitItems.reduce(
    (max, h) => Math.max(max, h.streak ?? 0),
    0,
  );

  const statItems: StatStripItem[] = [
    {
      id: "tasks",
      label: "Open tasks",
      value: openCount,
      sublabel:
        overdueCount > 0
          ? `${overdueCount} overdue`
          : dueTodayCount > 0
            ? `${dueTodayCount} due today`
            : `${completedCount} completed`,
      tone: overdueCount > 0 ? "signal" : "default",
      href: "/admin/workspace",
    },
    {
      id: "habits",
      label: "Habits today",
      value: habitsTotal > 0 ? `${habitsDoneToday}/${habitsTotal}` : "0/0",
      sublabel:
        habitsTotal === 0
          ? "No habits set"
          : topStreak > 0
            ? `Best streak: ${topStreak}d`
            : "Ready to log",
      tone: habitsTotal > 0 && habitsPendingToday === 0 ? "ok" : "default",
      href: "/admin/habits",
    },
    {
      id: "goals",
      label: "Goals",
      value: goalsActiveCount,
      sublabel: money.loanConfigured
        ? `Loan ${money.loanPercentPaid ?? 0}% paid`
        : `${goalsTotal} saved`,
      href: "/admin/goals",
    },
    {
      id: "money",
      label: money.loanConfigured ? "Loan left" : "Spend month",
      value: money.loanConfigured
        ? formatINR(money.loanRemainingRupees ?? 0)
        : formatINR(money.monthlyExpensesRupees ?? 0),
      sublabel: money.loanConfigured
        ? `${formatINR(money.monthlyExpensesRupees ?? 0)} spent this month`
        : money.monthlyIncomeTargetRupees !== null
          ? `Target ${formatINR(money.monthlyIncomeTargetRupees)}`
          : "View finance ledger",
      href: "/admin/finance",
    },
  ];

  const dueFilteredTasks = openTasks.filter((t) => t.isDueToday || t.isOverdue);

  return (
    <div className="space-y-6">
      {/* Header row: Serif Greeting + Date Eyebrow + Single Primary Action */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="font-mono text-2xs tracking-eyebrow text-cd-faint uppercase">
            {summary.dateLabel}
          </p>
          <h1 className="font-serif-editorial text-3xl tracking-tight text-cd-text sm:text-[40px] sm:leading-[1.1]">
            {summary.greeting}, {summary.salutation}.
          </h1>
          <p className="text-compact text-cd-muted">
            {subtitleParts.length > 0
              ? subtitleParts.join(" · ")
              : "Workspace clear for today."}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" asChild>
            <Link href="/admin/chat">
              Open Chat
              <ArrowRight className="size-3.5" />
            </Link>
          </Button>
          <Button variant="primary" onClick={() => setNewTaskOpen(true)}>
            <Plus className="size-3.5" />
            New task
          </Button>
        </div>
      </header>

      {/* Inline Command Bar (`/`) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = commandInput.trim();
          if (!trimmed) return;
          router.push(`/admin/chat?prompt=${encodeURIComponent(trimmed)}`);
        }}
        className="flex items-center gap-2.5 rounded-xl border border-cd-line bg-cd-surface px-3.5 py-2.5 transition-colors focus-within:border-cd-line-strong"
      >
        <Sparkles className="size-4 shrink-0 text-cd-text" aria-hidden="true" />
        <input
          ref={commandInputRef}
          type="text"
          value={commandInput}
          onChange={(e) => setCommandInput(e.target.value)}
          placeholder={`Ask ${assistantName} or enter a command (e.g. 'With complete details, what tasks do I have?')`}
          className="min-w-0 flex-1 bg-transparent text-compact text-cd-text placeholder:text-cd-faint focus:outline-hidden"
        />
        <div className="hidden items-center gap-1.5 sm:flex">
          <kbd className="rounded-sm border border-cd-line-strong px-1.5 py-0.5 font-mono text-3xs text-cd-faint">
            /
          </kbd>
          {commandInput.trim() ? (
            <button
              type="submit"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-cd-btn-bg px-2.5 py-1 text-xs font-medium text-cd-btn-ink"
            >
              Ask
              <CornerDownLeft className="size-3" />
            </button>
          ) : null}
        </div>
      </form>

      {/* 4-Column StatStrip */}
      <StatStrip items={statItems} />

      {/* Main 2-column grid (1-col cleanly stacked on narrow screens) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left column: Tasks + Habits */}
        <div className="space-y-6 lg:col-span-7">
          {/* Tasks Section */}
          <section className="rounded-xl border border-cd-line bg-cd-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cd-line px-4 py-3">
              <div className="flex items-center gap-2">
                <h2 className="text-compact font-medium text-cd-text">Tasks</h2>
                <span className="font-mono text-2xs text-cd-faint tabular-nums">
                  {openCount} open
                </span>
                {isFetching ? (
                  <RefreshCw className="size-3 animate-spin text-cd-faint" />
                ) : null}
              </div>

              <Segmented
                ariaLabel="Filter today tasks"
                value={taskFilter}
                onValueChange={setTaskFilter}
                options={[
                  { value: "open", label: `Open (${openTasks.length})` },
                  { value: "due", label: `Due (${dueFilteredTasks.length})` },
                  { value: "done", label: `Done (${completedTasks.length})` },
                ]}
              />
            </div>

            <div className="divide-y divide-cd-line">
              {taskFilter === "done" ? (
                completedTasks.length === 0 ? (
                  <div className="p-4">
                    <EmptyState
                      title="No recently completed tasks"
                      description="Check off an open task above to move it here."
                    />
                  </div>
                ) : (
                  completedTasks.map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <Checkbox
                        checked
                        onCheckedChange={(checked) => {
                          if (!checked) {
                            toggleTaskMutation.mutate({
                              taskId: t.id,
                              complete: false,
                            });
                          }
                        }}
                        label={t.title}
                      />
                      <Badge tone="ok">Done</Badge>
                    </div>
                  ))
                )
              ) : (taskFilter === "due" ? dueFilteredTasks : openTasks)
                  .length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={<CheckCircle2 className="size-4" />}
                    title={
                      taskFilter === "due"
                        ? "Nothing due today or overdue"
                        : "Zero open tasks"
                    }
                    description="Press `n` or click New task to capture work cleanly."
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setNewTaskOpen(true)}
                      >
                        Add task
                      </Button>
                    }
                  />
                </div>
              ) : (
                (taskFilter === "due" ? dueFilteredTasks : openTasks).map(
                  (task) => (
                    <div
                      key={task.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-cd-surface-2/60"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Checkbox
                          checked={false}
                          onCheckedChange={(checked) => {
                            if (checked) {
                              toggleTaskMutation.mutate({
                                taskId: task.id,
                                complete: true,
                              });
                            }
                          }}
                          label={task.title}
                        />
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {task.projectTag && task.projectTag !== "personal" ? (
                          <span className="hidden font-mono text-2xs text-cd-faint sm:inline">
                            {task.projectTag}
                          </span>
                        ) : null}
                        {task.isOverdue ? (
                          <Badge tone="bad">Overdue</Badge>
                        ) : task.dueLabel ? (
                          <Badge tone={task.isDueToday ? "signal" : "muted"}>
                            {task.isDueToday ? "Today" : task.dueLabel}
                          </Badge>
                        ) : null}
                        <span
                          title={`Priority: ${task.priority}`}
                          className={cn(
                            "size-2 rounded-full",
                            PRIORITY_DOT[task.priority] ?? PRIORITY_DOT.medium,
                          )}
                        />
                      </div>
                    </div>
                  ),
                )
              )}
            </div>
          </section>

          {/* Habits Section */}
          <section className="rounded-xl border border-cd-line bg-cd-surface">
            <div className="flex items-center justify-between gap-2 border-b border-cd-line px-4 py-3">
              <div className="flex items-center gap-2">
                <h2 className="text-compact font-medium text-cd-text">
                  Habits
                </h2>
                <span className="font-mono text-2xs text-cd-faint tabular-nums">
                  {habitsDoneToday}/{habitsTotal} today
                </span>
              </div>
              <Link
                href="/admin/habits"
                className="text-xs text-cd-muted hover:text-cd-text"
              >
                Manage
              </Link>
            </div>

            {habitItems.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  icon={<Flame className="size-4" />}
                  title="No daily habits configured"
                  description="Add recurring habits to track streaks directly from Today."
                  action={
                    <Button size="sm" variant="outline" asChild>
                      <Link href="/admin/habits">Add habit</Link>
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-cd-line">
                {habitItems.map((habit) => (
                  <div
                    key={habit.name}
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <Checkbox
                      checked={habit.completedToday}
                      onCheckedChange={(checked) =>
                        toggleHabitMutation.mutate({
                          habitName: habit.name,
                          completed: checked,
                        })
                      }
                      label={habit.name}
                    />
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge
                        tone={habit.completedToday ? "ok" : "muted"}
                        className="font-mono tabular-nums"
                      >
                        {habit.streak}d streak
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right column: Goals + Finish Setup (if blockers exist) */}
        <div className="space-y-6 lg:col-span-5">
          {/* Active Goals */}
          <section className="rounded-xl border border-cd-line bg-cd-surface">
            <div className="flex items-center justify-between gap-2 border-b border-cd-line px-4 py-3">
              <h2 className="text-compact font-medium text-cd-text">Goals</h2>
              <Link
                href="/admin/goals"
                className="text-xs text-cd-muted hover:text-cd-text"
              >
                View all
              </Link>
            </div>

            {goalItems.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  title="No goals saved yet"
                  description="Store financial, career, or personal milestones to track live progress."
                  action={
                    <Button size="sm" variant="outline" asChild>
                      <Link href="/admin/goals">Create goal</Link>
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-cd-line">
                {goalItems.slice(0, 5).map((goal) => (
                  <div key={goal.id} className="space-y-2 px-4 py-3.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-compact font-medium text-cd-text">
                        {goal.title}
                      </span>
                      <span className="shrink-0 font-mono text-2xs text-cd-muted tabular-nums">
                        {formatGoalValue(
                          goal.current,
                          goal.target,
                          goal.unit,
                          goal.kind,
                        )}
                      </span>
                    </div>
                    <ProgressLine
                      value={goal.progressPct ?? 0}
                      tone={
                        (goal.progressPct ?? 0) >= 80
                          ? "ok"
                          : goal.status === "at_risk"
                            ? "signal"
                            : "default"
                      }
                      label={goal.title}
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Dynamic Finish Setup Card (renders ONLY when real DB blockers exist) */}
          {setupRemainingCount > 0 ? (
            <section className="rounded-xl border border-cd-line bg-cd-surface">
              <div className="flex items-center justify-between gap-2 border-b border-cd-line px-4 py-3">
                <h2 className="text-compact font-medium text-cd-text">
                  Finish setup
                </h2>
                <Badge tone="signal" className="font-mono tabular-nums">
                  {setupRemainingCount} remaining
                </Badge>
              </div>
              <div className="divide-y divide-cd-line">
                {setupItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="text-compact font-medium text-cd-text">
                        {item.label}
                      </p>
                      <p className="mt-0.5 text-xs text-cd-muted">
                        {item.detail}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" asChild>
                      <Link href={item.href}>{item.actionLabel}</Link>
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      <NewTaskSheet open={newTaskOpen} onOpenChange={setNewTaskOpen} />
    </div>
  );
}
