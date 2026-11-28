/**
 * @file finance-os-helpers.ts
 * @description Pure, database-free Asia/Kolkata finance calculation helpers for Money OS
 *              (IST month boundaries, category budget spend aggregation, loan category
 *              detection, and recurring commitment duplicate-payment detection).
 *
 * @responsibilities
 * - Compute deterministic Asia/Kolkata calendar month keys (`YYYY-MM`) and boundaries.
 * - Aggregate non-voided current-IST-month outflows per category and attach `evaluateBudgetAlert`.
 * - Detect loan categories uniformly (`loan`, `loan_payment`, `Education Loan`, etc.).
 * - Detect duplicate recurring commitment payments in the same IST month by title,
 *   category, and paise amount without using commitment IDs in descriptions.
 *
 * @dependencies
 * - src/server/jarvis/money.ts: paiseToRupees
 * - src/server/jarvis/life-os/habit-calendar.ts: evaluateBudgetAlert, BudgetAlertStatus
 * - src/server/jarvis/life-os/life-os-repository.ts: FinanceBudgetRecord, RecurringCommitmentRecord
 *
 * @usedBy
 * - src/server/jarvis/life-os/finance-os-service.ts
 * - src/components/admin/jarvis/money-os-dashboard.tsx
 * - tests/jarvis-v7-m3.test.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { paiseToRupees } from "../money";
import { evaluateBudgetAlert, type BudgetAlertStatus } from "./habit-calendar";
import type {
  FinanceBudgetRecord,
  RecurringCommitmentRecord,
} from "./life-os-repository";

export const DEFAULT_FINANCE_CATEGORIES = [
  "food",
  "family",
  "bills",
  "transport",
  "study",
  "general",
  "loan",
  "salary",
] as const;

const LONG_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface FinanceLedgerEntryLike {
  id?: string;
  type: string;
  category: string;
  description: string;
  amount: number;
  amountPaise: number;
  date: Date | string;
  voidedAt?: Date | string | null;
}

export interface HydratedFinanceBudget {
  id: string;
  category: string;
  monthlyLimitPaise: number;
  monthlyLimitRupees: number;
  isActive: boolean;
  spentPaise: number;
  spentRupees: number;
  remainingPaise: number;
  remainingRupees: number;
  alert: BudgetAlertStatus;
}

export interface HydratedRecurringCommitment {
  id: string;
  title: string;
  category: string;
  amountPaise: number;
  amountRupees: number;
  dayOfMonth: number;
  isActive: boolean;
  note: string | null;
  paidThisMonth: boolean;
}

/**
 * Returns the Asia/Kolkata `YYYY-MM` month key for a Date or ISO timestamp.
 */
export function getIstMonthKey(value: Date | string = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")!.value;
  const month = parts.find((p) => p.type === "month")!.value;
  return `${year}-${month}`;
}

/**
 * Formats an IST month key (`"2026-11"`) as `"November 2026"` (or `"Nov 2026"` when compact).
 */
export function formatIstMonthLabel(monthKey: string, compact = false): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return monthKey;
  const year = match[1]!;
  const monthIdx = Number.parseInt(match[2]!, 10) - 1;
  const table = compact ? SHORT_MONTHS : LONG_MONTHS;
  const label = table[monthIdx] ?? match[2]!;
  return `${label} ${year}`;
}

/**
 * Returns inclusive/exclusive Date bounds `[startOfMonth, startOfNextMonth)` in Asia/Kolkata.
 */
export function getIstMonthBoundaries(
  monthKey?: string,
  referenceNow: Date = new Date(),
): {
  monthKey: string;
  monthName: string;
  startOfMonth: Date;
  startOfNextMonth: Date;
} {
  const resolvedKey =
    monthKey && /^\d{4}-\d{2}$/.test(monthKey.trim())
      ? monthKey.trim()
      : getIstMonthKey(referenceNow);

  const [yearStr, monthStr] = resolvedKey.split("-");
  const year = Number.parseInt(yearStr!, 10);
  const month = Number.parseInt(monthStr!, 10);

  const startOfMonth = new Date(
    `${year}-${String(month).padStart(2, "0")}-01T00:00:00+05:30`,
  );
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const startOfNextMonth = new Date(
    `${nextYear}-${String(nextMonth).padStart(2, "0")}-01T00:00:00+05:30`,
  );

  return {
    monthKey: resolvedKey,
    monthName: formatIstMonthLabel(resolvedKey),
    startOfMonth,
    startOfNextMonth,
  };
}

/**
 * Normalizes a finance category string (`" Food "` -> `"food"`).
 */
export function normalizeFinanceCategory(category: string): string {
  return category.trim().toLowerCase() || "general";
}

/**
 * Returns true when a category represents loan / debt repayment.
 */
export function isLoanCategory(category: string): boolean {
  const clean = category.trim().toLowerCase();
  return /\bloan\b|^loan_payment$|^loan-payment$|^emi$/i.test(clean);
}

function getEntryPaise(entry: FinanceLedgerEntryLike): number {
  return entry.amountPaise || Math.round(entry.amount * 100);
}

function isWithinBounds(
  value: Date | string,
  startInclusive: Date,
  endExclusive: Date,
): boolean {
  const dt = value instanceof Date ? value : new Date(value);
  const ms = dt.getTime();
  return (
    Number.isFinite(ms) &&
    ms >= startInclusive.getTime() &&
    ms < endExclusive.getTime()
  );
}

/**
 * Computes current IST month spending and alert thresholds for each `FinanceBudget`.
 * Only non-voided outflow entries (`expense`, `loan_payment`) in matching categories count.
 */
export function computeBudgetSnapshots(
  budgets: ReadonlyArray<FinanceBudgetRecord>,
  entries: ReadonlyArray<FinanceLedgerEntryLike>,
  referenceNow: Date = new Date(),
): HydratedFinanceBudget[] {
  const { startOfMonth, startOfNextMonth } = getIstMonthBoundaries(
    undefined,
    referenceNow,
  );

  const spentByCategory = new Map<string, number>();
  for (const entry of entries) {
    if (entry.voidedAt != null) continue;
    if (entry.type !== "expense" && entry.type !== "loan_payment") continue;
    if (!isWithinBounds(entry.date, startOfMonth, startOfNextMonth)) continue;
    const catKey = normalizeFinanceCategory(entry.category);
    spentByCategory.set(
      catKey,
      (spentByCategory.get(catKey) ?? 0) + getEntryPaise(entry),
    );
  }

  return budgets
    .filter((b) => b.isActive)
    .map((b) => {
      const catKey = normalizeFinanceCategory(b.category);
      const spentPaise = spentByCategory.get(catKey) ?? 0;
      const remainingPaise = Math.max(0, b.monthlyLimitPaise - spentPaise);
      return {
        id: b.id,
        category: b.category,
        monthlyLimitPaise: b.monthlyLimitPaise,
        monthlyLimitRupees: paiseToRupees(b.monthlyLimitPaise),
        isActive: b.isActive,
        spentPaise,
        spentRupees: paiseToRupees(spentPaise),
        remainingPaise,
        remainingRupees: paiseToRupees(remainingPaise),
        alert: evaluateBudgetAlert(spentPaise, b.monthlyLimitPaise),
      };
    });
}

/**
 * Returns true if a non-voided FinanceEntry in the current IST month already matches
 * the commitment's title, category (with loan-category equivalence), and paise amount.
 */
export function hasMatchingCommitmentPaymentInMonth(
  commitment: Pick<
    RecurringCommitmentRecord,
    "title" | "category" | "amountPaise"
  >,
  entries: ReadonlyArray<FinanceLedgerEntryLike>,
  referenceNow: Date = new Date(),
): boolean {
  const { startOfMonth, startOfNextMonth } = getIstMonthBoundaries(
    undefined,
    referenceNow,
  );
  const targetTitle = commitment.title.trim().toLowerCase();
  const targetCat = normalizeFinanceCategory(commitment.category);
  const targetIsLoan = isLoanCategory(commitment.category);

  return entries.some((entry) => {
    if (entry.voidedAt != null) return false;
    if (!isWithinBounds(entry.date, startOfMonth, startOfNextMonth)) {
      return false;
    }
    if (getEntryPaise(entry) !== commitment.amountPaise) return false;
    if (entry.description.trim().toLowerCase() !== targetTitle) return false;

    const entryCat = normalizeFinanceCategory(entry.category);
    if (targetIsLoan && isLoanCategory(entry.category)) {
      return true;
    }
    return entryCat === targetCat;
  });
}
