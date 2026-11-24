/**
 * @file finance-repository.ts
 * @description Data access layer for financial entries, loan tracking, expense logs,
 *              and monthly budget allocations. Enforces integer paise currency storage.
 *
 * @responsibilities
 * - Record expenses, loan repayments, and income in integer paise.
 * - Calculate remaining debt balance from initial ₹66,000 principal.
 * - Compute current month budget split (income, loan EMI, family, expenses, net savings).
 * - Retrieve recent financial transactions.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/life-targets.ts: LIFE_TARGETS, rupeesToPaise, paiseToRupees
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import { LIFE_TARGETS, paiseToRupees, rupeesToPaise } from "./life-targets";

export interface FinanceSummaryData {
  loan: {
    totalPrincipalRupees: number;
    totalPaidRupees: number;
    remainingBalanceRupees: number;
    totalPrincipalPaise: number;
    totalPaidPaise: number;
    remainingBalancePaise: number;
    percentPaid: number;
    monthlyTargetRupees: number;
  };
  monthly: {
    monthName: string;
    incomeRupees: number;
    loanPaymentsRupees: number;
    familyRupees: number;
    otherExpensesRupees: number;
    totalExpensesRupees: number;
    savingsRupees: number;
  };
  recentEntries: Array<{
    id: string;
    type: string;
    amountRupees: number;
    category: string;
    description: string;
    date: Date;
  }>;
}

export async function logExpenseEntry(input: {
  amountRupees: number;
  category: string;
  description: string;
  date?: Date;
}) {
  const amountPaise = rupeesToPaise(input.amountRupees);
  const prisma = getPrisma();

  return prisma.financeEntry.create({
    data: {
      type: "expense",
      amount: 0,
      amountPaise,
      category: input.category.trim().toLowerCase() || "general",
      description: input.description.trim() || "Expense",
      date: input.date || new Date(),
    },
  });
}

export async function logLoanPaymentEntry(input: {
  amountRupees: number;
  notes?: string;
  date?: Date;
}) {
  const amountPaise = rupeesToPaise(input.amountRupees);
  const prisma = getPrisma();

  return prisma.financeEntry.create({
    data: {
      type: "loan_payment",
      amount: 0,
      amountPaise,
      category: "loan",
      description:
        input.notes?.trim() || "₹15,000/mo loan repayment allocation",
      date: input.date || new Date(),
    },
  });
}

export async function logIncomeEntry(input: {
  amountRupees: number;
  category?: string;
  description?: string;
  date?: Date;
}) {
  const amountPaise = rupeesToPaise(input.amountRupees);
  const prisma = getPrisma();

  return prisma.financeEntry.create({
    data: {
      type: "income",
      amount: 0,
      amountPaise,
      category: input.category?.trim().toLowerCase() || "salary",
      description: input.description?.trim() || "Monthly earnings",
      date: input.date || new Date(),
    },
  });
}

export async function getFinanceSummary(): Promise<FinanceSummaryData> {
  const prisma = getPrisma();

  // 1. Fetch all loan payment entries to compute exact loan balance
  const loanPayments = await prisma.financeEntry.findMany({
    where: { type: "loan_payment" },
    select: { amountPaise: true, amount: true },
  });

  const totalPaidPaise = loanPayments.reduce(
    (acc, cur) => acc + (cur.amountPaise || Math.round(cur.amount * 100)),
    0,
  );

  const totalPrincipalPaise = LIFE_TARGETS.debt.totalLoanPrincipalPaise;
  const remainingBalancePaise = Math.max(
    0,
    totalPrincipalPaise - totalPaidPaise,
  );
  const percentPaid = Math.min(
    100,
    Math.round((totalPaidPaise / totalPrincipalPaise) * 100),
  );

  // 2. Fetch current calendar month entries in Asia/Kolkata: [startOfMonth, startOfNextMonth)
  const now = new Date();
  const kolkataParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parseInt(kolkataParts.find((p) => p.type === "year")!.value, 10);
  const month = parseInt(
    kolkataParts.find((p) => p.type === "month")!.value,
    10,
  );

  const startOfMonth = new Date(
    `${year}-${String(month).padStart(2, "0")}-01T00:00:00+05:30`,
  );
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const startOfNextMonth = new Date(
    `${nextYear}-${String(nextMonth).padStart(2, "0")}-01T00:00:00+05:30`,
  );

  const monthName = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    month: "long",
    year: "numeric",
  }).format(now);

  const monthEntries = await prisma.financeEntry.findMany({
    where: {
      date: {
        gte: startOfMonth,
        lt: startOfNextMonth,
      },
    },
    orderBy: { date: "desc" },
  });

  let monthIncomePaise = 0;
  let monthLoanPaymentsPaise = 0;
  let monthExpensesPaise = 0;

  for (const entry of monthEntries) {
    const paise = entry.amountPaise || Math.round(entry.amount * 100);
    if (entry.type === "income") monthIncomePaise += paise;
    else if (entry.type === "loan_payment") monthLoanPaymentsPaise += paise;
    else if (entry.type === "expense") monthExpensesPaise += paise;
  }

  // If no income logged yet this month, display baseline ₹28,000 for realistic budget split
  const effectiveIncomePaise =
    monthIncomePaise > 0 ? monthIncomePaise : LIFE_TARGETS.income.currentPaise;
  const familyPaise = LIFE_TARGETS.family.monthlyContributionPaise;

  const totalOutflowPaise =
    monthLoanPaymentsPaise + familyPaise + monthExpensesPaise;
  const savingsPaise = Math.max(0, effectiveIncomePaise - totalOutflowPaise);

  // 3. Fetch recent 20 entries
  const recentRaw = await prisma.financeEntry.findMany({
    orderBy: { date: "desc" },
    take: 20,
  });

  const recentEntries = recentRaw.map((e) => ({
    id: e.id,
    type: e.type,
    amountRupees: e.amountPaise ? paiseToRupees(e.amountPaise) : e.amount,
    category: e.category,
    description: e.description,
    date: e.date,
  }));

  return {
    loan: {
      totalPrincipalRupees: paiseToRupees(totalPrincipalPaise),
      totalPaidRupees: paiseToRupees(totalPaidPaise),
      remainingBalanceRupees: paiseToRupees(remainingBalancePaise),
      totalPrincipalPaise,
      totalPaidPaise,
      remainingBalancePaise,
      percentPaid,
      monthlyTargetRupees: LIFE_TARGETS.debt.monthlyPaymentTargetRupees,
    },
    monthly: {
      monthName,
      incomeRupees: paiseToRupees(effectiveIncomePaise),
      loanPaymentsRupees: paiseToRupees(monthLoanPaymentsPaise),
      familyRupees: paiseToRupees(familyPaise),
      otherExpensesRupees: paiseToRupees(monthExpensesPaise),
      totalExpensesRupees: paiseToRupees(totalOutflowPaise),
      savingsRupees: paiseToRupees(savingsPaise),
    },
    recentEntries,
  };
}
