/**
 * @file jarvis-v10-state-parity.test.ts
 * @description P1 verification suite covering deterministic loan goal parity across
 *              Money OS, Goals, and StateSnapshot (`computeLoanState`, `computeDerivedGoalProgress`),
 *              idempotent `WriteResult<T>` noops/changes, assertion & daily-plan routing,
 *              cross-channel `TurnState`, and `hasTypedStateHome` memory hygiene.
 *
 * @responsibilities
 * - Verify 10k paid on 66k loan computes 15% everywhere even if `goal.current` is null or 0.
 * - Verify idempotent `saveLifeGoal` returns `status: "noop"` instead of queuing duplicate proposals.
 * - Verify `assertion` and `daily-plan` turns route deterministically without planner fan-out.
 * - Verify cross-channel `TurnState` persists/reads cleanly and `hasTypedStateHome` blocks ledger churn.
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - src/server/jarvis/state-selectors
 * - src/server/jarvis/state-snapshot-service
 * - src/server/jarvis/tool-orchestrator
 * - src/server/jarvis/graph/planner
 * - src/server/jarvis/turn-state-service
 * - src/server/jarvis/rag/memory-hygiene
 *
 * @usedBy
 * - `pnpm test` CI suite
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeDerivedGoalProgress,
  computeLoanState,
} from "../src/server/jarvis/state-selectors";
import {
  buildStateSnapshotFromSummary,
  clearLocalStateSnapshotCacheForTests,
  renderAuthoritativeStateBlock,
} from "../src/server/jarvis/state-snapshot-service";
import { getStateSummary } from "../src/server/jarvis/state-query-service";
import { dispatchTool } from "../src/server/jarvis/tool-orchestrator";
import {
  classifyTurnIntent,
  preRouteTurn,
} from "../src/server/jarvis/graph/planner";
import {
  clearLocalTurnStateForTests,
  loadTurnState,
  saveTurnState,
} from "../src/server/jarvis/turn-state-service";
import { hasTypedStateHome } from "../src/server/jarvis/rag/memory-hygiene";
import { ingestMemoryFacts } from "../src/server/jarvis/rag/ingest-memory";

describe("JARVIS v10 P1 — State Parity, Idempotency & Memory Redesign", () => {
  afterEach(() => {
    clearLocalStateSnapshotCacheForTests();
    clearLocalTurnStateForTests();
  });

  it("computes identical 15% loan progress across Money, Goals, and StateSummary even with stale goal.current", async () => {
    const loan = computeLoanState({
      initialPrincipalRupees: 66_000,
      storedRemainingRupees: 0,
      totalPaidRupees: 10_000,
    });
    assert.equal(loan.configured, true);
    assert.equal(loan.remainingRupees, 56_000);
    assert.equal(loan.paidPct, 15);

    const derived = computeDerivedGoalProgress({
      kind: "loan_principal",
      status: "active",
      target: 66_000,
      current: 0, // stale DB value that previously caused 0% / 100% mismatch
      loanTotalPaidRupees: 10_000,
    });
    assert.equal(derived.progressPct, 15);
    assert.equal(derived.effectiveCurrent, 56_000);

    const mockPrisma = {
      jarvisTask: {
        findMany: async () => [],
      },
      habitDefinition: {
        findMany: async () => [],
      },
      habitLog: {
        findMany: async () => [],
      },
      lifeGoal: {
        findMany: async () => [
          {
            id: "goal_loan",
            kind: "loan_principal",
            title: "Loan Principal",
            target: 66_000,
            current: 0,
            unit: "INR",
            note: null,
            updatedAt: new Date(),
          },
        ],
      },
      financeEntry: {
        findMany: async (args?: { where?: { type?: string } }) => {
          if (args?.where?.type === "loan_payment") {
            return [{ amount: 10_000, amountPaise: 1_000_000 }];
          }
          return [
            {
              amount: 10_000,
              amountPaise: 1_000_000,
              type: "loan_payment",
              category: "loan",
              description: "EMI",
              date: new Date(),
            },
          ];
        },
      },
      scheduleWindow: {
        findMany: async () => [],
      },
    };

    const summary = await getStateSummary({
      prisma: mockPrisma as never,
      includeServiceHealth: false,
      includeSetup: false,
    });
    assert.equal(summary.money.loanPercentPaid, 15);
    assert.equal(summary.money.loanRemainingRupees, 56_000);
    assert.equal(summary.goals.items[0]?.progressPct, 15);
    assert.equal(summary.goals.items[0]?.current, 56_000);

    const snap = buildStateSnapshotFromSummary(summary, { version: 42 });
    assert.equal(snap.loan.paidPct, 15);
    assert.equal(snap.derivedGoals[0]?.progressPct, 15);
    const block = renderAuthoritativeStateBlock(snap);
    assert.match(block, /v42/);
    assert.match(block, /15%/);
  });

  it("returns WriteResult noop instead of duplicate proposal when saveLifeGoal already matches desired state", async () => {
    let proposalCreatedCount = 0;
    const mockPrisma = {
      lifeGoal: {
        findFirst: async () => ({
          id: "goal_loan_1",
          kind: "loan_principal",
          title: "Loan Principal",
          target: 66_000,
          current: 56_000,
          unit: "INR",
          note: null,
        }),
        upsert: async () => {
          throw new Error("Should not call upsert when existing matches");
        },
      },
      jarvisProposal: {
        create: async () => {
          proposalCreatedCount += 1;
          return { id: "prop_1" };
        },
      },
    };

    const ctx = {
      hasUserAnswer: true,
      channel: "web" as const,
      prisma: mockPrisma as never,
      createdProposals: [],
      actionChips: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    };

    const res = (await dispatchTool(
      "saveLifeGoal",
      JSON.stringify({
        kind: "loan_principal",
        title: "Loan Principal",
        target: 66_000,
        unit: "INR",
      }),
      ctx as never,
    )) as {
      status?: string;
      unchanged?: boolean;
      writeResult?: { status: string };
    };

    assert.equal(res.status, "noop");
    assert.equal(res.unchanged, true);
    assert.equal(res.writeResult?.status, "noop");
    assert.equal(proposalCreatedCount, 0);
    assert.equal(ctx.createdProposals.length, 0);
  });

  it("routes declarative assertions and daily-plan questions accurately without multi-agent bloat", () => {
    assert.equal(classifyTurnIntent("Loan principal is 66000"), "assertion");
    assert.equal(
      classifyTurnIntent("My monthly income target is 100000"),
      "assertion",
    );

    const assertionRoute = preRouteTurn("Loan principal is 66000", "web");
    assert.ok(assertionRoute);
    assert.equal(assertionRoute.entry, "pre_router_ops");
    assert.equal(assertionRoute.tasks.length, 1);
    assert.equal(assertionRoute.tasks[0]?.agent, "OpsAgent");

    const dailyPlanRoute = preRouteTurn("What is the plan for a day?", "web");
    assert.ok(dailyPlanRoute);
    assert.equal(dailyPlanRoute.entry, "pre_router_ops");
    assert.equal(dailyPlanRoute.tasks.length, 1);
    assert.equal(dailyPlanRoute.tasks[0]?.agent, "OpsAgent");
  });

  it("persists and loads cross-channel TurnState cleanly", async () => {
    await saveTurnState("telegram", {
      lastRouteClass: "state-query",
      lastAgent: "OpsAgent",
      lastPendingQuestion: "Update target to ₹66,000?",
      lastProposalIds: ["prop_abc"],
      lastTopic: "loan",
    });

    const loaded = await loadTurnState("telegram");
    assert.ok(loaded);
    assert.equal(loaded.channel, "telegram");
    assert.equal(loaded.lastPendingQuestion, "Update target to ₹66,000?");
    assert.deepEqual(loaded.lastProposalIds, ["prop_abc"]);
  });

  it("blocks ephemeral ledger balances & task counts from polluting KnowledgeEmbedding via hasTypedStateHome", async () => {
    assert.equal(
      hasTypedStateHome("Divyesh loan remaining is ₹56,000 today"),
      true,
    );
    assert.equal(
      hasTypedStateHome("Recurring commitment rent is paid this month"),
      true,
    );
    assert.equal(hasTypedStateHome("Divyesh runs Fresh Pallet"), false);

    let inserted = 0;
    const out = await ingestMemoryFacts(
      [
        {
          category: "finance",
          content: "Divyesh loan remaining is ₹56,000 right now",
        },
        {
          category: "finance",
          content: "Monthly income goal ₹1,50,000",
        },
      ],
      {
        embedFn: async () => [0.25, 0.25],
        findSimilarActiveFn: async () => [],
        findActiveByEntityKeyFn: async () => [],
        insertMemoryFn: async () => {
          inserted += 1;
        },
        supersedeOldFactsFn: async () => {},
      },
    );

    // Typed live state dropped; durable income goal preserved
    assert.equal(inserted, 1);
    assert.equal(out.savedFacts.length, 1);
    assert.match(out.savedFacts[0]!, /Monthly income goal/);
  });
});
