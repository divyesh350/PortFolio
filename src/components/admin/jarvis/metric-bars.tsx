/**
 * @file metric-bars.tsx
 * @description Compact metric cards for Debt Liquidation and Income Target driven strictly
 *              by stored LifeGoal and ScheduleWindow records. Renders "Unset" when personal
 *              targets have not been answered and saved yet.
 *
 * @responsibilities
 * - Render compact Loan metric card with large display numeral, paid/remaining caption, and thin progress bar.
 * - Render compact Income metric card with baseline/target progression.
 * - Highlight active stored ScheduleWindows for today.
 *
 * @dependencies
 * - src/components/ui/badge.tsx
 * - src/components/ui/card.tsx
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
  const hasBothIncomeValues =
    currentIncome !== null && targetIncome !== null && targetIncome > 0;
  const hasTargetOnly = currentIncome === null && targetIncome !== null;
  const hasCurrentOnly = currentIncome !== null && targetIncome === null;
  const incomePercent = hasBothIncomeValues
    ? Math.min(100, Math.round((currentIncome / targetIncome) * 100))
    : 0;

  return (
    <div className="space-y-3.5">
      {/* Compact Loan Metric Card */}
      <Card className="rounded-xl border-line bg-surface/80 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-mute">
            Debt Liquidation
          </span>
          {loan.percentPaid !== null && (
            <span className="text-[11px] font-mono font-bold text-gold">
              {loan.percentPaid}% Cleared
            </span>
          )}
        </div>

        <p className="font-display text-3xl font-black text-ink tabular-nums">
          {loan.isConfigured && loan.remainingBalanceRupees !== null
            ? formatINR(loan.remainingBalanceRupees)
            : "Unset"}
        </p>

        {loan.isConfigured &&
        loan.percentPaid !== null &&
        loan.remainingBalanceRupees !== null ? (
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
            <div className="flex justify-between text-[11px] text-mute font-mono tabular-nums">
              <span>{formatINR(loan.totalPaidRupees)} paid</span>
              <span>
                {loan.totalPrincipalRupees !== null
                  ? `${formatINR(loan.totalPrincipalRupees)} principal`
                  : "Principal unset"}
              </span>
            </div>
          </>
        ) : (
          <p className="text-[11px] font-mono text-mute">
            Loan principal is unset. Answer JARVIS in chat to track payoff.
          </p>
        )}
      </Card>

      {/* Compact Income Metric Card */}
      <Card className="rounded-xl border-line bg-surface/80 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-mute">
            Income Target
          </span>
          {hasBothIncomeValues && (
            <span className="text-[11px] font-mono font-bold text-arc">
              {incomePercent}%
            </span>
          )}
        </div>

        <p className="font-display text-3xl font-black text-ink tabular-nums">
          {targetIncome !== null
            ? `${formatINR(targetIncome)}/mo`
            : currentIncome !== null
              ? `${formatINR(currentIncome)}/mo`
              : "Unset"}
        </p>

        {hasBothIncomeValues ? (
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
            <div className="flex justify-between text-[11px] text-mute font-mono tabular-nums">
              <span>Current: {formatINR(currentIncome)}</span>
              <span>{finance.relocation.label || `${goals.length} goals`}</span>
            </div>
          </>
        ) : hasTargetOnly ? (
          <div className="flex justify-between text-[11px] text-mute font-mono tabular-nums">
            <span>Baseline unset</span>
            <span>{finance.relocation.label || `${goals.length} goals`}</span>
          </div>
        ) : hasCurrentOnly ? (
          <div className="flex justify-between text-[11px] text-mute font-mono tabular-nums">
            <span>Current: {formatINR(currentIncome)}</span>
            <span>Target unset</span>
          </div>
        ) : (
          <p className="text-[11px] font-mono text-mute">
            Income targets are unset ({goals.length} stored goals total).
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-line/50">
          {scheduleWindows.length === 0 ? (
            <Badge className="border-line text-mute font-mono text-[10px]">
              Schedule: Unset
            </Badge>
          ) : todaysWindows.length === 0 ? (
            <Badge className="border-line text-mute font-mono text-[10px]">
              No blocks today
            </Badge>
          ) : (
            todaysWindows.map((w) => (
              <Badge
                key={w.id}
                className="border-arc/50 bg-arc/10 text-arc font-mono text-[10px]"
              >
                {w.name}: {w.startTime}
                {w.endTime ? `–${w.endTime}` : ""} IST
              </Badge>
            ))
          )}
        </div>
      </Card>
    </div>
  );
}
