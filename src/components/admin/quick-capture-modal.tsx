/**
 * @file quick-capture-modal.tsx
 * @description Global ⌘K quick-capture palette for admin routes.
 */

"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  ADMIN_NAV_GROUPS,
  type AdminNavLink,
} from "@/components/admin/admin-nav";
import {
  createLifeOsGoalFromUiAction,
  createTaskFromUiAction,
  logExpenseFromUiAction,
  toggleHabitAction,
} from "@/server/actions/jarvis-phase2.actions";
import { createReminderFromUiAction } from "@/server/actions/notification.actions";

type QuickMode = "nav" | "task" | "habit" | "expense" | "goal" | "reminder";

interface QuickCaptureModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function QuickCaptureModal({
  open,
  onOpenChange,
}: QuickCaptureModalProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<QuickMode>("nav");
  const [status, setStatus] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const flatLinks: AdminNavLink[] = ADMIN_NAV_GROUPS.flatMap((g) => g.links);
  const navMatches = flatLinks.filter((l) =>
    l.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setQuery("");
      setMode("nav");
      setStatus(null);
    }
    onOpenChange(next);
  };

  const runNav = (href: string) => {
    handleOpenChange(false);
    router.push(href);
  };

  const handleQuickAction = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    startTransition(async () => {
      setStatus(null);
      if (mode === "task") {
        const res = await createTaskFromUiAction(trimmed, "medium");
        setStatus(
          res.success ? `Task added: ${trimmed}` : (res.error ?? "Failed"),
        );
      } else if (mode === "habit") {
        const res = await toggleHabitAction(trimmed, true);
        setStatus(
          res.success ? `Logged habit: ${trimmed}` : (res.error ?? "Failed"),
        );
      } else if (mode === "expense") {
        const parts = trimmed.split("|").map((p) => p.trim());
        const amount = Number(parts[0]);
        const category = parts[1] ?? "general";
        const description = parts[2] ?? trimmed;
        if (!Number.isFinite(amount) || amount <= 0) {
          setStatus("Expense format: amount | category | description");
          return;
        }
        const res = await logExpenseFromUiAction(amount, category, description);
        setStatus(res.success ? "Expense logged." : (res.error ?? "Failed"));
      } else if (mode === "goal") {
        const res = await createLifeOsGoalFromUiAction({ title: trimmed });
        setStatus(
          res.success ? `Goal created: ${trimmed}` : (res.error ?? "Failed"),
        );
      } else if (mode === "reminder") {
        const parts = trimmed.split("|").map((p) => p.trim());
        const message = parts[0] ?? trimmed;
        const when = parts[1];
        const triggerAt =
          when && !Number.isNaN(Date.parse(when))
            ? new Date(when).toISOString()
            : nextIstMorningIso();
        const res = await createReminderFromUiAction({
          message,
          triggerAt,
          recurrence: "once",
          category: "general",
        });
        setStatus(
          res.success ? "Reminder scheduled." : (res.error ?? "Failed"),
        );
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent title="Quick Capture" className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["nav", "Jump"],
              ["task", "Task"],
              ["habit", "Habit"],
              ["expense", "Expense"],
              ["goal", "Goal"],
              ["reminder", "Reminder"],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              type="button"
              size="sm"
              variant={mode === key ? "default" : "ghost"}
              className="text-[10px] font-mono uppercase"
              onClick={() => setMode(key)}
            >
              {label}
            </Button>
          ))}
        </div>

        {mode === "nav" ? (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {(query ? navMatches : flatLinks).map((link) => (
              <button
                key={link.href}
                type="button"
                className="w-full text-left rounded-lg border border-line/60 px-3 py-2 text-sm hover:border-arc/40"
                onClick={() => runNav(link.href)}
              >
                {link.label}
              </button>
            ))}
          </div>
        ) : (
          <form onSubmit={handleQuickAction} className="space-y-3">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={placeholderForMode(mode)}
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm"
              autoFocus
            />
            <Button type="submit" disabled={isPending} className="w-full">
              {isPending ? "Saving…" : "Save"}
            </Button>
          </form>
        )}

        {mode === "nav" && (
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter destinations…"
            className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm"
          />
        )}

        {status ? (
          <p className="text-xs font-mono text-arc" role="status">
            {status}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function placeholderForMode(mode: QuickMode): string {
  switch (mode) {
    case "task":
      return "Task title";
    case "habit":
      return "Habit name to log today";
    case "expense":
      return "amount | category | description";
    case "goal":
      return "New goal title";
    case "reminder":
      return "message | optional ISO trigger time";
    default:
      return "";
  }
}

function nextIstMorningIso(): string {
  const now = new Date();
  const ist = new Date(
    now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }),
  );
  ist.setDate(ist.getDate() + (ist.getHours() >= 8 ? 1 : 0));
  ist.setHours(8, 0, 0, 0);
  return new Date(
    ist.getTime() - ist.getTimezoneOffset() * 60_000,
  ).toISOString();
}
