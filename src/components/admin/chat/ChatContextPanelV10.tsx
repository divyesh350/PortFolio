"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ADMIN_DOMAINS_UPDATED_EVENT } from "@/components/admin/notifications/notification-center";
import { ProgressLine } from "@/components/ui/progress-line";
import { Checkbox } from "@/components/ui/toggle";
import { useToast } from "@/components/ui/toast";
// import { cn } from "@/lib/cn"; // unused
import { formatINR } from "@/server/jarvis/money";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";

interface ChatContextPanelV10Props {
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

export function ChatContextPanelV10({
  pendingProposals,
  onPromptSelect,
}: ChatContextPanelV10Props) {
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
    <div
      className="flex-1 space-y-5 overflow-y-auto p-4"
      style={{ fontSize: "13px" }}
    >
      {/* Pending Proposals */}
      {pendingProposals.length > 0 ? (
        <section
          style={{
            border: "1px solid var(--chat-line)",
            borderRadius: "8px",
            padding: "8px 10px",
            background: "var(--chat-sub)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: "4px",
            }}
          >
            <span
              style={{
                font: "11px ui-monospace, Menlo, monospace",
                letterSpacing: "0.1em",
                textTransform: "uppercase",
                color: "var(--chat-mut)",
              }}
            >
              Pending approvals
            </span>
            <span
              style={{
                border: "1px solid var(--chat-line)",
                borderRadius: "99px",
                padding: "2px 8px",
                font: "10.5px ui-monospace, Menlo, monospace",
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                color: "var(--chat-fg)",
                background: "rgba(233, 233, 231, 0.1)",
              }}
            >
              {pendingProposals.length}
            </span>
          </div>
          <p style={{ fontSize: "12px", color: "var(--chat-mut)", margin: 0 }}>
            Review queued writes inline below the transcript before committing.
          </p>
        </section>
      ) : null}

      {/* Open Tasks */}
      <section>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "8px",
          }}
        >
          <h3
            style={{
              font: "11px ui-monospace, Menlo, monospace",
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: "var(--chat-mut)",
              margin: 0,
            }}
          >
            Open Tasks ({summary?.tasks?.openCount ?? 0})
          </h3>
          <a
            href="/admin/workspace"
            style={{
              fontSize: "11px",
              color: "var(--chat-mut)",
              textDecoration: "none",
            }}
          >
            All
          </a>
        </div>
        {openTasks.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            {openTasks.slice(0, 5).map((task) => (
              <div
                key={task.id}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: "8px",
                  border: "1px solid var(--chat-line)",
                  borderRadius: "8px",
                  background: "rgba(0,0,0,0.2)",
                  padding: "7px 10px",
                }}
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
                  <span
                    style={{
                      border: "1px solid var(--chat-fg)",
                      borderRadius: "99px",
                      padding: "2px 8px",
                      font: "10.5px ui-monospace, Menlo, monospace",
                      textTransform: "uppercase",
                      letterSpacing: "0.05em",
                      color: "var(--chat-fg)",
                      background: "rgba(248, 113, 113, 0.15)",
                    }}
                  >
                    Late
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <p style={{ fontSize: "11px", color: "var(--chat-mut)", margin: 0 }}>
            No open tasks right now.
          </p>
        )}
      </section>

      {/* Habits */}
      <section>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "8px",
          }}
        >
          <h3
            style={{
              font: "11px ui-monospace, Menlo, monospace",
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: "var(--chat-mut)",
              margin: 0,
            }}
          >
            Habits ({summary?.habits?.doneToday ?? 0}/
            {summary?.habits?.total ?? 0})
          </h3>
          <a
            href="/admin/habits"
            style={{
              fontSize: "11px",
              color: "var(--chat-mut)",
              textDecoration: "none",
            }}
          >
            Manage
          </a>
        </div>
        {habitItems.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
            {habitItems.map((h) => (
              <div
                key={h.name}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  border: "1px solid var(--chat-line)",
                  borderRadius: "8px",
                  background: "rgba(0,0,0,0.2)",
                  padding: "7px 10px",
                }}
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
                <span
                  style={{
                    font: "10.5px ui-monospace, Menlo, monospace",
                    color: "var(--chat-mut)",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {h.streak}d
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p style={{ fontSize: "11px", color: "var(--chat-mut)", margin: 0 }}>
            No habits configured.
          </p>
        )}
      </section>

      {/* Goals & Money */}
      <section>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "8px",
          }}
        >
          <h3
            style={{
              font: "11px ui-monospace, Menlo, monospace",
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: "var(--chat-mut)",
              margin: 0,
            }}
          >
            Goals & Money
          </h3>
          <a
            href="/admin/goals"
            style={{
              fontSize: "11px",
              color: "var(--chat-mut)",
              textDecoration: "none",
            }}
          >
            Goals
          </a>
        </div>
        <div
          style={{
            border: "1px solid var(--chat-line)",
            borderRadius: "8px",
            background: "rgba(0,0,0,0.2)",
            padding: "8px 10px",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {goalItems.slice(0, 3).map((g) => (
              <div
                key={g.id}
                style={{ display: "flex", flexDirection: "column", gap: "4px" }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "8px",
                    fontSize: "11px",
                  }}
                >
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {g.title}
                  </span>
                  <span
                    style={{
                      font: "10.5px ui-monospace, Menlo, monospace",
                      color: "var(--chat-mut)",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {g.progressPct !== null ? `${g.progressPct}%` : g.status}
                  </span>
                </div>
                <ProgressLine value={g.progressPct ?? 0} label={g.title} />
              </div>
            ))}
            {money ? (
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  borderTop: "1px solid var(--chat-line)",
                  paddingTop: "8px",
                  fontSize: "11px",
                  color: "var(--chat-mut)",
                }}
              >
                <span>
                  {money.loanConfigured ? "Loan remaining" : "Month spend"}
                </span>
                <span
                  style={{
                    font: "10.5px ui-monospace, Menlo, monospace",
                    color: "var(--chat-fg)",
                    fontVariantNumeric: "tabular-nums",
                    fontWeight: 500,
                  }}
                >
                  {money.loanConfigured
                    ? formatINR(money.loanRemainingRupees ?? 0)
                    : formatINR(money.monthlyExpensesRupees ?? 0)}
                </span>
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* Quick context prompt helper (dev only) */}
      {onPromptSelect && process.env.NODE_ENV === "development" ? (
        <section
          style={{ borderTop: "1px solid var(--chat-line)", paddingTop: "8px" }}
        >
          <p
            style={{
              font: "11px ui-monospace, Menlo, monospace",
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: "var(--chat-mut)",
              marginBottom: "4px",
            }}
          >
            Verify via StateQuery
          </p>
          <button
            type="button"
            onClick={() =>
              onPromptSelect(
                "With complete details, with the task name, what and all we have.",
              )
            }
            style={{
              width: "100%",
              textAlign: "left",
              border: "1px solid var(--chat-line)",
              borderRadius: "8px",
              background: "rgba(0,0,0,0.2)",
              padding: "7px 10px",
              fontSize: "11px",
              color: "var(--chat-mut)",
              cursor: "pointer",
              transition: "border-color 0.15s, color 0.15s",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.borderColor = "var(--chat-fg)";
              e.currentTarget.style.color = "var(--chat-fg)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = "var(--chat-line)";
              e.currentTarget.style.color = "var(--chat-mut)";
            }}
          >
            Dump full state summary
          </button>
        </section>
      ) : null}
    </div>
  );
}
