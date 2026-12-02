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
      const res = await fetch("/api/admin/state/summary?includeHealth=false", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed loading context summary");
      return res.json();
    },
    initialData: initialSummary ?? undefined,
    staleTime: 15_000,
  });

  const quickToggleMutation = useMutation({
    mutationFn: async (
      vars:
        | { kind: "task_complete"; taskId: string }
        | { kind: "habit_mark" | "habit_unmark"; habitName: string },
    ) => {
      const res = await fetch("/api/jarvis/actions/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          vars.kind === "task_complete"
            ? { kind: "task_complete", taskId: vars.taskId }
            : {
                kind: vars.kind,
                habitName: vars.habitName,
                date: summary?.istDateKey,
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
    onSuccess: (json) => {
      void queryClient.invalidateQueries({ queryKey: ["admin-state-summary"] });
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
    onError: (err) => {
      pushToast({
        title: "Action failed",
        description: err instanceof Error ? err.message : "Could not update.",
        tone: "bad",
      });
    },
  });

  if (!open) return null;

  return (
    <aside
      aria-label="Workspace Context"
      className={cn(
        "fixed inset-y-0 right-0 z-40 flex w-[300px] max-w-[85vw] flex-col border-l border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] xl:static xl:z-auto xl:h-full xl:w-[300px] xl:shrink-0",
      )}
    >
      <div className="flex h-12 items-center justify-between border-b border-[var(--cd-line,#222226)] px-4">
        <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-[var(--cd-faint,#7d7d86)]">
          Live Context
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close context panel"
          className="rounded-md p-1 text-[var(--cd-muted,#9b9ba3)] hover:bg-[var(--cd-surface-2,#17171b)] hover:text-[var(--cd-text,#e9e9e7)] cursor-pointer"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4 text-[13px]">
        {/* Pending Proposals */}
        {pendingProposals.length > 0 ? (
          <section className="space-y-2 rounded-lg border border-[var(--cd-signal,#f5a524)]/40 bg-[var(--cd-signal,#f5a524)]/8 p-3">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--cd-signal,#f5a524)]">
                Pending approvals
              </span>
              <Badge tone="signal" className="font-mono tabular-nums">
                {pendingProposals.length}
              </Badge>
            </div>
            <p className="text-xs text-[var(--cd-muted,#9b9ba3)]">
              Review queued writes inline below the transcript before
              committing.
            </p>
          </section>
        ) : null}

        {/* Open Tasks */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--cd-faint,#7d7d86)]">
              Open Tasks ({summary?.tasks.openCount ?? 0})
            </h3>
            <Link
              href="/admin/workspace"
              className="text-[11px] text-[var(--cd-muted,#9b9ba3)] hover:text-[var(--cd-text,#e9e9e7)]"
            >
              All
            </Link>
          </div>
          {summary && summary.tasks.open.length > 0 ? (
            <div className="space-y-2">
              {summary.tasks.open.slice(0, 5).map((task) => (
                <div
                  key={task.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)]/60 px-2.5 py-2"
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
            <p className="text-xs text-[var(--cd-faint,#7d7d86)]">
              No open tasks right now.
            </p>
          )}
        </section>

        {/* Habits */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--cd-faint,#7d7d86)]">
              Habits ({summary?.habits.doneToday ?? 0}/
              {summary?.habits.total ?? 0})
            </h3>
            <Link
              href="/admin/habits"
              className="text-[11px] text-[var(--cd-muted,#9b9ba3)] hover:text-[var(--cd-text,#e9e9e7)]"
            >
              Manage
            </Link>
          </div>
          {summary && summary.habits.items.length > 0 ? (
            <div className="space-y-1.5">
              {summary.habits.items.map((h) => (
                <div
                  key={h.name}
                  className="flex items-center justify-between rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)]/60 px-2.5 py-2"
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
                  <span className="font-mono text-[11px] text-[var(--cd-faint,#7d7d86)] tabular-nums">
                    {h.streak}d
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[var(--cd-faint,#7d7d86)]">
              No habits configured.
            </p>
          )}
        </section>

        {/* Goals & Money */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--cd-faint,#7d7d86)]">
              Goals & Money
            </h3>
            <Link
              href="/admin/goals"
              className="text-[11px] text-[var(--cd-muted,#9b9ba3)] hover:text-[var(--cd-text,#e9e9e7)]"
            >
              Goals
            </Link>
          </div>
          <div className="space-y-2 rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)]/60 p-3">
            {summary?.goals.items.slice(0, 3).map((g) => (
              <div key={g.id} className="space-y-1">
                <div className="flex justify-between gap-2 text-xs">
                  <span className="truncate">{g.title}</span>
                  <span className="font-mono text-[11px] text-[var(--cd-muted,#9b9ba3)] tabular-nums">
                    {g.progressPct !== null ? `${g.progressPct}%` : g.status}
                  </span>
                </div>
                <ProgressLine value={g.progressPct ?? 0} label={g.title} />
              </div>
            ))}
            {summary ? (
              <div className="flex items-center justify-between border-t border-[var(--cd-line,#222226)] pt-2 text-xs text-[var(--cd-muted,#9b9ba3)]">
                <span>
                  {summary.money.loanConfigured
                    ? "Loan remaining"
                    : "Month spend"}
                </span>
                <span className="font-mono font-medium text-[var(--cd-text,#e9e9e7)] tabular-nums">
                  {summary.money.loanConfigured
                    ? formatINR(summary.money.loanRemainingRupees ?? 0)
                    : formatINR(summary.money.monthlyExpensesRupees)}
                </span>
              </div>
            ) : null}
          </div>
        </section>

        {/* Quick context prompt helper */}
        {onPromptSelect ? (
          <section className="space-y-1.5 border-t border-[var(--cd-line,#222226)] pt-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--cd-faint,#7d7d86)]">
              Verify via StateQuery
            </p>
            <button
              type="button"
              onClick={() =>
                onPromptSelect(
                  "With complete details, with the task name, what and all we have.",
                )
              }
              className="w-full rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)] px-2.5 py-2 text-left text-xs text-[var(--cd-muted,#9b9ba3)] transition-colors hover:border-[var(--cd-line-strong,#2e2e33)] hover:text-[var(--cd-text,#e9e9e7)] cursor-pointer"
            >
              Dump full state summary
            </button>
          </section>
        ) : null}
      </div>
    </aside>
  );
}
