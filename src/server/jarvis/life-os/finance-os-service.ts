/**
 * @file finance-os-service.ts
 * @description Server-side Money OS aggregation and mutation helpers for `/admin/finance`
 *              and `/api/admin/life-os/finance/*`. Combines `getFinanceSummary()`,
 *              `FinanceBudget` bars, `RecurringCommitment` schedules, `goalType: "financial"`
 *              goals with rollup, and filterable ledger entries.
 *
 * @responsibilities
 * - Load hydrated Money OS snapshot (`summary`, `budgets`, `commitments`, `financialGoals`, `ledgerEntries`).
 * - Hydrate `FinanceBudget` rows with current IST month spent and 80%/100% alert state.
 * - Hydrate `RecurringCommitment` rows with `paidThisMonth` and enforce duplicate-month guard.
 * - Soft-void FinanceEntry rows atomically using `voidFinanceEntryInTx`.
 *
 * @dependencies
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/finance-repository.ts: getFinanceSummary, voidFinanceEntryInTx
 * - src/server/jarvis/hot-cache.ts: invalidateProfileHotCache
 * - src/server/jarvis/money.ts: paiseToRupees
 * - src/server/jarvis/tool-definitions.ts: voidFinanceEntryArgsSchema
 * - src/server/jarvis/life-os/finance-os-helpers.ts
 * - src/server/jarvis/life-os/life-os-repository.ts
 * - src/server/jarvis/life-os/life-os-service.ts: LifeOsError, listGoalsTree
 *
 * @usedBy
 * - src/app/admin/(dashboard)/finance/page.tsx
 * - src/app/api/admin/life-os/finance/*
 * - src/server/actions/finance-os.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { getPrisma } from "@/server/db/prisma";
import {
  getFinanceSummary,
  voidFinanceEntryInTx,
  type FinancePrismaClient,
  type FinanceSummaryData,
} from "../finance-repository";
import { invalidateProfileHotCache } from "../hot-cache";
import { paiseToRupees } from "../money";
import { voidFinanceEntryArgsSchema } from "../tool-definitions";
import {
  computeBudgetSnapshots,
  DEFAULT_FINANCE_CATEGORIES,
  getIstMonthBoundaries,
  getIstMonthKey,
  hasMatchingCommitmentPaymentInMonth,
  normalizeFinanceCategory,
  type HydratedFinanceBudget,
  type HydratedRecurringCommitment,
} from "./finance-os-helpers";
import {
  listFinanceBudgets,
  listRecurringCommitments,
} from "./life-os-repository";
import {
  LifeOsError,
  listGoalsTree,
  type HydratedGoalSummary,
} from "./life-os-service";

export interface MoneyOsLedgerRow {
  id: string;
  type: string;
  category: string;
  description: string;
  amountRupees: number;
  amountPaise: number;
  date: Date;
  istMonthKey: string;
}

export interface MoneyOsSnapshot {
  summary: FinanceSummaryData;
  monthKey: string;
  monthName: string;
  budgets: HydratedFinanceBudget[];
  commitments: HydratedRecurringCommitment[];
  financialGoals: HydratedGoalSummary[];
  ledgerEntries: MoneyOsLedgerRow[];
  availableMonths: string[];
  availableCategories: string[];
}

export async function getHydratedFinanceBudgets(
  referenceNow: Date = new Date(),
): Promise<{
  monthKey: string;
  monthName: string;
  budgets: HydratedFinanceBudget[];
}> {
  const { monthKey, monthName, startOfMonth, startOfNextMonth } =
    getIstMonthBoundaries(undefined, referenceNow);

  const [rawBudgets, monthEntries] = await Promise.all([
    listFinanceBudgets({ activeOnly: false }),
    getPrisma().financeEntry.findMany({
      where: {
        voidedAt: null,
        date: { gte: startOfMonth, lt: startOfNextMonth },
      },
      orderBy: { date: "desc" },
    }),
  ]);

  return {
    monthKey,
    monthName,
    budgets: computeBudgetSnapshots(rawBudgets, monthEntries, referenceNow),
  };
}

export async function getHydratedRecurringCommitments(
  referenceNow: Date = new Date(),
): Promise<{
  monthKey: string;
  monthName: string;
  commitments: HydratedRecurringCommitment[];
}> {
  const { monthKey, monthName, startOfMonth, startOfNextMonth } =
    getIstMonthBoundaries(undefined, referenceNow);

  const [rawCommitments, monthEntries] = await Promise.all([
    listRecurringCommitments({ activeOnly: false }),
    getPrisma().financeEntry.findMany({
      where: {
        voidedAt: null,
        date: { gte: startOfMonth, lt: startOfNextMonth },
      },
      orderBy: { date: "desc" },
    }),
  ]);

  return {
    monthKey,
    monthName,
    commitments: rawCommitments.map((c) => ({
      id: c.id,
      title: c.title,
      category: c.category,
      amountPaise: c.amountPaise,
      amountRupees: paiseToRupees(c.amountPaise),
      dayOfMonth: c.dayOfMonth,
      isActive: c.isActive,
      note: c.note,
      paidThisMonth: hasMatchingCommitmentPaymentInMonth(
        c,
        monthEntries,
        referenceNow,
      ),
    })),
  };
}

export async function getMoneyOsSnapshot(options?: {
  now?: Date;
}): Promise<MoneyOsSnapshot> {
  const now = options?.now ?? new Date();
  const { monthKey, monthName, startOfMonth, startOfNextMonth } =
    getIstMonthBoundaries(undefined, now);

  const prisma = getPrisma();
  const [
    summary,
    rawBudgets,
    rawCommitments,
    goalsTree,
    rawLedger,
    monthEntries,
  ] = await Promise.all([
    getFinanceSummary(),
    listFinanceBudgets({ activeOnly: false }),
    listRecurringCommitments({ activeOnly: false }),
    listGoalsTree({ now }),
    prisma.financeEntry.findMany({
      where: { voidedAt: null },
      orderBy: { date: "desc" },
      take: 250,
    }),
    prisma.financeEntry.findMany({
      where: {
        voidedAt: null,
        date: { gte: startOfMonth, lt: startOfNextMonth },
      },
      orderBy: { date: "desc" },
    }),
  ]);

  const budgets = computeBudgetSnapshots(rawBudgets, monthEntries, now);
  const commitments: HydratedRecurringCommitment[] = rawCommitments.map(
    (c) => ({
      id: c.id,
      title: c.title,
      category: c.category,
      amountPaise: c.amountPaise,
      amountRupees: paiseToRupees(c.amountPaise),
      dayOfMonth: c.dayOfMonth,
      isActive: c.isActive,
      note: c.note,
      paidThisMonth: hasMatchingCommitmentPaymentInMonth(c, monthEntries, now),
    }),
  );

  const financialGoals = goalsTree.flatGoals.filter(
    (g) => g.goalType === "financial",
  );

  const ledgerEntries: MoneyOsLedgerRow[] = rawLedger.map((entry) => {
    const amountPaise = entry.amountPaise || Math.round(entry.amount * 100);
    return {
      id: entry.id,
      type: entry.type,
      category: normalizeFinanceCategory(entry.category),
      description: entry.description,
      amountPaise,
      amountRupees: paiseToRupees(amountPaise),
      date: entry.date,
      istMonthKey: getIstMonthKey(entry.date),
    };
  });

  const monthSet = new Set<string>([monthKey]);
  const categorySet = new Set<string>(DEFAULT_FINANCE_CATEGORIES);
  for (const row of ledgerEntries) {
    monthSet.add(row.istMonthKey);
    categorySet.add(row.category);
  }
  for (const b of rawBudgets) {
    categorySet.add(normalizeFinanceCategory(b.category));
  }
  for (const c of rawCommitments) {
    categorySet.add(normalizeFinanceCategory(c.category));
  }

  return {
    summary,
    monthKey,
    monthName,
    budgets,
    commitments,
    financialGoals,
    ledgerEntries,
    availableMonths: Array.from(monthSet).sort((a, b) => b.localeCompare(a)),
    availableCategories: Array.from(categorySet).sort(),
  };
}

/**
 * Verifies a RecurringCommitment exists and has not already been logged in the current IST month.
 */
export async function assertCommitmentNotPaidThisMonth(
  commitmentId: string,
  referenceNow: Date = new Date(),
) {
  const cleanId = commitmentId.trim();
  if (!cleanId) {
    throw new LifeOsError("Commitment id is required.", 400, "INVALID_ID");
  }

  const prisma = getPrisma();
  const commitment = await prisma.recurringCommitment.findUnique({
    where: { id: cleanId },
  });
  if (!commitment) {
    throw new LifeOsError("Recurring commitment not found.", 404, "NOT_FOUND");
  }

  const { monthName, startOfMonth, startOfNextMonth } = getIstMonthBoundaries(
    undefined,
    referenceNow,
  );
  const monthEntries = await prisma.financeEntry.findMany({
    where: {
      voidedAt: null,
      date: { gte: startOfMonth, lt: startOfNextMonth },
    },
    orderBy: { date: "desc" },
  });

  if (
    hasMatchingCommitmentPaymentInMonth(commitment, monthEntries, referenceNow)
  ) {
    throw new LifeOsError(
      `"${commitment.title}" has already been logged for ${monthName}.`,
      409,
      "DUPLICATE_COMMITMENT_PAYMENT",
    );
  }

  return commitment;
}

/**
 * Soft-voids a FinanceEntry row inside a database transaction via `voidFinanceEntryInTx`.
 */
export async function voidFinanceEntryByAdmin(entryId: string, reason: string) {
  const parsed = voidFinanceEntryArgsSchema.parse({ entryId, reason });
  const result = await getPrisma().$transaction(async (tx) =>
    voidFinanceEntryInTx(
      tx as unknown as FinancePrismaClient,
      parsed.entryId,
      parsed.reason,
    ),
  );
  await invalidateProfileHotCache().catch(() => {});
  return result;
}
