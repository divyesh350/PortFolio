/**
 * @file metric-bars.tsx
 * @description Visual progress bars and schedule indicators driven strictly by stored
 *              LifeGoal and ScheduleWindow records. Renders "Unset" when personal targets
 *              have not been answered and saved yet.
 *
 * @responsibilities
 * - Render loan liquidation progress bar when a loan principal LifeGoal exists.
 * - Render income scaling progress bar when current and target income LifeGoals exist.
 * - Highlight active stored ScheduleWindows for today without any hardcoded clock times.
 *
 * @dependencies
 * - src/components/ui/card.tsx
 * - src/components/ui/badge.tsx
 * - src/server/jarvis/money.ts
 * - src/server/jarvis/profile-repository.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import type { CSSProperties } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import { formatINR } from "@/server/jarvis/money";
import type {
  LifeGoalRecord,
  ScheduleWindowRecord,
} from "@/server/jarvis/profile-repository";
import { isTodayInScheduleWindow } from "@/server/jarvis/schedule-utils";

interface MetricBarsProps {
  finance: FinanceSummaryData;
  scheduleWindows: ScheduleWindowRecord[];
  goals?: LifeGoalRecord[];
}

export function MetricBars({
  finance,
  scheduleWindows,
  goals = [],
}: MetricBarsProps) {
  const loan = finance.loan;
  const todaysWindows = scheduleWindows.filter((w) =>
    isTodayInScheduleWindow(w),
  );

  const currentIncome = finance.income.currentTargetRupees;
  const targetIncome = finance.income.goalTargetRupees;
  const hasIncomeTargets =
    currentIncome !== null && targetIncome !== null && targetIncome > 0;
  const incomePercent = hasIncomeTargets
    ? Math.min(100, Math.round((currentIncome! / targetIncome!) * 100))
    : 0;

  return (
    <Card className="border-line p-4 space-y-4">
      {/* Stored Schedule Windows */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div className="flex flex-wrap items-center gap-2">
          {scheduleWindows.length === 0 ? (
            <Badge className="border-line text-mute font-mono text-[11px]">
              Schedule: Unset
            </Badge>
          ) : todaysWindows.length === 0 ? (
            <Badge className="border-line text-mute font-mono text-[11px]">
              No blocks scheduled today
            </Badge>
          ) : (
            todaysWindows.map((w) => (
              <Badge
                key={w.id}
                className="border-arc/60 bg-arc/10 text-arc font-mono text-[11px]"
              >
                {w.name}: {w.startTime}
                {w.endTime ? `–${w.endTime}` : ""} IST
              </Badge>
            ))
          )}
        </div>

        {finance.relocation.label && (
          <span className="text-[11px] font-mono text-gold font-medium">
            {finance.relocation.label}
          </span>
        )}
      </div>

      {/* Loan Payoff Liquidation Bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs gap-2">
          <span className="font-display uppercase font-bold tracking-wider text-ink">
            Debt Liquidation
          </span>
          {loan.isConfigured &&
          loan.totalPrincipalRupees !== null &&
          loan.remainingBalanceRupees !== null ? (
            <span className="font-mono text-mute">
              {formatINR(loan.totalPaidRupees)} paid /{" "}
              <strong className="text-red font-bold">
                {formatINR(loan.remainingBalanceRupees)} left
              </strong>
            </span>
          ) : (
            <span className="font-mono text-mute">Unset</span>
          )}
        </div>

        {loan.isConfigured && loan.percentPaid !== null ? (
          <>
            <progress
              className="jarvis-progress border border-line"
              value={loan.percentPaid}
              max={100}
              aria-label="Loan payoff progress"
              style={
                { "--progress-bar-fill": "var(--color-gold)" } as CSSProperties
              }
            />
            <div className="flex justify-between text-[10px] text-mute font-mono">
              <span>
                {loan.monthlyTargetRupees !== null
                  ? `Monthly target: ${formatINR(loan.monthlyTargetRupees)}/mo`
                  : "Monthly target: Unset"}
              </span>
              <span>{loan.percentPaid}% Cleared</span>
            </div>
          </>
        ) : (
          <p className="text-[11px] font-mono text-mute">
            Loan principal is unset. Answer JARVIS in chat to track payoff.
          </p>
        )}
      </div>

      {/* Income Scaling Bar */}
      <div className="space-y-1.5 pt-1">
        <div className="flex items-center justify-between text-xs gap-2">
          <span className="font-display uppercase font-bold tracking-wider text-ink">
            Income Target
          </span>
          {hasIncomeTargets ? (
            <span className="font-mono text-mute">
              {formatINR(currentIncome!)} &rarr;{" "}
              <strong className="text-arc font-bold">
                {formatINR(targetIncome!)}/mo
              </strong>
            </span>
          ) : (
            <span className="font-mono text-mute">Unset</span>
          )}
        </div>

        {hasIncomeTargets ? (
          <>
            <progress
              className="jarvis-progress border border-line"
              value={incomePercent}
              max={100}
              aria-label="Income progression"
              style={
                { "--progress-bar-fill": "var(--color-arc)" } as CSSProperties
              }
            />
            <div className="flex justify-between text-[10px] text-mute font-mono">
              <span>Current: {formatINR(currentIncome!)}</span>
              <span>Goal ({incomePercent}%)</span>
            </div>
          </>
        ) : (
          <p className="text-[11px] font-mono text-mute">
            Income targets are unset ({goals.length} stored goals total).
          </p>
        )}
      </div>
    </Card>
  );
}
