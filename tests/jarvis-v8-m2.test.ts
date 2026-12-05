/**
 * @file jarvis-v8-m2.test.ts
 * @description Comprehensive unit tests for JARVIS v8 Milestone 2:
 *              - M2.1: ActionChip contract, ID-safe labels, tool & chat metadata emitters
 *              - M2.2: Smart Template Engine (all 7 archetypes, Telegram/Web), Telegram callback_data
 *                      64-byte guard, task/habit Telegram callbacks with Redis 60s idempotency,
 *                      and Briefing/Nudge ActionChip attachment
 *              - M2.3: Quick Actions execution service (`executeQuickAction`) & idempotency toggle
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - outbound-formatter, smart-template-engine, telegram-templates, telegram-webhook
 * - quick-action-service, dispatchTool, handleTestChatSubmission
 * - evaluateAndDispatchProactiveNudges, runBriefingDispatchTick
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { executeCronDispatcher } from "../src/server/jarvis/briefing-dispatcher";
import { handleTestChatSubmission } from "../src/server/jarvis/chat-service";
import {
  buildGmailDraftActionChip,
  buildHabitActionChips,
  buildTaskActionChips,
  sanitizeActionChips,
} from "../src/server/jarvis/formatters/outbound-formatter";
import { renderSmartTemplate } from "../src/server/jarvis/formatters/smart-template-engine";
import {
  buildActionChipsReplyMarkup,
  decodeTelegramHabitCallbackData,
  encodeTelegramHabitCallbackData,
} from "../src/server/jarvis/formatters/telegram-templates";
import type { HotCacheRedisClient } from "../src/server/jarvis/hot-cache";
import {
  executeQuickAction,
  invalidateQuickHabitIdempotency,
} from "../src/server/jarvis/life-os/quick-action-service";
import { evaluateAndDispatchProactiveNudges } from "../src/server/jarvis/proactive-nudge-service";
import { handleTelegramWebhookRequest } from "../src/server/jarvis/telegram-webhook";
import {
  dispatchTool,
  type ToolExecutionContext,
} from "../src/server/jarvis/tool-orchestrator";

function createMapRedis(): HotCacheRedisClient & {
  store: Map<string, string>;
  del: (...keys: string[]) => Promise<number>;
} {
  const store = new Map<string, string>();
  return {
    store,
    set: async (key: string, value: string) => {
      store.set(key, value);
      return "OK";
    },
    mget: async <TData extends unknown[] = unknown[]>(...keys: string[]) =>
      keys.map((k) => store.get(k) ?? null) as unknown as TData,
    del: async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count++;
      }
      return count;
    },
  };
}

describe("JARVIS v8 M2.1: ActionChip Contract & Tool/Chat Metadata Emitters", () => {
  it("strips internal DB IDs from ActionChip labels while keeping IDs intact in metadata", () => {
    const taskChips = buildTaskActionChips(
      {
        id: "cm999xyz1234567890abcdef",
        title: "Review Offer Letter (ID: cm999xyz1234567890abcdef)",
      },
      "pair",
    );
    assert.equal(taskChips.length, 2);
    assert.equal(taskChips[0]?.kind, "task_complete");
    assert.equal(taskChips[0]?.taskId, "cm999xyz1234567890abcdef");
    assert.ok(!taskChips[0]!.label.includes("cm999xyz1234567890abcdef"));
    assert.ok(!taskChips[0]!.label.includes("ID:"));

    const habitChips = buildHabitActionChips(
      { name: "Evening Gym", date: "2026-12-01" },
      "pair",
    );
    assert.equal(habitChips[0]?.kind, "habit_mark");
    assert.equal(habitChips[1]?.kind, "habit_unmark");
    assert.equal(habitChips[0]?.date, "2026-12-01");

    const sanitized = sanitizeActionChips([
      ...taskChips,
      { kind: "broken_chip", id: "x", label: "bad" },
      buildGmailDraftActionChip(
        "https://mail.google.com/mail/u/0/#drafts?compose=abc",
      ),
    ]);
    assert.equal(sanitized.length, 3);
    assert.equal(sanitized[2]?.kind, "gmail_open_draft");
  });

  it("emits ActionChips from dispatchTool and persists them on JarvisMessage.metadata", async () => {
    const tasks = [
      {
        id: "cm_task_ship_v8_123456",
        title: "Ship JARVIS v8 ActionChips",
        description: null,
        status: "pending",
        priority: "high",
        projectTag: "proinfra",
        dueDate: null,
        completedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const savedMessages: Array<{ role: string; metadata?: unknown }> = [];
    const mockPrisma = {
      jarvisTask: {
        findMany: async () => tasks,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: "cm_task_new_abcdef123456",
            title: String(data.title),
            description: null,
            status: "pending",
            priority: "medium",
            projectTag: "personal",
            dueDate: null,
            completedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          tasks.push(row);
          return row;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = tasks.findIndex((t) => t.id === where.id);
          tasks[idx] = { ...tasks[idx]!, ...data };
          return tasks[idx]!;
        },
      },
      habitDefinition: {
        findMany: async () => [
          {
            id: "hab_1",
            name: "Gym",
            cadence: "daily",
            scheduledDays: null,
            targetPerWeek: 7,
            isActive: true,
          },
        ],
      },
      habitLog: {
        findMany: async () => [],
        upsert: async ({ create }: { create: Record<string, unknown> }) => ({
          id: "hlog_1",
          habitName: String(create.habitName),
          completed: Boolean(create.completed),
          date: new Date(),
          notes: null,
        }),
      },
      lifeGoal: { findMany: async () => [] },
      scheduleWindow: { findMany: async () => [] },
      jarvisProposal: { findMany: async () => [], findFirst: async () => null },
      financeEntry: { findMany: async () => [] },
      jarvisSettings: { findUnique: async () => null },
      personaConfig: { findFirst: async () => null },
      personaRule: { findMany: async () => [] },
      jarvisMessage: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async ({
          data,
        }: {
          data: { role: string; metadata?: unknown };
        }) => {
          savedMessages.push(data);
          return {
            id: `msg_${savedMessages.length}`,
            role: data.role,
            content: "",
            metadata: data.metadata ?? null,
            createdAt: new Date(),
          };
        },
      },
      providerSecret: { findUnique: async () => null },
    };

    const ctx: ToolExecutionContext = {
      hasUserAnswer: true,
      channel: "web",
      prisma: mockPrisma as never,
      createdProposals: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    };

    await dispatchTool("listTasks", JSON.stringify({ status: "pending" }), ctx);
    assert.ok(ctx.actionChips?.some((c) => c.kind === "task_complete"));

    await dispatchTool("logHabit", JSON.stringify({ habitName: "Gym" }), ctx);
    assert.ok(ctx.actionChips?.some((c) => c.kind === "habit_unmark"));

    const chatRes = await handleTestChatSubmission("Show my tasks", {
      prisma: mockPrisma as never,
      channel: "web",
      forceAutoMode: true,
      skipFactExtraction: true,
      runGraphFn: async () => ({
        reply: "Here is your open task: Ship JARVIS v8 ActionChips.",
        executedTools: [
          {
            name: "listTasks",
            args: { status: "pending" },
            result: { success: true, count: 1 },
          },
        ],
        createdProposals: [],
        actionChips: ctx.actionChips,
        mutatedDomains: [],
        verifiedApprovalExecuted: false,
        pendingQuestion: null,
        provider: "gemini",
        model: "gemini-4-hydrogen",
        latencyMs: 42,
        routeTrace: {
          mode: "auto",
          channel: "web",
          entry: "pre_router_ops",
          plan: [
            {
              id: "t1",
              agent: "OpsAgent",
              label: "tasks",
              thinkingLevel: "low",
              needsRag: false,
            },
          ],
          agents: [],
          synthesizer: { used: false },
          sharedPrefixTokens: 0,
        },
      }),
    });

    assert.ok((chatRes.actionChips?.length ?? 0) > 0);
    const savedAssistant = savedMessages.find((m) => m.role === "assistant");
    const savedChips = (savedAssistant?.metadata as { actionChips?: unknown[] })
      ?.actionChips;
    assert.ok(Array.isArray(savedChips) && savedChips.length > 0);
  });
});

describe("JARVIS v8 M2.2: Smart Template Engine, Telegram Callbacks & Nudge/Briefing Chips", () => {
  it("renders all 7 Smart Template archetypes for Telegram HTML and Web Markdown with zero leaked IDs", () => {
    const c1 = renderSmartTemplate(
      "DAILY_COMMAND_BRIEFING",
      {
        salutation: "Boss",
        dateLabel: "02 Dec 2026",
        tasks: [
          {
            id: "cm_secret_task_1111111111",
            title: "Submit architecture review (ID: cm_secret_task_1111111111)",
            priority: "high",
          },
        ],
        habits: [{ name: "Gym", completedToday: false, streak: 5 }],
        topGoal: { title: "Staff AI Engineer", progressPct: 68 },
      },
      "telegram",
    );
    assert.match(c1.text, /<b>MORNING COMMAND — Boss/);
    assert.ok(!c1.text.includes("cm_secret_task_1111111111"));
    assert.ok(c1.actionChips.some((c) => c.kind === "task_complete"));
    assert.ok(c1.actionChips.some((c) => c.kind === "habit_mark"));

    const c2 = renderSmartTemplate(
      "TASK_ACTION_BOARD",
      {
        tasks: [
          {
            id: "t1",
            title: "Draft PRD",
            status: "pending",
            priority: "urgent",
          },
          { id: "t2", title: "Old cleanup", status: "done" },
        ],
      },
      "web",
    );
    assert.match(c2.text, /\*\*Task Action Board\*\*/);
    assert.ok(c2.actionChips.some((c) => c.kind === "task_not_done"));

    const c3 = renderSmartTemplate(
      "HABIT_CHECKIN_CARD",
      { habits: [{ name: "Meditation", completedToday: true, streak: 12 }] },
      "telegram",
    );
    assert.match(c3.text, /Meditation/);
    assert.ok(c3.actionChips.some((c) => c.kind === "habit_unmark"));

    const c4 = renderSmartTemplate(
      "GOAL_PROGRESS_REPORT",
      {
        goals: [
          {
            title: "Side Income",
            progressPct: 45,
            currentLabel: "₹45,000",
            targetLabel: "₹1,00,000",
          },
        ],
      },
      "web",
    );
    assert.match(c4.text, /45%/);

    const c5 = renderSmartTemplate(
      "FINANCE_LEDGER_SUMMARY",
      {
        spentTodayRupees: 500,
        spentMonthRupees: 12000,
        loanRemainingRupees: 400000,
      },
      "web",
    );
    assert.match(c5.text, /₹500/);

    const c6 = renderSmartTemplate(
      "COMMS_DIGEST_CARD",
      {
        emails: [
          {
            sender: "recruiter@example.com",
            subject: "Interview Slot",
            draftUrl: "https://mail.google.com/mail/u/0/#drafts",
          },
        ],
      },
      "telegram",
    );
    assert.ok(c6.actionChips.some((c) => c.kind === "gmail_open_draft"));

    const c7 = renderSmartTemplate(
      "CUSTOM_ADAPTIVE_CARD",
      {
        title: "Sprint Checklist",
        sections: [
          { heading: "Checks", bullets: ["Run typecheck", "Run lint"] },
        ],
      },
      "web",
    );
    assert.match(c7.text, /Sprint Checklist/);
  });

  it("enforces <= 64 UTF-8 bytes on Telegram callback_data including long Unicode habit names", () => {
    const longHabit =
      "Morning Strength Training & Mobility Routine with Electrolytes 🚀🔥";
    const encoded = encodeTelegramHabitCallbackData("habit:unmark:", longHabit);
    assert.ok(Buffer.byteLength(encoded, "utf8") <= 64);
    assert.ok(encoded.startsWith("habit:unmark:"));
    const decoded = decodeTelegramHabitCallbackData("habit:unmark:", encoded);
    assert.ok(decoded.startsWith("Morning Strength Training"));

    const markup = buildActionChipsReplyMarkup([
      ...buildTaskActionChips({ id: "t_1", title: "Call Bank" }, "pair"),
      ...buildHabitActionChips({ name: longHabit }, "pair"),
      buildGmailDraftActionChip("https://mail.google.com/mail/u/0/#drafts"),
    ]);
    assert.ok(markup);
    for (const row of markup.inline_keyboard) {
      assert.ok(row.length <= 2);
      for (const btn of row) {
        if ("callback_data" in btn && btn.callback_data) {
          assert.ok(Buffer.byteLength(btn.callback_data, "utf8") <= 64);
        }
      }
    }
  });

  it("handles Telegram task:done / task:todo / habit:mark / habit:unmark callbacks with Redis 60s idempotency", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123:test-bot";
    process.env.MY_TELEGRAM_CHAT_ID = "777888";
    process.env.TELEGRAM_WEBHOOK_SECRET = "tg-sec-v8";

    const redis = createMapRedis();
    const apiCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : {};
      apiCalls.push({ url, body });
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const taskState = {
      id: "cm_task_pay_rent",
      title: "Pay Rent",
      status: "pending",
    };
    let completeCount = 0;
    let habitLogCount = 0;
    let cacheInvalidations = 0;

    const baseOpts = {
      redis,
      fetchImpl,
      prisma: {
        providerSecret: { findUnique: async () => null },
        habitDefinition: {
          findMany: async () => [{ name: "Gym", isActive: true }],
        },
        habitLog: { findMany: async () => [] },
      } as never,
      completeTaskFn: async (taskId: string) => {
        completeCount++;
        taskState.status = "completed";
        return { ...taskState, id: taskId } as never;
      },
      reopenTaskFn: async (taskId: string) => {
        taskState.status = "todo";
        return { id: taskId, title: taskState.title };
      },
      logHabitFn: async (args: { habitName: string; completed?: boolean }) => {
        habitLogCount++;
        return {
          id: "hl_1",
          habitName: args.habitName,
          completed: args.completed ?? true,
          date: new Date(),
          notes: null,
        } as never;
      },
      invalidateCacheFn: async () => {
        cacheInvalidations++;
      },
    };

    const makeCbReq = (cbId: string, data: string) =>
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "tg-sec-v8",
        },
        body: JSON.stringify({
          callback_query: {
            id: cbId,
            from: { id: 777888 },
            message: { message_id: 55, chat: { id: 777888 } },
            data,
          },
        }),
      });

    // 1. First tap completes task and edits keyboard to Undo button
    const res1 = await handleTelegramWebhookRequest(
      makeCbReq("cb_done_1", "task:done:cm_task_pay_rent"),
      baseOpts,
    );
    const j1 = (await res1.json()) as { ok: boolean; callback?: string };
    assert.equal(j1.ok, true);
    assert.equal(j1.callback, "task_done");
    assert.equal(completeCount, 1);
    assert.equal(cacheInvalidations, 1);

    // 2. Duplicate delivery with same callback_query.id is deduped cleanly via Redis
    const resDup = await handleTelegramWebhookRequest(
      makeCbReq("cb_done_1", "task:done:cm_task_pay_rent"),
      baseOpts,
    );
    const jDup = (await resDup.json()) as { ok: boolean; deduped?: boolean };
    assert.equal(jDup.deduped, true);
    assert.equal(completeCount, 1);

    // 3. Reopen task via Undo button
    const resTodo = await handleTelegramWebhookRequest(
      makeCbReq("cb_todo_1", "task:todo:cm_task_pay_rent"),
      baseOpts,
    );
    const jTodo = (await resTodo.json()) as { ok: boolean; callback?: string };
    assert.equal(jTodo.callback, "task_todo");
    assert.equal(taskState.status, "todo");

    // 4. Mark and unmark habit via Telegram callbacks
    const resHabMark = await handleTelegramWebhookRequest(
      makeCbReq("cb_hab_1", "habit:mark:Gym"),
      baseOpts,
    );
    const jHabMark = (await resHabMark.json()) as { callback?: string };
    assert.equal(jHabMark.callback, "habit_mark");

    const resHabUnmark = await handleTelegramWebhookRequest(
      makeCbReq("cb_hab_2", "habit:unmark:Gym"),
      baseOpts,
    );
    const jHabUnmark = (await resHabUnmark.json()) as { callback?: string };
    assert.equal(jHabUnmark.callback, "habit_unmark");
    assert.equal(habitLogCount, 2);
    assert.ok(apiCalls.some((c) => c.url.endsWith("/editMessageReplyMarkup")));
  });

  it("attaches Task/Habit ActionChips on Morning Briefing and Proactive Task Nudges", async () => {
    const savedNotifs: Array<{ metadata?: unknown }> = [];
    const sentPayloads: Array<Record<string, unknown>> = [];

    const mockPrisma = {
      jarvisTask: {
        findMany: async () => [
          {
            id: "cm_due_task_1",
            title: "Renew Insurance",
            description: null,
            status: "pending",
            priority: "high",
            projectTag: "personal",
            dueDate: new Date("2026-12-01T14:00:00+05:30"),
            completedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      },
      habitDefinition: {
        findMany: async () => [
          {
            id: "hab_1",
            name: "Reading",
            cadence: "daily",
            scheduledDays: null,
            targetPerWeek: 7,
            isActive: true,
          },
        ],
      },
      habitLog: { findMany: async () => [] },
      jarvisNotification: {
        findUnique: async () => null,
        create: async ({
          data,
        }: {
          data: {
            kind: string;
            title: string;
            body: string;
            dedupeKey: string;
            priority: string;
            actionHref: string;
            sourceType: string;
            sourceId: string;
            metadata?: unknown;
          };
        }) => {
          savedNotifs.push({ metadata: data.metadata });
          return {
            id: `notif_${savedNotifs.length}`,
            dedupeKey: data.dedupeKey,
            kind: data.kind,
            title: data.title,
            body: data.body,
            priority: data.priority,
            actionHref: data.actionHref,
            sourceType: data.sourceType,
            sourceId: data.sourceId,
            metadata: data.metadata ?? null,
            isRead: false,
            isDismissed: false,
            dispatchedTelegramAt: null,
            telegramError: null,
            aiGenerated: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        },
        upsert: async ({
          create,
        }: {
          create: {
            id?: string;
            kind: string;
            title: string;
            body: string;
            dedupeKey: string;
            priority: string;
            actionHref: string;
            sourceType: string;
            sourceId: string;
            metadata?: unknown;
          };
        }) => {
          savedNotifs.push({ metadata: create.metadata });
          return {
            id: `notif_${savedNotifs.length}`,
            dedupeKey: create.dedupeKey,
            kind: create.kind,
            title: create.title,
            body: create.body,
            priority: create.priority,
            actionHref: create.actionHref,
            sourceType: create.sourceType,
            sourceId: create.sourceId,
            metadata: create.metadata ?? null,
            isRead: false,
            isDismissed: false,
            dispatchedTelegramAt: null,
            telegramError: null,
            aiGenerated: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        },
        update: async () => ({}),
      },
      scheduleWindow: {
        findMany: async () => [
          {
            id: "win_morning",
            name: "Morning Briefing",
            weekdays: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
            startTime: "08:00",
            endTime: "09:00",
            voiceBriefing: false,
            isActive: true,
            lastRunAt: null,
            lastRunStatus: null,
          },
        ],
        update: async () => ({}),
      },
      briefingDispatch: {
        findUnique: async () => null,
        create: async () => ({}),
      },
      reminder: { findMany: async () => [] },
      jarvisSettings: { findUnique: async () => null },
      jarvisProposal: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: "prop_1",
          ...data,
        }),
      },
      cronRunLog: { create: async () => ({}) },
      providerSecret: { findUnique: async () => null },
    };

    const nudgeRes = await evaluateAndDispatchProactiveNudges({
      now: new Date("2026-12-01T21:15:00+05:30"),
      prisma: mockPrisma as never,
      myChatId: "777888",
      clock: { hour: 21, kolkataDateStr: "2026-12-01" },
      createModelFn: async () => {
        throw new Error("skip llm");
      },
      sendTelegramFn: async (_chatId, _text, _p, opts) => {
        sentPayloads.push({ replyMarkup: opts?.replyMarkup });
        return { ok: true, messageId: 1 };
      },
    });
    assert.ok(nudgeRes.nudgesCreated >= 1);
    const taskNotifMeta = savedNotifs.find((n) =>
      JSON.stringify(n.metadata).includes("task_complete"),
    );
    assert.ok(taskNotifMeta, "Task nudge must persist actionChips in metadata");
    assert.ok(
      sentPayloads.some((p) =>
        JSON.stringify(p.replyMarkup).includes("task:done:cm_due_task_1"),
      ),
      "Task nudge must attach Telegram task:done callback button",
    );

    const oldBot = process.env.TELEGRAM_BOT_TOKEN;
    const oldChat = process.env.MY_TELEGRAM_CHAT_ID;
    process.env.TELEGRAM_BOT_TOKEN = "123:test-bot";
    process.env.MY_TELEGRAM_CHAT_ID = "777888";
    const tgCalls: Array<Record<string, unknown>> = [];
    const dispatchRes = await executeCronDispatcher({
      now: new Date("2026-12-01T08:05:00+05:30"),
      prisma: mockPrisma as never,
      skipProactiveNudges: true,
      skipReminders: true,
      fetchImpl: async (_url: string | URL | Request, init?: RequestInit) => {
        tgCalls.push(
          JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        );
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: 99 } }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      },
    });
    process.env.TELEGRAM_BOT_TOKEN = oldBot;
    process.env.MY_TELEGRAM_CHAT_ID = oldChat;

    assert.equal(
      dispatchRes.briefingsDispatched.length,
      1,
      `Skipped: ${JSON.stringify(dispatchRes.briefingsSkipped)}`,
    );
    assert.ok(
      JSON.stringify(tgCalls).includes("task:done:cm_due_task_1"),
      "Morning briefing Telegram message should include task ActionChip button",
    );
  });
});

describe("JARVIS v8 M2.3: Quick Actions Execution & Redis Toggle Idempotency", () => {
  it("validates payloads, toggles task_complete <-> task_not_done and habit_mark <-> habit_unmark, and dedupes duplicates", async () => {
    const redis = createMapRedis();
    let completeCalls = 0;
    let reopenCalls = 0;
    let habitCalls = 0;
    let cacheClears = 0;

    const deps = {
      redis,
      prisma: {
        habitDefinition: {
          findMany: async () => [{ name: "Gym", isActive: true }],
        },
        habitLog: { findMany: async () => [] },
      } as never,
      completeTaskFn: async (id: string) => {
        completeCalls++;
        return {
          id,
          title: "Finish M2 Tests (ID: cm_1234567890123456)",
          status: "completed",
        } as never;
      },
      reopenTaskFn: async (id: string) => {
        reopenCalls++;
        return { id, title: "Finish M2 Tests" };
      },
      logHabitFn: async (args: { habitName: string; completed?: boolean }) => {
        habitCalls++;
        return {
          id: "hl_1",
          habitName: args.habitName,
          completed: Boolean(args.completed),
        } as never;
      },
      invalidateCacheFn: async () => {
        cacheClears++;
      },
    };

    const invalid = await executeQuickAction({ kind: "bad" }, deps);
    assert.equal(invalid.ok, false);

    // Complete task
    const r1 = await executeQuickAction(
      { kind: "task_complete", taskId: "cm_t1" },
      deps,
    );
    assert.equal(r1.ok, true);
    assert.equal(r1.nextChip?.kind, "task_not_done");
    assert.ok(!r1.statusLabel.includes("cm_1234567890123456"));
    assert.deepEqual(r1.mutatedDomains, ["tasks", "goals"]);

    // Duplicate task_complete is deduped via Redis (60s TTL)
    const rDup = await executeQuickAction(
      { kind: "task_complete", taskId: "cm_t1" },
      deps,
    );
    assert.equal(rDup.deduped, true);
    assert.equal(completeCalls, 1);

    // Opposite toggle task_not_done succeeds & clears previous lock so re-completing works
    const rUndo = await executeQuickAction(
      { kind: "task_not_done", taskId: "cm_t1" },
      deps,
    );
    assert.equal(rUndo.ok, true);
    assert.equal(rUndo.nextChip?.kind, "task_complete");
    assert.equal(reopenCalls, 1);

    // Habit mark + unmark
    const hMark = await executeQuickAction(
      { kind: "habit_mark", habitName: "Gym", date: "2026-12-01" },
      deps,
    );
    assert.equal(hMark.ok, true);
    assert.equal(hMark.nextChip?.kind, "habit_unmark");

    const hUnmark = await executeQuickAction(
      { kind: "habit_unmark", habitName: "Gym", date: "2026-12-01" },
      deps,
    );
    assert.equal(hUnmark.ok, true);
    assert.equal(hUnmark.nextChip?.kind, "habit_mark");
    assert.equal(habitCalls, 2);
    assert.equal(cacheClears, 4);

    // Missing task check
    const missing = await executeQuickAction(
      { kind: "task_not_done", taskId: "nonexistent" },
      { ...deps, reopenTaskFn: async () => null },
    );
    assert.equal(missing.ok, false);
    assert.equal(missing.error, "Task not found.");

    // In-memory local habit idempotency can be cleared after external habit mutations
    let localHabitRuns = 0;
    const localDeps = {
      ...deps,
      redis: null,
      logHabitFn: async (args: { habitName: string; completed?: boolean }) => {
        localHabitRuns++;
        return {
          id: "hl_local",
          habitName: args.habitName,
          completed: Boolean(args.completed),
        } as never;
      },
    };
    const firstLocal = await executeQuickAction(
      { kind: "habit_mark", habitName: "Reading", date: "2026-12-05" },
      localDeps,
    );
    assert.equal(firstLocal.ok, true);
    assert.equal(localHabitRuns, 1);

    invalidateQuickHabitIdempotency("Reading", "2026-12-05");
    const secondLocal = await executeQuickAction(
      { kind: "habit_mark", habitName: "Reading", date: "2026-12-05" },
      localDeps,
    );
    assert.equal(secondLocal.ok, true);
    assert.equal(secondLocal.deduped, undefined);
    assert.equal(localHabitRuns, 2);
  });
});
