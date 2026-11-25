/**
 * @file money.ts
 * @description Integer-paise currency conversion and INR formatting utilities.
 *              Formatting only — contains zero personal financial targets.
 *
 * @responsibilities
 * - Convert positive finite Rupee amounts to integer Paise (1 INR = 100 Paise).
 * - Convert integer Paise back to Rupees.
 * - Format INR amounts with en-IN grouping.
 *
 * @dependencies
 * - None
 *
 * @usedBy
 * - src/server/jarvis/finance-repository.ts
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/components/admin/jarvis/*
 * - src/app/admin/(dashboard)/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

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
