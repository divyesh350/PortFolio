/**
 * @file money-os-dashboard.tsx
 * @description Money OS client dashboard for `/admin/finance`.
 *              Renders 4 summary KPI cards (`Monthly Income`, `Spent`, `Net Savings`,
 *              `Debt Remaining` with modal-driven baseline configuration when unset),
 *              category budget bars (amber at 80%, rose at 100%), Debt & Savings panel
 *              (`goalType: "financial"` goals + canonical loan payoff progress),
 *              Recurring Commitments with duplicate-guarded 1-click "Log as Paid",
 *              filterable Ledger table with transactional soft-void, and modal-only
 *              transaction/budget/commitment forms (no inline input bars).
 *
 * @responsibilities
 * - Display summary metrics from `getFinanceSummary()` without raw inline inputs.
 * - Configure unset income or loan baselines via `NativeOverlayDialog` modal.
 * - Manage `FinanceBudget` bars via `/api/admin/life-os/finance/budgets`.
 * - Manage `RecurringCommitment` items via `/api/admin/life-os/finance/commitments` and
 *   `payRecurringCommitmentAction`.
 * - Filter ledger entries by IST month, type, and category; log Expense/Income/Loan Payment
 *   via modal; soft-void entries with required reason via `voidFinanceEntryFromUiAction`.
 *
 * @dependencies
 * - react: useId, useMemo, useState, useTransition
 * - lucide-react: CalendarClock, CreditCard, DollarSign, Edit3, PiggyBank, Plus, Trash2, TrendingDown, Wallet
 * - src/components/admin/page-header.tsx
 * - src/components/admin/life-os/*
 * - src/components/ui/*
 * - src/lib/ist-format.ts: formatIstDate
 * - src/server/actions/finance-os.actions.ts
 * - src/server/jarvis/money.ts: formatINR
 *
 * @usedBy
 * - src/app/admin/(dashboard)/finance/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import {
  useId,
  useMemo,
  useState,
  useTransition,
  type CSSProperties,
} from "react";
import Link from "next/link";
import {
  CalendarClock,
  CreditCard,
  Edit3,
  Plus,
  Trash2,
  TrendingDown,
} from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { GoalProgressRing } from "@/components/admin/life-os/goal-progress-ring";
import {
  formatDriftBadge,
  formatGoalMetricValue,
  getAreaColorTheme,
} from "@/components/admin/life-os/life-os-tokens";
import { NativeOverlayDialog } from "@/components/admin/life-os/native-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";
import {
  logExpenseMoneyOsAction,
  logIncomeFromUiAction,
  logLoanPaymentMoneyOsAction,
  payRecurringCommitmentAction,
  saveCanonicalFinanceGoalAction,
  voidFinanceEntryFromUiAction,
} from "@/server/actions/finance-os.actions";
import {
  DEFAULT_FINANCE_CATEGORIES,
  formatIstMonthLabel,
  type HydratedFinanceBudget,
  type HydratedRecurringCommitment,
} from "@/server/jarvis/life-os/finance-os-helpers";
import type {
  MoneyOsLedgerRow,
  MoneyOsSnapshot,
} from "@/server/jarvis/life-os/finance-os-service";
import { formatINR } from "@/server/jarvis/money";
import { MoneySummaryCards } from "./money/MoneySummaryCards";
import {
  getBudgetTone,
  type BaselineKind,
  type TransactionKind,
} from "./money/money-helpers";

interface MoneyOsDashboardProps {
  initialData: MoneyOsSnapshot;
}

export function MoneyOsDashboard({ initialData }: MoneyOsDashboardProps) {
  const [data, setData] = useState<MoneyOsSnapshot>(initialData);
  const [statusNotice, setStatusNotice] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [isPending, startTransition] = useTransition();

  // Ledger filters
  const filterIdPrefix = useId();
  const [monthFilter, setMonthFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");

  // Add Transaction Modal
  const txFormId = useId();
  const [txOpen, setTxOpen] = useState(false);
  const [txKind, setTxKind] = useState<TransactionKind>("expense");
  const [txAmount, setTxAmount] = useState("");
  const [txCategory, setTxCategory] = useState("food");
  const [txDescription, setTxDescription] = useState("");
  const [txError, setTxError] = useState<string | null>(null);

  // Baseline Modal (Income or Loan Principal)
  const baselineFormId = useId();
  const [baselineOpen, setBaselineOpen] = useState(false);
  const [baselineKind, setBaselineKind] = useState<BaselineKind>("income");
  const [incomeBaselineInput, setIncomeBaselineInput] = useState("");
  const [incomeTargetInput, setIncomeTargetInput] = useState("");
  const [loanPrincipalInput, setLoanPrincipalInput] = useState("");
  const [loanMonthlyTargetInput, setLoanMonthlyTargetInput] = useState("");
  const [baselineError, setBaselineError] = useState<string | null>(null);

  // Budget Modal
  const budgetFormId = useId();
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [editingBudgetId, setEditingBudgetId] = useState<string | null>(null);
  const [budgetCategory, setBudgetCategory] = useState("food");
  const [budgetLimitRupees, setBudgetLimitRupees] = useState("");
  const [budgetBusy, setBudgetBusy] = useState(false);
  const [budgetError, setBudgetError] = useState<string | null>(null);

  // Commitment Modal
  const commitmentFormId = useId();
  const [commitmentOpen, setCommitmentOpen] = useState(false);
  const [editingCommitmentId, setEditingCommitmentId] = useState<string | null>(
    null,
  );
  const [commitmentTitle, setCommitmentTitle] = useState("");
  const [commitmentCategory, setCommitmentCategory] = useState("bills");
  const [commitmentAmountRupees, setCommitmentAmountRupees] = useState("");
  const [commitmentDay, setCommitmentDay] = useState("5");
  const [commitmentNote, setCommitmentNote] = useState("");
  const [commitmentBusy, setCommitmentBusy] = useState(false);
  const [commitmentError, setCommitmentError] = useState<string | null>(null);

  // Paying individual commitment lock
  const [payingCommitmentId, setPayingCommitmentId] = useState<string | null>(
    null,
  );

  // Void Entry Modal
  const voidFormId = useId();
  const [voidTarget, setVoidTarget] = useState<MoneyOsLedgerRow | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);

  const summary = data.summary;
  const loan = summary.loan;
  const monthly = summary.monthly;

  const remainingMonths =
    loan.isConfigured &&
    loan.monthlyTargetRupees !== null &&
    loan.monthlyTargetRupees > 0 &&
    loan.remainingBalanceRupees !== null
      ? Math.ceil(loan.remainingBalanceRupees / loan.monthlyTargetRupees)
      : null;

  const filteredLedger = useMemo(() => {
    return data.ledgerEntries.filter((entry) => {
      if (monthFilter !== "all" && entry.istMonthKey !== monthFilter) {
        return false;
      }
      if (typeFilter !== "all" && entry.type !== typeFilter) {
        return false;
      }
      if (categoryFilter !== "all" && entry.category !== categoryFilter) {
        return false;
      }
      return true;
    });
  }, [data.ledgerEntries, monthFilter, typeFilter, categoryFilter]);

  const openTransactionModal = (defaultKind: TransactionKind = "expense") => {
    setTxKind(defaultKind);
    setTxAmount("");
    setTxCategory(defaultKind === "income" ? "salary" : "food");
    setTxDescription("");
    setTxError(null);
    setTxOpen(true);
  };

  const openBaselineModal = (kind: BaselineKind) => {
    setBaselineKind(kind);
    setIncomeBaselineInput(
      summary.income.currentTargetRupees != null
        ? String(summary.income.currentTargetRupees)
        : "",
    );
    setIncomeTargetInput(
      summary.income.goalTargetRupees != null
        ? String(summary.income.goalTargetRupees)
        : "",
    );
    setLoanPrincipalInput(
      loan.totalPrincipalRupees != null
        ? String(loan.totalPrincipalRupees)
        : "",
    );
    setLoanMonthlyTargetInput(
      loan.monthlyTargetRupees != null ? String(loan.monthlyTargetRupees) : "",
    );
    setBaselineError(null);
    setBaselineOpen(true);
  };

  const openBudgetModal = (existing?: HydratedFinanceBudget) => {
    setEditingBudgetId(existing?.id ?? null);
    setBudgetCategory(existing?.category ?? "food");
    setBudgetLimitRupees(existing ? String(existing.monthlyLimitRupees) : "");
    setBudgetError(null);
    setBudgetOpen(true);
  };

  const openCommitmentModal = (existing?: HydratedRecurringCommitment) => {
    setEditingCommitmentId(existing?.id ?? null);
    setCommitmentTitle(existing?.title ?? "");
    setCommitmentCategory(existing?.category ?? "bills");
    setCommitmentAmountRupees(existing ? String(existing.amountRupees) : "");
    setCommitmentDay(existing ? String(existing.dayOfMonth) : "5");
    setCommitmentNote(existing?.note ?? "");
    setCommitmentError(null);
    setCommitmentOpen(true);
  };

  const handleTransactionSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number.parseFloat(txAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setTxError("Enter a positive rupee amount.");
      return;
    }
    if (txKind !== "loan_payment" && !txDescription.trim()) {
      setTxError("Description is required.");
      return;
    }

    setTxError(null);
    setStatusNotice(null);

    startTransition(async () => {
      const res =
        txKind === "expense"
          ? await logExpenseMoneyOsAction(
              amount,
              txCategory,
              txDescription.trim(),
            )
          : txKind === "income"
            ? await logIncomeFromUiAction(
                amount,
                txCategory,
                txDescription.trim(),
              )
            : await logLoanPaymentMoneyOsAction(
                amount,
                txDescription.trim() || undefined,
              );

      if (!res.success || !res.data) {
        setTxError(res.error || "Failed to log transaction.");
        return;
      }

      setData(res.data);
      setTxOpen(false);
      setStatusNotice({
        kind: "ok",
        text: `Recorded ${formatINR(amount)} ${txKind.replace("_", " ")}.`,
      });
    });
  };

  const handleBaselineSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setBaselineError(null);

    startTransition(async () => {
      if (baselineKind === "income") {
        const currentRupees = Number.parseFloat(incomeBaselineInput);
        if (!Number.isFinite(currentRupees) || currentRupees < 0) {
          setBaselineError("Enter a valid monthly income baseline.");
          return;
        }
        const parsedTarget = incomeTargetInput.trim()
          ? Number.parseFloat(incomeTargetInput)
          : null;
        if (
          parsedTarget !== null &&
          (!Number.isFinite(parsedTarget) || parsedTarget <= 0)
        ) {
          setBaselineError("Income goal target must be positive.");
          return;
        }

        const res = await saveCanonicalFinanceGoalAction({
          kind: "income",
          currentRupees,
          goalTargetRupees: parsedTarget,
        });
        if (!res.success || !res.data) {
          setBaselineError(res.error || "Failed to save income baseline.");
          return;
        }
        setData(res.data);
        setBaselineOpen(false);
        setStatusNotice({
          kind: "ok",
          text: "Saved monthly income baseline.",
        });
      } else {
        const principalRupees = Number.parseFloat(loanPrincipalInput);
        if (!Number.isFinite(principalRupees) || principalRupees < 0) {
          setBaselineError("Enter a valid loan principal amount.");
          return;
        }
        const parsedMonthly = loanMonthlyTargetInput.trim()
          ? Number.parseFloat(loanMonthlyTargetInput)
          : null;
        if (
          parsedMonthly !== null &&
          (!Number.isFinite(parsedMonthly) || parsedMonthly <= 0)
        ) {
          setBaselineError("Monthly target must be positive.");
          return;
        }

        const res = await saveCanonicalFinanceGoalAction({
          kind: "loan_principal",
          principalRupees,
          monthlyTargetRupees: parsedMonthly,
        });
        if (!res.success || !res.data) {
          setBaselineError(res.error || "Failed to save loan baseline.");
          return;
        }
        setData(res.data);
        setBaselineOpen(false);
        setStatusNotice({
          kind: "ok",
          text: "Saved loan baseline.",
        });
      }
    });
  };

  const handleBudgetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const limitRupees = Number.parseFloat(budgetLimitRupees);
    if (!budgetCategory.trim()) {
      setBudgetError("Select or enter a category.");
      return;
    }
    if (!Number.isFinite(limitRupees) || limitRupees <= 0) {
      setBudgetError("Enter a positive monthly limit in rupees.");
      return;
    }

    setBudgetBusy(true);
    setBudgetError(null);
    try {
      const res = await fetch("/api/admin/life-os/finance/budgets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: budgetCategory.trim().toLowerCase(),
          monthlyLimitRupees: limitRupees,
          isActive: true,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        snapshot?: MoneyOsSnapshot;
      };
      if (!res.ok) {
        setBudgetError(json.error || "Failed to save budget.");
        return;
      }
      if (json.snapshot) setData(json.snapshot);
      setBudgetOpen(false);
      setStatusNotice({
        kind: "ok",
        text: `Saved ${budgetCategory.trim().toLowerCase()} monthly budget (${formatINR(limitRupees)}).`,
      });
    } catch {
      setBudgetError("Network error while saving budget.");
    } finally {
      setBudgetBusy(false);
    }
  };

  const handleDeleteBudget = async () => {
    if (!editingBudgetId) return;
    setBudgetBusy(true);
    setBudgetError(null);
    try {
      const res = await fetch(
        `/api/admin/life-os/finance/budgets/${editingBudgetId}`,
        { method: "DELETE" },
      );
      const json = (await res.json()) as {
        error?: string;
        snapshot?: MoneyOsSnapshot;
      };
      if (!res.ok) {
        setBudgetError(json.error || "Failed to remove budget.");
        return;
      }
      if (json.snapshot) setData(json.snapshot);
      setBudgetOpen(false);
      setStatusNotice({ kind: "ok", text: "Category budget deleted." });
    } catch {
      setBudgetError("Network error while deleting budget.");
    } finally {
      setBudgetBusy(false);
    }
  };

  const handleCommitmentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountRupees = Number.parseFloat(commitmentAmountRupees);
    const dayOfMonth = Number.parseInt(commitmentDay, 10);
    if (!commitmentTitle.trim()) {
      setCommitmentError("Title is required.");
      return;
    }
    if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
      setCommitmentError("Enter a positive rupee amount.");
      return;
    }
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
      setCommitmentError("Day of month must be between 1 and 31.");
      return;
    }

    setCommitmentBusy(true);
    setCommitmentError(null);
    try {
      const url = editingCommitmentId
        ? `/api/admin/life-os/finance/commitments/${editingCommitmentId}`
        : "/api/admin/life-os/finance/commitments";
      const method = editingCommitmentId ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: commitmentTitle.trim(),
          category: commitmentCategory.trim().toLowerCase(),
          amountRupees,
          dayOfMonth,
          note: commitmentNote.trim() || null,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        snapshot?: MoneyOsSnapshot;
      };
      if (!res.ok) {
        setCommitmentError(json.error || "Failed to save commitment.");
        return;
      }
      if (json.snapshot) setData(json.snapshot);
      setCommitmentOpen(false);
      setStatusNotice({
        kind: "ok",
        text: `Saved commitment "${commitmentTitle.trim()}".`,
      });
    } catch {
      setCommitmentError("Network error while saving commitment.");
    } finally {
      setCommitmentBusy(false);
    }
  };

  const handleDeleteCommitment = async () => {
    if (!editingCommitmentId) return;
    setCommitmentBusy(true);
    setCommitmentError(null);
    try {
      const res = await fetch(
        `/api/admin/life-os/finance/commitments/${editingCommitmentId}`,
        { method: "DELETE" },
      );
      const json = (await res.json()) as {
        error?: string;
        snapshot?: MoneyOsSnapshot;
      };
      if (!res.ok) {
        setCommitmentError(json.error || "Failed to delete commitment.");
        return;
      }
      if (json.snapshot) setData(json.snapshot);
      setCommitmentOpen(false);
      setStatusNotice({ kind: "ok", text: "Recurring commitment removed." });
    } catch {
      setCommitmentError("Network error while deleting commitment.");
    } finally {
      setCommitmentBusy(false);
    }
  };

  const handlePayCommitment = async (
    commitment: HydratedRecurringCommitment,
  ) => {
    setPayingCommitmentId(commitment.id);
    setStatusNotice(null);
    try {
      const res = await payRecurringCommitmentAction(commitment.id);
      if (!res.success || !res.data) {
        setStatusNotice({
          kind: "error",
          text:
            res.error || `Refused duplicate payment for "${commitment.title}".`,
        });
        return;
      }
      setData(res.data);
      setStatusNotice({
        kind: "ok",
        text: `Logged "${commitment.title}" (${formatINR(commitment.amountRupees)}) for ${res.data.monthName}.`,
      });
    } finally {
      setPayingCommitmentId(null);
    }
  };

  const handleVoidSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    if (voidReason.trim().length < 2) {
      setVoidError("Enter a brief reason for voiding this entry.");
      return;
    }

    setVoidError(null);
    setStatusNotice(null);
    startTransition(async () => {
      const res = await voidFinanceEntryFromUiAction(
        voidTarget.id,
        voidReason.trim(),
      );
      if (!res.success || !res.data) {
        setVoidError(res.error || "Failed to void ledger entry.");
        return;
      }
      setData(res.data);
      setVoidTarget(null);
      setVoidReason("");
      setStatusNotice({
        kind: "ok",
        text: "Transaction voided and totals updated.",
      });
    });
  };

  const incomeUnset =
    monthly.incomeRupees === null ||
    summary.income.currentTargetRupees === null;
  const loanUnset = !loan.isConfigured || loan.remainingBalanceRupees === null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="LIFE OS"
        title="Finance"
        description="Money OS — monthly cashflow, category budget limits, debt & savings goals, recurring commitments, and ledger."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {summary.relocation.label && (
              <Badge className="border-line-strong bg-ink/10 px-2.5 py-1 font-mono text-xs text-ink">
                {summary.relocation.label}
              </Badge>
            )}
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => openBaselineModal("income")}
              className="font-mono text-xs"
            >
              Baselines
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => openTransactionModal("expense")}
              className="gap-1.5 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Add Transaction
            </Button>
          </div>
        }
      />

      {statusNotice && (
        <p
          role={statusNotice.kind === "error" ? "alert" : "status"}
          className={cn(
            "rounded-lg border px-4 py-2.5 font-mono text-xs",
            statusNotice.kind === "error"
              ? "border-rose/50 bg-rose/10 text-rose"
              : "border-emerald/45 bg-emerald/10 text-emerald",
          )}
        >
          {statusNotice.text}
        </p>
      )}

      {/* Row 1: Four Summary Cards (no raw inline inputs) */}
      <MoneySummaryCards
        monthName={data.monthName}
        monthly={monthly}
        loan={loan}
        currentIncomeTargetRupees={summary.income.currentTargetRupees}
        incomeUnset={incomeUnset}
        loanUnset={loanUnset}
        onOpenBaselineModal={openBaselineModal}
      />

      {/* Row 2: Category Budget Bars & Debt / Financial Goals */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Category Budget Bars */}
        <Card className="space-y-4 border-line p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div>
              <h2 className="font-display text-base font-bold tracking-wider text-ink uppercase">
                Category Budgets ({data.monthName})
              </h2>
              <p className="font-mono text-2xs text-mute">
                Tracks current IST month non-voided spend per category. Amber at
                80%, rose at 100%.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => openBudgetModal()}
              className="gap-1 font-mono text-xs"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Set Budget
            </Button>
          </div>

          {data.budgets.length === 0 ? (
            <div className="space-y-2 rounded-lg border border-dashed border-line/70 bg-bg/50 p-6 text-center">
              <p className="font-mono text-xs text-ink-soft">
                No category budgets configured yet.
              </p>
              <Button
                type="button"
                size="sm"
                onClick={() => openBudgetModal()}
                className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
              >
                Create Category Budget
              </Button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {data.budgets.map((budget) => {
                const tone = getBudgetTone(budget.alert.level);
                return (
                  <div
                    key={budget.id}
                    className="space-y-2 rounded-lg border border-line bg-bg/55 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-ink uppercase">
                          {budget.category}
                        </span>
                        <Badge
                          className={`font-mono text-3xs tabular-nums ${tone.badgeClass}`}
                        >
                          {budget.alert.percent}% · {tone.label}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono text-xs text-ink-soft tabular-nums">
                          {formatINR(budget.spentRupees)} /{" "}
                          {formatINR(budget.monthlyLimitRupees)}
                        </span>
                        <button
                          type="button"
                          onClick={() => openBudgetModal(budget)}
                          aria-label={`Edit ${budget.category} budget`}
                          className="cursor-pointer text-mute transition-colors hover:text-ink"
                        >
                          <Edit3 className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <progress
                      className="jarvis-progress border border-line"
                      value={Math.min(100, budget.alert.percent)}
                      max={100}
                      aria-label={`${budget.category} budget utilization`}
                      style={
                        {
                          "--progress-bar-fill": tone.fillVar,
                        } as CSSProperties
                      }
                    />
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Debt & Savings Panel */}
        <Card className="space-y-4 border-line p-5 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2">
              <TrendingDown className="size-4 text-ink" aria-hidden="true" />
              <h2 className="font-display text-base font-bold tracking-wider text-ink uppercase">
                Debt &amp; Savings Goals
              </h2>
            </div>
            <Link
              href="/admin/goals"
              className="font-mono text-2xs text-ink hover:underline"
            >
              All Goals →
            </Link>
          </div>

          {/* Canonical Loan Progress Summary */}
          {loan.isConfigured &&
          loan.percentPaid !== null &&
          loan.remainingBalanceRupees !== null ? (
            <div className="space-y-2.5 rounded-lg border border-line bg-bg/60 p-3.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-bold text-ink uppercase">
                  Loan Liquidation
                </span>
                <span className="font-mono text-xs font-bold text-ink tabular-nums">
                  {loan.percentPaid}% Cleared
                </span>
              </div>
              <progress
                className="jarvis-progress border border-line"
                value={loan.percentPaid}
                max={100}
                aria-label="Loan payoff progress"
                style={
                  {
                    "--progress-bar-fill": "var(--cd-btn-bg)",
                  } as CSSProperties
                }
              />
              <div className="grid grid-cols-3 gap-2 pt-1 text-center font-mono text-3xs tabular-nums">
                <div className="rounded-sm border border-line bg-surface/60 p-1.5">
                  <span className="block text-mute uppercase">Principal</span>
                  <span className="font-bold text-ink">
                    {loan.totalPrincipalRupees !== null
                      ? formatINR(loan.totalPrincipalRupees)
                      : "Unset"}
                  </span>
                </div>
                <div className="rounded-sm border border-line bg-surface/60 p-1.5">
                  <span className="block text-mute uppercase">Paid</span>
                  <span className="font-bold text-emerald">
                    {formatINR(loan.totalPaidRupees)}
                  </span>
                </div>
                <div className="rounded-sm border border-line bg-surface/60 p-1.5">
                  <span className="block text-mute uppercase">Payoff</span>
                  <span className="font-bold text-arc">
                    {remainingMonths === null
                      ? "Unset"
                      : remainingMonths > 0
                        ? `~${remainingMonths} mo`
                        : "Cleared"}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-line/70 bg-bg/50 p-4">
              <span className="font-mono text-xs text-mute">
                Loan principal baseline is unset.
              </span>
              <Button
                type="button"
                size="sm"
                variant="default"
                onClick={() => openBaselineModal("loan_principal")}
                className="shrink-0 font-mono text-xs"
              >
                Set Loan Baseline
              </Button>
            </div>
          )}

          {/* goalType: "financial" Goals with Rollup */}
          <div className="space-y-2.5">
            <span className="block font-mono text-3xs tracking-wider text-mute uppercase">
              Financial Goals ({data.financialGoals.length})
            </span>

            {data.financialGoals.length === 0 ? (
              <p className="rounded-lg border border-line/60 bg-bg/40 p-3 font-mono text-xs text-mute">
                No financial-type Life Goals yet. Create one in Goals Command to
                track savings or debt milestones here.
              </p>
            ) : (
              data.financialGoals.map((goal) => {
                const areaTheme = getAreaColorTheme(goal.area?.colorToken);
                const driftBadge = formatDriftBadge(
                  goal.status,
                  goal.driftDays,
                );
                return (
                  <div
                    key={goal.id}
                    className="flex items-center gap-3 rounded-lg border border-line bg-bg/55 p-3"
                  >
                    <GoalProgressRing
                      progressPct={goal.progressPct}
                      accentCssVar={areaTheme.cssVar}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-ink">
                          {goal.title}
                        </span>
                        <Badge
                          className={`font-mono text-3xs ${driftBadge.classes}`}
                        >
                          {driftBadge.label}
                        </Badge>
                      </div>
                      <p className="font-mono text-2xs text-mute tabular-nums">
                        {formatGoalMetricValue(goal.current, goal.unit)} /{" "}
                        {formatGoalMetricValue(goal.target, goal.unit)}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Card>
      </div>

      {/* Row 3: Recurring Commitments */}
      <Card className="space-y-4 border-line p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <div className="flex items-center gap-2">
            <CalendarClock className="size-4 text-arc" aria-hidden="true" />
            <div>
              <h2 className="font-display text-base font-bold tracking-wider text-ink uppercase">
                Recurring Commitments
              </h2>
              <p className="font-mono text-2xs text-mute">
                One-click Log as Paid writes to the ledger and prevents
                duplicate monthly logs.
              </p>
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={() => openCommitmentModal()}
            className="gap-1 font-mono text-xs"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            New Commitment
          </Button>
        </div>

        {data.commitments.length === 0 ? (
          <div className="space-y-2 rounded-lg border border-dashed border-line/70 bg-bg/50 p-6 text-center">
            <p className="font-mono text-xs text-ink-soft">
              No recurring commitments configured yet.
            </p>
            <Button
              type="button"
              size="sm"
              onClick={() => openCommitmentModal()}
              className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              Add Recurring Commitment
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {data.commitments.map((commitment) => {
              const busy = payingCommitmentId === commitment.id;
              return (
                <article
                  key={commitment.id}
                  className="flex flex-col justify-between space-y-2.5 rounded-lg border border-line bg-bg/60 p-3.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-ink">
                          {commitment.title}
                        </h3>
                        <p className="font-mono text-3xs text-mute uppercase">
                          {commitment.category} · Day {commitment.dayOfMonth}
                        </p>
                      </div>
                      <span className="font-mono text-sm font-bold text-ink tabular-nums">
                        {formatINR(commitment.amountRupees)}
                      </span>
                    </div>

                    {commitment.note && (
                      <p className="font-mono text-2xs text-mute">
                        {commitment.note}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-line/60 pt-2">
                    <div className="flex items-center gap-1.5">
                      {commitment.paidThisMonth && (
                        <Badge className="border-emerald/45 bg-emerald/15 font-mono text-3xs text-emerald">
                          Paid this month
                        </Badge>
                      )}
                      <button
                        type="button"
                        onClick={() => openCommitmentModal(commitment)}
                        aria-label={`Edit ${commitment.title}`}
                        className="cursor-pointer p-1 text-mute transition-colors hover:text-ink"
                      >
                        <Edit3 className="size-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || commitment.paidThisMonth}
                      title={
                        commitment.paidThisMonth
                          ? "Already logged as paid this month"
                          : "Log recurring commitment payment"
                      }
                      onClick={() => void handlePayCommitment(commitment)}
                      className={cn(
                        "h-7 px-2.5 font-mono text-xs",
                        commitment.paidThisMonth
                          ? "cursor-not-allowed border-line bg-surface text-ink-soft opacity-70"
                          : "border-emerald/50 bg-emerald/15 text-emerald hover:bg-emerald/25",
                      )}
                    >
                      {busy
                        ? "Logging..."
                        : commitment.paidThisMonth
                          ? "Paid"
                          : "Log as Paid"}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Card>

      {/* Row 4: Filterable Financial Ledger */}
      <Card className="space-y-4 border-line p-5">
        <div className="flex flex-col gap-3 border-b border-line pb-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <CreditCard className="size-4 text-ink" aria-hidden="true" />
            <h2
              id={`${filterIdPrefix}-ledger-title`}
              className="font-display text-base font-bold tracking-wider text-ink uppercase"
            >
              Financial Ledger ({filteredLedger.length})
            </h2>
          </div>

          <search className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${filterIdPrefix}-month`} className="sr-only">
              Filter by month
            </label>
            <select
              id={`${filterIdPrefix}-month`}
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="jarvis-select h-8 rounded-md border border-line px-2.5 font-mono text-xs text-ink focus:border-ink focus:outline-hidden"
            >
              <option value="all">All Months</option>
              {data.availableMonths.map((mk) => (
                <option key={mk} value={mk}>
                  {formatIstMonthLabel(mk, true)}
                </option>
              ))}
            </select>

            <label htmlFor={`${filterIdPrefix}-type`} className="sr-only">
              Filter by transaction type
            </label>
            <select
              id={`${filterIdPrefix}-type`}
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="jarvis-select h-8 rounded-md border border-line px-2.5 font-mono text-xs text-ink focus:border-ink focus:outline-hidden"
            >
              <option value="all">All Types</option>
              <option value="expense">Expense</option>
              <option value="income">Income</option>
              <option value="loan_payment">Loan Payment</option>
            </select>

            <label htmlFor={`${filterIdPrefix}-cat`} className="sr-only">
              Filter by category
            </label>
            <select
              id={`${filterIdPrefix}-cat`}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="jarvis-select h-8 rounded-md border border-line px-2.5 font-mono text-xs text-ink focus:border-ink focus:outline-hidden"
            >
              <option value="all">All Categories</option>
              {data.availableCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <Button
              type="button"
              size="sm"
              onClick={() => openTransactionModal("expense")}
              className="h-8 gap-1 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Add Transaction
            </Button>
          </search>
        </div>

        {filteredLedger.length === 0 ? (
          <div className="rounded-lg border border-line/50 bg-bg/40 p-6 text-center font-mono text-xs text-mute">
            No matching ledger entries found. Adjust filters or use Add
            Transaction above.
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={`${filterIdPrefix}-ledger-title`}
            className="life-os-table-wrap max-h-130 rounded-lg border border-line focus-visible:outline-2 focus-visible:outline-ink"
          >
            <table className="life-os-table text-left font-mono text-xs">
              <caption className="sr-only">
                Financial ledger entries filtered by month, type, and category
              </caption>
              <thead className="border-b border-line bg-surface text-3xs text-mute uppercase">
                <tr>
                  <th scope="col" className="p-3">
                    Date
                  </th>
                  <th scope="col" className="p-3">
                    Type
                  </th>
                  <th scope="col" className="p-3">
                    Category
                  </th>
                  <th scope="col" className="p-3">
                    Description
                  </th>
                  <th scope="col" className="p-3 text-right">
                    Amount
                  </th>
                  <th scope="col" className="p-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/50">
                {filteredLedger.map((entry) => (
                  <tr
                    key={entry.id}
                    className="transition-colors hover:bg-bg/50"
                  >
                    <td
                      data-label="Date"
                      className="p-3 text-2xs whitespace-nowrap text-mute"
                    >
                      {formatIstDate(entry.date)}
                    </td>
                    <td data-label="Type" className="p-3 whitespace-nowrap">
                      <Badge
                        className={cn(
                          "font-mono text-3xs uppercase",
                          entry.type === "loan_payment"
                            ? "border-line-strong bg-ink/10 font-bold text-ink"
                            : entry.type === "income"
                              ? "border-emerald/45 bg-emerald/15 font-bold text-emerald"
                              : "border-line text-ink-soft",
                        )}
                      >
                        {entry.type.replace("_", " ")}
                      </Badge>
                    </td>
                    <td
                      data-label="Category"
                      className="p-3 text-2xs text-mute uppercase"
                    >
                      {entry.category}
                    </td>
                    <td data-label="Description" className="p-3 text-ink">
                      {entry.description}
                    </td>
                    <td
                      data-label="Amount"
                      className={cn(
                        "p-3 text-right font-bold whitespace-nowrap tabular-nums",
                        entry.type === "loan_payment"
                          ? "text-ink"
                          : entry.type === "income"
                            ? "text-emerald"
                            : "text-rose",
                      )}
                    >
                      {entry.type === "income" ? "+" : "-"}
                      {formatINR(entry.amountRupees)}
                    </td>
                    <td
                      data-label="Actions"
                      className="p-3 text-right whitespace-nowrap"
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Void ${entry.description}`}
                        onClick={() => {
                          setVoidTarget(entry);
                          setVoidReason("");
                          setVoidError(null);
                        }}
                        className="h-7 px-2 font-mono text-2xs text-mute hover:bg-rose/10 hover:text-rose"
                      >
                        Void
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Modal 1: Add Transaction (Expense / Income / Loan Payment) */}
      <NativeOverlayDialog
        open={txOpen}
        onClose={() => setTxOpen(false)}
        variant="modal"
        eyebrow="MONEY OS"
        title="Add Transaction"
      >
        <form onSubmit={handleTransactionSubmit} className="space-y-4">
          {txError && (
            <p
              role="alert"
              className="rounded-lg border border-rose/50 bg-rose/10 px-3 py-2 font-mono text-xs text-rose"
            >
              {txError}
            </p>
          )}

          <fieldset className="space-y-2">
            <legend className="font-mono text-3xs font-bold tracking-wider text-mute uppercase">
              Transaction Type
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "expense", label: "Expense" },
                  { id: "income", label: "Income" },
                  { id: "loan_payment", label: "Loan Payment" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={txKind === opt.id}
                  onClick={() => {
                    setTxKind(opt.id);
                    setTxCategory(
                      opt.id === "income"
                        ? "salary"
                        : opt.id === "loan_payment"
                          ? "loan"
                          : "food",
                    );
                  }}
                  className={cn(
                    "cursor-pointer rounded-lg border px-2.5 py-2 font-mono text-xs transition-colors",
                    txKind === opt.id
                      ? "border-line-strong bg-ink/10 font-bold text-ink"
                      : "border-line bg-bg/60 text-mute hover:text-ink",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor={`${txFormId}-amount`}
                className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
              >
                Amount (₹)
              </label>
              <Input
                id={`${txFormId}-amount`}
                name="amountRupees"
                type="number"
                min="1"
                step="1"
                required
                autoFocus
                placeholder="e.g. 1500"
                value={txAmount}
                onChange={(e) => setTxAmount(e.target.value)}
                className="border-line bg-bg font-mono text-xs text-ink"
              />
            </div>

            {txKind !== "loan_payment" && (
              <div className="space-y-1.5">
                <label
                  htmlFor={`${txFormId}-cat`}
                  className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
                >
                  Category
                </label>
                <select
                  id={`${txFormId}-cat`}
                  name="category"
                  value={txCategory}
                  onChange={(e) => setTxCategory(e.target.value)}
                  className="jarvis-select h-10 w-full rounded-md border border-line px-3 font-mono text-xs text-ink focus:border-ink focus:outline-hidden"
                >
                  {txKind === "income" ? (
                    <>
                      <option value="salary">Salary</option>
                      <option value="freelance">Freelance</option>
                      <option value="bonus">Bonus</option>
                      <option value="other">Other Income</option>
                    </>
                  ) : (
                    <>
                      <option value="food">Food &amp; Diet</option>
                      <option value="family">Family Support</option>
                      <option value="bills">Bills &amp; Utilities</option>
                      <option value="transport">Transport</option>
                      <option value="study">Study / Books</option>
                      <option value="general">General / Other</option>
                    </>
                  )}
                </select>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${txFormId}-desc`}
              className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
            >
              {txKind === "loan_payment"
                ? "Notes / Reference (optional)"
                : "Description"}
            </label>
            <Input
              id={`${txFormId}-desc`}
              name="description"
              required={txKind !== "loan_payment"}
              placeholder={
                txKind === "loan_payment"
                  ? "NEFT reference or EMI note..."
                  : txKind === "income"
                    ? "Monthly salary / client invoice..."
                    : "Lunch, groceries, fiber bill..."
              }
              value={txDescription}
              onChange={(e) => setTxDescription(e.target.value)}
              className="border-line bg-bg font-mono text-xs text-ink"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-line pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setTxOpen(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isPending}
              className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              {isPending ? "Recording..." : "Save Transaction"}
            </Button>
          </div>
        </form>
      </NativeOverlayDialog>

      {/* Modal 2: Configure Canonical Baseline Goals */}
      <NativeOverlayDialog
        open={baselineOpen}
        onClose={() => setBaselineOpen(false)}
        variant="modal"
        eyebrow="CANONICAL GOALS"
        title={
          baselineKind === "income"
            ? "Configure Monthly Income"
            : "Configure Loan Baseline"
        }
      >
        <form onSubmit={handleBaselineSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              aria-pressed={baselineKind === "income"}
              onClick={() => {
                setBaselineKind("income");
                setBaselineError(null);
              }}
              className={cn(
                "cursor-pointer rounded-lg border px-3 py-2 font-mono text-xs transition-colors",
                baselineKind === "income"
                  ? "border-line-strong bg-ink/10 font-bold text-ink"
                  : "border-line bg-bg/60 text-mute hover:text-ink",
              )}
            >
              Monthly Income
            </button>
            <button
              type="button"
              aria-pressed={baselineKind === "loan_principal"}
              onClick={() => {
                setBaselineKind("loan_principal");
                setBaselineError(null);
              }}
              className={cn(
                "cursor-pointer rounded-lg border px-3 py-2 font-mono text-xs transition-colors",
                baselineKind === "loan_principal"
                  ? "border-line-strong bg-ink/10 font-bold text-ink"
                  : "border-line bg-bg/60 text-mute hover:text-ink",
              )}
            >
              Loan Principal
            </button>
          </div>

          {baselineError && (
            <p
              role="alert"
              className="rounded-lg border border-rose/50 bg-rose/10 px-3 py-2 font-mono text-xs text-rose"
            >
              {baselineError}
            </p>
          )}

          {baselineKind === "income" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor={`${baselineFormId}-income-cur`}
                  className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
                >
                  Current Monthly Income Baseline (₹)
                </label>
                <Input
                  id={`${baselineFormId}-income-cur`}
                  name="currentRupees"
                  type="number"
                  min="0"
                  step="1"
                  required
                  autoFocus
                  value={incomeBaselineInput}
                  onChange={(e) => setIncomeBaselineInput(e.target.value)}
                  className="border-line bg-bg font-mono text-xs text-ink"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor={`${baselineFormId}-income-tgt`}
                  className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
                >
                  Target Monthly Income Goal (₹, optional)
                </label>
                <Input
                  id={`${baselineFormId}-income-tgt`}
                  name="goalTargetRupees"
                  type="number"
                  min="1"
                  step="1"
                  value={incomeTargetInput}
                  onChange={(e) => setIncomeTargetInput(e.target.value)}
                  className="border-line bg-bg font-mono text-xs text-ink"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor={`${baselineFormId}-loan-prin`}
                  className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
                >
                  Starting Loan Principal (₹)
                </label>
                <Input
                  id={`${baselineFormId}-loan-prin`}
                  name="principalRupees"
                  type="number"
                  min="0"
                  step="1"
                  required
                  autoFocus
                  value={loanPrincipalInput}
                  onChange={(e) => setLoanPrincipalInput(e.target.value)}
                  className="border-line bg-bg font-mono text-xs text-ink"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor={`${baselineFormId}-loan-mo`}
                  className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
                >
                  Monthly Payoff Target (₹/mo, optional)
                </label>
                <Input
                  id={`${baselineFormId}-loan-mo`}
                  name="monthlyTargetRupees"
                  type="number"
                  min="1"
                  step="1"
                  value={loanMonthlyTargetInput}
                  onChange={(e) => setLoanMonthlyTargetInput(e.target.value)}
                  className="border-line bg-bg font-mono text-xs text-ink"
                />
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-line pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setBaselineOpen(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isPending}
              className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              {isPending ? "Saving..." : "Save Baseline"}
            </Button>
          </div>
        </form>
      </NativeOverlayDialog>

      {/* Modal 3: Category Budget Create / Edit */}
      <NativeOverlayDialog
        open={budgetOpen}
        onClose={() => setBudgetOpen(false)}
        variant="modal"
        eyebrow="CATEGORY BUDGET"
        title={editingBudgetId ? "Edit Budget" : "Set Category Budget"}
      >
        <form onSubmit={handleBudgetSubmit} className="space-y-4">
          {budgetError && (
            <p
              role="alert"
              className="rounded-lg border border-rose/50 bg-rose/10 px-3 py-2 font-mono text-xs text-rose"
            >
              {budgetError}
            </p>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor={`${budgetFormId}-cat`}
              className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
            >
              Category Key
            </label>
            <Input
              id={`${budgetFormId}-cat`}
              name="category"
              list={`${budgetFormId}-cat-list`}
              required
              disabled={Boolean(editingBudgetId)}
              value={budgetCategory}
              onChange={(e) => setBudgetCategory(e.target.value)}
              placeholder="food, family, bills, transport, study"
              className="border-line bg-bg font-mono text-xs text-ink"
            />
            <datalist id={`${budgetFormId}-cat-list`}>
              {DEFAULT_FINANCE_CATEGORIES.filter((c) => c !== "salary").map(
                (c) => (
                  <option key={c} value={c} />
                ),
              )}
            </datalist>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${budgetFormId}-limit`}
              className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
            >
              Monthly Limit (₹)
            </label>
            <Input
              id={`${budgetFormId}-limit`}
              name="monthlyLimitRupees"
              type="number"
              min="1"
              step="1"
              required
              autoFocus={Boolean(editingBudgetId)}
              value={budgetLimitRupees}
              onChange={(e) => setBudgetLimitRupees(e.target.value)}
              placeholder="e.g. 10000"
              className="border-line bg-bg font-mono text-xs text-ink"
            />
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
            {editingBudgetId ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={budgetBusy}
                onClick={() => void handleDeleteBudget()}
                className="gap-1 font-mono text-xs text-rose hover:bg-rose/10 hover:text-rose"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Delete
              </Button>
            ) : (
              <span />
            )}

            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setBudgetOpen(false)}
                className="font-mono text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={budgetBusy}
                className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
              >
                {budgetBusy ? "Saving..." : "Save Budget"}
              </Button>
            </div>
          </div>
        </form>
      </NativeOverlayDialog>

      {/* Modal 4: Recurring Commitment Create / Edit */}
      <NativeOverlayDialog
        open={commitmentOpen}
        onClose={() => setCommitmentOpen(false)}
        variant="modal"
        eyebrow="RECURRING COMMITMENT"
        title={editingCommitmentId ? "Edit Commitment" : "New Commitment"}
      >
        <form onSubmit={handleCommitmentSubmit} className="space-y-4">
          {commitmentError && (
            <p
              role="alert"
              className="rounded-lg border border-rose/50 bg-rose/10 px-3 py-2 font-mono text-xs text-rose"
            >
              {commitmentError}
            </p>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor={`${commitmentFormId}-title`}
              className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
            >
              Title
            </label>
            <Input
              id={`${commitmentFormId}-title`}
              name="title"
              required
              autoFocus
              value={commitmentTitle}
              onChange={(e) => setCommitmentTitle(e.target.value)}
              placeholder="e.g. Education Loan EMI, Home Fiber"
              className="border-line bg-bg font-mono text-xs text-ink"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label
                htmlFor={`${commitmentFormId}-cat`}
                className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
              >
                Category
              </label>
              <select
                id={`${commitmentFormId}-cat`}
                name="category"
                value={commitmentCategory}
                onChange={(e) => setCommitmentCategory(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line px-3 font-mono text-xs text-ink focus:border-ink focus:outline-hidden"
              >
                <option value="bills">bills</option>
                <option value="loan">loan</option>
                <option value="family">family</option>
                <option value="food">food</option>
                <option value="transport">transport</option>
                <option value="study">study</option>
                <option value="general">general</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${commitmentFormId}-amt`}
                className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
              >
                Amount (₹)
              </label>
              <Input
                id={`${commitmentFormId}-amt`}
                name="amountRupees"
                type="number"
                min="1"
                step="1"
                required
                value={commitmentAmountRupees}
                onChange={(e) => setCommitmentAmountRupees(e.target.value)}
                className="border-line bg-bg font-mono text-xs text-ink"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${commitmentFormId}-day`}
                className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
              >
                Day of Month
              </label>
              <Input
                id={`${commitmentFormId}-day`}
                name="dayOfMonth"
                type="number"
                min="1"
                max="31"
                required
                value={commitmentDay}
                onChange={(e) => setCommitmentDay(e.target.value)}
                className="border-line bg-bg font-mono text-xs text-ink"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${commitmentFormId}-note`}
              className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
            >
              Note (optional)
            </label>
            <Input
              id={`${commitmentFormId}-note`}
              name="note"
              value={commitmentNote}
              onChange={(e) => setCommitmentNote(e.target.value)}
              placeholder="Auto-debit account or due reminder..."
              className="border-line bg-bg font-mono text-xs text-ink"
            />
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
            {editingCommitmentId ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={commitmentBusy}
                onClick={() => void handleDeleteCommitment()}
                className="gap-1 font-mono text-xs text-rose hover:bg-rose/10 hover:text-rose"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Delete
              </Button>
            ) : (
              <span />
            )}

            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setCommitmentOpen(false)}
                className="font-mono text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={commitmentBusy}
                className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
              >
                {commitmentBusy ? "Saving..." : "Save Commitment"}
              </Button>
            </div>
          </div>
        </form>
      </NativeOverlayDialog>

      {/* Modal 5: Soft-Void Transaction */}
      <NativeOverlayDialog
        open={Boolean(voidTarget)}
        onClose={() => setVoidTarget(null)}
        variant="modal"
        eyebrow="SOFT VOID ENTRY"
        title="Void Transaction"
      >
        {voidTarget && (
          <form onSubmit={handleVoidSubmit} className="space-y-4">
            <div className="space-y-1 rounded-lg border border-line bg-bg/70 p-3 font-mono text-xs">
              <div className="flex justify-between gap-2">
                <span className="font-semibold text-ink">
                  {voidTarget.description}
                </span>
                <span className="font-bold text-ink tabular-nums">
                  {formatINR(voidTarget.amountRupees)}
                </span>
              </div>
              <p className="text-2xs text-mute">
                {formatIstDate(voidTarget.date)} · {voidTarget.category} ·{" "}
                {voidTarget.type.replace("_", " ")}
              </p>
            </div>

            {voidError && (
              <p
                role="alert"
                className="rounded-lg border border-rose/50 bg-rose/10 px-3 py-2 font-mono text-xs text-rose"
              >
                {voidError}
              </p>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor={`${voidFormId}-reason`}
                className="block font-mono text-3xs font-bold tracking-wider text-mute uppercase"
              >
                Reason for Voiding
              </label>
              <Input
                id={`${voidFormId}-reason`}
                name="reason"
                required
                autoFocus
                minLength={2}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="Duplicate entry, refunded, logged wrong amount..."
                className="border-line bg-bg font-mono text-xs text-ink"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-line pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setVoidTarget(null)}
                className="font-mono text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={isPending}
                className="border-rose/60 bg-rose/20 font-mono text-xs font-bold text-rose hover:bg-rose/30"
              >
                {isPending ? "Voiding..." : "Confirm Void"}
              </Button>
            </div>
          </form>
        )}
      </NativeOverlayDialog>
    </div>
  );
}
