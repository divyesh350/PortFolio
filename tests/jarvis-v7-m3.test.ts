/**
 * @file jarvis-v7-m3.test.ts
 * @description Database-free unit tests for JARVIS v7 Milestone 3:
 *              IST 90-day heatmap bucketing, Monday–Sunday weekly matrix cadence
 *              (including legacy full weekday normalization), weekly adherence,
 *              future-day toggle refusal, Habit Studio service CRUD, 80% / 100%
 *              budget alert thresholds, Money OS IST-month commitment duplicate guard,
 *              and commute interview scorecard listing.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeDateToDay } from "../src/server/jarvis/habit-repository";
import {
  buildHabitHeatmap,
  buildHabitWeeklyMatrix,
  evaluateBudgetAlert,
  isFutureIstCalendarDay,
  normalizeHabitScheduledDays,
  resolveHabitScheduledDays,
  toIstDayKey,
} from "../src/server/jarvis/life-os/habit-calendar";
import {
  computeBudgetSnapshots,
  hasMatchingCommitmentPaymentInMonth,
  isLoanCategory,
} from "../src/server/jarvis/life-os/finance-os-helpers";
import {
  createLifeOsHabit,
  getHabitsStudioData,
  toggleLifeOsHabitDay,
  updateLifeOsHabit,
  type HabitDefinitionFullRow,
  type HabitStudioPrismaClient,
} from "../src/server/jarvis/life-os/habits-service";
import type {
  FinanceBudgetRecord,
  LifeAreaRecord,
} from "../src/server/jarvis/life-os/life-os-repository";
import { LifeOsError } from "../src/server/jarvis/life-os/life-os-service";
import { listRecentInterviewScorecards } from "../src/server/jarvis/voice/interview-service";

describe("JARVIS v7 Milestone 3 — Habit Calendar, Heatmap & Future-Day Guard", () => {
  it("buckets 90-day heatmap in Asia/Kolkata calendar days and includes completed habit names in tooltips", () => {
    // Reference: 2026-11-28 20:00 IST (14:30 UTC)
    const refNow = new Date("2026-11-28T14:30:00.000Z");

    const habits = [
      { id: "h1", name: "Gym", cadence: "daily", isActive: true },
      { id: "h2", name: "Deep Work", cadence: "weekdays", isActive: true },
      { id: "h3", name: "Archived Habit", cadence: "daily", isActive: false },
    ];

    // 2026-11-27T19:00:00Z is 2026-11-28 00:30 IST (falls on Nov 28 IST, NOT Nov 27!)
    // 2026-11-27T18:00:00Z is 2026-11-27 23:30 IST (falls on Nov 27 IST)
    const logs = [
      {
        habitName: "Gym",
        logDate: new Date("2026-11-27T19:00:00.000Z"),
        completed: true,
      },
      {
        habitName: "Deep Work",
        logDate: new Date("2026-11-28T10:00:00.000Z"),
        completed: true,
      },
      {
        habitName: "Gym",
        logDate: new Date("2026-11-27T18:00:00.000Z"),
        completed: true,
      },
      {
        habitName: "Deep Work",
        logDate: new Date("2026-11-27T18:00:00.000Z"),
        completed: false,
      },
      {
        habitName: "Archived Habit",
        logDate: new Date("2026-11-28T10:00:00.000Z"),
        completed: true,
      },
    ];

    const heatmap = buildHabitHeatmap({
      habits,
      logs,
      referenceNow: refNow,
      days: 90,
    });

    assert.equal(heatmap.length, 90);
    assert.equal(heatmap[89]!.dateKey, "2026-11-28");
    assert.equal(heatmap[89]!.isToday, true);
    assert.equal(heatmap[89]!.completedCount, 2);
    assert.equal(heatmap[89]!.intensity, 4); // 2/2 active habits completed
    assert.deepEqual(heatmap[89]!.completedNames, ["Gym", "Deep Work"]);
    assert.ok(heatmap[89]!.tooltip.includes("28 Nov 2026"));
    assert.ok(heatmap[89]!.tooltip.includes("Gym, Deep Work"));

    const nov27 = heatmap.find((c) => c.dateKey === "2026-11-27");
    assert.ok(nov27);
    assert.equal(nov27.completedCount, 1); // Archived and completed:false excluded
    assert.equal(nov27.intensity, 2); // 1/2 = 50% -> level 2
    assert.deepEqual(nov27.completedNames, ["Gym"]);
  });

  it("computes Mon–Sun weekly matrix cadence, accepts legacy full weekday names, and calculates scheduled adherence", () => {
    // 2026-11-25 is a Wednesday in IST
    const wednesdayIst = new Date("2026-11-25T12:00:00+05:30");

    assert.deepEqual(
      normalizeHabitScheduledDays(["Monday", "wednesday", "fri", "FRIDAY"]),
      ["mon", "wed", "fri"],
    );
    assert.deepEqual(
      resolveHabitScheduledDays({
        cadence: "custom",
        scheduledDays: ["Tuesday", "Saturday"],
      }),
      ["tue", "sat"],
    );

    const habits = [
      // Legacy full weekday names on custom cadence -> Mon, Wed, Fri (3 scheduled)
      {
        id: "h1",
        name: "Gym",
        cadence: "custom",
        scheduledDays: ["Monday", "Wednesday", "Friday"],
      },
      // Weekdays -> Mon..Fri (5 scheduled)
      {
        id: "h2",
        name: "DSA",
        cadence: "weekdays",
        scheduledDays: [],
      },
    ];

    const logs = [
      // Gym completed Mon (scheduled) + Tue (unscheduled bonus) + Wed (scheduled)
      { habitName: "Gym", logDate: "2026-11-23", completed: true },
      { habitName: "Gym", logDate: "2026-11-24", completed: true },
      { habitName: "Gym", logDate: "2026-11-25", completed: true },
      // DSA completed Mon, Tue, Wed (3/5 scheduled)
      { habitName: "DSA", logDate: "2026-11-23", completed: true },
      { habitName: "DSA", logDate: "2026-11-24", completed: true },
      { habitName: "DSA", logDate: "2026-11-25", completed: true },
    ];

    const matrix = buildHabitWeeklyMatrix({
      habits,
      logs,
      referenceNow: wednesdayIst,
    });

    assert.equal(matrix.weekDays.length, 7);
    assert.equal(matrix.weekDays[0]!.dateKey, "2026-11-23");
    assert.equal(matrix.weekDays[0]!.dayKey, "mon");
    assert.equal(matrix.weekDays[2]!.isToday, true);
    assert.equal(matrix.weekDays[3]!.isFuture, true);
    assert.equal(matrix.weekDays[6]!.dateKey, "2026-11-29");
    assert.equal(matrix.weekDays[6]!.dayKey, "sun");

    const gymRow = matrix.rows[0]!;
    assert.equal(gymRow.scheduledCount, 3);
    assert.equal(gymRow.completedCount, 3); // Mon, Tue, Wed
    assert.equal(gymRow.completedScheduledCount, 2); // Mon, Wed (Tue was unscheduled)
    assert.equal(gymRow.cells[1]!.scheduled, false);
    assert.equal(gymRow.cells[1]!.completed, true);

    // Total scheduled: 3 + 5 = 8; completed scheduled: 2 + 3 = 5 -> 63%
    assert.equal(matrix.totalScheduledCells, 8);
    assert.equal(matrix.completedScheduledCells, 5);
    assert.equal(matrix.weeklyAdherencePct, 63);
  });

  it("refuses future IST dates in both guard helper and toggleLifeOsHabitDay while allowing today/past logs", async () => {
    const refNow = new Date("2026-11-28T14:00:00+05:30"); // 2026-11-28 IST
    assert.equal(isFutureIstCalendarDay("2026-11-28", refNow), false);
    assert.equal(isFutureIstCalendarDay("2026-11-27", refNow), false);
    assert.equal(isFutureIstCalendarDay("2026-11-29", refNow), true);
    // 2026-11-28T19:00:00Z is 2026-11-29 00:30 IST -> future relative to Nov 28 IST
    assert.equal(
      isFutureIstCalendarDay(new Date("2026-11-28T19:00:00.000Z"), refNow),
      true,
    );

    const areas: LifeAreaRecord[] = [
      {
        id: "area_1",
        slug: "health",
        name: "Health",
        icon: "heart",
        colorToken: "emerald",
        description: null,
        sortOrder: 0,
        isArchived: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const habits: HabitDefinitionFullRow[] = [];
    const logs: Array<{
      id: string;
      habitName: string;
      logDate: Date;
      date: Date;
      completed: boolean;
      notes: string | null;
    }> = [];

    const client: HabitStudioPrismaClient = {
      lifeArea: {
        findMany: async () => areas,
        findUnique: async ({ where }) =>
          areas.find((a) => a.id === where.id) ?? null,
        create: async () => {
          throw new Error("unused");
        },
        update: async () => {
          throw new Error("unused");
        },
        delete: async () => {
          throw new Error("unused");
        },
      },
      lifeGoal: {
        findMany: async () => [],
        findUnique: async () => null,
      },
      habitDefinition: {
        findMany: async () => habits.filter((h) => h.isActive),
        findFirst: async ({ where }: { where?: { id?: string } }) =>
          habits.find((h) => h.id === where?.id) ?? null,
        findUnique: async ({ where }) =>
          habits.find((h) => h.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row: HabitDefinitionFullRow = {
            id: `hab_${habits.length + 1}`,
            name: String(data.name),
            description: (data.description as string | null) ?? null,
            targetDays: Number(data.targetDays ?? 7),
            cadence: String(data.cadence ?? "daily"),
            scheduledDays: (data.scheduledDays as string[]) ?? [],
            targetPerWeek: Number(data.targetPerWeek ?? 7),
            areaId: (data.areaId as string | null) ?? null,
            goalId: (data.goalId as string | null) ?? null,
            isActive: Boolean(data.isActive ?? true),
            sortOrder: Number(data.sortOrder ?? 0),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          habits.push(row);
          return row;
        },
        update: async ({ where, data }) => {
          const found = habits.find((h) => h.id === where.id);
          if (!found) throw new Error("Not found");
          Object.assign(found, data);
          return found;
        },
      },
      habitLog: {
        upsert: async ({
          where,
          create,
          update,
        }: {
          where: { habitName_logDate: { habitName: string; logDate: Date } };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          const key = toIstDayKey(where.habitName_logDate.logDate);
          const existing = logs.find(
            (l) =>
              l.habitName === where.habitName_logDate.habitName &&
              toIstDayKey(l.logDate) === key,
          );
          if (existing) {
            existing.completed = Boolean(update.completed);
            existing.notes = (update.notes as string | null) ?? null;
            return existing;
          }
          const created = {
            id: `log_${logs.length + 1}`,
            habitName: String(create.habitName),
            logDate: create.logDate as Date,
            date: create.date as Date,
            completed: Boolean(create.completed),
            notes: (create.notes as string | null) ?? null,
          };
          logs.push(created);
          return created;
        },
        findMany: async () => [...logs],
        updateMany: async ({
          where,
          data,
        }: {
          where: { habitName?: string };
          data: { habitName?: string };
        }) => {
          let count = 0;
          for (const l of logs) {
            if (l.habitName === where.habitName && data.habitName) {
              l.habitName = data.habitName;
              count++;
            }
          }
          return { count };
        },
      },
    };

    const created = await createLifeOsHabit(
      {
        name: "Strength Training",
        cadence: "custom",
        scheduledDays: ["Monday", "Wednesday", "Friday"],
        areaId: "area_1",
      },
      client,
    );
    assert.deepEqual(created.scheduledDays, ["mon", "wed", "fri"]);
    assert.equal(created.targetPerWeek, 3);
    assert.equal(created.areaId, "area_1");

    // Refuse future IST date
    await assert.rejects(
      () =>
        toggleLifeOsHabitDay(
          created.id,
          { dateKey: "2026-11-29", completed: true },
          { now: refNow },
          client,
        ),
      (err: unknown) =>
        err instanceof LifeOsError &&
        err.status === 400 &&
        err.code === "FUTURE_DATE_FORBIDDEN",
    );
    assert.equal(logs.length, 0);

    // Log today & yesterday -> updates streak & IST normalized logDate
    await toggleLifeOsHabitDay(
      created.id,
      { dateKey: "2026-11-27", completed: true },
      { now: refNow },
      client,
    );
    const studio = await toggleLifeOsHabitDay(
      created.id,
      { dateKey: "2026-11-28", completed: true },
      { now: refNow },
      client,
    );
    assert.equal(logs.length, 2);
    assert.equal(
      logs[1]!.logDate.getTime(),
      normalizeDateToDay(new Date("2026-11-28T12:00:00+05:30")).getTime(),
    );
    assert.equal(studio.kpis.todayCompletedCount, 1);
    assert.equal(studio.kpis.bestActiveStreak, 2);

    // Rename preserves HabitLog streak linkage
    await updateLifeOsHabit(created.id, { name: "Gym Lift" }, client);
    const afterRename = await getHabitsStudioData({ now: refNow }, client);
    assert.equal(afterRename.habits[0]!.name, "Gym Lift");
    assert.equal(afterRename.habits[0]!.streak, 2);
  });
});

describe("JARVIS v7 Milestone 3 — Budget Thresholds, Commitment Guards & Scorecards", () => {
  it("evaluates 80% amber and 100% rose budget alert thresholds cleanly", () => {
    const under = evaluateBudgetAlert(799900, 1000000); // 79.99%
    assert.equal(under.level, "neutral");
    assert.equal(under.isWarning, false);
    assert.equal(under.isOverBudget, false);
    assert.ok(under.percent < 80);

    const exactAmber = evaluateBudgetAlert(800000, 1000000); // 80%
    assert.equal(exactAmber.level, "amber");
    assert.equal(exactAmber.percent, 80);
    assert.equal(exactAmber.isWarning, true);
    assert.equal(exactAmber.isOverBudget, false);

    const highAmber = evaluateBudgetAlert(999900, 1000000); // 99.99%
    assert.equal(highAmber.level, "amber");
    assert.equal(highAmber.percent, 99);
    assert.equal(highAmber.isWarning, true);
    assert.equal(highAmber.isOverBudget, false);

    const exactRose = evaluateBudgetAlert(1000000, 1000000); // 100%
    assert.equal(exactRose.level, "rose");
    assert.equal(exactRose.percent, 100);
    assert.equal(exactRose.isOverBudget, true);

    const overRose = evaluateBudgetAlert(1250000, 1000000); // 125%
    assert.equal(overRose.level, "rose");
    assert.equal(overRose.percent, 125);
    assert.equal(overRose.isOverBudget, true);
  });

  it("aggregates IST month budget spend per category excluding voided and income entries", () => {
    const refNow = new Date("2026-11-28T15:00:00+05:30");
    const budgets: FinanceBudgetRecord[] = [
      {
        id: "b1",
        category: "food",
        monthlyLimitPaise: 1000000, // ₹10,000
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "b2",
        category: "family",
        monthlyLimitPaise: 500000, // ₹5,000
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const entries = [
      // Food: ₹8,500 in Nov IST -> 85% -> amber
      {
        type: "expense",
        category: "food",
        description: "Groceries",
        amount: 0,
        amountPaise: 850000,
        date: new Date("2026-11-10T10:00:00+05:30"),
        voidedAt: null,
      },
      // Voided food entry -> excluded
      {
        type: "expense",
        category: "food",
        description: "Cancelled order",
        amount: 0,
        amountPaise: 300000,
        date: new Date("2026-11-12T10:00:00+05:30"),
        voidedAt: new Date("2026-11-12T12:00:00+05:30"),
      },
      // Prior month (Oct 31 23:59 IST) -> excluded from Nov
      {
        type: "expense",
        category: "food",
        description: "Oct dinner",
        amount: 0,
        amountPaise: 500000,
        date: new Date("2026-10-31T23:59:00+05:30"),
        voidedAt: null,
      },
      // Family: ₹5,500 in Nov -> 110% -> rose
      {
        type: "expense",
        category: "family",
        description: "Home transfer",
        amount: 0,
        amountPaise: 550000,
        date: new Date("2026-11-05T09:00:00+05:30"),
        voidedAt: null,
      },
      // Income matching category string shouldn't count as spent
      {
        type: "income",
        category: "family",
        description: "Refund",
        amount: 0,
        amountPaise: 200000,
        date: new Date("2026-11-06T09:00:00+05:30"),
        voidedAt: null,
      },
    ];

    const hydrated = computeBudgetSnapshots(budgets, entries, refNow);
    assert.equal(hydrated.length, 2);
    assert.equal(hydrated[0]!.spentRupees, 8500);
    assert.equal(hydrated[0]!.alert.level, "amber");
    assert.equal(hydrated[1]!.spentRupees, 5500);
    assert.equal(hydrated[1]!.alert.level, "rose");
  });

  it("refuses duplicate IST-month commitment payments when title, category, and amount match", () => {
    const refNow = new Date("2026-11-28T12:00:00+05:30");

    assert.equal(isLoanCategory("loan"), true);
    assert.equal(isLoanCategory("Education Loan"), true);
    assert.equal(isLoanCategory("bills"), false);

    const loanCommitment = {
      title: "Education Loan EMI",
      category: "Education Loan",
      amountPaise: 2500000,
    };

    // Voided or previous-month entry should NOT block logging
    assert.equal(
      hasMatchingCommitmentPaymentInMonth(
        loanCommitment,
        [
          {
            type: "loan_payment",
            category: "loan",
            description: "Education Loan EMI",
            amount: 0,
            amountPaise: 2500000,
            date: new Date("2026-10-31T20:00:00+05:30"),
            voidedAt: null,
          },
          {
            type: "loan_payment",
            category: "loan",
            description: "Education Loan EMI",
            amount: 0,
            amountPaise: 2500000,
            date: new Date("2026-11-05T10:00:00+05:30"),
            voidedAt: new Date("2026-11-06T10:00:00+05:30"),
          },
        ],
        refNow,
      ),
      false,
    );

    // Live matching entry in current IST month blocks a second click
    assert.equal(
      hasMatchingCommitmentPaymentInMonth(
        loanCommitment,
        [
          {
            type: "loan_payment",
            category: "loan",
            description: "Education Loan EMI",
            amount: 0,
            amountPaise: 2500000,
            date: new Date("2026-11-05T10:00:00+05:30"),
            voidedAt: null,
          },
        ],
        refNow,
      ),
      true,
    );
  });

  it("extracts recent interview_scorecard messages cleanly without exposing message IDs", async () => {
    const secretMsgId = "clx9a2bcd123456789012345a";
    const items = await listRecentInterviewScorecards(5, {
      jarvisMessage: {
        findMany: async () => [
          {
            id: secretMsgId,
            createdAt: new Date("2026-11-28T10:00:00+05:30"),
            metadata: {
              kind: "interview_scorecard",
              scorecard: {
                overallScore: 86,
                clarityScore: 9,
                technicalDepthScore: 8,
                strengths: ["Clear LangGraph state isolation"],
                improvements: ["Quantify Redis p99 latency"],
                summaryVerdict:
                  "Strong architecture framing with crisp trade-off explanations.",
              },
            },
          },
          {
            id: "clx9a2bcd123456789012345b",
            createdAt: new Date("2026-11-28T09:00:00+05:30"),
            metadata: { kind: "chat_turn" },
          },
        ],
      },
    });

    assert.equal(items.length, 1);
    assert.equal(items[0]!.overallScore, 86);
    assert.ok(items[0]!.summaryVerdict.includes("Strong architecture framing"));
    assert.equal(JSON.stringify(items[0]).includes(secretMsgId), false);
  });
});
