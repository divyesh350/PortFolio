/**
 * @file state-selectors.ts
 * @description Pure deterministic selectors shared across UI views, repositories,
 *              and JARVIS StateSnapshot (`computeLoanState`, `computeDerivedGoalProgress`).
 *              Zero database or Redis side-effects so any module can import cleanly.
 *
 * @responsibilities
 * - Compute canonical loan principal, paid, remaining, and percentage metrics.
 * - Compute canonical goal progress percentages (including debt / income fallbacks).
 *
 * @dependencies
 * - none (pure TypeScript domain math)
 *
 * @usedBy
 * - src/server/jarvis/state-snapshot-service.ts
 * - src/server/jarvis/state-query-service.ts
 * - src/server/jarvis/finance-repository.ts
 * - src/server/jarvis/life-os/life-os-service.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

export interface LoanStateResult {
  configured: boolean;
  initialPrincipalRupees: number | null;
  paidRupees: number;
  remainingRupees: number | null;
  monthlyTargetRupees: number | null;
  paidPct: number;
  remainingPct: number;
}

export interface DerivedGoalProgressInput {
  kind?: string | null;
  status?: string | null;
  target?: number | null;
  current?: number | null;
  financialMode?: string | null;
  loanTotalPaidRupees?: number | null;
  monthlyIncomeRupees?: number | null;
}

export interface DerivedGoalProgressResult {
  effectiveCurrent: number | null;
  target: number | null;
  progressPct: number;
  isDebtGoal: boolean;
}

/**
 * Pure canonical loan progress calculator used identically across Money OS,
 * Goals/Life OS, StateSummary, and LLM StateSnapshot prompts.
 */
export function computeLoanState(input: {
  initialPrincipalRupees?: number | null;
  storedRemainingRupees?: number | null;
  totalPaidRupees?: number | null;
  monthlyTargetRupees?: number | null;
}): LoanStateResult {
  const principal =
    typeof input.initialPrincipalRupees === "number" &&
    Number.isFinite(input.initialPrincipalRupees) &&
    input.initialPrincipalRupees >= 0
      ? Math.round(input.initialPrincipalRupees)
      : null;

  const monthlyTarget =
    typeof input.monthlyTargetRupees === "number" &&
    Number.isFinite(input.monthlyTargetRupees) &&
    input.monthlyTargetRupees > 0
      ? Math.round(input.monthlyTargetRupees)
      : null;

  const ledgerPaid =
    typeof input.totalPaidRupees === "number" &&
    Number.isFinite(input.totalPaidRupees)
      ? Math.max(0, Math.round(input.totalPaidRupees))
      : null;

  if (principal === null) {
    return {
      configured: false,
      initialPrincipalRupees: null,
      paidRupees: ledgerPaid ?? 0,
      remainingRupees: null,
      monthlyTargetRupees: monthlyTarget,
      paidPct: 0,
      remainingPct: 0,
    };
  }

  if (principal === 0) {
    return {
      configured: true,
      initialPrincipalRupees: 0,
      paidRupees: ledgerPaid ?? 0,
      remainingRupees: 0,
      monthlyTargetRupees: monthlyTarget,
      paidPct: 100,
      remainingPct: 0,
    };
  }

  // Prefer verified FinanceEntry ledger paid sum; fall back to remaining delta only when ledger sum is absent.
  const inferredPaid =
    ledgerPaid !== null
      ? ledgerPaid
      : typeof input.storedRemainingRupees === "number" &&
          Number.isFinite(input.storedRemainingRupees) &&
          input.storedRemainingRupees > 0 &&
          input.storedRemainingRupees < principal
        ? Math.round(principal - input.storedRemainingRupees)
        : 0;

  const remaining = Math.max(0, principal - inferredPaid);
  const paidPct = Math.min(
    100,
    Math.max(0, Math.round((inferredPaid / principal) * 100)),
  );
  const remainingPct = Math.max(0, 100 - paidPct);

  return {
    configured: true,
    initialPrincipalRupees: principal,
    paidRupees: inferredPaid,
    remainingRupees: remaining,
    monthlyTargetRupees: monthlyTarget,
    paidPct,
    remainingPct,
  };
}

/**
 * Pure canonical goal progress selector. Guarantees `loan_principal` / debt goals
 * match Money OS percentages even when `goal.current` is null or stale.
 */
export function computeDerivedGoalProgress(
  input: DerivedGoalProgressInput,
): DerivedGoalProgressResult {
  const kind = (input.kind ?? "").toLowerCase();
  const target =
    typeof input.target === "number" && Number.isFinite(input.target)
      ? input.target
      : null;
  const current =
    typeof input.current === "number" && Number.isFinite(input.current)
      ? input.current
      : null;
  const isDebtGoal =
    input.financialMode === "debt" ||
    kind === "loan_principal" ||
    kind === "debt" ||
    kind === "loan";

  if (input.status === "completed") {
    return {
      effectiveCurrent: target ?? current ?? null,
      target,
      progressPct: 100,
      isDebtGoal,
    };
  }

  if (isDebtGoal) {
    const loan = computeLoanState({
      initialPrincipalRupees: target,
      storedRemainingRupees: current,
      totalPaidRupees: input.loanTotalPaidRupees ?? undefined,
    });
    return {
      effectiveCurrent: loan.configured ? loan.remainingRupees : current,
      target,
      progressPct: loan.paidPct,
      isDebtGoal: true,
    };
  }

  if (
    kind === "income" &&
    target !== null &&
    target > 0 &&
    (current === null || current === 0) &&
    typeof input.monthlyIncomeRupees === "number" &&
    input.monthlyIncomeRupees > 0
  ) {
    return {
      effectiveCurrent: input.monthlyIncomeRupees,
      target,
      progressPct: Math.min(
        100,
        Math.max(0, Math.round((input.monthlyIncomeRupees / target) * 100)),
      ),
      isDebtGoal: false,
    };
  }

  if (target !== null && target > 0 && current !== null) {
    return {
      effectiveCurrent: current,
      target,
      progressPct: Math.min(
        100,
        Math.max(0, Math.round((current / target) * 100)),
      ),
      isDebtGoal: false,
    };
  }

  return {
    effectiveCurrent: current,
    target,
    progressPct: 0,
    isDebtGoal: false,
  };
}
