/**
 * @file jarvis-phase2.test.ts
 * @description Unit tests for JARVIS Phase 2 life targets, currency converters,
 *              and tool argument validators (Zod schemas).
 *
 * @responsibilities
 * - Verify rupees to integer paise conversion and boundary conditions.
 * - Verify formatINR formatting.
 * - Verify isGymDay calculation across days of week.
 * - Verify strict Zod validation for all Phase 2 tool argument schemas.
 *
 * @dependencies
 * - node:test & node:assert
 * - src/server/jarvis/life-targets.ts
 * - src/server/jarvis/tool-definitions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatINR,
  isGymDay,
  paiseToRupees,
  rupeesToPaise,
  FIXED_HABIT_NAMES,
  JOB_APPLICATION_STATUSES,
} from "../src/server/jarvis/life-targets";
import {
  completeTaskArgsSchema,
  createTaskArgsSchema,
  getHabitStreakArgsSchema,
  listJobApplicationsArgsSchema,
  listTasksArgsSchema,
  logExpenseArgsSchema,
  logHabitArgsSchema,
  logJobApplicationArgsSchema,
  logLoanPaymentArgsSchema,
} from "../src/server/jarvis/tool-definitions";

describe("JARVIS Phase 2 Life Targets & Currency Math", () => {
  it("converts rupees to integer paise accurately and rejects non-positive", () => {
    assert.strictEqual(rupeesToPaise(100), 10000);
    assert.strictEqual(rupeesToPaise(15000), 1500000);
    assert.strictEqual(rupeesToPaise(66000), 6600000);
    assert.strictEqual(rupeesToPaise(49.99), 4999);

    // Non-positive or invalid throws
    assert.throws(() => rupeesToPaise(0));
    assert.throws(() => rupeesToPaise(-100));
    assert.throws(() => rupeesToPaise(NaN));
  });

  it("converts integer paise back to rupees", () => {
    assert.strictEqual(paiseToRupees(10000), 100);
    assert.strictEqual(paiseToRupees(1500000), 15000);
    assert.strictEqual(paiseToRupees(6600000), 66000);
    assert.strictEqual(paiseToRupees(4999), 49.99);
  });

  it("formats Indian rupees with currency symbol and commas", () => {
    assert.strictEqual(formatINR(66000), "₹66,000");
    assert.strictEqual(formatINR(28000), "₹28,000");
    assert.strictEqual(formatINR(50000), "₹50,000");
    assert.strictEqual(formatINR(4000), "₹4,000");
    assert.strictEqual(formatINR(0), "₹0");
  });

  it("determines gym day for Monday, Wednesday, Friday, Saturday", () => {
    // 2026-11-23 was Monday
    assert.strictEqual(isGymDay(new Date("2026-11-23T12:00:00Z")), true);
    // 2026-11-24 was Tuesday (Rest)
    assert.strictEqual(isGymDay(new Date("2026-11-24T12:00:00Z")), false);
    // 2026-11-25 was Wednesday (Gym)
    assert.strictEqual(isGymDay(new Date("2026-11-25T12:00:00Z")), true);
    // 2026-11-26 was Thursday (Rest)
    assert.strictEqual(isGymDay(new Date("2026-11-26T12:00:00Z")), false);
    // 2026-11-27 was Friday (Gym)
    assert.strictEqual(isGymDay(new Date("2026-11-27T12:00:00Z")), true);
    // 2026-11-28 was Saturday (Gym)
    assert.strictEqual(isGymDay(new Date("2026-11-28T12:00:00Z")), true);
    // 2026-11-29 was Sunday (Rest)
    assert.strictEqual(isGymDay(new Date("2026-11-29T12:00:00Z")), false);
  });
});

describe("JARVIS Phase 2 Tool Definitions (Zod Schemas)", () => {
  it("validates createTaskArgsSchema", () => {
    const valid = createTaskArgsSchema.parse({
      title: "Implement RAG pipeline",
      priority: "high",
      projectTag: "career",
    });
    assert.strictEqual(valid.title, "Implement RAG pipeline");
    assert.strictEqual(valid.projectTag, "career");

    // Rejects empty title
    assert.throws(() => createTaskArgsSchema.parse({ title: "" }));
  });

  it("validates completeTaskArgsSchema", () => {
    const valid = completeTaskArgsSchema.parse({ taskId: "cuid12345" });
    assert.strictEqual(valid.taskId, "cuid12345");
  });

  it("validates listTasksArgsSchema with projectTag and status filters", () => {
    const valid = listTasksArgsSchema.parse({
      status: "pending",
      projectTag: "mezudion",
    });
    assert.strictEqual(valid.status, "pending");
    assert.strictEqual(valid.projectTag, "mezudion");
  });

  it("validates logHabitArgsSchema", () => {
    for (const habit of FIXED_HABIT_NAMES) {
      const valid = logHabitArgsSchema.parse({
        habitName: habit,
        completed: true,
      });
      assert.strictEqual(valid.habitName, habit);
    }
  });

  it("validates getHabitStreakArgsSchema", () => {
    const valid = getHabitStreakArgsSchema.parse({ habitName: "Gym" });
    assert.strictEqual(valid.habitName, "Gym");
  });

  it("validates logExpenseArgsSchema and rejects non-positive amounts", () => {
    const valid = logExpenseArgsSchema.parse({
      amountRupees: 1200,
      category: "food",
      description: "Groceries and chicken breast",
    });
    assert.strictEqual(valid.amountRupees, 1200);

    assert.throws(() =>
      logExpenseArgsSchema.parse({
        amountRupees: -50,
        category: "food",
        description: "Invalid negative",
      }),
    );
    assert.throws(() =>
      logExpenseArgsSchema.parse({
        amountRupees: 0,
        category: "food",
        description: "Invalid zero",
      }),
    );
  });

  it("validates logLoanPaymentArgsSchema and rejects non-positive amounts", () => {
    const valid = logLoanPaymentArgsSchema.parse({
      amountRupees: 15000,
      notes: "November EMI payment",
    });
    assert.strictEqual(valid.amountRupees, 15000);

    assert.throws(() =>
      logLoanPaymentArgsSchema.parse({
        amountRupees: 0,
      }),
    );
  });

  it("validates logJobApplicationArgsSchema and status bounds", () => {
    const valid = logJobApplicationArgsSchema.parse({
      company: "Google",
      role: "AI Software Engineer",
      status: "applied",
      notes: "Referred by senior engineer",
    });
    assert.strictEqual(valid.company, "Google");
    assert.strictEqual(valid.status, "applied");

    // Status bounds
    for (const st of JOB_APPLICATION_STATUSES) {
      assert.doesNotThrow(() =>
        logJobApplicationArgsSchema.parse({
          company: "Test",
          role: "Role",
          status: st,
        }),
      );
    }

    assert.throws(() =>
      logJobApplicationArgsSchema.parse({
        company: "Test",
        role: "Role",
        status: "invalid_status" as unknown as "applied",
      }),
    );
  });

  it("validates listJobApplicationsArgsSchema", () => {
    const valid = listJobApplicationsArgsSchema.parse({
      status: "interview",
    });
    assert.strictEqual(valid.status, "interview");
  });
});
