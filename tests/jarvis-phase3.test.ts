/**
 * @file jarvis-phase3.test.ts
 * @description Unit tests for JARVIS Phase 3: reminder validators, speech sanitizer,
 *              Asia/Kolkata 15-minute ScheduleWindow tick matching, empty-schedule silence,
 *              (windowId, dispatchDate) idempotency, and calendar day normalization.
 *
 * @responsibilities
 * - Verify createReminderArgsSchema and parseTriggerDate validation.
 * - Verify sanitizeForSpeech strips markdown and caps voice text.
 * - Verify getDueScheduleWindows fires only stored active ScheduleWindows in the last 15 minutes
 *   and sends nothing when no ScheduleWindow exists (no built-in morning/gym/study/Sunday clocks).
 * - Verify BriefingDispatch deduplicates retries within the same 15 minutes by (windowId, dispatchDate).
 * - Verify normalizeDateToDay correctly anchors to Asia/Kolkata calendar day.
 *
 * @dependencies
 * - node:test & node:assert
 * - src/server/jarvis/tool-definitions.ts
 * - src/server/jarvis/reminder-repository.ts
 * - src/server/jarvis/voice-service.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/jarvis/habit-repository.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import "dotenv/config";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createReminderArgsSchema } from "../src/server/jarvis/tool-definitions";
import { parseTriggerDate } from "../src/server/jarvis/reminder-repository";
import {
  sanitizeForSpeech,
  toWhisperUploadName,
} from "../src/server/jarvis/voice-service";
import {
  buildScheduleWindowMessage,
  executeCronDispatcher,
  getDueScheduleWindows,
  getKolkataTimeInfo,
} from "../src/server/jarvis/briefing-dispatcher";
import { normalizeDateToDay } from "../src/server/jarvis/habit-repository";
import type { ScheduleWindowRecord } from "../src/server/jarvis/profile-repository";
import { encryptSecret } from "../src/server/crypto/provider-encryption";

function makeWindow(
  overrides: Partial<ScheduleWindowRecord>,
): ScheduleWindowRecord {
  const now = new Date();
  return {
    id: "win_1",
    name: "Window",
    kind: "custom",
    weekdays: ["Monday"],
    startTime: "19:15",
    endTime: null,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("JARVIS Phase 3: Reminder Zod Validation & Date Parsing", () => {
  it("validates valid createReminder arguments", () => {
    const valid = createReminderArgsSchema.parse({
      message: "Take evening protein shake",
      triggerAt: "2026-11-25T20:00:00+05:30",
      recurrence: "daily",
    });
    assert.strictEqual(valid.message, "Take evening protein shake");
    assert.strictEqual(valid.recurrence, "daily");
  });

  it("defaults recurrence to optional and rejects empty message or triggerAt", () => {
    const parsed = createReminderArgsSchema.parse({
      message: "Call mentor",
      triggerAt: "2026-11-26T15:00:00Z",
    });
    assert.strictEqual(parsed.recurrence, undefined);

    assert.throws(() =>
      createReminderArgsSchema.parse({
        message: "",
        triggerAt: "2026-11-26T15:00:00Z",
      }),
    );

    assert.throws(() =>
      createReminderArgsSchema.parse({
        message: "Valid",
        triggerAt: "",
      }),
    );
  });

  it("parses trigger dates and rejects invalid format", () => {
    const d = parseTriggerDate("2026-11-25T10:00:00Z");
    assert.strictEqual(d instanceof Date, true);
    assert.strictEqual(isNaN(d.getTime()), false);

    assert.throws(() => parseTriggerDate("not-a-valid-date-string"));
  });
});

describe("JARVIS Phase 3: Voice Sanitizer & TTS Capping", () => {
  it("strips markdown symbols and truncates to safe speech bounds", () => {
    const markdown =
      "**Good morning Divyesh!** Here is your plan: #1 Build the `Telegram webhook` for [JARVIS](https://github.com). *Make sure* to keep it clean.";
    const sanitized = sanitizeForSpeech(markdown, 200);

    assert.strictEqual(sanitized.includes("**"), false);
    assert.strictEqual(sanitized.includes("`"), false);
    assert.strictEqual(sanitized.includes("[JARVIS]"), false);
    assert.strictEqual(sanitized.includes("Good morning Divyesh!"), true);
  });

  it("handles empty or short text without modification", () => {
    assert.strictEqual(sanitizeForSpeech(""), "");
    assert.strictEqual(sanitizeForSpeech("Online."), "Online.");
  });

  it("renames Telegram .oga voice notes to the .ogg extension Groq accepts", () => {
    assert.strictEqual(toWhisperUploadName("voice_note.oga"), "voice_note.ogg");
    assert.strictEqual(
      toWhisperUploadName("voice/file_123.opus"),
      "file_123.ogg",
    );
    assert.strictEqual(toWhisperUploadName("clip.mp3"), "clip.mp3");
    assert.strictEqual(toWhisperUploadName("note"), "voice_note.ogg");
  });
});

describe("JARVIS Phase 3: Asia/Kolkata Calendar Day & ScheduleWindow Tick", () => {
  it("normalizes calendar day using Asia/Kolkata between midnight and 5:30 AM IST", () => {
    const earlyMorningIST = new Date("2026-11-24T20:00:00.000Z");
    const normalized = normalizeDateToDay(earlyMorningIST);
    assert.strictEqual(normalized.toISOString().startsWith("2026-11-25"), true);
  });

  it("calculates Asia/Kolkata wall-clock time correctly", () => {
    const morningUtc = new Date("2026-11-25T02:00:00.000Z");
    const info = getKolkataTimeInfo(morningUtc);

    assert.strictEqual(info.hour, 7);
    assert.strictEqual(info.minute, 30);
    assert.strictEqual(info.totalMinutes, 450);
    assert.strictEqual(info.weekday, "Wednesday");
    assert.strictEqual(info.previousWeekday, "Tuesday");
    assert.strictEqual(info.kolkataDateStr, "2026-11-25");
  });

  it("returns no due windows at any fixed clock time when no ScheduleWindows exist", () => {
    const morningTime = getKolkataTimeInfo(
      new Date("2026-11-25T02:00:00.000Z"), // 07:30 IST Wednesday
    );
    const wedEvening = getKolkataTimeInfo(new Date("2026-11-25T13:45:00.000Z")); // 19:15 IST Wednesday
    const thursNight = getKolkataTimeInfo(new Date("2026-11-26T15:45:00.000Z")); // 21:15 IST Thursday
    const sunReview = getKolkataTimeInfo(new Date("2026-11-29T12:30:00.000Z")); // 18:00 IST Sunday

    for (const info of [morningTime, wedEvening, thursNight, sunReview]) {
      assert.strictEqual(getDueScheduleWindows(info, []).length, 0);
    }
  });

  it("fires a custom window at 19:15 Tuesday within the 15-minute tick and stays quiet outside it", () => {
    const customWindow = makeWindow({
      id: "win_tue_custom",
      name: "Deep Architecture Sprint",
      kind: "custom",
      weekdays: ["Tuesday"],
      startTime: "19:15",
      endTime: "20:45",
    });

    // 19:14 IST Tuesday -> not due yet
    const before = getKolkataTimeInfo(new Date("2026-11-24T13:44:00.000Z"));
    assert.strictEqual(getDueScheduleWindows(before, [customWindow]).length, 0);

    // 19:15 IST Tuesday -> due
    const exact = getKolkataTimeInfo(new Date("2026-11-24T13:45:00.000Z"));
    const dueExact = getDueScheduleWindows(exact, [customWindow]);
    assert.strictEqual(dueExact.length, 1);
    assert.strictEqual(dueExact[0]?.window.id, "win_tue_custom");
    assert.strictEqual(dueExact[0]?.minutesSinceStart, 0);

    // 19:29 IST Tuesday -> still inside [19:15, 19:30)
    const lateTick = getKolkataTimeInfo(new Date("2026-11-24T13:59:00.000Z"));
    assert.strictEqual(
      getDueScheduleWindows(lateTick, [customWindow]).length,
      1,
    );

    // 19:30 IST Tuesday -> outside 15-minute window
    const after = getKolkataTimeInfo(new Date("2026-11-24T14:00:00.000Z"));
    assert.strictEqual(getDueScheduleWindows(after, [customWindow]).length, 0);

    // 19:15 IST Wednesday -> wrong weekday
    const wrongDay = getKolkataTimeInfo(new Date("2026-11-25T13:45:00.000Z"));
    assert.strictEqual(
      getDueScheduleWindows(wrongDay, [customWindow]).length,
      0,
    );

    const msg = buildScheduleWindowMessage(customWindow);
    assert.ok(msg.includes("Deep Architecture Sprint"));
    assert.ok(msg.includes("Tuesday"));
    assert.ok(msg.includes("19:15 – 20:45 IST"));
  });

  it("handles late-night windows crossing midnight onto the 00:00 IST tick using the scheduled day", () => {
    const lateWindow = makeWindow({
      id: "win_late",
      name: "Night Shutdown",
      weekdays: ["Tuesday"],
      startTime: "23:50",
    });

    // Wednesday 00:00 IST (Tuesday 18:30 UTC) -> 10 minutes after Tuesday 23:50 IST
    const midnightTick = getKolkataTimeInfo(
      new Date("2026-11-24T18:30:00.000Z"),
    );
    assert.strictEqual(midnightTick.weekday, "Wednesday");
    assert.strictEqual(midnightTick.previousWeekday, "Tuesday");

    const due = getDueScheduleWindows(midnightTick, [lateWindow]);
    assert.strictEqual(due.length, 1);
    assert.strictEqual(due[0]?.dispatchDateStr, "2026-11-24");
    assert.strictEqual(due[0]?.minutesSinceStart, 10);
  });

  it("does not write BriefingDispatch or advance reminders when MY_TELEGRAM_CHAT_ID is missing", async () => {
    const originalChatId = process.env.MY_TELEGRAM_CHAT_ID;
    delete process.env.MY_TELEGRAM_CHAT_ID;

    let createCalls = 0;
    const fakePrisma = {
      briefingDispatch: {
        findUnique: async () => null,
        create: async () => {
          createCalls++;
          return {};
        },
      },
    };

    try {
      const result = await executeCronDispatcher({
        now: new Date("2026-11-24T13:45:00.000Z"), // Tuesday 19:15 IST
        scheduleWindows: [
          makeWindow({
            id: "win_tue",
            name: "Custom Tuesday Block",
            weekdays: ["Tuesday"],
            startTime: "19:15",
          }),
        ],
        prisma: fakePrisma,
        skipReminders: true,
      });

      assert.strictEqual(
        createCalls,
        0,
        "BriefingDispatch.create must NOT be called when Telegram chat id is missing",
      );
      assert.strictEqual(result.briefingsDispatched.length, 0);
      assert.strictEqual(result.briefingsSkipped.length, 1);
      assert.ok(
        result.briefingsSkipped[0]?.includes(
          "Telegram chat id not set on Keys",
        ),
      );
    } finally {
      if (originalChatId !== undefined) {
        process.env.MY_TELEGRAM_CHAT_ID = originalChatId;
      }
    }
  });

  it("deduplicates retries inside the same 15 minutes using (windowId, dispatchDate)", async () => {
    const origAuth = process.env.AUTH_SECRET;
    const testSecret = "test-secret-at-least-32-chars-long-for-aes-256-gcm";
    process.env.AUTH_SECRET = testSecret;

    const botSecret = encryptSecret("123456:fake-bot-token", testSecret);
    const chatSecret = encryptSecret("777888999", testSecret);

    const dispatches: Array<{
      windowId: string;
      dispatchDate: Date;
      payload: string;
    }> = [];
    const sentMessages: string[] = [];

    const fakePrisma = {
      providerSecret: {
        findUnique: async ({
          where,
        }: {
          where: {
            provider?: string;
            tenantId_provider?: { tenantId: string; provider: string };
          };
        }) => {
          const prov = where.provider ?? where.tenantId_provider?.provider;
          if (prov === "telegram_bot") return botSecret;
          if (prov === "telegram_chat") return chatSecret;
          return null;
        },
        findMany: async () => [],
      },
      briefingDispatch: {
        findUnique: async ({
          where,
        }: {
          where: {
            windowId_dispatchDate: { windowId: string; dispatchDate: Date };
          };
        }) =>
          dispatches.find(
            (d) =>
              d.windowId === where.windowId_dispatchDate.windowId &&
              d.dispatchDate.getTime() ===
                where.windowId_dispatchDate.dispatchDate.getTime(),
          ) ?? null,
        create: async ({
          data,
        }: {
          data: { windowId: string; dispatchDate: Date; payload: string };
        }) => {
          dispatches.push(data);
          return data;
        },
      },
    };

    const fakeFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentMessages.push(String(body.text || ""));
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 1 } }),
        {
          status: 200,
        },
      );
    }) as typeof fetch;

    const window = makeWindow({
      id: "win_retry_1",
      name: "Evening Review",
      weekdays: ["Tuesday"],
      startTime: "19:15",
      endTime: "19:45",
    });

    try {
      const firstRun = await executeCronDispatcher({
        now: new Date("2026-11-24T13:45:00.000Z"), // 19:15 IST Tuesday
        scheduleWindows: [window],
        prisma: fakePrisma,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });
      assert.deepStrictEqual(firstRun.briefingsDispatched, ["win_retry_1"]);
      assert.strictEqual(sentMessages.length, 1);

      const retryRun = await executeCronDispatcher({
        now: new Date("2026-11-24T13:50:00.000Z"), // 19:20 IST Tuesday (same 15m)
        scheduleWindows: [window],
        prisma: fakePrisma,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });
      assert.strictEqual(retryRun.briefingsDispatched.length, 0);
      assert.strictEqual(retryRun.briefingsSkipped.length, 1);
      assert.strictEqual(sentMessages.length, 1);
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });
});
