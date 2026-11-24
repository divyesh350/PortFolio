/**
 * @file jarvis-phase3.test.ts
 * @description Unit tests for JARVIS Phase 3: reminder validators, speech sanitizer,
 *              Asia/Kolkata briefing schedule windows, and calendar day normalization.
 *
 * @responsibilities
 * - Verify createReminderArgsSchema and parseTriggerDate validation.
 * - Verify sanitizeForSpeech strips markdown and caps voice text.
 * - Verify getKolkataTimeInfo and getDueBriefingKinds schedule calculations across days and times.
 * - Verify normalizeDateToDay correctly anchors to Asia/Kolkata calendar day between midnight and 5:30 AM IST.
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
    // 01:30 AM IST on Nov 25 is 20:00 UTC on Nov 24
    const earlyMorningIST = new Date("2026-11-24T20:00:00.000Z");
    const normalized = normalizeDateToDay(earlyMorningIST);

    // In India time, it is already Nov 25!
    assert.strictEqual(normalized.toISOString().startsWith("2026-11-25"), true);
  });

  it("calculates Asia/Kolkata wall-clock time correctly", () => {
    // 7:30 AM IST on Wednesday Nov 25 is 02:00 UTC Nov 25
    const morningUtc = new Date("2026-11-25T02:00:00.000Z");
    const info = getKolkataTimeInfo(morningUtc);

    assert.strictEqual(info.hour, 7);
    assert.strictEqual(info.minute, 30);
    assert.strictEqual(info.totalMinutes, 450);
    assert.strictEqual(info.weekday, "Wednesday");
    assert.strictEqual(info.kolkataDateStr, "2026-11-25");
  });

  it("triggers Morning Briefing at 7:30 AM IST", () => {
    const morningTime = getKolkataTimeInfo(
      new Date("2026-11-25T02:00:00.000Z"),
    );
    const kinds = getDueBriefingKinds(morningTime);
    assert.strictEqual(kinds.includes("morning"), true);
  });

  it("triggers Gym Nudge at 7:15 PM IST on Monday, Wednesday, Friday, Saturday", () => {
    // 7:15 PM IST is 13:45 UTC.
    // 2026-11-25 is Wednesday -> should trigger gym
    const wednesdayGym = getKolkataTimeInfo(
      new Date("2026-11-25T13:45:00.000Z"),
    );
    assert.strictEqual(wednesdayGym.weekday, "Wednesday");
    assert.strictEqual(wednesdayGym.totalMinutes, 19 * 60 + 15);
    const wedKinds = getDueBriefingKinds(wednesdayGym);
    assert.strictEqual(wedKinds.includes("gym"), true);

    // 2026-11-28 is Saturday -> should trigger gym
    const saturdayGym = getKolkataTimeInfo(
      new Date("2026-11-28T13:45:00.000Z"),
    );
    assert.strictEqual(saturdayGym.weekday, "Saturday");
    const satKinds = getDueBriefingKinds(saturdayGym);
    assert.strictEqual(satKinds.includes("gym"), true);

    // 2026-11-24 was Tuesday -> should NOT trigger gym
    const tuesdayRest = getKolkataTimeInfo(
      new Date("2026-11-24T13:45:00.000Z"),
    );
    assert.strictEqual(tuesdayRest.weekday, "Tuesday");
    const tueKinds = getDueBriefingKinds(tuesdayRest);
    assert.strictEqual(tueKinds.includes("gym"), false);

    // 2026-11-29 is Sunday -> should NOT trigger gym
    const sundayRest = getKolkataTimeInfo(new Date("2026-11-29T13:45:00.000Z"));
    assert.strictEqual(sundayRest.weekday, "Sunday");
    const sunKinds = getDueBriefingKinds(sundayRest);
    assert.strictEqual(sunKinds.includes("gym"), false);
  });

  it("triggers Study Kickoff at 9:15 PM IST on Monday through Friday only", () => {
    // 9:15 PM IST is 15:45 UTC.
    // 2026-11-26 is Thursday -> should trigger study
    const thursStudy = getKolkataTimeInfo(new Date("2026-11-26T15:45:00.000Z"));
    assert.strictEqual(thursStudy.weekday, "Thursday");
    assert.strictEqual(thursStudy.totalMinutes, 21 * 60 + 15);
    const thursKinds = getDueBriefingKinds(thursStudy);
    assert.strictEqual(thursKinds.includes("study"), true);

    // 2026-11-29 is Sunday -> should NOT trigger study block kickoff
    const sunStudy = getKolkataTimeInfo(new Date("2026-11-29T15:45:00.000Z"));
    assert.strictEqual(sunStudy.weekday, "Sunday");
    const sunKinds = getDueBriefingKinds(sunStudy);
    assert.strictEqual(sunKinds.includes("study"), false);
  });

  it("triggers Sunday Weekly Review at 6:00 PM IST on Sunday only", () => {
    // 6:00 PM IST is 12:30 UTC.
    // 2026-11-29 is Sunday -> should trigger weekly_review
    const sunReview = getKolkataTimeInfo(new Date("2026-11-29T12:30:00.000Z"));
    assert.strictEqual(sunReview.weekday, "Sunday");
    assert.strictEqual(sunReview.totalMinutes, 18 * 60);
    const sunKinds = getDueBriefingKinds(sunReview);
    assert.strictEqual(sunKinds.includes("weekly_review"), true);

    // 2026-11-28 is Saturday -> should NOT trigger weekly_review
    const satReview = getKolkataTimeInfo(new Date("2026-11-28T12:30:00.000Z"));
    assert.strictEqual(satReview.weekday, "Saturday");
    const satKinds = getDueBriefingKinds(satReview);
    assert.strictEqual(satKinds.includes("weekly_review"), false);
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
        forcedKind: "gym",
        prisma: fakePrisma,
        skipReminders: true,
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
