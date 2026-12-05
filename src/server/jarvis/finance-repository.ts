/**
 * @file finance-repository.ts
 * @description Data access layer for financial entries, loan tracking, expense logs,
 *              and monthly cashflow computed solely from database entries and user-saved LifeGoals.
 *              Enforces integer paise currency storage and leaves targets unset until stored.
 *
 * @responsibilities
 * - Record expenses, loan repayments, and income in integer paise.
 * - Calculate remaining debt balance against stored loan_principal LifeGoal (or report unset).
 * - Compute current month cashflow from actual entries and user-saved LifeGoal benchmarks.
 * - Retrieve recent financial transactions.
 * - Support injectable Prisma client for database-free unit tests.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/money.ts: rupeesToPaise, paiseToRupees
 * - src/server/jarvis/profile-repository.ts: listLifeGoals
 *
 * @usedBy
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import { paiseToRupees, rupeesToPaise } from "./money";
import { listLifeGoals, type ProfilePrismaClient } from "./profile-repository";
import { computeLoanState } from "./state-selectors";

export interface FinanceEntryRecord {
  id: string;
  amount: number;
  amountPaise: number;
  type: string;
  category: string;
  description: string;
  date: Date;
  voidedAt?: Date | null;
  voidReason?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface FinancePrismaClient extends ProfilePrismaClient {
  financeEntry: {
    create(args: { data: unknown }): Promise<FinanceEntryRecord>;
    findMany(args?: unknown): Promise<FinanceEntryRecord[]>;
    findFirst?(args?: unknown): Promise<FinanceEntryRecord | null>;
    findUnique?(args: {
      where: { id: string };
    }): Promise<FinanceEntryRecord | null>;
    update?(args: {
      where: { id: string };
      data: unknown;
    }): Promise<FinanceEntryRecord>;
    updateMany?(args: {
      where: unknown;
      data: unknown;
    }): Promise<{ count: number }>;
  };
}

export interface LoanTotalsSnapshot {
  isConfigured: boolean;
  totalPrincipalPaise: number | null;
  paidPaise: number;
  remainingPaise: number | null;
  totalPrincipalRupees: number | null;
  paidRupees: number;
  remainingRupees: number | null;
  percentPaid: number | null;
}

export interface FinanceSummaryData {
  loan: {
    isConfigured: boolean;
    totalPrincipalRupees: number | null;
    totalPaidRupees: number;
    remainingBalanceRupees: number | null;
    totalPrincipalPaise: number | null;
    totalPaidPaise: number;
    remainingBalancePaise: number | null;
    percentPaid: number | null;
    monthlyTargetRupees: number | null;
  };
  income: {
    currentTargetRupees: number | null;
    goalTargetRupees: number | null;
  };
  family: {
    monthlyTargetRupees: number | null;
  };
  relocation: {
    label: string | null;
  };
  monthly: {
    monthName: string;
    loggedIncomeRupees: number;
    incomeRupees: number | null;
    loanPaymentsRupees: number;
    familyExpensesRupees: number;
    familyTargetRupees: number | null;
    otherExpensesRupees: number;
    totalExpensesRupees: number;
    savingsRupees: number | null;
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

export async function logExpenseEntry(
  input: {
    amountRupees: number;
    category: string;
    description: string;
    date?: Date;
  },
  client?: FinancePrismaClient,
) {
  const amountPaise = rupeesToPaise(input.amountRupees);
  const prisma = client ?? (getPrisma() as unknown as FinancePrismaClient);

  const created = await prisma.financeEntry.create({
    data: {
      type: "expense",
      amount: 0,
      amountPaise,
      category: input.category.trim().toLowerCase() || "general",
      description: input.description.trim() || "Expense",
      date: input.date || new Date(),
    },
  });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return created;
}

export async function logLoanPaymentEntry(
  input: {
    amountRupees: number;
    notes?: string;
    date?: Date;
  },
  client?: FinancePrismaClient,
) {
  const amountPaise = rupeesToPaise(input.amountRupees);
  const prisma = client ?? (getPrisma() as unknown as FinancePrismaClient);

  const created = await prisma.financeEntry.create({
    data: {
      type: "loan_payment",
      amount: 0,
      amountPaise,
      category: "loan",
      description: input.notes?.trim() || "Loan principal repayment",
      date: input.date || new Date(),
    },
  });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return created;
}

export async function logIncomeEntry(
  input: {
    amountRupees: number;
    category?: string;
    description?: string;
    date?: Date;
  },
  client?: FinancePrismaClient,
) {
  const amountPaise = rupeesToPaise(input.amountRupees);
  const prisma = client ?? (getPrisma() as unknown as FinancePrismaClient);

  const created = await prisma.financeEntry.create({
    data: {
      type: "income",
      amount: 0,
      amountPaise,
      category: input.category?.trim().toLowerCase() || "salary",
      description: input.description?.trim() || "Monthly earnings",
      date: input.date || new Date(),
    },
  });

  if (!client) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return created;
}

/**
 * Computes live loan totals inside an active Prisma client or transaction.
 * Excludes soft-voided entries (`voidedAt: null`).
 */
export async function computeLoanTotalsInTx(
  tx: FinancePrismaClient,
): Promise<LoanTotalsSnapshot> {
  const [loanPayments, goals] = await Promise.all([
    tx.financeEntry.findMany({
      where: { type: "loan_payment", voidedAt: null },
      select: { amountPaise: true, amount: true },
    }),
    listLifeGoals(tx),
  ]);

  const loanGoal = goals.find((g) => g.kind === "loan_principal");
  const paidPaise = loanPayments.reduce(
    (acc, cur) => acc + (cur.amountPaise || Math.round(cur.amount * 100)),
    0,
  );

  const loanState = computeLoanState({
    initialPrincipalRupees: loanGoal?.target ?? null,
    storedRemainingRupees: loanGoal?.current ?? null,
    totalPaidRupees: paiseToRupees(paidPaise),
  });

  const hasLoanPrincipal = loanState.configured;
  const totalPrincipalPaise = hasLoanPrincipal
    ? Math.round((loanState.initialPrincipalRupees ?? 0) * 100)
    : null;
  const remainingPaise =
    totalPrincipalPaise !== null
      ? Math.max(0, totalPrincipalPaise - paidPaise)
      : null;
  const percentPaid = hasLoanPrincipal ? loanState.paidPct : null;

  return {
    isConfigured: hasLoanPrincipal,
    totalPrincipalPaise,
    paidPaise,
    remainingPaise,
    totalPrincipalRupees:
      totalPrincipalPaise !== null ? paiseToRupees(totalPrincipalPaise) : null,
    paidRupees: paiseToRupees(paidPaise),
    remainingRupees:
      remainingPaise !== null ? paiseToRupees(remainingPaise) : null,
    percentPaid,
  };
}

/**
 * Soft-voids a single live FinanceEntry inside a transaction without inserting compensating negative rows.
 */
export async function voidFinanceEntryInTx(
  tx: FinancePrismaClient,
  entryId: string,
  reason: string,
): Promise<{
  voidedEntryId: string;
  reason: string;
  paidPaise: number;
  remainingPaise: number | null;
}> {
  const cleanId = entryId.trim();
  if (!cleanId) {
    throw new Error("entryId is required to void a finance entry.");
  }
  const cleanReason = reason.trim() || "Voided via approved proposal";
  const now = new Date();

  let existing: FinanceEntryRecord | null = null;
  if (typeof tx.financeEntry.findUnique === "function") {
    existing = await tx.financeEntry.findUnique({ where: { id: cleanId } });
  } else if (typeof tx.financeEntry.findFirst === "function") {
    existing = await tx.financeEntry.findFirst({ where: { id: cleanId } });
  } else {
    const all = await tx.financeEntry.findMany({ where: { voidedAt: null } });
    existing = all.find((row) => row.id === cleanId) ?? null;
  }

  if (!existing || existing.voidedAt) {
    throw new Error(
      `Finance entry "${cleanId}" was not found or has already been voided.`,
    );
  }

  if (typeof tx.financeEntry.update === "function") {
    await tx.financeEntry.update({
      where: { id: cleanId },
      data: {
        voidedAt: now,
        voidReason: cleanReason,
        updatedAt: now,
      },
    });
  } else if (typeof tx.financeEntry.updateMany === "function") {
    const res = await tx.financeEntry.updateMany({
      where: { id: cleanId, voidedAt: null },
      data: {
        voidedAt: now,
        voidReason: cleanReason,
        updatedAt: now,
      },
    });
    if (res.count !== 1) {
      throw new Error(
        `Finance entry "${cleanId}" could not be voided (already voided).`,
      );
    }
  } else {
    throw new Error("FinanceEntry update operation is unavailable.");
  }

  const totals = await computeLoanTotalsInTx(tx);
  return {
    voidedEntryId: cleanId,
    reason: cleanReason,
    paidPaise: totals.paidPaise,
    remainingPaise: totals.remainingPaise,
  };
}

/**
 * Soft-voids every live loan_payment entry inside a transaction and returns recomputed paise totals.
 */
export async function resetLoanPaymentsInTx(
  tx: FinancePrismaClient,
  reason: string,
): Promise<{
  voidedCount: number;
  reason: string;
  paidPaise: number;
  remainingPaise: number | null;
}> {
  const cleanReason =
    reason.trim() || "Loan payments reset via approved proposal";
  const now = new Date();
  let voidedCount = 0;

  if (typeof tx.financeEntry.updateMany === "function") {
    const res = await tx.financeEntry.updateMany({
      where: { type: "loan_payment", voidedAt: null },
      data: {
        voidedAt: now,
        voidReason: cleanReason,
        updatedAt: now,
      },
    });
    voidedCount = res.count;
  } else if (typeof tx.financeEntry.update === "function") {
    const live = await tx.financeEntry.findMany({
      where: { type: "loan_payment", voidedAt: null },
    });
    for (const row of live) {
      await tx.financeEntry.update({
        where: { id: row.id },
        data: {
          voidedAt: now,
          voidReason: cleanReason,
          updatedAt: now,
        },
      });
      voidedCount++;
    }
  } else {
    throw new Error("FinanceEntry updateMany operation is unavailable.");
  }

  const totals = await computeLoanTotalsInTx(tx);
  return {
    voidedCount,
    reason: cleanReason,
    paidPaise: totals.paidPaise,
    remainingPaise: totals.remainingPaise,
  };
}

export async function getFinanceSummary(
  client?: FinancePrismaClient,
): Promise<FinanceSummaryData> {
  const prisma = client ?? (getPrisma() as unknown as FinancePrismaClient);

  const [loanPayments, goals] = await Promise.all([
    prisma.financeEntry.findMany({
      where: { type: "loan_payment", voidedAt: null },
      select: { amountPaise: true, amount: true },
    }),
    listLifeGoals(prisma),
  ]);

  const goalByKind = new Map(goals.map((g) => [g.kind, g]));
  const loanGoal = goalByKind.get("loan_principal");
  const monthlyLoanGoal = goalByKind.get("monthly_loan_target");
  const incomeGoal = goalByKind.get("income");
  const familyGoal = goalByKind.get("family_support");
  const relocationGoal = goalByKind.get("relocation");

  const totalPaidPaise = loanPayments.reduce(
    (acc, cur) => acc + (cur.amountPaise || Math.round(cur.amount * 100)),
    0,
  );

  const loanState = computeLoanState({
    initialPrincipalRupees: loanGoal?.target ?? null,
    storedRemainingRupees: loanGoal?.current ?? null,
    totalPaidRupees: paiseToRupees(totalPaidPaise),
    monthlyTargetRupees: monthlyLoanGoal?.target ?? null,
  });

  const hasLoanPrincipal = loanState.configured;
  const totalPrincipalPaise = hasLoanPrincipal
    ? Math.round((loanState.initialPrincipalRupees ?? 0) * 100)
    : null;
  const remainingBalancePaise =
    totalPrincipalPaise !== null
      ? Math.max(0, totalPrincipalPaise - totalPaidPaise)
      : null;
  const percentPaid = hasLoanPrincipal ? loanState.paidPct : null;

  // Current Asia/Kolkata calendar month boundaries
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
      voidedAt: null,
      date: {
        gte: startOfMonth,
        lt: startOfNextMonth,
      },
    },
    orderBy: { date: "desc" },
  });

  let monthIncomePaise = 0;
  let monthLoanPaymentsPaise = 0;
  let monthFamilyExpensesPaise = 0;
  let monthOtherExpensesPaise = 0;

  for (const entry of monthEntries) {
    const paise = entry.amountPaise || Math.round(entry.amount * 100);
    if (entry.type === "income") monthIncomePaise += paise;
    else if (entry.type === "loan_payment") monthLoanPaymentsPaise += paise;
    else if (entry.type === "expense") {
      if (entry.category.toLowerCase() === "family") {
        monthFamilyExpensesPaise += paise;
      } else {
        monthOtherExpensesPaise += paise;
      }
    }
  }

  const currentIncomeGoalPaise =
    incomeGoal?.current != null && Number.isFinite(incomeGoal.current)
      ? Math.round(incomeGoal.current * 100)
      : null;

  const effectiveIncomePaise =
    monthIncomePaise > 0 ? monthIncomePaise : currentIncomeGoalPaise;

  const totalOutflowPaise =
    monthLoanPaymentsPaise + monthFamilyExpensesPaise + monthOtherExpensesPaise;
  const savingsPaise =
    effectiveIncomePaise !== null
      ? effectiveIncomePaise - totalOutflowPaise
      : null;

  const recentRaw = await prisma.financeEntry.findMany({
    where: { voidedAt: null },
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

  const monthlyLoanTargetRupees =
    monthlyLoanGoal?.target != null && Number.isFinite(monthlyLoanGoal.target)
      ? monthlyLoanGoal.target
      : null;

  const familyTargetRupees =
    familyGoal?.target != null && Number.isFinite(familyGoal.target)
      ? familyGoal.target
      : null;

  return {
    loan: {
      isConfigured: hasLoanPrincipal,
      totalPrincipalRupees:
        totalPrincipalPaise !== null
          ? paiseToRupees(totalPrincipalPaise)
          : null,
      totalPaidRupees: paiseToRupees(totalPaidPaise),
      remainingBalanceRupees:
        remainingBalancePaise !== null
          ? paiseToRupees(remainingBalancePaise)
          : null,
      totalPrincipalPaise,
      totalPaidPaise,
      remainingBalancePaise,
      percentPaid,
      monthlyTargetRupees: monthlyLoanTargetRupees,
    },
    income: {
      currentTargetRupees:
        incomeGoal?.current != null && Number.isFinite(incomeGoal.current)
          ? incomeGoal.current
          : null,
      goalTargetRupees:
        incomeGoal?.target != null && Number.isFinite(incomeGoal.target)
          ? incomeGoal.target
          : null,
    },
    family: {
      monthlyTargetRupees: familyTargetRupees,
    },
    relocation: {
      label: relocationGoal?.note || relocationGoal?.title || null,
    },
    monthly: {
      monthName,
      loggedIncomeRupees: paiseToRupees(monthIncomePaise),
      incomeRupees:
        effectiveIncomePaise !== null
          ? paiseToRupees(effectiveIncomePaise)
          : null,
      loanPaymentsRupees: paiseToRupees(monthLoanPaymentsPaise),
      familyExpensesRupees: paiseToRupees(monthFamilyExpensesPaise),
      familyTargetRupees,
      otherExpensesRupees: paiseToRupees(monthOtherExpensesPaise),
      totalExpensesRupees: paiseToRupees(totalOutflowPaise),
      savingsRupees: savingsPaise !== null ? paiseToRupees(savingsPaise) : null,
    },
    recentEntries,
  };
}
