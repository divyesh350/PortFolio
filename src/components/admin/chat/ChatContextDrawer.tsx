/**
 * @file ChatContextDrawer.tsx
 * @description Collapsible right-hand context panel on `/admin/chat` backed by canonical
 *              `StateQueryService` (`/api/admin/state/summary`) so tasks, habits, goals,
 *              and money match Today 1:1.
 */

"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { ADMIN_DOMAINS_UPDATED_EVENT } from "@/components/admin/notifications/notification-center";
import { Badge } from "@/components/ui/badge";
import { ProgressLine } from "@/components/ui/progress-line";
import { Checkbox } from "@/components/ui/toggle";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatINR } from "@/server/jarvis/money";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";

interface ChatContextDrawerProps {
  open: boolean;
  onClose: () => void;
  initialSummary: StateSummaryPayload | null;
  pendingProposals: JarvisProposalRecord[];
  onPromptSelect?: (prompt: string) => void;
}

type QuickToggleVars =
  | { kind: "task_complete"; taskId: string }
  | { kind: "habit_mark" | "habit_unmark"; habitName: string };

function getClientTodayIstDateKey(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function applyOptimisticSummaryToggle(
  prev: StateSummaryPayload,
  vars: QuickToggleVars,
): StateSummaryPayload {
  const openTasks = Array.isArray(prev.tasks?.open) ? prev.tasks.open : [];
  const recentlyCompleted = Array.isArray(prev.tasks?.recentlyCompleted)
    ? prev.tasks.recentlyCompleted
    : [];
  const habitItems = Array.isArray(prev.habits?.items) ? prev.habits.items : [];

  if (vars.kind === "task_complete") {
    const hit = openTasks.find((t) => t.id === vars.taskId);
    if (!hit) return prev;
    return {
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
        open: openTasks.filter((t) => t.id !== vars.taskId),
        recentlyCompleted: [
          {
            id: hit.id,
            title: hit.title,
            updatedAt: new Date().toISOString(),
          },
          ...recentlyCompleted,
        ],
      },
    };
  }

  const completed = vars.kind === "habit_mark";
  const nextItems = habitItems.map((h) => {
    if (h.name !== vars.habitName) return h;
    return {
      ...h,
      completedToday: completed,
      streak: completed
        ? h.streak + (h.completedToday ? 0 : 1)
        : Math.max(0, h.streak - (h.completedToday ? 1 : 0)),
    };
  });
  const doneToday = nextItems.filter((h) => h.completedToday).length;
  return {
    ...prev,
    habits: {
      ...prev.habits,
      doneToday,
      pendingToday: Math.max(0, nextItems.length - doneToday),
      items: nextItems,
    },
  };
}

export function ChatContextDrawer({
  open,
  onClose,
  initialSummary,
  pendingProposals,
  onPromptSelect,
}: ChatContextDrawerProps) {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const { data: summary } = useQuery<StateSummaryPayload>({
    queryKey: ["admin-state-summary", "chat-context"],
    queryFn: async () => {
      const res = await fetch(
        "/api/admin/state/summary?includeHealth=false&includeSetup=false",
        {
          cache: "no-store",
        },
      );
      if (!res.ok) throw new Error("Failed loading context summary");
      return res.json();
    },
    initialData: initialSummary ?? undefined,
    staleTime: 15_000,
  });

  const quickToggleMutation = useMutation({
    mutationFn: async (vars: QuickToggleVars) => {
      const res = await fetch("/api/jarvis/actions/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          vars.kind === "task_complete"
            ? { kind: "task_complete", taskId: vars.taskId }
            : {
                kind: vars.kind,
                habitName: vars.habitName,
                date: summary?.istDateKey || getClientTodayIstDateKey(),
              },
        ),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        mutatedDomains?: string[];
      };
      if (!res.ok || json.ok === false) {
        throw new Error(json.error || "Update failed.");
      }
      return json;
    },
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ["admin-state-summary"] });
      const prevContext = queryClient.getQueryData<StateSummaryPayload>([
        "admin-state-summary",
        "chat-context",
      ]);
      const prevToday = queryClient.getQueryData<StateSummaryPayload>([
        "admin-state-summary",
        "today",
      ]);
      if (prevContext) {
        queryClient.setQueryData(
          ["admin-state-summary", "chat-context"],
          applyOptimisticSummaryToggle(prevContext, vars),
        );
      }
      if (prevToday) {
        queryClient.setQueryData(
          ["admin-state-summary", "today"],
          applyOptimisticSummaryToggle(prevToday, vars),
        );
      }
      return { prevContext, prevToday };
    },
    onSuccess: (json) => {
      if (
        Array.isArray(json.mutatedDomains) &&
        json.mutatedDomains.length > 0
      ) {
        window.dispatchEvent(
          new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
            detail: { domains: json.mutatedDomains },
          }),
        );
      }
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prevContext) {
        queryClient.setQueryData(
          ["admin-state-summary", "chat-context"],
          ctx.prevContext,
        );
      }
      if (ctx?.prevToday) {
        queryClient.setQueryData(
          ["admin-state-summary", "today"],
          ctx.prevToday,
        );
      }
      pushToast({
        title: "Action failed",
        description: err instanceof Error ? err.message : "Could not update.",
        tone: "bad",
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-state-summary"] });
    },
  });

  if (!open) return null;

  const openTasks = Array.isArray(summary?.tasks?.open)
    ? summary.tasks.open
    : [];
  const habitItems = Array.isArray(summary?.habits?.items)
    ? summary.habits.items
    : [];
  const goalItems = Array.isArray(summary?.goals?.items)
    ? summary.goals.items
    : [];
  const money = summary?.money;

  return (
    <aside
      aria-label="Workspace Context"
      className={cn(
        "fixed inset-y-0 right-0 z-40 flex w-75 max-w-[85vw] flex-col border-l border-cd-line bg-cd-surface xl:static xl:z-auto xl:h-full xl:w-75 xl:shrink-0",
      )}
    >
      <div className="flex h-12 items-center justify-between border-b border-cd-line px-4">
        <span className="font-mono text-2xs tracking-eyebrow text-cd-faint uppercase">
          Live Context
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close context panel"
          className="cursor-pointer rounded-md p-1 text-cd-muted hover:bg-cd-surface-2 hover:text-cd-text"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4 text-compact">
        {/* Pending Proposals */}
        {pendingProposals.length > 0 ? (
          <section className="space-y-2 rounded-lg border border-cd-line-strong bg-cd-surface-2 p-3">
            <div className="flex items-center justify-between">
              <span className="font-mono text-3xs tracking-label text-cd-text uppercase">
                Pending approvals
              </span>
              <Badge tone="signal" className="font-mono tabular-nums">
                {pendingProposals.length}
              </Badge>
            </div>
            <p className="text-xs text-cd-muted">
              Review queued writes inline below the transcript before
              committing.
            </p>
          </section>
        ) : null}

        {/* Open Tasks */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-2xs tracking-label text-cd-faint uppercase">
              Open Tasks ({summary?.tasks?.openCount ?? 0})
            </h3>
            <Link
              href="/admin/workspace"
              className="text-2xs text-cd-muted hover:text-cd-text"
            >
              All
            </Link>
          </div>
          {openTasks.length > 0 ? (
            <div className="space-y-2">
              {openTasks.slice(0, 5).map((task) => (
                <div
                  key={task.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-2"
                >
                  <Checkbox
                    checked={false}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        quickToggleMutation.mutate({
                          kind: "task_complete",
                          taskId: task.id,
                        });
                      }
                    }}
                    label={task.title}
                  />
                  {task.isOverdue ? (
                    <Badge tone="bad" className="shrink-0">
                      Late
                    </Badge>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-cd-faint">No open tasks right now.</p>
          )}
        </section>

        {/* Habits */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-2xs tracking-label text-cd-faint uppercase">
              Habits ({summary?.habits?.doneToday ?? 0}/
              {summary?.habits?.total ?? 0})
            </h3>
            <Link
              href="/admin/habits"
              className="text-2xs text-cd-muted hover:text-cd-text"
            >
              Manage
            </Link>
          </div>
          {habitItems.length > 0 ? (
            <div className="space-y-1.5">
              {habitItems.map((h) => (
                <div
                  key={h.name}
                  className="flex items-center justify-between rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-2"
                >
                  <Checkbox
                    checked={h.completedToday}
                    onCheckedChange={(checked) =>
                      quickToggleMutation.mutate({
                        kind: checked ? "habit_mark" : "habit_unmark",
                        habitName: h.name,
                      })
                    }
                    label={h.name}
                  />
                  <span className="font-mono text-2xs text-cd-faint tabular-nums">
                    {h.streak}d
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-cd-faint">No habits configured.</p>
          )}
        </section>

        {/* Goals & Money */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-2xs tracking-label text-cd-faint uppercase">
              Goals & Money
            </h3>
            <Link
              href="/admin/goals"
              className="text-2xs text-cd-muted hover:text-cd-text"
            >
              Goals
            </Link>
          </div>
          <div className="space-y-2 rounded-lg border border-cd-line bg-cd-bg/60 p-3">
            {goalItems.slice(0, 3).map((g) => (
              <div key={g.id} className="space-y-1">
                <div className="flex justify-between gap-2 text-xs">
                  <span className="truncate">{g.title}</span>
                  <span className="font-mono text-2xs text-cd-muted tabular-nums">
                    {g.progressPct !== null ? `${g.progressPct}%` : g.status}
                  </span>
                </div>
                <ProgressLine value={g.progressPct ?? 0} label={g.title} />
              </div>
            ))}
            {money ? (
              <div className="flex items-center justify-between border-t border-cd-line pt-2 text-xs text-cd-muted">
                <span>
                  {money.loanConfigured ? "Loan remaining" : "Month spend"}
                </span>
                <span className="font-mono font-medium text-cd-text tabular-nums">
                  {money.loanConfigured
                    ? formatINR(money.loanRemainingRupees ?? 0)
                    : formatINR(money.monthlyExpensesRupees ?? 0)}
                </span>
              </div>
            ) : null}
          </div>
        </section>

        {/* Quick context prompt helper */}
        {onPromptSelect && process.env.NODE_ENV === "development" ? (
          <section className="space-y-1.5 border-t border-cd-line pt-3">
            <p className="font-mono text-3xs tracking-label text-cd-faint uppercase">
              Verify via StateQuery
            </p>
            <button
              type="button"
              onClick={() =>
                onPromptSelect(
                  "With complete details, with the task name, what and all we have.",
                )
              }
              className="w-full cursor-pointer rounded-lg border border-cd-line bg-cd-bg px-2.5 py-2 text-left text-xs text-cd-muted transition-colors hover:border-cd-line-strong hover:text-cd-text"
            >
              Dump full state summary
            </button>
          </section>
        ) : null}
      </div>
    </aside>
  );
}
