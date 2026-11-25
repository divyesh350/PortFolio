/**
 * @file briefing-dispatcher.ts
 * @description Evaluates stored Asia/Kolkata (IST) ScheduleWindow records on a single
 *              15-minute cron tick and dispatches due windows plus due Reminder alerts.
 *              Contains zero hardcoded morning, gym, study, or Sunday briefing kinds.
 *
 * @responsibilities
 * - Calculate current Asia/Kolkata date, weekday, previous weekday, and minute offsets.
 * - Load active ScheduleWindow rows and select windows whose startTime fell in the last 15 minutes.
 * - Enforce once-per-day idempotency via unique (windowId, dispatchDate) in BriefingDispatch.
 * - Build messages purely from each window's stored name, weekdays, and start/end times.
 * - Gate matching habit check-ins behind JarvisProposal Yes / Not yet buttons.
 * - Query and advance / complete due Reminder records only after Telegram accepts.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Database client
 * - src/server/jarvis/categories.ts: WEEKDAYS
 * - src/server/jarvis/habit-repository.ts: Habit completion checks
 * - src/server/jarvis/profile-repository.ts: ScheduleWindow & HabitDefinition readers
 * - src/server/jarvis/proposal-repository.ts: Proposal queueing
 * - src/server/jarvis/provider-secret-service.ts: Telegram secret resolution
 * - src/server/jarvis/reminder-repository.ts: Due reminders & advancement
 * - src/server/jarvis/schedule-utils.ts: 15-minute window matching & weekday normalization
 * - src/server/jarvis/telegram-service.ts: Outbound Telegram messages
 * - src/server/jarvis/telegram-webhook.ts: Proposal inline button markup
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import { WEEKDAYS } from "./categories";
import {
  type HabitPrismaClient,
  isHabitCompletedOnDate,
} from "./habit-repository";
import {
  getScheduleWindowDispatchSlot,
  type HabitDefinitionRecord,
  listHabitDefinitions,
  listScheduleWindows,
  normalizeWeekdays,
  type ScheduleWindowRecord,
} from "./profile-repository";
import {
  createProposal,
  type ProposalPrismaClient,
} from "./proposal-repository";
import {
  type ProviderSecretStore,
  resolveTelegramSecret,
} from "./provider-secret-service";
import {
  advanceOrCompleteReminder,
  getDueReminders,
} from "./reminder-repository";
import {
  sendTelegramMessage,
  sendTelegramVoice,
  type TelegramReplyMarkup,
} from "./telegram-service";
import { buildProposalReplyMarkup } from "./telegram-webhook";
import { sanitizeForSpeech, synthesizeSelectedSpeech } from "./voice-service";
import { publishWebReminderNotice } from "./web-reminder-inbox";

export interface KolkataTimeInfo {
  year: string;
  month: string;
  day: string;
  weekday: string;
  previousWeekday: string;
  hour: number;
  minute: number;
  totalMinutes: number;
  kolkataDateStr: string;
  previousKolkataDateStr: string;
  dispatchDate: Date;
  previousDispatchDate: Date;
}

export interface DueScheduleWindow {
  window: ScheduleWindowRecord;
  dispatchDate: Date;
  dispatchDateStr: string;
  minutesSinceStart: number;
}

/**
 * Returns current date, weekday, previous IST day, and minute in Asia/Kolkata timezone.
 */
export function getKolkataTimeInfo(now = new Date()): KolkataTimeInfo {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });

  const parts = formatter.formatToParts(now);
  const year = parts.find((p) => p.type === "year")!.value;
  const month = parts.find((p) => p.type === "month")!.value;
  const day = parts.find((p) => p.type === "day")!.value;
  const weekday = parts.find((p) => p.type === "weekday")!.value;
  const rawHour = parseInt(parts.find((p) => p.type === "hour")!.value, 10);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = parseInt(parts.find((p) => p.type === "minute")!.value, 10);

  const kolkataDateStr = `${year}-${month}-${day}`;
  const dispatchDate = new Date(`${kolkataDateStr}T00:00:00.000Z`);
  const previousDispatchDate = new Date(
    dispatchDate.getTime() - 24 * 60 * 60 * 1000,
  );
  const previousKolkataDateStr = previousDispatchDate
    .toISOString()
    .slice(0, 10);

  const weekdayIdx = WEEKDAYS.indexOf(weekday as (typeof WEEKDAYS)[number]);
  const previousWeekday =
    weekdayIdx >= 0 ? WEEKDAYS[(weekdayIdx + 6) % 7] : weekday;

  const totalMinutes = hour * 60 + minute;

  return {
    year,
    month,
    day,
    weekday,
    previousWeekday,
    hour,
    minute,
    totalMinutes,
    kolkataDateStr,
    previousKolkataDateStr,
    dispatchDate,
    previousDispatchDate,
  };
}

/**
 * Selects active ScheduleWindow rows whose start time fell in the last 15 minutes
 * in Asia/Kolkata. Returns [] when no ScheduleWindow is stored or due.
 */
export function getDueScheduleWindows(
  timeInfo: KolkataTimeInfo,
  scheduleWindows: ScheduleWindowRecord[] = [],
  windowMinutes = 15,
): DueScheduleWindow[] {
  const due: DueScheduleWindow[] = [];

  for (const window of scheduleWindows) {
    const slot = getScheduleWindowDispatchSlot(
      window,
      timeInfo.weekday,
      timeInfo.previousWeekday,
      timeInfo.totalMinutes,
      windowMinutes,
    );
    if (!slot) continue;

    due.push({
      window,
      dispatchDate: slot.wrappedFromPreviousDay
        ? timeInfo.previousDispatchDate
        : timeInfo.dispatchDate,
      dispatchDateStr: slot.wrappedFromPreviousDay
        ? timeInfo.previousKolkataDateStr
        : timeInfo.kolkataDateStr,
      minutesSinceStart: slot.minutesSinceStart,
    });
  }

  return due;
}

/**
 * Formats a Telegram message strictly from a stored ScheduleWindow's name, days, and times.
 */
export function buildScheduleWindowMessage(
  window: Pick<
    ScheduleWindowRecord,
    "name" | "weekdays" | "startTime" | "endTime"
  >,
  options?: { matchingHabitName?: string | null },
): string {
  const canonicalDays = normalizeWeekdays(window.weekdays);
  const daysLabel =
    canonicalDays.length > 0
      ? canonicalDays.join(", ")
      : window.weekdays.join(", ");
  const timeLabel = window.endTime
    ? `${window.startTime} – ${window.endTime} IST`
    : `${window.startTime} IST`;

  let text = `🗓️ *JARVIS · ${window.name}*\n\n`;
  text += `• Days: ${daysLabel}\n`;
  text += `• Time: ${timeLabel}`;

  if (options?.matchingHabitName) {
    text += `\n\nDid you complete *${options.matchingHabitName}* today?`;
  }

  return text;
}

export interface DispatchResult {
  briefingsDispatched: string[];
  briefingsSkipped: string[];
  proposalsCreated: number;
  remindersProcessed: number;
}

export interface BriefingPrismaClient extends Partial<ProposalPrismaClient> {
  providerSecret?: ProviderSecretStore;
  briefingDispatch: {
    findUnique(args: {
      where: {
        windowId_dispatchDate: {
          windowId: string;
          dispatchDate: Date;
        };
      };
    }): Promise<unknown>;
    create(args: {
      data: {
        windowId: string;
        dispatchDate: Date;
        payload: string;
      };
    }): Promise<unknown>;
  };
}

/**
 * Master cron dispatcher triggered on a 15-minute cron tick.
 * Loads active ScheduleWindow rows, sends windows whose startTime fell in the last 15 minutes
 * (deduplicated per windowId + Asia/Kolkata date), and processes due reminders.
 */
export async function executeCronDispatcher(options?: {
  windowId?: string;
  now?: Date;
  prisma?: BriefingPrismaClient;
  skipReminders?: boolean;
  scheduleWindows?: ScheduleWindowRecord[];
  fetchImpl?: typeof fetch;
  synthesizeVoiceFn?: typeof synthesizeSelectedSpeech;
  sendVoiceFn?: typeof sendTelegramVoice;
  publishWebReminderFn?: typeof publishWebReminderNotice;
}): Promise<DispatchResult> {
  const now = options?.now || new Date();
  const timeInfo = getKolkataTimeInfo(now);
  const prisma =
    options?.prisma || (getPrisma() as unknown as BriefingPrismaClient);
  const myChatId = await resolveTelegramSecret(
    "telegram_chat",
    options?.prisma,
  );

  const proposalClient =
    options?.prisma && "jarvisProposal" in options.prisma
      ? (options.prisma as ProposalPrismaClient)
      : undefined;
  const profileClient = options?.prisma
    ? "scheduleWindow" in options.prisma
      ? options.prisma
      : undefined
    : undefined;

  const scheduleWindows =
    options?.scheduleWindows ??
    (options?.prisma && !("scheduleWindow" in options.prisma)
      ? []
      : await listScheduleWindows(false, profileClient));

  const dueWindows: DueScheduleWindow[] = options?.windowId
    ? scheduleWindows
        .filter((w) => w.isActive && w.id === options.windowId)
        .map((window) => ({
          window,
          dispatchDate: timeInfo.dispatchDate,
          dispatchDateStr: timeInfo.kolkataDateStr,
          minutesSinceStart: 0,
        }))
    : getDueScheduleWindows(timeInfo, scheduleWindows);

  const briefingsDispatched: string[] = [];
  const briefingsSkipped: string[] = [];
  let proposalsCreated = 0;

  let activeHabits: HabitDefinitionRecord[] = [];
  if (dueWindows.length > 0 && myChatId) {
    const canReadHabits =
      !options?.prisma || "habitDefinition" in options.prisma;
    if (canReadHabits) {
      activeHabits = await listHabitDefinitions(false, options?.prisma);
    }
  }

  for (const due of dueWindows) {
    const { window, dispatchDate, dispatchDateStr } = due;

    const existing = await prisma.briefingDispatch.findUnique({
      where: {
        windowId_dispatchDate: {
          windowId: window.id,
          dispatchDate,
        },
      },
    });

    if (existing) {
      briefingsSkipped.push(
        `${window.name} (${window.id}: already sent on ${dispatchDateStr})`,
      );
      continue;
    }

    if (!myChatId) {
      briefingsSkipped.push(
        `${window.name} (skipped: Telegram chat id not set on Keys)`,
      );
      continue;
    }

    let replyMarkup: TelegramReplyMarkup | undefined;
    let matchingHabitName: string | null = null;

    const matchedHabit = activeHabits.find(
      (h) => h.name.toLowerCase() === window.name.toLowerCase(),
    );

    if (matchedHabit) {
      const habitClient = options?.prisma
        ? "habitLog" in options.prisma
          ? (options.prisma as HabitPrismaClient)
          : undefined
        : undefined;
      const canCheckLog = !options?.prisma || Boolean(habitClient);
      const alreadyLogged = canCheckLog
        ? await isHabitCompletedOnDate(
            matchedHabit.name,
            new Date(`${dispatchDateStr}T12:00:00+05:30`),
            habitClient,
          )
        : false;

      if (!alreadyLogged) {
        const canPropose = !options?.prisma || Boolean(proposalClient);
        if (canPropose) {
          const { proposal, created } = await createProposal(
            {
              source: "schedule",
              kind: "log_habit",
              summary: `Log habit: ${matchedHabit.name} (${dispatchDateStr})`,
              payload: {
                habitName: matchedHabit.name,
                completed: true,
                date: dispatchDateStr,
              },
              now,
            },
            proposalClient,
          );
          if (created) proposalsCreated++;
          matchingHabitName = matchedHabit.name;
          replyMarkup = buildProposalReplyMarkup(proposal.id, {
            approve: "Yes",
            skip: "Not yet",
          });
        }
      }
    }

    const text = buildScheduleWindowMessage(window, { matchingHabitName });

    let sendSuccess = false;
    try {
      const sendRes = await sendTelegramMessage(
        myChatId,
        text,
        options?.prisma,
        { replyMarkup, fetchImpl: options?.fetchImpl },
      );
      sendSuccess = sendRes.ok === true;
      if (!sendSuccess) {
        console.warn(
          `[Cron Dispatcher] Telegram rejected window ${window.id}:`,
          sendRes.error,
        );
      }
    } catch (err) {
      sendSuccess = false;
      console.warn(
        `[Cron Dispatcher] Failed sending window ${window.id} to Telegram:`,
        err,
      );
    }

    if (sendSuccess) {
      if (window.voiceBriefing) {
        try {
          const synthesizeFn =
            options?.synthesizeVoiceFn ?? synthesizeSelectedSpeech;
          const sendVoiceFn = options?.sendVoiceFn ?? sendTelegramVoice;
          const synthesized = await synthesizeFn(text, {
            prisma: options?.prisma,
            fetchImpl: options?.fetchImpl,
            channel: "briefing",
          });
          const caption = sanitizeForSpeech(text, 180) || window.name;
          await sendVoiceFn(
            myChatId,
            synthesized.buffer,
            caption,
            options?.prisma,
          );
        } catch (voiceErr) {
          console.warn(
            `[Cron Dispatcher] Voice briefing synthesis failed for ${window.id}:`,
            voiceErr,
          );
        }
      }

      try {
        await prisma.briefingDispatch.create({
          data: {
            windowId: window.id,
            dispatchDate,
            payload: text,
          },
        });
        briefingsDispatched.push(window.id);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === "P2002") {
          briefingsSkipped.push(
            `${window.name} (${window.id}: already sent on ${dispatchDateStr})`,
          );
        } else {
          throw err;
        }
      }
    } else {
      briefingsSkipped.push(
        `${window.name} (failed to send to Telegram; will retry on next cron tick)`,
      );
    }
  }

  // Process Due Reminders (advance only after Telegram accepts)
  let remindersProcessed = 0;
  if (!options?.skipReminders) {
    const reminderClient =
      options?.prisma && "reminder" in options.prisma
        ? options.prisma
        : undefined;
    const dueReminders = await getDueReminders(now, reminderClient as never);

    for (const reminder of dueReminders) {
      const reminderMsg = `⏰ *JARVIS REMINDER*\n\n${reminder.message || reminder.title}`;
      const publishWebFn =
        options?.publishWebReminderFn ?? publishWebReminderNotice;
      try {
        await publishWebFn(
          {
            id: reminder.id,
            message: reminder.message || reminder.title,
            dueAt: reminder.dueAt,
            recurrence: reminder.recurrence,
          },
          { now },
        );
      } catch (webErr) {
        console.warn(
          `[Cron Dispatcher] Failed to publish web reminder ${reminder.id}:`,
          webErr,
        );
      }

      let reminderSent = false;

      if (myChatId && reminderMsg) {
        try {
          const sendRes = await sendTelegramMessage(
            myChatId,
            reminderMsg,
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
          reminderSent = sendRes.ok === true;
          if (!reminderSent) {
            console.warn(
              `[Cron Dispatcher] Telegram rejected reminder ${reminder.id}:`,
              sendRes.error,
            );
          }
        } catch (err) {
          reminderSent = false;
          console.warn(
            `[Cron Dispatcher] Failed to send reminder ${reminder.id}:`,
            err,
          );
        }
      }

      if (reminderSent) {
        await advanceOrCompleteReminder(reminder.id, reminderClient as never);
        remindersProcessed++;
      }
    }
  }

  return {
    briefingsDispatched,
    briefingsSkipped,
    proposalsCreated,
    remindersProcessed,
  };
}
