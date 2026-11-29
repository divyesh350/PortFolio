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
import {
  formatTaskDueDateIst,
  parseTaskDueDate,
} from "../src/server/jarvis/task-repository";
import {
  dispatchTool,
  type ToolExecutionContext,
} from "../src/server/jarvis/tool-orchestrator";
import { OPS_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/ops-agent";
import { sendTelegramMessage } from "../src/server/jarvis/telegram-service";
import {
  dispatchChatResponseToTelegram,
  handleTelegramWebhookRequest,
  resolveTelegramReplyText,
} from "../src/server/jarvis/telegram-webhook";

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

  it("exposes workspaceProjectTitle/goalTitle and normalizes unknown projectTag, nulls, and priority on createTask", () => {
    const createTool = getJarvisTools([]).find(
      (t) => t.function.name === "createTask",
    );
    const props = (
      createTool?.function.parameters as {
        properties: Record<string, { enum?: readonly string[] }>;
      }
    ).properties;
    assert.ok(props.workspaceProjectTitle);
    assert.ok(props.goalTitle);
    assert.deepStrictEqual(props.projectTag?.enum, [
      "career",
      "mezudion",
      "fresh-pallet",
      "personal",
    ]);

    const normalized = createTaskArgsSchema.parse({
      title: "Create ProInfra homepage",
      description: null,
      priority: "High",
      projectTag: "ProInfra",
      dueDate: "Monday, November 30",
    });
    assert.strictEqual(normalized.title, "Create ProInfra homepage");
    assert.strictEqual(normalized.description, undefined);
    assert.strictEqual(normalized.priority, "high");
    assert.strictEqual(normalized.projectTag, undefined);
    assert.strictEqual(normalized.workspaceProjectTitle, "ProInfra");

    const realTag = createTaskArgsSchema.parse({
      title: "Prep resume",
      projectTag: "Career",
      priority: "URGENT",
    });
    assert.strictEqual(realTag.projectTag, "career");
    assert.strictEqual(realTag.workspaceProjectTitle, undefined);
    assert.strictEqual(realTag.priority, "urgent");
  });
});

describe("JARVIS Task Linking, Due Date Parsing & Empty Telegram Guards", () => {
  it("parses natural deadlines in Asia/Kolkata and rejects garbage dates", () => {
    const refNov29 = new Date("2026-11-29T11:46:00+05:30");

    const monNov30 = parseTaskDueDate("Monday, November 30", refNov29);
    assert.ok(monNov30 instanceof Date);
    assert.strictEqual(
      monNov30.toISOString(),
      new Date("2026-11-30T12:00:00+05:30").toISOString(),
    );
    assert.strictEqual(formatTaskDueDateIst(monNov30), "30 Nov 2026");

    const shortNov30 = parseTaskDueDate("30 nov", refNov29);
    assert.strictEqual(
      shortNov30?.toISOString(),
      new Date("2026-11-30T12:00:00+05:30").toISOString(),
    );

    const trailingWeekday = parseTaskDueDate("30 nov Monday", refNov29);
    assert.strictEqual(
      trailingWeekday?.toISOString(),
      new Date("2026-11-30T12:00:00+05:30").toISOString(),
    );
    const commaWeekday = parseTaskDueDate("30 Nov, Monday", refNov29);
    assert.strictEqual(
      commaWeekday?.toISOString(),
      new Date("2026-11-30T12:00:00+05:30").toISOString(),
    );

    const monthFirst = parseTaskDueDate("November 30", refNov29);
    assert.strictEqual(
      monthFirst?.toISOString(),
      new Date("2026-11-30T12:00:00+05:30").toISOString(),
    );

    const nextYearJan = parseTaskDueDate("15 Jan", refNov29);
    assert.strictEqual(
      nextYearJan?.toISOString(),
      new Date("2027-01-15T12:00:00+05:30").toISOString(),
    );

    const isoDate = parseTaskDueDate("2026-11-30", refNov29);
    assert.strictEqual(
      isoDate?.toISOString(),
      new Date("2026-11-30T12:00:00+05:30").toISOString(),
    );

    assert.throws(() => parseTaskDueDate("hello 1", refNov29));
    assert.throws(() => parseTaskDueDate("not a real date", refNov29));
    assert.throws(() => parseTaskDueDate("31 Nov", refNov29));
    assert.throws(() => parseTaskDueDate("2026-02-30", refNov29));
  });

  it("links unique active workspace project in createTask and refuses missing project without writing", async () => {
    const storedTasks: Array<Record<string, unknown>> = [];
    const projects = [
      {
        id: "proj_proinfra",
        title: "ProInfra",
        summary: null,
        status: "active",
        priority: "high",
        targetDate: null,
        areaId: null,
        goalId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "proj_portfolio",
        title: "Portfolio v7",
        summary: null,
        status: "active",
        priority: "medium",
        targetDate: null,
        areaId: null,
        goalId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const makeCtx = (): ToolExecutionContext => ({
      hasUserAnswer: true,
      prisma: {
        workspaceProject: {
          findMany: async () => projects,
          findUnique: async ({ where }: { where: { id: string } }) =>
            projects.find((p) => p.id === where.id) ?? null,
        },
        jarvisTask: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            const row = {
              id: `task_${storedTasks.length + 1}`,
              title: String(data.title),
              description: (data.description as string | null) ?? null,
              status: String(data.status ?? "pending"),
              priority: String(data.priority ?? "medium"),
              projectTag: String(data.projectTag ?? "personal"),
              dueDate: (data.dueDate as Date | null) ?? null,
              estimatedMinutes: null,
              workspaceProjectId:
                (data.workspaceProjectId as string | null) ?? null,
              goalId: (data.goalId as string | null) ?? null,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            storedTasks.push(row);
            return row;
          },
          findMany: async () => storedTasks,
          findFirst: async () => null,
          update: async () => {
            throw new Error("unused");
          },
        },
      } as never,
      createdProposals: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    });

    const successCtx = makeCtx();
    const okRes = (await dispatchTool(
      "createTask",
      JSON.stringify({
        title: "Audit infra routes",
        description: null,
        priority: "High",
        projectTag: "ProInfra",
        dueDate: "Monday, November 30",
      }),
      successCtx,
    )) as { success?: boolean; task?: { workspaceProjectTitle?: string } };

    assert.strictEqual(okRes.success, true);
    assert.strictEqual(okRes.task?.workspaceProjectTitle, "ProInfra");
    assert.strictEqual(storedTasks.length, 1);
    assert.strictEqual(storedTasks[0]!.workspaceProjectId, "proj_proinfra");
    assert.strictEqual(storedTasks[0]!.priority, "high");
    assert.strictEqual(storedTasks[0]!.projectTag, "personal");
    assert.ok(storedTasks[0]!.dueDate instanceof Date);
    assert.strictEqual(successCtx.mutatedDomains.has("tasks"), true);

    const failCtx = makeCtx();
    const errRes = (await dispatchTool(
      "createTask",
      JSON.stringify({
        title: "Missing project task",
        projectTag: "UnknownProject",
      }),
      failCtx,
    )) as { error?: string };

    assert.ok(errRes.error);
    assert.ok(errRes.error.includes("ProInfra"));
    assert.ok(errRes.error.includes("Portfolio v7"));
    assert.strictEqual(storedTasks.length, 1);
    assert.strictEqual(failCtx.mutatedDomains.has("tasks"), false);
  });

  it("injects active workspace projects and linking rule into OpsAgent context/prompt", async () => {
    const fakeRuntime = {
      prisma: {
        lifeGoal: { findMany: async () => [] },
        habitDefinition: { findMany: async () => [] },
        habitLog: { findMany: async () => [] },
        jarvisTask: { findMany: async () => [] },
        reminder: { findMany: async () => [] },
        jarvisProposal: { findMany: async () => [] },
        workspaceProject: {
          findMany: async () => [
            { id: "p1", title: "ProInfra", status: "active" },
          ],
        },
      },
      definedHabitNames: [],
      maxParallelAgents: 4,
      ragTopK: 4,
    };

    const domainContext = await OPS_AGENT_CONFIG.loadDomainContext(
      {
        userInput: "Add task under ProInfra",
        channel: "telegram",
        recentSummary: "",
        preRoutedEntry: "planner",
        tasks: [],
        activeTask: null,
        agentResults: [],
        executedTools: [],
        createdProposals: [],
        mutatedDomains: [],
        verifiedApprovalExecuted: false,
        pendingQuestion: null,
        finalResponse: "",
        synthesizerMeta: null,
        ragInfo: null,
      },
      {
        id: "t1",
        agent: "OpsAgent",
        label: "ops",
        instruction: "Add task under ProInfra",
        thinkingLevel: "low",
        needsRag: false,
      },
      fakeRuntime as never,
    );

    assert.ok(domainContext.includes("Active Workspace Projects:"));
    assert.ok(domainContext.includes("- ProInfra"));

    const prompt = OPS_AGENT_CONFIG.buildSystemPrompt({
      state: {
        userInput: "Add task under ProInfra",
        channel: "telegram",
        recentSummary: "",
      } as never,
      task: {} as never,
      runtime: fakeRuntime as never,
      ragBlock: "",
      domainContext,
    });

    assert.ok(prompt.includes("workspaceProjectTitle"));
    assert.ok(prompt.includes("ProInfra"));
  });

  it("blocks empty Telegram sends without POSTing and substitutes a plain fallback in webhook", async () => {
    const origBot = process.env.TELEGRAM_BOT_TOKEN;
    const origChat = process.env.MY_TELEGRAM_CHAT_ID;
    const origSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.TELEGRAM_BOT_TOKEN = "123456:test-token";
    process.env.MY_TELEGRAM_CHAT_ID = "777888999";
    process.env.TELEGRAM_WEBHOOK_SECRET = "secret-123";

    const postedBodies: Array<{ text: string }> = [];
    const mockFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      postedBodies.push(
        JSON.parse(String(init?.body ?? "{}")) as { text: string },
      );
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 42 } }),
        { status: 200 },
      );
    }) as typeof fetch;

    const mockProviderPrisma = {
      providerSecret: {
        findUnique: async () => null,
        findMany: async () => [],
      },
    };

    try {
      await assert.rejects(
        () =>
          sendTelegramMessage("777888999", "", mockProviderPrisma as never, {
            fetchImpl: mockFetch,
          }),
        /message text is empty/i,
      );
      await assert.rejects(
        () =>
          sendTelegramMessage(
            "777888999",
            "   \n\t  ",
            mockProviderPrisma as never,
            { fetchImpl: mockFetch },
          ),
        /message text is empty/i,
      );
      assert.strictEqual(postedBodies.length, 0);

      assert.strictEqual(
        resolveTelegramReplyText({
          reply: "   ",
          assistantMessageId: "msg_1",
          provider: "groq",
          model: "test",
          latencyMs: 10,
          extractedFacts: [],
          retrievedMemories: [],
          executedTools: [
            {
              name: "createTask",
              args: {},
              result: {
                error:
                  'No active workspace project matches "ProInfra". Active workspace projects: Portfolio.',
              },
            },
          ],
        }),
        'No active workspace project matches "ProInfra". Active workspace projects: Portfolio.',
      );

      assert.strictEqual(
        resolveTelegramReplyText({
          reply: "",
          assistantMessageId: "msg_2",
          provider: "groq",
          model: "test",
          latencyMs: 10,
          extractedFacts: [],
          retrievedMemories: [],
          executedTools: [],
        }),
        "I did not save that task.",
      );

      await dispatchChatResponseToTelegram(
        "777888999",
        {
          reply: "   ",
          assistantMessageId: "msg_3",
          provider: "groq",
          model: "test",
          latencyMs: 10,
          extractedFacts: [],
          retrievedMemories: [],
          executedTools: [
            {
              name: "createTask",
              args: {},
              result: { error: "Could not find project ProInfra" },
            },
          ],
        },
        {
          prisma: mockProviderPrisma as never,
          fetchImpl: mockFetch,
        },
      );
      assert.strictEqual(postedBodies.length, 1);
      assert.strictEqual(
        postedBodies[0]!.text,
        "Could not find project ProInfra.",
      );

      const req = new Request("https://example.com/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "secret-123",
        },
        body: JSON.stringify({
          message: {
            chat: { id: "777888999" },
            text: "Add task under ProInfra",
          },
        }),
      });
      const res = await handleTelegramWebhookRequest(req, {
        prisma: mockProviderPrisma as never,
        fetchImpl: mockFetch,
        submitChatFn: async () => ({
          reply: "  ",
          assistantMessageId: "msg_4",
          provider: "groq",
          model: "test",
          latencyMs: 10,
          extractedFacts: [],
          retrievedMemories: [],
          executedTools: [],
        }),
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(postedBodies.length, 2);
      assert.strictEqual(postedBodies[1]!.text, "I did not save that task.");
    } finally {
      if (origBot !== undefined) process.env.TELEGRAM_BOT_TOKEN = origBot;
      else delete process.env.TELEGRAM_BOT_TOKEN;
      if (origChat !== undefined) process.env.MY_TELEGRAM_CHAT_ID = origChat;
      else delete process.env.MY_TELEGRAM_CHAT_ID;
      if (origSecret !== undefined)
        process.env.TELEGRAM_WEBHOOK_SECRET = origSecret;
      else delete process.env.TELEGRAM_WEBHOOK_SECRET;
    }
  });
});
