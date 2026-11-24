/**
 * @file metric-bars.tsx
 * @description Visual progress bars and targets tracker for debt payoff (₹66,000),
 *              income scaling (₹28,000 -> ₹50,000+), and study/gym schedule indicators.
 *
 * @responsibilities
 * - Render loan liquidation progress bar toward zero debt.
 * - Render career income transition progress bar toward ₹50,000+.
 * - Highlight schedule context (gym day active, 9:15 PM–11:15 PM study block).
 *
 * @dependencies
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/badge.tsx: Status badge
 * - src/server/jarvis/life-targets.ts: Constants and helpers
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 * - src/app/admin/(dashboard)/jarvis/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  formatINR,
  isGymDay,
  LIFE_TARGETS,
} from "@/server/jarvis/life-targets";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";

interface MetricBarsProps {
  finance: FinanceSummaryData;
}

export function MetricBars({ finance }: MetricBarsProps) {
  const isTodayGym = isGymDay();
  const loan = finance.loan;

  const currentIncomeRupees = LIFE_TARGETS.income.currentRupees;
  const targetIncomeRupees = LIFE_TARGETS.income.targetRupees;
  const incomePercent = Math.min(
    100,
    Math.round((currentIncomeRupees / targetIncomeRupees) * 100),
  );

  return (
    <Card className="border-line p-4 space-y-4">
      {/* Schedule Badges */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div className="flex items-center gap-2">
          <Badge
            className={
              isTodayGym
                ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-400 font-bold"
                : "border-line text-mute"
            }
          >
            {isTodayGym ? "🏋️ TODAY IS A GYM DAY" : "REST DAY (NO GYM)"}
          </Badge>
          <span className="text-[11px] font-mono text-mute">
            {LIFE_TARGETS.study.startTime}–{LIFE_TARGETS.study.endTime} Study Block
          </span>
        </div>
        <span className="text-[11px] font-mono text-gold font-medium">
          Bengaluru PG: {LIFE_TARGETS.relocation.targetTimeline}
        </span>
      </div>

      {/* Loan Payoff Liquidation Bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-display uppercase font-bold tracking-wider text-ink">
            ₹66,000 Debt Liquidation
          </span>
          <span className="font-mono text-mute">
            {formatINR(loan.totalPaidRupees)} paid /{" "}
            <strong className="text-red font-bold">
              {formatINR(loan.remainingBalanceRupees)} left
            </strong>
          </span>
        </div>
        <div className="h-2.5 w-full rounded-full bg-surface border border-line overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-red to-gold transition-all duration-500 rounded-full"
            style={{ width: `${Math.max(3, loan.percentPaid)}%` }}
          />
        </div>
        <div className="flex justify-between text-[10px] text-mute font-mono">
          <span>Target: ₹15,000/mo EMI</span>
          <span>{loan.percentPaid}% Cleared</span>
        </div>
      </div>

      {/* Income Scaling Bar */}
      <div className="space-y-1.5 pt-1">
        <div className="flex items-center justify-between text-xs">
          <span className="font-display uppercase font-bold tracking-wider text-ink">
            AI Engineer Income Scaling
          </span>
          <span className="font-mono text-mute">
            {formatINR(currentIncomeRupees)} &rarr;{" "}
            <strong className="text-arc font-bold">
              {formatINR(targetIncomeRupees)}+/mo
            </strong>
          </span>
        </div>
        <div className="h-2.5 w-full rounded-full bg-surface border border-line overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-gold to-arc transition-all duration-500 rounded-full"
            style={{ width: `${incomePercent}%` }}
          />
        </div>
        <div className="flex justify-between text-[10px] text-mute font-mono">
          <span>Current Base (₹28k)</span>
          <span>Target Progression ({incomePercent}%)</span>
        </div>
      </div>
    </Card>
  );
}
