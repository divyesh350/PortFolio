/**
 * @file mobile-telemetry-strip.tsx
 * @description Horizontal swipe strip rendered below `lg` directly above the Center composer
 *              showing live loan progress, daily habits, and task counts.
 *
 * @responsibilities
 * - Render scroll-snapped telemetry cards using horizontal-only overscroll containment.
 * - Format Rupee amounts with `tabular-nums` alignment.
 * - Expose accessible carousel region and slide group landmarks.
 *
 * @dependencies
 * - src/server/jarvis/finance-repository.ts: FinanceSummaryData
 * - src/server/jarvis/habit-repository.ts: HabitItemStatus
 * - src/server/jarvis/money.ts: formatINR
 * - src/server/jarvis/task-repository.ts: TaskRecord
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import { formatINR } from "@/server/jarvis/money";
import type { TaskRecord } from "@/server/jarvis/task-repository";

interface MobileTelemetryStripProps {
  finance: FinanceSummaryData;
  habits: HabitItemStatus[];
  tasks: TaskRecord[];
}

export function MobileTelemetryStrip({
  finance,
  habits,
  tasks,
}: MobileTelemetryStripProps) {
  const completedHabits = habits.filter((h) => h.completedToday).length;
  const openTasks = tasks.filter((t) => t.status !== "completed");
  const completedTasks = tasks.length - openTasks.length;
  const loanPercent = finance.loan.percentPaid;

  return (
    <section
      role="region"
      aria-roledescription="carousel"
      aria-label="Live operational telemetry"
      data-testid="mobile-telemetry-strip"
      className="lg:hidden border-t border-line/70 bg-bg/60 shrink-0"
    >
      <div className="flex gap-2.5 overflow-x-auto snap-x snap-mandatory overscroll-x-contain touch-manipulation no-scrollbar px-3 py-2.5">
        {/* Slide 1: Loan Percent */}
        <div
          role="group"
          aria-roledescription="slide"
          aria-label="1 of 3"
          className="snap-start shrink-0 min-w-50 flex-1 rounded-lg border border-line bg-surface/95 px-3 py-2 space-y-1"
        >
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-mute">
            <span>Loan Cleared</span>
            <span className="font-bold text-amber tabular-nums">
              {loanPercent !== null ? `${loanPercent}%` : "Unset"}
            </span>
          </div>
          <p className="font-display text-lg font-black text-ink tabular-nums leading-none">
            {finance.loan.isConfigured &&
            finance.loan.remainingBalanceRupees !== null
              ? formatINR(finance.loan.remainingBalanceRupees)
              : "Unset"}
          </p>
          <p className="text-[10px] font-mono text-mute tabular-nums truncate">
            {finance.loan.isConfigured
              ? `${formatINR(finance.loan.totalPaidRupees)} paid`
              : "Set principal in chat"}
          </p>
        </div>

        {/* Slide 2: Habits */}
        <div
          role="group"
          aria-roledescription="slide"
          aria-label="2 of 3"
          className="snap-start shrink-0 min-w-47.5 flex-1 rounded-lg border border-line bg-surface/95 px-3 py-2 space-y-1"
        >
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-mute">
            <span>Daily Habits</span>
            <span className="font-bold text-emerald tabular-nums">
              {completedHabits}/{habits.length}
            </span>
          </div>
          <p className="font-display text-lg font-black text-ink tabular-nums leading-none">
            {habits.length === 0
              ? "None"
              : completedHabits === habits.length
                ? "All Done"
                : `${habits.length - completedHabits} Remaining`}
          </p>
          <p className="text-[10px] font-mono text-mute truncate">
            {habits.length > 0
              ? habits
                  .slice(0, 2)
                  .map((h) => `${h.name}${h.completedToday ? " ✓" : ""}`)
                  .join(" · ")
              : "Define habits in chat"}
          </p>
        </div>

        {/* Slide 3: Tasks */}
        <div
          role="group"
          aria-roledescription="slide"
          aria-label="3 of 3"
          className="snap-start shrink-0 min-w-47.5 flex-1 rounded-lg border border-line bg-surface/95 px-3 py-2 space-y-1"
        >
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-mute">
            <span>Today Tasks</span>
            <span className="font-bold text-arc tabular-nums">
              {completedTasks}/{tasks.length}
            </span>
          </div>
          <p className="font-display text-lg font-black text-ink tabular-nums leading-none">
            {openTasks.length} Open
          </p>
          <p className="text-[10px] font-mono text-mute truncate">
            {openTasks[0]?.title ?? "Queue clear"}
          </p>
        </div>
      </div>
    </section>
  );
}
