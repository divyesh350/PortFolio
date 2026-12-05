/**
 * @file MoneySummaryCards.tsx
 * @description Top 4 KPI summary strip (`Monthly Income`, `Spent`, `Net Savings`,
 *              `Debt Remaining`) for Money OS (`/admin/finance`).
 */

"use client";

import { DollarSign, PiggyBank, TrendingDown, Wallet } from "lucide-react";
import { cn } from "@/lib/cn";
import type { MoneyOsSnapshot } from "@/server/jarvis/life-os/finance-os-service";
import { formatINR } from "@/server/jarvis/money";
import type { BaselineKind } from "./money-helpers";

interface MoneySummaryCardsProps {
  monthName: string;
  monthly: MoneyOsSnapshot["summary"]["monthly"];
  loan: MoneyOsSnapshot["summary"]["loan"];
  currentIncomeTargetRupees: number | null;
  incomeUnset: boolean;
  loanUnset: boolean;
  onOpenBaselineModal: (kind: BaselineKind) => void;
}

export function MoneySummaryCards({
  monthName,
  monthly,
  loan,
  currentIncomeTargetRupees,
  incomeUnset,
  loanUnset,
  onOpenBaselineModal,
}: MoneySummaryCardsProps) {
  return (
    <section
      aria-label="Monthly financial summary"
      className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4"
    >
      {/* 1. Monthly Income */}
      <article className="flex flex-col justify-between space-y-2 rounded-xl border border-line bg-surface/85 p-4">
        <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
          <span>Monthly Income</span>
          <DollarSign className="size-3.5 text-arc" aria-hidden="true" />
        </div>
        <p className="font-display text-3xl font-black text-ink tabular-nums">
          {monthly.incomeRupees !== null
            ? formatINR(monthly.incomeRupees)
            : "Unset"}
        </p>
        <div className="flex items-center justify-between gap-2 font-mono text-2xs text-mute">
          <span>
            {monthly.loggedIncomeRupees > 0
              ? `Logged in ${monthName}`
              : currentIncomeTargetRupees !== null
                ? "Canonical baseline"
                : "Baseline not configured"}
          </span>
          <button
            type="button"
            onClick={() => onOpenBaselineModal("income")}
            className="shrink-0 cursor-pointer text-ink hover:underline"
          >
            {incomeUnset ? "Set Baseline" : "Edit"}
          </button>
        </div>
      </article>

      {/* 2. Spent */}
      <article className="flex flex-col justify-between space-y-2 rounded-xl border border-line bg-surface/85 p-4">
        <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
          <span>Spent ({monthly.monthName})</span>
          <Wallet className="size-3.5 text-ink" aria-hidden="true" />
        </div>
        <p className="font-display text-3xl font-black text-ink tabular-nums">
          {formatINR(monthly.totalExpensesRupees)}
        </p>
        <p className="truncate font-mono text-2xs text-mute tabular-nums">
          Loan {formatINR(monthly.loanPaymentsRupees)} · Living{" "}
          {formatINR(
            monthly.familyExpensesRupees + monthly.otherExpensesRupees,
          )}
        </p>
      </article>

      {/* 3. Net Savings */}
      <article className="flex flex-col justify-between space-y-2 rounded-xl border border-line bg-surface/85 p-4">
        <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
          <span>Net Savings</span>
          <PiggyBank className="size-3.5 text-emerald" aria-hidden="true" />
        </div>
        <p
          className={cn(
            "font-display text-3xl font-black tabular-nums",
            monthly.savingsRupees === null
              ? "text-mute"
              : monthly.savingsRupees >= 0
                ? "text-emerald"
                : "text-rose",
          )}
        >
          {monthly.savingsRupees !== null
            ? formatINR(monthly.savingsRupees)
            : "Unset"}
        </p>
        <p className="font-mono text-2xs text-mute">
          {monthly.savingsRupees === null
            ? "Set income baseline to track"
            : "Income minus outflows"}
        </p>
      </article>

      {/* 4. Debt Remaining */}
      <article className="flex flex-col justify-between space-y-2 rounded-xl border border-line bg-surface/85 p-4">
        <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
          <span>Debt Remaining</span>
          <TrendingDown className="size-3.5 text-ink" aria-hidden="true" />
        </div>
        <p className="font-display text-3xl font-black text-ink tabular-nums">
          {!loanUnset && loan.remainingBalanceRupees !== null
            ? formatINR(loan.remainingBalanceRupees)
            : "Unset"}
        </p>
        <div className="flex items-center justify-between gap-2 font-mono text-2xs text-mute tabular-nums">
          <span>
            {loan.percentPaid !== null
              ? `${loan.percentPaid}% cleared`
              : "Principal not configured"}
          </span>
          <button
            type="button"
            onClick={() => onOpenBaselineModal("loan_principal")}
            className="shrink-0 cursor-pointer text-ink hover:underline"
          >
            {loanUnset ? "Set Baseline" : "Edit"}
          </button>
        </div>
      </article>
    </section>
  );
}
