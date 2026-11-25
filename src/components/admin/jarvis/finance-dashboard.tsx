/**
 * @file finance-dashboard.tsx
 * @description Client dashboard for /admin/jarvis/finance.
 *              Visualizes stored debt targets (or "Unset"), monthly cashflow split,
 *              recent ledger entries, and the career job application pipeline funnel.
 *              Contains zero hardcoded personal rupee amounts or relocation targets.
 *
 * @responsibilities
 * - Render debt payoff progress bar against stored loan_principal LifeGoal (or "Unset").
 * - Render monthly financial split from actual entries and user-saved targets.
 * - Render quick expense and loan payment forms.
 * - Render job application funnel metrics and interactive status manager.
 * - Render recent financial transactions ledger.
 *
 * @dependencies
 * - src/components/ui/card.tsx
 * - src/components/ui/badge.tsx
 * - src/components/ui/button.tsx
 * - src/components/ui/input.tsx
 * - src/server/actions/jarvis-phase2.actions.ts
 * - src/server/jarvis/money.ts
 * - src/server/jarvis/categories.ts
 *
 * @usedBy
 * - src/app/admin/(dashboard)/jarvis/finance/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState, useTransition, type CSSProperties } from "react";
import {
  Briefcase,
  Building,
  CreditCard,
  DollarSign,
  Plus,
  TrendingDown,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/admin/page-header";
import {
  logExpenseFromUiAction,
  logJobApplicationFromUiAction,
  logLoanPaymentFromUiAction,
  updateJobApplicationStatusAction,
} from "@/server/actions/jarvis-phase2.actions";
import {
  JOB_APPLICATION_STATUSES,
  type JobApplicationStatus,
} from "@/server/jarvis/categories";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type {
  JobApplicationRecord,
  JobFunnelMetrics,
} from "@/server/jarvis/job-repository";
import { formatINR } from "@/server/jarvis/money";

interface FinanceDashboardProps {
  initialFinance: FinanceSummaryData;
  initialFunnelData: {
    metrics: JobFunnelMetrics;
    recentApplications: JobApplicationRecord[];
  };
}

export function FinanceDashboard({
  initialFinance,
  initialFunnelData,
}: FinanceDashboardProps) {
  const [finance, setFinance] = useState<FinanceSummaryData>(initialFinance);
  const [funnelData, setFunnelData] = useState(initialFunnelData);

  // Loan Payment Form State
  const [loanAmount, setLoanAmount] = useState("");
  const [loanNotes, setLoanNotes] = useState("");
  const [loanMessage, setLoanMessage] = useState<string | null>(null);
  const [isPayingLoan, startPayingLoan] = useTransition();

  // Expense Form State
  const [expenseAmount, setExpenseAmount] = useState("");
  const [expenseCategory, setExpenseCategory] = useState("food");
  const [expenseDesc, setExpenseDesc] = useState("");
  const [expenseMessage, setExpenseMessage] = useState<string | null>(null);
  const [isLoggingExpense, startLoggingExpense] = useTransition();

  // Job Application Form State
  const [isAddingJob, setIsAddingJob] = useState(false);
  const [jobCompany, setJobCompany] = useState("");
  const [jobRole, setJobRole] = useState("");
  const [jobStatus, setJobStatus] = useState<JobApplicationStatus>("applied");
  const [jobNotes, setJobNotes] = useState("");
  const [jobMessage, setJobMessage] = useState<string | null>(null);
  const [isLoggingJob, startLoggingJob] = useTransition();
  const [updatingJobId, setUpdatingJobId] = useState<string | null>(null);

  const loan = finance.loan;
  const monthly = finance.monthly;
  const remainingMonths =
    loan.isConfigured &&
    loan.monthlyTargetRupees !== null &&
    loan.monthlyTargetRupees > 0 &&
    loan.remainingBalanceRupees !== null
      ? Math.ceil(loan.remainingBalanceRupees / loan.monthlyTargetRupees)
      : null;

  const handleLoanPaymentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(loanAmount);
    if (!amount || amount <= 0) return;

    setLoanMessage(null);
    startPayingLoan(async () => {
      const res = await logLoanPaymentFromUiAction(
        amount,
        loanNotes.trim() || undefined,
      );
      if (res.success && res.finance) {
        setFinance(res.finance);
        setLoanAmount("");
        setLoanNotes("");
        setLoanMessage(
          `Recorded ₹${amount.toLocaleString("en-IN")} loan payment.`,
        );
        setTimeout(() => setLoanMessage(null), 4000);
      } else {
        setLoanMessage(res.error || "Failed to log loan payment.");
      }
    });
  };

  const handleExpenseSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(expenseAmount);
    if (!amount || amount <= 0 || !expenseDesc.trim()) return;

    setExpenseMessage(null);
    startLoggingExpense(async () => {
      const res = await logExpenseFromUiAction(
        amount,
        expenseCategory,
        expenseDesc.trim(),
      );
      if (res.success && res.finance) {
        setFinance(res.finance);
        setExpenseAmount("");
        setExpenseDesc("");
        setExpenseMessage(
          `Recorded ₹${amount.toLocaleString("en-IN")} expense.`,
        );
        setTimeout(() => setExpenseMessage(null), 4000);
      } else {
        setExpenseMessage(res.error || "Failed to log expense.");
      }
    });
  };

  const handleJobSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobCompany.trim() || !jobRole.trim()) return;

    setJobMessage(null);
    startLoggingJob(async () => {
      const res = await logJobApplicationFromUiAction(
        jobCompany.trim(),
        jobRole.trim(),
        jobStatus,
        jobNotes.trim() || undefined,
      );
      if (res.success && res.funnelData) {
        setFunnelData(res.funnelData);
        setJobCompany("");
        setJobRole("");
        setJobNotes("");
        setIsAddingJob(false);
        setJobMessage("Application logged successfully.");
        setTimeout(() => setJobMessage(null), 4000);
      } else {
        setJobMessage(res.error || "Failed to log application.");
      }
    });
  };

  const handleStatusChange = async (
    jobId: string,
    nextStatus: JobApplicationStatus,
  ) => {
    setUpdatingJobId(jobId);
    try {
      const res = await updateJobApplicationStatusAction(jobId, nextStatus);
      if (res.success && res.funnelData) {
        setFunnelData(res.funnelData);
      }
    } finally {
      setUpdatingJobId(null);
    }
  };

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Finance"
        description="Debt liquidation against stored goals, monthly cashflow ledger, and career application pipeline."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {finance.relocation.label && (
              <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-xs px-2.5 py-1">
                {finance.relocation.label}
              </Badge>
            )}
            <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-xs px-2.5 py-1 tabular-nums">
              Income Goal:{" "}
              {finance.income.goalTargetRupees !== null
                ? formatINR(finance.income.goalTargetRupees)
                : "Unset"}
            </Badge>
          </div>
        }
      />

      {/* Row 1: Debt Liquidation & Monthly Cashflow Split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: Debt Liquidation Card */}
        <Card className="border-line p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2">
              <TrendingDown className="size-4 text-gold" aria-hidden="true" />
              <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
                Debt Liquidation
              </h2>
            </div>
            <span className="text-xs font-mono text-gold font-bold">
              {loan.percentPaid !== null
                ? `${loan.percentPaid}% Cleared`
                : "Unset"}
            </span>
          </div>

          {/* Progress Bar */}
          {loan.isConfigured &&
          loan.percentPaid !== null &&
          loan.remainingBalanceRupees !== null ? (
            <div className="space-y-1.5">
              <progress
                className="jarvis-progress border border-line"
                value={loan.percentPaid}
                max={100}
                aria-label="Debt liquidation progress"
                style={
                  {
                    "--progress-bar-fill": "var(--color-gold)",
                  } as CSSProperties
                }
              />
              <div className="flex justify-between text-[11px] font-mono text-mute tabular-nums">
                <span>Paid: {formatINR(loan.totalPaidRupees)}</span>
                <span className="text-red font-semibold">
                  Remaining: {formatINR(loan.remainingBalanceRupees)}
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-line/60 bg-surface/40 p-3 text-xs font-mono text-mute">
              Loan principal is unset. Answer JARVIS in Center chat or Telegram
              to set your starting loan target.
            </div>
          )}

          {/* Metric Stats */}
          <div className="grid grid-cols-3 gap-2 py-2">
            <div className="rounded-md border border-line bg-line/20 p-2.5 text-center">
              <span className="block text-[10px] font-mono text-mute uppercase">
                Principal
              </span>
              <span className="font-mono text-xs font-bold text-ink tabular-nums">
                {loan.totalPrincipalRupees !== null
                  ? formatINR(loan.totalPrincipalRupees)
                  : "Unset"}
              </span>
            </div>
            <div className="rounded-md border border-line bg-line/20 p-2.5 text-center">
              <span className="block text-[10px] font-mono text-mute uppercase">
                Monthly Target
              </span>
              <span className="font-mono text-xs font-bold text-gold tabular-nums">
                {loan.monthlyTargetRupees !== null
                  ? `${formatINR(loan.monthlyTargetRupees)}/mo`
                  : "Unset"}
              </span>
            </div>
            <div className="rounded-md border border-line bg-line/20 p-2.5 text-center">
              <span className="block text-[10px] font-mono text-mute uppercase">
                Est. Payoff
              </span>
              <span className="font-mono text-xs font-bold text-arc">
                {remainingMonths === null
                  ? "Unset"
                  : remainingMonths > 0
                    ? `~${remainingMonths} mo`
                    : "Cleared"}
              </span>
            </div>
          </div>

          {/* Quick Loan Payment Logger */}
          <form
            onSubmit={handleLoanPaymentSubmit}
            className="border-t border-line pt-3 space-y-2.5"
          >
            <span className="text-xs font-display font-bold uppercase tracking-wider text-ink block">
              Log Loan Payment
            </span>
            <div className="flex gap-2">
              <Input
                type="number"
                aria-label="Loan payment amount in rupees"
                placeholder="Amount (₹)"
                value={loanAmount}
                onChange={(e) => setLoanAmount(e.target.value)}
                className="font-mono text-xs h-8 w-32 border-line bg-bg text-ink"
                min="1"
                step="1"
                disabled={isPayingLoan}
              />
              <Input
                type="text"
                aria-label="Loan payment notes"
                placeholder="Notes / Bank reference (optional)"
                value={loanNotes}
                onChange={(e) => setLoanNotes(e.target.value)}
                className="font-mono text-xs h-8 flex-1 border-line bg-bg text-ink"
                disabled={isPayingLoan}
              />
              <Button
                type="submit"
                size="sm"
                className="h-8 bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 shrink-0"
                disabled={isPayingLoan || !loanAmount}
              >
                {isPayingLoan ? "Saving..." : "Record Payment"}
              </Button>
            </div>
            {loanMessage && (
              <p role="status" className="text-[11px] font-mono text-gold">
                {loanMessage}
              </p>
            )}
          </form>
        </Card>

        {/* Right: Monthly Cashflow & Living Allocation */}
        <Card className="border-line p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2">
              <DollarSign className="size-4 text-arc" aria-hidden="true" />
              <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
                Monthly Budget Split ({monthly.monthName})
              </h2>
            </div>
            <span className="text-xs font-mono text-mute tabular-nums">
              Baseline:{" "}
              {finance.income.currentTargetRupees !== null
                ? formatINR(finance.income.currentTargetRupees)
                : "Unset"}
            </span>
          </div>

          <div className="space-y-2 tabular-nums">
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Income (Logged / Baseline):</span>
              <span className="font-bold text-ink">
                {monthly.incomeRupees !== null
                  ? formatINR(monthly.incomeRupees)
                  : "Unset"}
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Loan Payments This Month:</span>
              <span className="font-bold text-gold">
                - {formatINR(monthly.loanPaymentsRupees)}
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Family Support Expenses:</span>
              <span className="font-bold text-arc">
                - {formatINR(monthly.familyExpensesRupees)}
                {monthly.familyTargetRupees !== null
                  ? ` / ${formatINR(monthly.familyTargetRupees)} target`
                  : ""}
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Living &amp; Other Expenses:</span>
              <span className="font-bold text-red">
                - {formatINR(monthly.otherExpensesRupees)}
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-arc/30 bg-arc/5 text-xs font-mono">
              <span className="font-bold text-arc uppercase">
                Net Month Savings:
              </span>
              <span
                className={`font-bold ${
                  monthly.savingsRupees === null
                    ? "text-mute"
                    : monthly.savingsRupees >= 0
                      ? "text-arc"
                      : "text-red"
                }`}
              >
                {monthly.savingsRupees !== null
                  ? formatINR(monthly.savingsRupees)
                  : "Unset"}
              </span>
            </div>
          </div>

          {/* Quick Expense Logger */}
          <form
            onSubmit={handleExpenseSubmit}
            className="border-t border-line pt-3 space-y-2.5"
          >
            <span className="text-xs font-display font-bold uppercase tracking-wider text-ink block">
              Log Expense
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <Input
                type="number"
                aria-label="Expense amount in rupees"
                placeholder="Amount (₹)"
                value={expenseAmount}
                onChange={(e) => setExpenseAmount(e.target.value)}
                className="font-mono text-xs h-8 sm:col-span-3 border-line bg-bg text-ink"
                min="1"
                step="1"
                disabled={isLoggingExpense}
              />
              <select
                aria-label="Expense category"
                value={expenseCategory}
                onChange={(e) => setExpenseCategory(e.target.value)}
                className="rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-mono text-ink sm:col-span-3 h-8 focus:border-arc focus:outline-none"
                disabled={isLoggingExpense}
              >
                <option value="food">Food &amp; Diet</option>
                <option value="family">Family Support</option>
                <option value="bills">Bills &amp; Utilities</option>
                <option value="transport">Transport</option>
                <option value="study">Study / Books</option>
                <option value="general">General / Other</option>
              </select>
              <Input
                type="text"
                aria-label="Expense description"
                placeholder="Description"
                value={expenseDesc}
                onChange={(e) => setExpenseDesc(e.target.value)}
                className="font-mono text-xs h-8 sm:col-span-4 border-line bg-bg text-ink"
                disabled={isLoggingExpense}
              />
              <Button
                type="submit"
                size="sm"
                className="h-8 bg-arc text-bg font-mono text-xs font-bold hover:bg-arc/90 sm:col-span-2"
                disabled={
                  isLoggingExpense || !expenseAmount || !expenseDesc.trim()
                }
              >
                {isLoggingExpense ? "..." : "Add"}
              </Button>
            </div>
            {expenseMessage && (
              <p role="status" className="text-[11px] font-mono text-arc">
                {expenseMessage}
              </p>
            )}
          </form>
        </Card>
      </div>

      {/* Row 2: Career Pipeline Funnel */}
      <Card className="border-line p-5 space-y-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Briefcase className="size-4 text-arc" aria-hidden="true" />
              <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
                Career Pipeline Funnel
              </h2>
            </div>
            <p className="text-[11px] font-mono text-mute mt-0.5">
              Track saved roles, active applications, interviews, and offers.
            </p>
          </div>

          <Button
            size="sm"
            onClick={() => setIsAddingJob(!isAddingJob)}
            className="border border-line bg-line/20 hover:bg-line/40 text-xs font-mono gap-1 text-ink"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {isAddingJob ? "Cancel" : "Add Job Application"}
          </Button>
        </div>

        {/* Funnel Metrics Row */}
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
          <div className="rounded-md border border-line bg-line/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-mute uppercase">
              Total
            </span>
            <span className="font-mono text-lg font-bold text-ink">
              {funnelData.metrics.total}
            </span>
          </div>
          <div className="rounded-md border border-line bg-line/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-mute uppercase">
              Saved
            </span>
            <span className="font-mono text-lg font-bold text-ink">
              {funnelData.metrics.saved}
            </span>
          </div>
          <div className="rounded-md border border-arc/40 bg-arc/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-arc uppercase">
              Applied
            </span>
            <span className="font-mono text-lg font-bold text-arc">
              {funnelData.metrics.applied}
            </span>
          </div>
          <div className="rounded-md border border-gold/40 bg-gold/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-gold uppercase">
              Interview
            </span>
            <span className="font-mono text-lg font-bold text-gold">
              {funnelData.metrics.interview}
            </span>
          </div>
          <div className="rounded-md border border-gold/40 bg-gold/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-gold uppercase">
              Offer
            </span>
            <span className="font-mono text-lg font-bold text-gold">
              {funnelData.metrics.offer}
            </span>
          </div>
          <div className="rounded-md border border-red/40 bg-red/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-red uppercase">
              Rejected
            </span>
            <span className="font-mono text-lg font-bold text-red">
              {funnelData.metrics.rejected}
            </span>
          </div>
        </div>

        {/* Inline Add Application Form */}
        {isAddingJob && (
          <form
            onSubmit={handleJobSubmit}
            className="rounded-md border border-line bg-line/10 p-4 space-y-3"
          >
            <span className="text-xs font-display font-bold uppercase tracking-wider text-ink block">
              New Application
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <Input
                placeholder="Company Name"
                value={jobCompany}
                onChange={(e) => setJobCompany(e.target.value)}
                className="font-mono text-xs sm:col-span-4 border-line bg-bg text-ink"
                required
              />
              <Input
                placeholder="Role (e.g. AI Engineer)"
                value={jobRole}
                onChange={(e) => setJobRole(e.target.value)}
                className="font-mono text-xs sm:col-span-4 border-line bg-bg text-ink"
                required
              />
              <select
                aria-label="Application status"
                value={jobStatus}
                onChange={(e) =>
                  setJobStatus(e.target.value as JobApplicationStatus)
                }
                className="rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs font-mono text-ink sm:col-span-2 focus:border-gold focus:outline-none"
              >
                {JOB_APPLICATION_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status.toUpperCase()}
                  </option>
                ))}
              </select>
              <Button
                type="submit"
                size="sm"
                className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 sm:col-span-2"
                disabled={isLoggingJob || !jobCompany.trim() || !jobRole.trim()}
              >
                {isLoggingJob ? "Saving..." : "Add to Pipeline"}
              </Button>
            </div>
            <Input
              placeholder="Notes, salary details, referrals, interview stage..."
              value={jobNotes}
              onChange={(e) => setJobNotes(e.target.value)}
              className="font-mono text-xs border-line bg-bg text-ink"
            />
            {jobMessage && (
              <p role="status" className="text-[11px] font-mono text-gold">
                {jobMessage}
              </p>
            )}
          </form>
        )}

        {/* Applications List Table */}
        <div className="space-y-2">
          <span className="text-xs font-display font-bold uppercase tracking-wider text-ink block">
            Recent Pipeline Activity ({funnelData.recentApplications.length})
          </span>

          {funnelData.recentApplications.length === 0 ? (
            <div className="rounded-md border border-line/40 p-6 text-center text-xs text-mute font-mono">
              No applications logged yet. Click &quot;Add Job Application&quot;
              or ask JARVIS in chat.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border border-line">
              <table className="w-full text-left text-xs font-mono">
                <thead className="border-b border-line bg-line/20 text-mute uppercase text-[10px]">
                  <tr>
                    <th scope="col" className="p-3">
                      Company
                    </th>
                    <th scope="col" className="p-3">
                      Role
                    </th>
                    <th scope="col" className="p-3">
                      Status
                    </th>
                    <th scope="col" className="p-3">
                      Applied
                    </th>
                    <th scope="col" className="p-3">
                      Notes
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/40">
                  {funnelData.recentApplications.map((app) => (
                    <tr
                      key={app.id}
                      className="hover:bg-line/10 transition-colors"
                    >
                      <td className="p-3 font-bold text-ink flex items-center gap-1.5">
                        <Building
                          className="size-3 text-mute"
                          aria-hidden="true"
                        />
                        {app.company}
                      </td>
                      <td className="p-3 text-ink">{app.role}</td>
                      <td className="p-3">
                        <select
                          aria-label={`Status for ${app.company} ${app.role}`}
                          value={app.status}
                          onChange={(e) =>
                            handleStatusChange(
                              app.id,
                              e.target.value as JobApplicationStatus,
                            )
                          }
                          disabled={updatingJobId === app.id}
                          className="rounded border border-line bg-bg px-2 py-0.5 text-[11px] font-mono text-ink focus:border-gold focus:outline-none"
                        >
                          {JOB_APPLICATION_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {st.toUpperCase()}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-3 text-mute text-[11px]">
                        {app.appliedAt
                          ? new Date(app.appliedAt).toLocaleDateString("en-IN")
                          : "—"}
                      </td>
                      <td className="p-3 text-mute text-[11px] max-w-xs truncate">
                        {app.notes || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {/* Row 3: Recent Financial Ledger */}
      <Card className="border-line p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-line pb-3">
          <div className="flex items-center gap-2">
            <CreditCard className="size-4 text-gold" aria-hidden="true" />
            <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
              Recent Financial Ledger
            </h2>
          </div>
          <span className="text-xs font-mono text-mute">
            {finance.recentEntries.length} records
          </span>
        </div>

        {finance.recentEntries.length === 0 ? (
          <div className="rounded-md border border-line/40 p-6 text-center text-xs text-mute font-mono">
            No financial entries logged yet. Record a loan repayment or expense
            above, or approve one in Center.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-line bg-line/20 text-mute uppercase text-[10px]">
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
                </tr>
              </thead>
              <tbody className="divide-y divide-line/40">
                {finance.recentEntries.map((entry) => (
                  <tr
                    key={entry.id}
                    className="hover:bg-line/10 transition-colors"
                  >
                    <td className="p-3 text-mute text-[11px]">
                      {new Date(entry.date).toLocaleDateString("en-IN")}
                    </td>
                    <td className="p-3">
                      <Badge
                        className={`text-[10px] font-mono uppercase ${
                          entry.type === "loan_payment"
                            ? "border-gold/40 bg-gold/10 text-gold font-bold"
                            : entry.type === "income"
                              ? "border-arc/40 bg-arc/10 text-arc font-bold"
                              : "border-line text-mute"
                        }`}
                      >
                        {entry.type.replace("_", " ")}
                      </Badge>
                    </td>
                    <td className="p-3 text-mute uppercase text-[11px]">
                      {entry.category}
                    </td>
                    <td className="p-3 text-ink">{entry.description}</td>
                    <td
                      className={`p-3 text-right font-bold tabular-nums ${
                        entry.type === "loan_payment"
                          ? "text-gold"
                          : entry.type === "income"
                            ? "text-arc"
                            : "text-red"
                      }`}
                    >
                      {entry.type === "income" ? "+" : "-"}
                      {formatINR(entry.amountRupees)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
