/**
 * @file money-helpers.ts
 * @description Shared UI types and semantic budget tone mappers for Money OS (`/admin/finance`).
 */

export type TransactionKind = "expense" | "income" | "loan_payment";
export type BaselineKind = "income" | "loan_principal";

export function getBudgetTone(level: "neutral" | "amber" | "rose"): {
  fillVar: string;
  badgeClass: string;
  label: string;
} {
  if (level === "rose") {
    return {
      fillVar: "var(--color-rose)",
      badgeClass: "border-rose/50 bg-rose/15 text-rose font-bold",
      label: "Over Budget",
    };
  }
  if (level === "amber") {
    return {
      fillVar: "var(--cd-text)",
      badgeClass: "border-line-strong bg-cd-surface-2 text-ink font-bold",
      label: "Near Limit",
    };
  }
  return {
    fillVar: "var(--cd-muted)",
    badgeClass: "border-line bg-bg text-mute",
    label: "On Track",
  };
}
