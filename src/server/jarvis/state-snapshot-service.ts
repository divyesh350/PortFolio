/**
 * @file state-snapshot-service.ts
 * @description Authoritative JARVIS StateSnapshot engine & Redis hot cache (`jarvis:state:v1`
 *              + monotonic `jarvis:state:version:1`). Backs `/api/admin/state/snapshot`,
 *              Chat/Voice/Telegram state parity, and specialist agent prompt grounding.
 *
 * @responsibilities
 * - Provide pure selectors (`selectHabitsToday`, `selectOpenTasks`, `selectBudgets`,
 *   plus re-exports `computeLoanState`, `computeDerivedGoalProgress`).
 * - Build, cache (`jarvis:state:v1`), version (`jarvis:state:version:1`), and invalidate
 *   the canonical `StateSnapshot`.
 * - Render compact `renderAuthoritativeStateBlock()` for LLM system prompts.
 *
 * @dependencies
 * - src/server/jarvis/circuit-breaker: getUpstashRedisClient
 * - src/server/jarvis/state-selectors: computeLoanState, computeDerivedGoalProgress
 * - src/server/jarvis/state-query-service: getStateSummary, StateSummaryPayload
 * - src/server/jarvis/money: formatINR
 * - src/server/jarvis/ist-format: getTodayISTDateKey
 *
 * @usedBy
 * - src/server/jarvis/hot-cache.ts
 * - src/server/jarvis/graph/agents/ops-agent.ts
 * - src/server/jarvis/graph/agents/finance-agent.ts
 * - src/app/api/admin/state/snapshot/route.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { getUpstashRedisClient } from "./circuit-breaker";
import { formatINR } from "./money";
import { getIstDateKey } from "./usage-log";
import {
  getStateSummary,
  type StateQueryClient,
  type StateSummaryPayload,
} from "./state-query-service";
import {
  computeDerivedGoalProgress,
  computeLoanState,
  type DerivedGoalProgressInput,
  type DerivedGoalProgressResult,
  type LoanStateResult,
} from "./state-selectors";

export {
  computeDerivedGoalProgress,
  computeLoanState,
  type DerivedGoalProgressInput,
  type DerivedGoalProgressResult,
  type LoanStateResult,
};

export const AUTHORITATIVE_STATE_KEY = "jarvis:state:v1";
export const AUTHORITATIVE_STATE_VERSION_KEY = "jarvis:state:version:1";
export const AUTHORITATIVE_STATE_TTL_SECONDS = 90;

export interface StateSnapshotCommitment {
  id: string;
  title: string;
  category: string;
  amountRupees: number;
  dayOfMonth: number;
  paidThisMonth: boolean;
}

export interface StateSnapshotBudget {
  category: string;
  limitRupees: number;
  spentRupees: number;
  remainingRupees: number;
  utilizationPct: number;
}

export interface StateSnapshot {
  version: number;
  generatedAt: string;
  istDateKey: string;
  summary: StateSummaryPayload;
  loan: LoanStateResult;
  derivedGoals: Array<{
    id: string;
    title: string;
    kind: string;
    horizon: string;
    effectiveCurrent: number | null;
    target: number | null;
    unit: string | null;
    status: string;
    progressPct: number;
  }>;
  openTasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    dueDate: string | null;
    overdue: boolean;
    dueToday: boolean;
    projectTag: string;
  }>;
  habitsToday: Array<{
    name: string;
    completedToday: boolean;
    targetDays: number;
    streak: number;
  }>;
  budgets: StateSnapshotBudget[];
  commitments: StateSnapshotCommitment[];
  pendingProposalsCount: number;
  pendingQuestion: string | null;
}

let localSnapshotCache: { snapshot: StateSnapshot; expiresAt: number } | null =
  null;
let localStateVersion = 1;

export function selectHabitsToday(summary: StateSummaryPayload) {
  return summary.habits.items.map((h) => ({
    name: h.name,
    completedToday: h.completedToday,
    targetDays: h.targetDays,
    streak: h.streak,
  }));
}

export function selectOpenTasks(summary: StateSummaryPayload) {
  return summary.tasks.open.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    dueDate: t.dueDate,
    overdue: t.isOverdue,
    dueToday: t.isDueToday,
    projectTag: t.projectTag,
  }));
}

export function selectBudgets(
  budgets: Array<{
    category: string;
    monthlyLimitRupees: number;
    spentRupees: number;
    remainingRupees: number;
    utilizationPct?: number;
  }>,
): StateSnapshotBudget[] {
  return budgets.map((b) => ({
    category: b.category,
    limitRupees: b.monthlyLimitRupees,
    spentRupees: b.spentRupees,
    remainingRupees: b.remainingRupees,
    utilizationPct:
      typeof b.utilizationPct === "number"
        ? b.utilizationPct
        : b.monthlyLimitRupees > 0
          ? Math.min(
              100,
              Math.round((b.spentRupees / b.monthlyLimitRupees) * 100),
            )
          : 0,
  }));
}

/**
 * Builds an authoritative `StateSnapshot` from a `StateSummaryPayload` and optional extras.
 */
export function buildStateSnapshotFromSummary(
  summary: StateSummaryPayload,
  options?: {
    version?: number;
    generatedAt?: string;
    budgets?: StateSnapshotBudget[];
    commitments?: StateSnapshotCommitment[];
    pendingProposalsCount?: number;
    pendingQuestion?: string | null;
  },
): StateSnapshot {
  const version = options?.version ?? localStateVersion;
  const loanGoal = summary.goals.items.find((g) => g.kind === "loan_principal");
  const monthlyLoanGoal = summary.goals.items.find(
    (g) => g.kind === "monthly_loan_target",
  );

  const loan = computeLoanState({
    initialPrincipalRupees:
      summary.money.loanPrincipalRupees ?? loanGoal?.target ?? null,
    storedRemainingRupees: loanGoal?.current ?? null,
    totalPaidRupees: summary.money.loanPaidRupees,
    monthlyTargetRupees:
      summary.money.monthlyLoanTargetRupees ?? monthlyLoanGoal?.target ?? null,
  });

  const derivedGoals = summary.goals.items.map((g) => {
    const derived = computeDerivedGoalProgress({
      kind: g.kind,
      status: g.status,
      target: g.target,
      current: g.current,
      loanTotalPaidRupees:
        g.kind === "loan_principal" ? summary.money.loanPaidRupees : undefined,
      monthlyIncomeRupees: summary.money.monthlyLoggedIncomeRupees,
    });
    return {
      id: g.id,
      title: g.title,
      kind: g.kind,
      horizon: g.horizon,
      effectiveCurrent: derived.effectiveCurrent,
      target: derived.target,
      unit: g.unit,
      status: g.status,
      progressPct: derived.progressPct,
    };
  });

  return {
    version,
    generatedAt: options?.generatedAt ?? new Date().toISOString(),
    istDateKey: summary.istDateKey || getIstDateKey(),
    summary,
    loan,
    derivedGoals,
    openTasks: selectOpenTasks(summary),
    habitsToday: selectHabitsToday(summary),
    budgets: options?.budgets ?? [],
    commitments: options?.commitments ?? [],
    pendingProposalsCount: options?.pendingProposalsCount ?? 0,
    pendingQuestion: options?.pendingQuestion ?? null,
  };
}

/**
 * Fetches or builds the canonical `StateSnapshot`, caching in Upstash Redis (`jarvis:state:v1`).
 */
export async function getAuthoritativeStateSnapshot(options?: {
  forceRefresh?: boolean;
  includeServiceHealth?: boolean;
  prisma?: StateQueryClient;
  pendingProposalsCount?: number;
  pendingQuestion?: string | null;
}): Promise<StateSnapshot> {
  const bypassCache =
    Boolean(options?.forceRefresh) || Boolean(options?.prisma);

  if (
    !bypassCache &&
    localSnapshotCache &&
    Date.now() < localSnapshotCache.expiresAt
  ) {
    return localSnapshotCache.snapshot;
  }

  let version = localStateVersion;
  const redis = bypassCache
    ? null
    : await getUpstashRedisClient().catch(() => null);

  if (redis && !bypassCache) {
    try {
      const [cachedRaw, verRaw] = await redis.mget<Array<unknown>>(
        AUTHORITATIVE_STATE_KEY,
        AUTHORITATIVE_STATE_VERSION_KEY,
      );
      if (typeof verRaw === "number" && Number.isFinite(verRaw) && verRaw > 0) {
        version = verRaw;
        localStateVersion = verRaw;
      } else if (typeof verRaw === "string" && /^\d+$/.test(verRaw)) {
        version = parseInt(verRaw, 10);
        localStateVersion = version;
      }
      if (cachedRaw) {
        const parsed =
          typeof cachedRaw === "string"
            ? (JSON.parse(cachedRaw) as StateSnapshot)
            : (cachedRaw as StateSnapshot);
        if (parsed && typeof parsed === "object" && parsed.summary) {
          localSnapshotCache = {
            snapshot: parsed,
            expiresAt: Date.now() + 10_000,
          };
          return parsed;
        }
      }
    } catch {
      // Fall back to fresh build
    }
  }

  const summary = await getStateSummary({
    includeServiceHealth: options?.includeServiceHealth ?? false,
    prisma: options?.prisma,
  });

  let budgets: StateSnapshotBudget[] = [];
  let commitments: StateSnapshotCommitment[] = [];
  let pendingProposalsCount = options?.pendingProposalsCount ?? 0;

  if (!options?.prisma) {
    try {
      const { getMoneyOsSnapshot } =
        await import("./life-os/finance-os-service");
      const moneySnap = await getMoneyOsSnapshot();
      budgets = selectBudgets(moneySnap.budgets);
      commitments = moneySnap.commitments.map((c) => ({
        id: c.id,
        title: c.title,
        category: c.category,
        amountRupees: c.amountRupees,
        dayOfMonth: c.dayOfMonth,
        paidThisMonth: c.paidThisMonth,
      }));
    } catch {
      // Non-fatal in mock/minimal env
    }

    if (options?.pendingProposalsCount === undefined) {
      try {
        const { listPendingProposals } = await import("./proposal-repository");
        const pending = await listPendingProposals();
        pendingProposalsCount = pending.length;
      } catch {
        // Non-fatal
      }
    }
  }

  const snapshot = buildStateSnapshotFromSummary(summary, {
    version,
    budgets,
    commitments,
    pendingProposalsCount,
    pendingQuestion: options?.pendingQuestion ?? null,
  });

  if (!options?.prisma) {
    localSnapshotCache = {
      snapshot,
      expiresAt: Date.now() + 10_000,
    };
  }

  if (redis && !options?.prisma) {
    try {
      await redis.set(AUTHORITATIVE_STATE_KEY, JSON.stringify(snapshot), {
        ex: AUTHORITATIVE_STATE_TTL_SECONDS,
      });
    } catch {
      // Non-fatal
    }
  }

  return snapshot;
}

/**
 * Invalidates cached `jarvis:state:v1` and bumps `jarvis:state:version:1` monotonically.
 */
export async function invalidateAuthoritativeState(): Promise<number> {
  localSnapshotCache = null;
  localStateVersion += 1;

  const redis = await getUpstashRedisClient().catch(() => null);
  if (!redis) {
    return localStateVersion;
  }

  try {
    const [, nextVer] = await Promise.all([
      redis.del(AUTHORITATIVE_STATE_KEY),
      redis.incr(AUTHORITATIVE_STATE_VERSION_KEY),
    ]);
    if (typeof nextVer === "number" && Number.isFinite(nextVer)) {
      localStateVersion = Math.max(localStateVersion, nextVer);
    }
  } catch {
    // Keep local incremented version
  }
  return localStateVersion;
}

/** @internal test reset hook */
export function clearLocalStateSnapshotCacheForTests(): void {
  localSnapshotCache = null;
  localStateVersion = 1;
}

/**
 * Renders a dense, authoritative context block (~350-750 tokens) for LLM prompts so
 * OpsAgent and FinanceAgent never hallucinate stale counts, loan percentages, or dates.
 */
export function renderAuthoritativeStateBlock(snapshot: StateSnapshot): string {
  const { summary, loan } = snapshot;

  const taskLines = snapshot.openTasks
    .slice(0, 8)
    .map(
      (t) =>
        `  - ${t.title} [${t.status}, ${t.priority}${t.dueDate ? `, due ${t.dueDate.slice(0, 10)}` : ""}${t.overdue ? ", OVERDUE" : t.dueToday ? ", DUE TODAY" : ""}]`,
    )
    .join("\n");

  const habitLines = snapshot.habitsToday
    .slice(0, 8)
    .map(
      (h) =>
        `  - ${h.name}: ${h.completedToday ? "done today" : "pending today"} (streak ${h.streak}d)`,
    )
    .join("\n");

  const goalLines = snapshot.derivedGoals
    .slice(0, 8)
    .map((g) => {
      const targetStr =
        g.target !== null
          ? g.unit === "INR"
            ? formatINR(g.target)
            : `${g.target}${g.unit ? ` ${g.unit}` : ""}`
          : "no target";
      const curStr =
        g.effectiveCurrent !== null
          ? g.unit === "INR"
            ? formatINR(g.effectiveCurrent)
            : `${g.effectiveCurrent}${g.unit ? ` ${g.unit}` : ""}`
          : "0";
      return `  - ${g.title} (${g.kind}): ${curStr} / ${targetStr} (${g.progressPct}%)`;
    })
    .join("\n");

  const loanSummaryLine = loan.configured
    ? `Loan Principal: ${formatINR(loan.initialPrincipalRupees ?? 0)} | Paid: ${formatINR(loan.paidRupees)} (${loan.paidPct}%) | Remaining: ${formatINR(loan.remainingRupees ?? 0)}`
    : "Loan Principal: not configured yet";

  const commitmentLines = snapshot.commitments
    .slice(0, 6)
    .map(
      (c) =>
        `  - ${c.title}: ${formatINR(c.amountRupees)} (day ${c.dayOfMonth}, ${c.paidThisMonth ? "PAID THIS MONTH" : "UNPAID THIS MONTH"})`,
    )
    .join("\n");

  return `[AUTHORITATIVE LIVE STATE — v${snapshot.version} — IST ${snapshot.istDateKey}]
Tasks (${summary.tasks.openCount} open, ${summary.tasks.overdueCount} overdue, ${summary.tasks.dueTodayCount} due today, ${summary.tasks.completedCount} completed):
${taskLines || "  - None open"}

Habits (${summary.habits.doneToday}/${summary.habits.total} done today):
${habitLines || "  - None configured"}

Goals (${snapshot.derivedGoals.length} entries):
${goalLines || "  - None configured"}

Money (This IST Month):
  - Logged Income: ${formatINR(summary.money.monthlyLoggedIncomeRupees)} | Expenses: ${formatINR(summary.money.monthlyExpensesRupees)} | Savings: ${summary.money.monthlySavingsRupees !== null ? formatINR(summary.money.monthlySavingsRupees) : "unset"}
  - ${loanSummaryLine}
${commitmentLines ? `Recurring Commitments:\n${commitmentLines}\n` : ""}Pending Approvals: ${snapshot.pendingProposalsCount} | Active Schedules: ${summary.schedules.activeCount}`;
}
