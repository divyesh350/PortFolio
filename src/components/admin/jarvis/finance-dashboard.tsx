/**
 * @file finance-dashboard.tsx
 * @description Comprehensive client dashboard for /admin/jarvis/finance.
 *              Visualizes debt liquidation from ₹66,000 to ₹0, monthly budget allocations
 *              (₹28,000 income, ₹15,000 loan, ₹4,000 family), recent ledger entries,
 *              and the AI Engineer job application pipeline funnel.
 *
 * @responsibilities
 * - Render debt payoff progress bar, remaining balance, and quick loan payment logger.
 * - Render monthly financial split (income, loan EMI, family contribution, expenses, savings).
 * - Render quick expense logger with canonical categories.
 * - Render job application funnel metrics and interactive application status manager.
 * - Render recent financial transactions ledger.
 *
 * @dependencies
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/badge.tsx: Badge UI
 * - src/components/ui/button.tsx: Button UI
 * - src/components/ui/input.tsx: Text input
 * - src/server/actions/jarvis-phase2.actions.ts: Server actions for finance and job tracking
 * - src/server/jarvis/life-targets.ts: Constants, formatting, and types
 *
 * @usedBy
 * - src/app/admin/(dashboard)/jarvis/finance/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  ArrowLeft,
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
import {
  logExpenseFromUiAction,
  logJobApplicationFromUiAction,
  logLoanPaymentFromUiAction,
  updateJobApplicationStatusAction,
} from "@/server/actions/jarvis-phase2.actions";
import {
  formatINR,
  JOB_APPLICATION_STATUSES,
  LIFE_TARGETS,
  type JobApplicationStatus,
} from "@/server/jarvis/life-targets";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type {
  JobApplicationRecord,
  JobFunnelMetrics,
} from "@/server/jarvis/job-repository";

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
  const [jobRole, setJobRole] = useState("AI Engineer");
  const [jobStatus, setJobStatus] = useState<JobApplicationStatus>("applied");
  const [jobNotes, setJobNotes] = useState("");
  const [jobMessage, setJobMessage] = useState<string | null>(null);
  const [isLoggingJob, startLoggingJob] = useTransition();
  const [updatingJobId, setUpdatingJobId] = useState<string | null>(null);

  // Calculations
  const loan = finance.loan;
  const monthly = finance.monthly;
  const remainingMonths =
    loan.monthlyTargetRupees > 0
      ? Math.ceil(loan.remainingBalanceRupees / loan.monthlyTargetRupees)
      : 0;

  // Handlers
  const handleLoanPaymentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(loanAmount);
    if (!amount || amount <= 0) return;

    setLoanMessage(null);
    startPayingLoan(async () => {
      const res = await logLoanPaymentFromUiAction(amount, loanNotes.trim() || undefined);
      if (res.success && res.finance) {
        setFinance(res.finance);
        setLoanAmount("");
        setLoanNotes("");
        setLoanMessage(`Recorded ₹${amount.toLocaleString("en-IN")} loan payment.`);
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
        setExpenseMessage(`Recorded ₹${amount.toLocaleString("en-IN")} expense.`);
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
      {/* Top Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-4">
        <div>
          <div className="flex items-center gap-3">
            <Link
              href="/admin/jarvis"
              className="text-mute hover:text-ink transition-colors flex items-center gap-1 text-xs font-mono"
            >
              <ArrowLeft className="size-3.5" /> Command Center
            </Link>
            <span className="text-mute text-xs">/</span>
            <span className="text-xs font-mono text-gold uppercase tracking-wider font-bold">
              Finance & Pipeline
            </span>
          </div>
          <h1 className="font-display text-2xl font-bold uppercase tracking-wider text-ink mt-1">
            Finance & Career Pipeline
          </h1>
          <p className="text-xs text-mute mt-0.5">
            ₹66,000 debt liquidation, monthly allocation discipline, and AI Engineer application pipeline.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-xs px-2.5 py-1">
            Bengaluru PG: {LIFE_TARGETS.relocation.targetTimeline}
          </Badge>
          <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-xs px-2.5 py-1">
            Income Target: {formatINR(LIFE_TARGETS.income.targetRupees)}+
          </Badge>
        </div>
      </div>

      {/* Row 1: Debt Liquidation & Monthly Budget Allocation */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: Debt Liquidation Card */}
        <Card className="border-line p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2">
              <TrendingDown className="size-4 text-gold" />
              <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
                ₹66,000 Debt Liquidation
              </h2>
            </div>
            <span className="text-xs font-mono text-gold font-bold">
              {loan.percentPaid}% Cleared
            </span>
          </div>

          {/* Progress Bar */}
          <div className="space-y-1.5">
            <div className="h-3 w-full rounded-full bg-line/60 overflow-hidden p-0.5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-gold/80 to-gold transition-all duration-500"
                style={{ width: `${loan.percentPaid}%` }}
              />
            </div>
            <div className="flex justify-between text-[11px] font-mono text-mute">
              <span>Paid: {formatINR(loan.totalPaidRupees)}</span>
              <span className="text-red font-semibold">
                Remaining: {formatINR(loan.remainingBalanceRupees)}
              </span>
            </div>
          </div>

          {/* Metric Stats */}
          <div className="grid grid-cols-3 gap-2 py-2">
            <div className="rounded-md border border-line bg-line/20 p-2.5 text-center">
              <span className="block text-[10px] font-mono text-mute uppercase">
                Principal
              </span>
              <span className="font-mono text-xs font-bold text-ink">
                {formatINR(loan.totalPrincipalRupees)}
              </span>
            </div>
            <div className="rounded-md border border-line bg-line/20 p-2.5 text-center">
              <span className="block text-[10px] font-mono text-mute uppercase">
                Monthly Target
              </span>
              <span className="font-mono text-xs font-bold text-gold">
                {formatINR(loan.monthlyTargetRupees)}/mo
              </span>
            </div>
            <div className="rounded-md border border-line bg-line/20 p-2.5 text-center">
              <span className="block text-[10px] font-mono text-mute uppercase">
                Est. Payoff
              </span>
              <span className="font-mono text-xs font-bold text-arc">
                {remainingMonths > 0 ? `~${remainingMonths} mo` : "Cleared"}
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
              <p className="text-[11px] font-mono text-gold">{loanMessage}</p>
            )}
          </form>
        </Card>

        {/* Right: Monthly Cashflow & Living Allocation */}
        <Card className="border-line p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2">
              <DollarSign className="size-4 text-arc" />
              <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
                Monthly Budget Split ({monthly.monthName})
              </h2>
            </div>
            <span className="text-xs font-mono text-mute">
              Target: {formatINR(LIFE_TARGETS.income.currentRupees)}
            </span>
          </div>

          {/* Breakdown Rows */}
          <div className="space-y-2">
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Current Income Baseline:</span>
              <span className="font-bold text-ink">
                {formatINR(monthly.incomeRupees || LIFE_TARGETS.income.currentRupees)}
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Loan EMI Paid:</span>
              <span className="font-bold text-gold">
                - {formatINR(monthly.loanPaymentsRupees)}
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Family Contribution:</span>
              <span className="font-bold text-arc">
                - {formatINR(monthly.familyRupees)} / {formatINR(LIFE_TARGETS.family.monthlyContributionRupees)} target
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-line bg-line/10 text-xs font-mono">
              <span className="text-mute">Living & Other Expenses:</span>
              <span className="font-bold text-red">
                - {formatINR(monthly.otherExpensesRupees)}
              </span>
            </div>
            <div className="flex items-center justify-between p-2 rounded-md border border-arc/30 bg-arc/5 text-xs font-mono">
              <span className="font-bold text-arc uppercase">Net Month Savings:</span>
              <span
                className={`font-bold ${
                  monthly.savingsRupees >= 0 ? "text-emerald-400" : "text-red"
                }`}
              >
                {formatINR(monthly.savingsRupees)}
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
                placeholder="Amount (₹)"
                value={expenseAmount}
                onChange={(e) => setExpenseAmount(e.target.value)}
                className="font-mono text-xs h-8 sm:col-span-3 border-line bg-bg text-ink"
                min="1"
                step="1"
                disabled={isLoggingExpense}
              />
              <select
                value={expenseCategory}
                onChange={(e) => setExpenseCategory(e.target.value)}
                className="rounded-md border border-line bg-bg px-2.5 py-1 text-xs font-mono text-ink sm:col-span-3 h-8 focus:border-arc focus:outline-none"
                disabled={isLoggingExpense}
              >
                <option value="food">Food & Diet</option>
                <option value="family">Family Support</option>
                <option value="bills">Bills & Utilities</option>
                <option value="transport">Transport</option>
                <option value="study">Study / Books</option>
                <option value="general">General / Other</option>
              </select>
              <Input
                type="text"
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
                disabled={isLoggingExpense || !expenseAmount || !expenseDesc.trim()}
              >
                {isLoggingExpense ? "..." : "Add"}
              </Button>
            </div>
            {expenseMessage && (
              <p className="text-[11px] font-mono text-arc">{expenseMessage}</p>
            )}
          </form>
        </Card>
      </div>

      {/* Row 2: AI Engineer Career Pipeline Funnel */}
      <Card className="border-line p-5 space-y-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Briefcase className="size-4 text-arc" />
              <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
                AI Engineer Career Pipeline Funnel
              </h2>
            </div>
            <p className="text-[11px] font-mono text-mute mt-0.5">
              Goal: ₹50,000+ Full-Stack / AI role in Bengaluru. High volume pipeline tracking.
            </p>
          </div>

          <Button
            size="sm"
            onClick={() => setIsAddingJob(!isAddingJob)}
            className="border border-line bg-line/20 hover:bg-line/40 text-xs font-mono gap-1 text-ink"
          >
            <Plus className="size-3.5" />
            {isAddingJob ? "Cancel" : "Add Job Application"}
          </Button>
        </div>

        {/* Funnel Metrics Row */}
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
          <div className="rounded-md border border-line bg-line/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-mute uppercase">Total</span>
            <span className="font-mono text-lg font-bold text-ink">
              {funnelData.metrics.total}
            </span>
          </div>
          <div className="rounded-md border border-line bg-line/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-mute uppercase">Saved</span>
            <span className="font-mono text-lg font-bold text-ink">
              {funnelData.metrics.saved}
            </span>
          </div>
          <div className="rounded-md border border-blue-500/40 bg-blue-500/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-blue-400 uppercase">
              Applied
            </span>
            <span className="font-mono text-lg font-bold text-blue-400">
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
          <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-center">
            <span className="block text-[10px] font-mono text-emerald-400 uppercase">
              Offer
            </span>
            <span className="font-mono text-lg font-bold text-emerald-400">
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
                placeholder="Company Name (e.g. Swiggy, Zepto, Postman)"
                value={jobCompany}
                onChange={(e) => setJobCompany(e.target.value)}
                className="font-mono text-xs sm:col-span-4 border-line bg-bg text-ink"
                required
              />
              <Input
                placeholder="Role (e.g. AI Engineer, Full-Stack Lead)"
                value={jobRole}
                onChange={(e) => setJobRole(e.target.value)}
                className="font-mono text-xs sm:col-span-4 border-line bg-bg text-ink"
                required
              />
              <select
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
              <p className="text-[11px] font-mono text-gold">{jobMessage}</p>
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
              No applications logged yet. Click &quot;Add Job Application&quot; or ask JARVIS in chat: &quot;Log job application at Google for Senior AI Engineer&quot;.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border border-line">
              <table className="w-full text-left text-xs font-mono">
                <thead className="border-b border-line bg-line/20 text-mute uppercase text-[10px]">
                  <tr>
                    <th className="p-3">Company</th>
                    <th className="p-3">Role</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Applied</th>
                    <th className="p-3">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/40">
                  {funnelData.recentApplications.map((app) => (
                    <tr key={app.id} className="hover:bg-line/10 transition-colors">
                      <td className="p-3 font-bold text-ink flex items-center gap-1.5">
                        <Building className="size-3 text-mute" />
                        {app.company}
                      </td>
                      <td className="p-3 text-ink">{app.role}</td>
                      <td className="p-3">
                        <select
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
            <CreditCard className="size-4 text-gold" />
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
            No financial entries logged yet. Record a loan repayment or expense above.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-line bg-line/20 text-mute uppercase text-[10px]">
                <tr>
                  <th className="p-3">Date</th>
                  <th className="p-3">Type</th>
                  <th className="p-3">Category</th>
                  <th className="p-3">Description</th>
                  <th className="p-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/40">
                {finance.recentEntries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-line/10 transition-colors">
                    <td className="p-3 text-mute text-[11px]">
                      {new Date(entry.date).toLocaleDateString("en-IN")}
                    </td>
                    <td className="p-3">
                      <Badge
                        className={`text-[10px] font-mono uppercase ${
                          entry.type === "loan_payment"
                            ? "border-gold/40 bg-gold/10 text-gold font-bold"
                            : entry.type === "income"
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 font-bold"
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
                      className={`p-3 text-right font-bold ${
                        entry.type === "loan_payment"
                          ? "text-gold"
                          : entry.type === "income"
                          ? "text-emerald-400"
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
