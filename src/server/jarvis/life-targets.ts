/**
 * @file life-targets.ts
 * @description Centralized constants, financial benchmarks, habit definitions,
 *              and scheduling targets defined in the JARVIS PRD.
 *
 * @responsibilities
 * - Expose financial metrics (income current/target, loan principal, monthly EMI, family support).
 * - Expose paise conversion helpers to guarantee integer currency precision.
 * - Expose fixed habit list, project tags, and job application status definitions.
 * - Serve as the single source of truth for both tool execution and command center UI.
 *
 * @dependencies
 * - None
 *
 * @usedBy
 * - src/server/jarvis/tools/*
 * - src/server/jarvis/repositories/*
 * - src/components/admin/jarvis/*
 *
 * @author Divyesh
 * @created 2026-11-24
 */

export const LIFE_TARGETS = {
  income: {
    currentRupees: 28_000,
    currentPaise: 28_000 * 100,
    targetRupees: 50_000,
    targetPaise: 50_000 * 100,
    currency: "INR",
  },
  debt: {
    totalLoanPrincipalRupees: 66_000,
    totalLoanPrincipalPaise: 66_000 * 100,
    monthlyPaymentTargetRupees: 15_000,
    monthlyPaymentTargetPaise: 15_000 * 100,
  },
  family: {
    monthlyContributionRupees: 4_000,
    monthlyContributionPaise: 4_000 * 100,
  },
  study: {
    startTime: "21:15",
    endTime: "23:15",
    days: "Monday through Friday",
    description: "Nightly 9:15 PM – 11:15 PM deep study & coding block",
  },
  gym: {
    daysOfWeek: ["Monday", "Wednesday", "Friday", "Saturday"] as const,
    description: "4-day split: Mon, Wed, Fri, Sat",
  },
  relocation: {
    targetTimeline: "December 2026 / January 2027",
    destination: "Bengaluru (PG setup)",
  },
} as const;

export const FIXED_HABIT_NAMES = [
  "Gym",
  "Study",
  "Protein",
  "Spoken English",
  "Micro-confidence",
] as const;

export type FixedHabitName = (typeof FIXED_HABIT_NAMES)[number];

export const PROJECT_TAGS = [
  "career",
  "mezudion",
  "fresh-pallet",
  "personal",
] as const;

export type ProjectTag = (typeof PROJECT_TAGS)[number];

export const JOB_APPLICATION_STATUSES = [
  "saved",
  "applied",
  "interview",
  "offer",
  "rejected",
] as const;

export type JobApplicationStatus = (typeof JOB_APPLICATION_STATUSES)[number];

export const FINANCE_ENTRY_TYPES = [
  "income",
  "expense",
  "loan_payment",
  "savings",
] as const;

export type FinanceEntryType = (typeof FINANCE_ENTRY_TYPES)[number];

/**
 * Converts whole or decimal Rupees into integer Paise (1 INR = 100 Paise).
 */
export function rupeesToPaise(rupees: number): number {
  if (rupees <= 0 || !Number.isFinite(rupees)) {
    throw new Error("Amount in Rupees must be a positive finite number.");
  }
  return Math.round(rupees * 100);
}

/**
 * Converts integer Paise into Rupees.
 */
export function paiseToRupees(paise: number): number {
  return paise / 100;
}

/**
 * Formats a currency amount into a clean INR string: '₹15,000'
 */
export function formatINR(amount: number, isPaise = false): string {
  const rupees = isPaise ? paiseToRupees(amount) : amount;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(rupees);
}

/**
 * Checks whether the given date is one of Divyesh's scheduled gym days (Mon, Wed, Fri, Sat) in Asia/Kolkata time.
 */
export function isGymDay(date: Date = new Date()): boolean {
  const dayName = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
  }).format(date);
  return (LIFE_TARGETS.gym.daysOfWeek as readonly string[]).includes(dayName);
}
