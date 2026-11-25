/**
 * @file jarvis-notifications.test.ts
 * @description Database-free unit tests for JARVIS dual-channel notifications,
 *              AI/voice Reminder metadata + tools, deduplicated `JarvisNotification`
 *              persistence, proactive IST AI task/habit nudges, and cron dispatcher
 *              website + Telegram delivery.
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AIMessage } from "@langchain/core/messages";
import {
  dispatchTool,
  type ToolExecutionContext,
} from "../src/server/jarvis/tool-orchestrator";
import {
  dismissWebNotification,
  getUnreadWebNotificationCount,
  listWebNotifications,
  markAllWebNotificationsRead,
  markTelegramDispatched,
  markWebNotificationRead,
  syncDueRemindersToNotifications,
  upsertNotification,
  type JarvisNotificationRecord,
} from "../src/server/jarvis/notification-repository";
import {
  evaluateAndDispatchProactiveNudges,
  isHabitEligibleForNudge,
  isTaskEligibleForDueNudge,
} from "../src/server/jarvis/proactive-nudge-service";
import { executeCronDispatcher } from "../src/server/jarvis/briefing-dispatcher";
import {
  clearInMemoryWebRemindersForTests,
  listWebReminderNotices,
} from "../src/server/jarvis/web-reminder-inbox";

interface FakeReminderRow {
  id: string;
  title: string;
  message: string;
  dueAt: Date;
  recurrence: string;
  isCompleted: boolean;
  bullmqJobId: string | null;
  source: string;
  category: string;
  relatedTaskId: string | null;
  relatedHabitName: string | null;
  lastDispatchedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeFakeNotificationPrisma() {
  const reminders: FakeReminderRow[] = [];
  const notifications: JarvisNotificationRecord[] = [];
  const proposals: Array<{
    id: string;
    kind: string;
    summary: string;
    payload: unknown;
    payloadHash: string;
    status: string;
    expiresAt: Date;
    resolvedAt: Date | null;
    createdAt: Date;
  }> = [];
  const tasks: Array<{
    id: string;
    title: string;
    description: string | null;
    status: string;
    priority: string;
    projectTag: string | null;
    dueDate: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const habits: Array<{
    id: string;
    name: string;
    description: string | null;
    targetDays: number;
    isActive: boolean;
    sortOrder: number;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const habitLogs: Array<{
    id: string;
    habitName: string;
    logDate: Date;
    completed: boolean;
    notes: string | null;
    createdAt: Date;
  }> = [];
  const briefingDispatches: Array<{
    windowId: string;
    dispatchDate: Date;
    payload: string;
  }> = [];
  const sentTelegramMessages: Array<{
    chatId: string;
    text: string;
    hasMarkup: boolean;
  }> = [];

  const client = {
    reminder: {
      findMany: async (args?: {
        where?: { isCompleted?: boolean; dueAt?: { lte?: Date } };
        take?: number;
      }) => {
        let rows = [...reminders];
        if (typeof args?.where?.isCompleted === "boolean") {
          rows = rows.filter((r) => r.isCompleted === args.where!.isCompleted);
        }
        if (args?.where?.dueAt?.lte) {
          const cutoff = args.where.dueAt.lte.getTime();
          rows = rows.filter((r) => r.dueAt.getTime() <= cutoff);
        }
        rows.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
        return typeof args?.take === "number" ? rows.slice(0, args.take) : rows;
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        reminders.find((r) => r.id === where.id) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date();
        const row: FakeReminderRow = {
          id: `rem_${reminders.length + 1}`,
          title: String(data.title ?? "Reminder"),
          message: String(data.message ?? data.title ?? "Reminder"),
          dueAt: (data.dueAt as Date) ?? now,
          recurrence: String(data.recurrence ?? "once"),
          isCompleted: Boolean(data.isCompleted ?? false),
          bullmqJobId:
            typeof data.bullmqJobId === "string" ? data.bullmqJobId : null,
          source: String(data.source ?? "ai"),
          category: String(data.category ?? "general"),
          relatedTaskId:
            typeof data.relatedTaskId === "string" ? data.relatedTaskId : null,
          relatedHabitName:
            typeof data.relatedHabitName === "string"
              ? data.relatedHabitName
              : null,
          lastDispatchedAt:
            data.lastDispatchedAt instanceof Date
              ? data.lastDispatchedAt
              : null,
          createdAt: now,
          updatedAt: now,
        };
        reminders.push(row);
        return row;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const found = reminders.find((r) => r.id === where.id);
        if (!found) throw new Error(`Reminder ${where.id} not found`);
        Object.assign(found, data, { updatedAt: new Date() });
        return found;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        const idx = reminders.findIndex((r) => r.id === where.id);
        if (idx === -1) throw new Error(`Reminder ${where.id} not found`);
        const [removed] = reminders.splice(idx, 1);
        return removed!;
      },
    },
    jarvisNotification: {
      findUnique: async ({
        where,
      }: {
        where: { id?: string; dedupeKey?: string };
      }) =>
        notifications.find((n) =>
          where.id
            ? n.id === where.id
            : where.dedupeKey
              ? n.dedupeKey === where.dedupeKey
              : false,
        ) ?? null,
      findMany: async (args?: {
        where?: { webDismissedAt?: null; webReadAt?: null };
        take?: number;
      }) => {
        let rows = [...notifications];
        if (args?.where && "webDismissedAt" in args.where) {
          rows = rows.filter((n) => n.webDismissedAt === null);
        }
        if (args?.where && "webReadAt" in args.where) {
          rows = rows.filter((n) => n.webReadAt === null);
        }
        rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return typeof args?.take === "number" ? rows.slice(0, args.take) : rows;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const dedupeKey = String(data.dedupeKey);
        if (notifications.some((n) => n.dedupeKey === dedupeKey)) {
          const err = new Error("Unique violation") as Error & {
            code?: string;
          };
          err.code = "P2002";
          throw err;
        }
        const now = new Date();
        const row: JarvisNotificationRecord = {
          id: `notif_${notifications.length + 1}`,
          dedupeKey,
          kind: String(data.kind),
          title: String(data.title),
          body: String(data.body),
          priority: String(data.priority ?? "normal"),
          actionHref:
            typeof data.actionHref === "string" ? data.actionHref : null,
          sourceType:
            typeof data.sourceType === "string" ? data.sourceType : null,
          sourceId: typeof data.sourceId === "string" ? data.sourceId : null,
          aiGenerated: Boolean(data.aiGenerated),
          webReadAt: null,
          webDismissedAt: null,
          telegramSentAt: null,
          telegramError: null,
          metadata: data.metadata ?? null,
          createdAt: now,
          updatedAt: now,
        };
        notifications.push(row);
        return row;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const found = notifications.find((n) => n.id === where.id);
        if (!found) throw new Error(`Notification ${where.id} not found`);
        Object.assign(found, data);
        return found;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { webDismissedAt?: null; webReadAt?: null };
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const n of notifications) {
          if (
            (!("webDismissedAt" in where) || n.webDismissedAt === null) &&
            (!("webReadAt" in where) || n.webReadAt === null)
          ) {
            Object.assign(n, data);
            count += 1;
          }
        }
        return { count };
      },
      count: async (args?: {
        where?: { webDismissedAt?: null; webReadAt?: null };
      }) => {
        return notifications.filter((n) => {
          if (
            args?.where &&
            "webDismissedAt" in args.where &&
            n.webDismissedAt !== null
          ) {
            return false;
          }
          if (
            args?.where &&
            "webReadAt" in args.where &&
            n.webReadAt !== null
          ) {
            return false;
          }
          return true;
        }).length;
      },
    },
    jarvisProposal: {
      findFirst: async (args?: {
        where?: { kind?: string; payloadHash?: string; status?: string };
      }) =>
        proposals.find((p) => {
          if (args?.where?.kind && p.kind !== args.where.kind) return false;
          if (
            args?.where?.payloadHash &&
            p.payloadHash !== args.where.payloadHash
          ) {
            return false;
          }
          if (args?.where?.status && p.status !== args.where.status) {
            return false;
          }
          return true;
        }) ?? null,
      findMany: async () => proposals.filter((p) => p.status === "pending"),
      findUnique: async ({ where }: { where: { id: string } }) =>
        proposals.find((p) => p.id === where.id) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `prop_${proposals.length + 1}`,
          kind: String(data.kind),
          summary: String(data.summary),
          payload: data.payload,
          payloadHash: String(data.payloadHash ?? ""),
          status: "pending",
          expiresAt:
            (data.expiresAt as Date) ?? new Date(Date.now() + 86_400_000),
          resolvedAt: null,
          createdAt: new Date(),
        };
        proposals.push(row);
        return row;
      },
      updateMany: async () => ({ count: 0 }),
    },
    jarvisTask: {
      findMany: async (args?: { where?: { status?: string } }) => {
        if (args?.where?.status) {
          return tasks.filter((t) => t.status === args.where!.status);
        }
        return [...tasks];
      },
    },
    habitDefinition: {
      findMany: async () => habits.filter((h) => h.isActive),
    },
    habitLog: {
      findMany: async () => [...habitLogs],
    },
    briefingDispatch: {
      findUnique: async ({
        where,
      }: {
        where: {
          windowId_dispatchDate: { windowId: string; dispatchDate: Date };
        };
      }) =>
        briefingDispatches.find(
          (b) =>
            b.windowId === where.windowId_dispatchDate.windowId &&
            b.dispatchDate.getTime() ===
              where.windowId_dispatchDate.dispatchDate.getTime(),
        ) ?? null,
      create: async ({
        data,
      }: {
        data: { windowId: string; dispatchDate: Date; payload: string };
      }) => {
        briefingDispatches.push(data);
        return data;
      },
    },
  };

  return {
    reminders,
    notifications,
    proposals,
    tasks,
    habits,
    habitLogs,
    briefingDispatches,
    sentTelegramMessages,
    client,
  };
}

let origChatId: string | undefined;
let origBotToken: string | undefined;

beforeEach(() => {
  origChatId = process.env.MY_TELEGRAM_CHAT_ID;
  origBotToken = process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.MY_TELEGRAM_CHAT_ID;
  delete process.env.TELEGRAM_BOT_TOKEN;
  clearInMemoryWebRemindersForTests();
});

afterEach(() => {
  clearInMemoryWebRemindersForTests();
  if (origChatId !== undefined) process.env.MY_TELEGRAM_CHAT_ID = origChatId;
  else delete process.env.MY_TELEGRAM_CHAT_ID;
  if (origBotToken !== undefined) process.env.TELEGRAM_BOT_TOKEN = origBotToken;
  else delete process.env.TELEGRAM_BOT_TOKEN;
});

describe("JARVIS AI Reminder Tools & Metadata", () => {
  it("logs Reminder source ('voice'/'ai'), lists pending reminders, and cancels by query", async () => {
    const fake = makeFakeNotificationPrisma();
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();

    const voiceCtx: ToolExecutionContext = {
      hasUserAnswer: true,
      channel: "voice",
      prisma: fake.client as never,
      createdProposals: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    };

    const createdVoice = (await dispatchTool(
      "createReminder",
      JSON.stringify({
        title: "Call mentor",
        message: "Call mentor about system design",
        triggerAt: futureIso,
        category: "task",
        relatedTaskId: "task_99",
      }),
      voiceCtx,
    )) as { success: boolean; reminder?: { source: string; category: string } };

    assert.equal(createdVoice.success, true);
    assert.ok(voiceCtx.mutatedDomains.has("reminders"));
    assert.equal(fake.reminders.length, 1);
    assert.equal(fake.reminders[0]!.source, "voice");
    assert.equal(fake.reminders[0]!.category, "task");
    assert.equal(fake.reminders[0]!.relatedTaskId, "task_99");

    const webCtx: ToolExecutionContext = {
      hasUserAnswer: true,
      channel: "web",
      prisma: fake.client as never,
      createdProposals: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    };

    await dispatchTool(
      "createReminder",
      JSON.stringify({
        title: "Evening Gym",
        message: "Log workout",
        triggerAt: futureIso,
        category: "habit",
        relatedHabitName: "Gym",
      }),
      webCtx,
    );

    assert.equal(fake.reminders[1]!.source, "ai");
    assert.equal(fake.reminders[1]!.relatedHabitName, "Gym");

    const listed = (await dispatchTool(
      "listReminders",
      JSON.stringify({ status: "pending" }),
      webCtx,
    )) as {
      success: boolean;
      count: number;
      reminders: Array<{ title: string }>;
    };

    assert.equal(listed.success, true);
    assert.equal(listed.count, 2);

    const cancelled = (await dispatchTool(
      "cancelReminder",
      JSON.stringify({ query: "mentor" }),
      voiceCtx,
    )) as {
      success: boolean;
      cancelled: boolean;
      reminder?: { id: string; title: string; message?: string | null };
    };

    assert.equal(cancelled.success, true);
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.reminder?.title, "Call mentor");
    assert.equal(
      cancelled.reminder?.message,
      "Call mentor about system design",
    );
    assert.equal(fake.reminders[0]!.isCompleted, true);
    assert.equal(fake.reminders[1]!.isCompleted, false);
  });
});

describe("JARVIS Persistent Notification Repository", () => {
  it("deduplicates upserts by dedupeKey, tracks unread counts/dismissals, and syncs due reminders", async () => {
    const fake = makeFakeNotificationPrisma();

    const first = await upsertNotification(
      {
        dedupeKey: "task_due:t1:2026-11-25",
        kind: "task_due",
        title: "Overdue: Ship portfolio",
        body: "Ship portfolio was due yesterday.",
        priority: "high",
        actionHref: "/admin/jarvis",
        aiGenerated: true,
      },
      fake.client as never,
    );
    assert.equal(first.created, true);
    await markWebNotificationRead(first.notification.id, fake.client as never);
    await markTelegramDispatched(
      first.notification.id,
      { ok: true },
      fake.client as never,
    );

    const dup = await upsertNotification(
      {
        dedupeKey: "task_due:t1:2026-11-25",
        kind: "task_due",
        title: "Different title ignored",
        body: "Should not overwrite state",
        aiGenerated: false,
      },
      fake.client as never,
    );
    assert.equal(dup.created, false);
    assert.equal(dup.notification.id, first.notification.id);
    assert.ok(dup.notification.webReadAt !== null);
    assert.ok(dup.notification.telegramSentAt !== null);

    // Sync due reminder cleanly without duplicates
    const dueTime = new Date("2026-11-25T10:00:00Z");
    fake.reminders.push({
      id: "rem_due_1",
      title: "Hydrate",
      message: "Drink water now",
      dueAt: dueTime,
      recurrence: "daily",
      isCompleted: false,
      bullmqJobId: null,
      source: "voice",
      category: "general",
      relatedTaskId: null,
      relatedHabitName: null,
      lastDispatchedAt: null,
      createdAt: dueTime,
      updatedAt: dueTime,
    });

    const synced1 = await syncDueRemindersToNotifications({
      now: new Date("2026-11-25T10:05:00Z"),
      prisma: fake.client as never,
    });
    const synced2 = await syncDueRemindersToNotifications({
      now: new Date("2026-11-25T10:10:00Z"),
      prisma: fake.client as never,
    });

    assert.equal(synced1.length, 1);
    assert.equal(synced2[0]!.id, synced1[0]!.id);
    assert.equal(await getUnreadWebNotificationCount(fake.client as never), 1);

    await markAllWebNotificationsRead(fake.client as never);
    assert.equal(await getUnreadWebNotificationCount(fake.client as never), 0);

    await dismissWebNotification(synced1[0]!.id, fake.client as never);
    const active = await listWebNotifications({}, fake.client as never);
    assert.equal(active.length, 1);
    assert.equal(active[0]!.id, first.notification.id);
  });
});

describe("JARVIS Proactive AI Nudge Service", () => {
  it("evaluates due tasks & evening unlogged habits, dedupes per IST day (0 LLM calls on repeat), and falls back cleanly on AI errors", async () => {
    const fake = makeFakeNotificationPrisma();
    const eveningNow = new Date("2026-11-25T15:00:00Z"); // 20:30 IST
    const morningNow = new Date("2026-11-25T03:00:00Z"); // 08:30 IST

    const overdueTask = {
      id: "t_overdue",
      title: "Submit Tax Docs",
      description: null,
      status: "pending",
      priority: "urgent",
      projectTag: "finance",
      dueDate: new Date("2026-11-24T12:00:00Z"),
      completedAt: null,
      createdAt: eveningNow,
      updatedAt: eveningNow,
    };
    const todayTask = {
      id: "t_today",
      title: "Prep mock interview",
      description: null,
      status: "pending",
      priority: "high",
      projectTag: "career",
      dueDate: new Date("2026-11-25T18:00:00Z"),
      completedAt: null,
      createdAt: eveningNow,
      updatedAt: eveningNow,
    };
    fake.tasks.push(overdueTask, todayTask);
    fake.habits.push({
      id: "hab_gym",
      name: "Gym",
      description: "Daily strength",
      targetDays: 6,
      isActive: true,
      sortOrder: 0,
      createdAt: eveningNow,
      updatedAt: eveningNow,
    });

    assert.equal(
      isTaskEligibleForDueNudge(overdueTask, eveningNow, {
        hour: 20,
        kolkataDateStr: "2026-11-25",
      }),
      true,
    );
    assert.equal(
      isTaskEligibleForDueNudge(todayTask, morningNow, {
        hour: 8,
        kolkataDateStr: "2026-11-25",
      }),
      false,
    );
    assert.equal(
      isHabitEligibleForNudge(
        {
          name: "Gym",
          description: "Daily strength",
          targetDays: 6,
          completedToday: false,
          streak: 4,
          notes: null,
        },
        { hour: 20, kolkataDateStr: "2026-11-25" },
      ),
      true,
    );

    let llmCalls = 0;
    const fakeCreateModel = async () => {
      llmCalls += 1;
      return {
        model: {
          invoke: async () =>
            new AIMessage({
              content: JSON.stringify({
                nudges: [
                  {
                    key: "task_due:t_overdue:2026-11-25",
                    title: "Urgent: Submit Tax Docs",
                    body: "Submit Tax Docs is overdue—clear it before today wraps up.",
                  },
                  {
                    key: "task_due:t_today:2026-11-25",
                    title: "Due Today: Mock Interview",
                    body: "Prep mock interview is due tonight at high priority.",
                  },
                  {
                    key: "habit_nudge:gym:2026-11-25",
                    title: "Evening Check-In: Gym",
                    body: "Log Gym before midnight IST to keep your momentum alive.",
                  },
                ],
              }),
            }),
        } as never,
        candidates: [],
        primaryCandidate: {
          provider: "groq",
          model: "openai/gpt-oss-20b",
          baseURL: "",
        },
      };
    };

    const run1 = await evaluateAndDispatchProactiveNudges({
      now: eveningNow,
      clock: { hour: 20, kolkataDateStr: "2026-11-25" },
      prisma: fake.client as never,
      myChatId: "999111222",
      createModelFn: fakeCreateModel as never,
      sendTelegramFn: async (chatId, text, _prisma, opts) => {
        fake.sentTelegramMessages.push({
          chatId: String(chatId),
          text,
          hasMarkup: Boolean(opts?.replyMarkup),
        });
        return { ok: true, messageId: 101 };
      },
    });

    assert.equal(llmCalls, 1);
    assert.equal(run1.usedAi, true);
    assert.equal(run1.nudgesCreated, 3);
    assert.equal(run1.telegramSent, 3);
    assert.ok(fake.proposals.some((p) => p.kind === "log_habit"));
    assert.ok(fake.sentTelegramMessages.some((m) => m.hasMarkup));

    // Second tick same IST date -> 0 new nudges & 0 LLM calls
    const run2 = await evaluateAndDispatchProactiveNudges({
      now: eveningNow,
      clock: { hour: 20, kolkataDateStr: "2026-11-25" },
      prisma: fake.client as never,
      myChatId: "999111222",
      createModelFn: fakeCreateModel as never,
      sendTelegramFn: async () => ({ ok: true, messageId: 102 }),
    });
    assert.equal(llmCalls, 1);
    assert.equal(run2.nudgesCreated, 0);
    assert.equal(run2.telegramSent, 0);

    // Next day with throwing AI model -> template fallback still creates notifications
    const nextDay = new Date("2026-11-26T15:00:00Z");
    const runFallback = await evaluateAndDispatchProactiveNudges({
      now: nextDay,
      clock: { hour: 20, kolkataDateStr: "2026-11-26" },
      prisma: fake.client as never,
      myChatId: null,
      createModelFn: async () => {
        throw new Error("Simulated LLM offline");
      },
    });
    assert.equal(runFallback.usedAi, false);
    assert.equal(runFallback.nudgesCreated, 3);
    assert.equal(fake.notifications.length, 6);
  });
});

describe("JARVIS Cron Dispatcher Dual-Channel Persistence", () => {
  it("persists schedule briefings & website reminders even without MY_TELEGRAM_CHAT_ID configured", async () => {
    const fake = makeFakeNotificationPrisma();
    const now = new Date("2026-11-25T15:00:00Z"); // 20:30 IST (Wednesday)

    fake.reminders.push({
      id: "rem_web_only",
      title: "Backup journal",
      message: "Export notes before sleep",
      dueAt: new Date("2026-11-25T14:55:00Z"),
      recurrence: "once",
      isCompleted: false,
      bullmqJobId: null,
      source: "ai",
      category: "general",
      relatedTaskId: null,
      relatedHabitName: null,
      lastDispatchedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    process.env.MY_TELEGRAM_CHAT_ID = "555666777";
    process.env.TELEGRAM_BOT_TOKEN = "12345:fake-token";

    const withTgRes = await executeCronDispatcher({
      now,
      prisma: fake.client as never,
      scheduleWindows: [
        {
          id: "win_evening",
          name: "Evening Check-in",
          kind: "evening",
          weekdays: ["wed"],
          startTime: "20:25",
          endTime: "21:00",
          voiceBriefing: false,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        },
      ],
      fetchImpl: (async () =>
        new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), {
          status: 200,
        })) as typeof fetch,
    });

    assert.deepEqual(withTgRes.briefingsDispatched, ["win_evening"]);
    assert.equal(withTgRes.remindersProcessed, 1);
    assert.equal(fake.reminders[0]!.isCompleted, true);
    assert.ok(fake.reminders[0]!.lastDispatchedAt !== null);
    assert.ok(
      fake.notifications.some(
        (n) => n.kind === "schedule_briefing" && n.telegramSentAt !== null,
      ),
    );
    assert.ok(
      fake.notifications.some(
        (n) => n.kind === "reminder" && n.telegramSentAt !== null,
      ),
    );

    // Without Telegram configured, due website reminders still persist and complete cleanly
    delete process.env.MY_TELEGRAM_CHAT_ID;
    delete process.env.TELEGRAM_BOT_TOKEN;
    fake.reminders.push({
      id: "rem_web_only_2",
      title: "Stretch shoulders",
      message: "2-minute stretch",
      dueAt: new Date("2026-11-25T14:50:00Z"),
      recurrence: "once",
      isCompleted: false,
      bullmqJobId: null,
      source: "voice",
      category: "general",
      relatedTaskId: null,
      relatedHabitName: null,
      lastDispatchedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    const webOnlyRes = await executeCronDispatcher({
      now,
      prisma: fake.client as never,
      scheduleWindows: [],
    });

    assert.equal(webOnlyRes.remindersProcessed, 1);
    assert.equal(fake.reminders[1]!.isCompleted, true);
    assert.equal((await listWebReminderNotices({ now })).length, 2);
  });
});
