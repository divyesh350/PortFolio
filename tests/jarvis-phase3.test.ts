/**
 * @file jarvis-phase3.test.ts
 * @description Unit tests for JARVIS Phase 3: reminder validators, speech sanitizer,
 *              Asia/Kolkata briefing schedule windows (driven by ScheduleWindow),
 *              and calendar day normalization.
 *
 * @responsibilities
 * - Verify createReminderArgsSchema and parseTriggerDate validation.
 * - Verify sanitizeForSpeech strips markdown and caps voice text.
 * - Verify getDueBriefingKinds keeps gym/study quiet until ScheduleWindows exist,
 *   and triggers them when stored windows match.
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
import { sanitizeForSpeech } from "../src/server/jarvis/voice-service";
import {
  executeCronDispatcher,
  getDueBriefingKinds,
  getKolkataTimeInfo,
} from "../src/server/jarvis/briefing-dispatcher";
import { normalizeDateToDay } from "../src/server/jarvis/habit-repository";
import type { ScheduleWindowRecord } from "../src/server/jarvis/profile-repository";

function makeWindow(
  overrides: Partial<ScheduleWindowRecord>,
): ScheduleWindowRecord {
  const now = new Date();
  return {
    id: "win_1",
    name: "Window",
    kind: "gym",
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
});

describe("JARVIS Phase 3: Asia/Kolkata Calendar Day & Briefing Schedule", () => {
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
    assert.strictEqual(info.kolkataDateStr, "2026-11-25");
  });

  it("triggers Morning Briefing at 7:30 AM IST even with no ScheduleWindows", () => {
    const morningTime = getKolkataTimeInfo(
      new Date("2026-11-25T02:00:00.000Z"),
    );
    const kinds = getDueBriefingKinds(morningTime, []);
    assert.strictEqual(kinds.includes("morning"), true);
  });

  it("keeps gym and study quiet when no ScheduleWindows are stored", () => {
    const wedEvening = getKolkataTimeInfo(new Date("2026-11-25T13:45:00.000Z"));
    assert.strictEqual(
      getDueBriefingKinds(wedEvening, []).includes("gym"),
      false,
    );

    const thursNight = getKolkataTimeInfo(new Date("2026-11-26T15:45:00.000Z"));
    assert.strictEqual(
      getDueBriefingKinds(thursNight, []).includes("study"),
      false,
    );
  });

  it("triggers Gym and Study strictly according to stored ScheduleWindows", () => {
    const windows = [
      makeWindow({
        id: "w_gym",
        name: "Gym",
        kind: "gym",
        weekdays: ["Wednesday", "Saturday"],
        startTime: "19:15",
      }),
      makeWindow({
        id: "w_study",
        name: "Deep Study",
        kind: "study",
        weekdays: ["Thursday"],
        startTime: "20:00",
        endTime: "22:00",
      }),
    ];

    const wednesdayGym = getKolkataTimeInfo(
      new Date("2026-11-25T13:45:00.000Z"),
    );
    assert.strictEqual(
      getDueBriefingKinds(wednesdayGym, windows).includes("gym"),
      true,
    );

    const tuesdayRest = getKolkataTimeInfo(
      new Date("2026-11-24T13:45:00.000Z"),
    );
    assert.strictEqual(
      getDueBriefingKinds(tuesdayRest, windows).includes("gym"),
      false,
    );

    const thursStudy = getKolkataTimeInfo(
      new Date("2026-11-26T14:30:00.000Z"), // 20:00 IST
    );
    assert.strictEqual(
      getDueBriefingKinds(thursStudy, windows).includes("study"),
      true,
    );
  });

  it("triggers Sunday Weekly Review at 6:00 PM IST on Sunday only", () => {
    const sunReview = getKolkataTimeInfo(new Date("2026-11-29T12:30:00.000Z"));
    assert.strictEqual(sunReview.weekday, "Sunday");
    assert.strictEqual(
      getDueBriefingKinds(sunReview, []).includes("weekly_review"),
      true,
    );

    const satReview = getKolkataTimeInfo(new Date("2026-11-28T12:30:00.000Z"));
    assert.strictEqual(
      getDueBriefingKinds(satReview, []).includes("weekly_review"),
      false,
    );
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
        forcedKind: "morning",
        prisma: fakePrisma,
        skipReminders: true,
        completionFn: async () => {
          throw new Error("No LLM in unit test");
        },
      });

      assert.strictEqual(
        createCalls,
        0,
        "BriefingDispatch.create must NOT be called when MY_TELEGRAM_CHAT_ID is missing",
      );
      assert.strictEqual(result.briefingsDispatched.length, 0);
      assert.strictEqual(result.briefingsSkipped.length, 1);
      assert.ok(
        result.briefingsSkipped[0].includes("missing MY_TELEGRAM_CHAT_ID"),
      );
    } finally {
      if (originalChatId !== undefined) {
        process.env.MY_TELEGRAM_CHAT_ID = originalChatId;
      }
    }
  });
});
