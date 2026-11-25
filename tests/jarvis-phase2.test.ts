/**
 * @file jarvis-phase2.test.ts
 * @description Unit tests for JARVIS money helpers, domain categories,
 *              dynamic schedule window helpers, and tool argument validators.
 *
 * @responsibilities
 * - Verify rupees to integer paise conversion and boundary conditions.
 * - Verify formatINR formatting.
 * - Verify dynamic ScheduleWindow weekday/clock matching without hardcoded days.
 * - Verify strict Zod validation for tool argument schemas and dynamic habit tool schemas.
 *
 * @dependencies
 * - node:test & node:assert
 * - src/server/jarvis/money.ts
 * - src/server/jarvis/categories.ts
 * - src/server/jarvis/profile-repository.ts
 * - src/server/jarvis/tool-definitions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatINR,
  paiseToRupees,
  rupeesToPaise,
} from "../src/server/jarvis/money";
import { JOB_APPLICATION_STATUSES } from "../src/server/jarvis/categories";
import {
  isScheduleWindowActiveAt,
  isTodayInScheduleWindow,
  normalizeWeekdays,
} from "../src/server/jarvis/profile-repository";
import {
  askUserArgsSchema,
  completeTaskArgsSchema,
  createTaskArgsSchema,
  getHabitStreakArgsSchema,
  getJarvisTools,
  listJobApplicationsArgsSchema,
  listTasksArgsSchema,
  logExpenseArgsSchema,
  logHabitArgsSchema,
  logJobApplicationArgsSchema,
  logLoanPaymentArgsSchema,
  saveLifeGoalArgsSchema,
  setScheduleWindowArgsSchema,
} from "../src/server/jarvis/tool-definitions";

describe("JARVIS Phase 2 Currency Math & Dynamic Schedule Windows", () => {
  it("converts rupees to integer paise accurately and rejects non-positive", () => {
    assert.strictEqual(rupeesToPaise(100), 10000);
    assert.strictEqual(rupeesToPaise(15000), 1500000);
    assert.strictEqual(rupeesToPaise(5000), 500000);
    assert.strictEqual(rupeesToPaise(49.99), 4999);

    assert.throws(() => rupeesToPaise(0));
    assert.throws(() => rupeesToPaise(-100));
    assert.throws(() => rupeesToPaise(NaN));
  });

  it("converts integer paise back to rupees", () => {
    assert.strictEqual(paiseToRupees(10000), 100);
    assert.strictEqual(paiseToRupees(1500000), 15000);
    assert.strictEqual(paiseToRupees(4999), 49.99);
  });

  it("formats Indian rupees with currency symbol and commas", () => {
    assert.strictEqual(formatINR(5000), "₹5,000");
    assert.strictEqual(formatINR(125000), "₹1,25,000");
    assert.strictEqual(formatINR(0), "₹0");
  });

  it("evaluates user-defined ScheduleWindow weekdays and clock times in Asia/Kolkata", () => {
    const customWindow = {
      weekdays: normalizeWeekdays(["Tue", "Thursday"]),
      startTime: "18:30",
      endTime: "19:30",
      isActive: true,
    };

    assert.deepStrictEqual(customWindow.weekdays, ["Tuesday", "Thursday"]);
    // 2026-11-24 is Tuesday
    assert.strictEqual(
      isTodayInScheduleWindow(customWindow, new Date("2026-11-24T12:00:00Z")),
      true,
    );
    // 2026-11-25 is Wednesday
    assert.strictEqual(
      isTodayInScheduleWindow(customWindow, new Date("2026-11-25T12:00:00Z")),
      false,
    );

    assert.strictEqual(
      isScheduleWindowActiveAt(customWindow, "Tuesday", 18 * 60 + 30),
      true,
    );
    assert.strictEqual(
      isScheduleWindowActiveAt(customWindow, "Tuesday", 18 * 60 + 15),
      false,
    );
    assert.strictEqual(
      isScheduleWindowActiveAt(customWindow, "Wednesday", 18 * 60 + 45),
      false,
    );
  });
});

describe("JARVIS Tool Definitions & Dynamic Habit Schemas", () => {
  it("builds dynamic habit enum from user-defined HabitDefinitions without hardcoded defaults", () => {
    const emptyTools = getJarvisTools([]);
    const emptyLogHabit = emptyTools.find(
      (t) => t.function.name === "logHabit",
    );
    const emptyHabitProp = (
      emptyLogHabit?.function.parameters as {
        properties: { habitName: { enum?: string[] } };
      }
    ).properties.habitName;
    assert.strictEqual(emptyHabitProp.enum, undefined);

    const customTools = getJarvisTools(["Reading", "Running"]);
    const customLogHabit = customTools.find(
      (t) => t.function.name === "logHabit",
    );
    const customHabitProp = (
      customLogHabit?.function.parameters as {
        properties: { habitName: { enum?: string[] } };
      }
    ).properties.habitName;
    assert.deepStrictEqual(customHabitProp.enum, ["Reading", "Running"]);
  });

  it("validates askUserArgsSchema bounds (2 to 5 options)", () => {
    const valid = askUserArgsSchema.parse({
      question: "Do you have a loan to track?",
      options: ["Yes", "No active loan"],
      topic: "loan_principal",
    });
    assert.strictEqual(valid.options.length, 2);

    assert.throws(() =>
      askUserArgsSchema.parse({
        question: "Too few?",
        options: ["Only one"],
      }),
    );
    assert.throws(() =>
      askUserArgsSchema.parse({
        question: "Too many?",
        options: ["1", "2", "3", "4", "5", "6"],
      }),
    );
  });

  it("validates saveLifeGoalArgsSchema and setScheduleWindowArgsSchema", () => {
    const goal = saveLifeGoalArgsSchema.parse({
      kind: "loan_principal",
      title: "Education Loan",
      target: 45000,
      unit: "INR",
    });
    assert.strictEqual(goal.target, 45000);

    const win = setScheduleWindowArgsSchema.parse({
      name: "Evening Run",
      kind: "custom",
      weekdays: ["Tuesday", "Friday"],
      startTime: "18:00",
      endTime: "19:00",
    });
    assert.strictEqual(win.startTime, "18:00");

    const customDefaultKind = setScheduleWindowArgsSchema.parse({
      name: "Tuesday Focus",
      weekdays: ["Tuesday"],
      startTime: "19:15",
    });
    assert.strictEqual(customDefaultKind.kind, "custom");

    assert.throws(() =>
      setScheduleWindowArgsSchema.parse({
        name: "Bad Time",
        kind: "custom",
        weekdays: ["Monday"],
        startTime: "99:99",
      }),
    );
  });

  it("validates createTaskArgsSchema", () => {
    const valid = createTaskArgsSchema.parse({
      title: "Implement RAG pipeline",
      priority: "high",
      projectTag: "career",
    });
    assert.strictEqual(valid.title, "Implement RAG pipeline");
    assert.strictEqual(valid.projectTag, "career");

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

  it("validates logHabitArgsSchema and getHabitStreakArgsSchema", () => {
    const validHabit = logHabitArgsSchema.parse({
      habitName: "Reading",
      completed: true,
    });
    assert.strictEqual(validHabit.habitName, "Reading");

    const validStreak = getHabitStreakArgsSchema.parse({
      habitName: "Reading",
    });
    assert.strictEqual(validStreak.habitName, "Reading");
  });

  it("validates logExpenseArgsSchema and rejects non-positive amounts", () => {
    const valid = logExpenseArgsSchema.parse({
      amountRupees: 1200,
      category: "food",
      description: "Groceries",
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
      amountRupees: 5000,
      notes: "Installment",
    });
    assert.strictEqual(valid.amountRupees, 5000);

    assert.throws(() =>
      logLoanPaymentArgsSchema.parse({
        amountRupees: 0,
      }),
    );
  });

  it("validates logJobApplicationArgsSchema and status bounds", () => {
    const valid = logJobApplicationArgsSchema.parse({
      company: "Acme AI",
      role: "AI Software Engineer",
      status: "applied",
      notes: "Referred by colleague",
    });
    assert.strictEqual(valid.company, "Acme AI");
    assert.strictEqual(valid.status, "applied");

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
