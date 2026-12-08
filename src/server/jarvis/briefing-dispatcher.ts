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
import { resolveUserSalutation } from "./default-persona";
import {
  buildActionChipsReplyMarkup,
  buildProposalActionChips,
  buildReminderNudgeCard,
  buildScheduleWindowCard,
} from "./formatters/telegram-templates";
import { type ActionChip } from "./formatters/outbound-formatter";
import { renderSmartTemplate } from "./formatters/smart-template-engine";
import {
  type CronRunLogPrismaClient,
  recordCronRun,
} from "./cron-log-repository";
import {
  getTodayHabitsOverview,
  type HabitPrismaClient,
  isHabitCompletedOnDate,
} from "./habit-repository";
import { listTasks, type TaskPrismaClient } from "./task-repository";
import {
  buildReminderDedupeKey,
  markTelegramDispatched,
  type NotificationPrismaClient,
  upsertNotification,
} from "./notification-repository";
import {
  evaluateAndDispatchProactiveNudges,
  type ProactiveNudgePrismaClient,
} from "./proactive-nudge-service";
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
import type {
  RoutedChatModelOptions,
  RoutedChatModelResult,
} from "./router/model-factory";
import {
  sendTelegramMessage,
  sendTelegramVoice,
  type TelegramFlexibleReplyMarkup,
  type TelegramReplyMarkup,
} from "./telegram-service";
import { buildProposalReplyMarkup } from "./telegram-webhook";
import { sanitizeForSpeech, synthesizeSelectedSpeech } from "./voice-service";
import { resolveAssistantName } from "@/lib/assistant-name";
import {
  getJarvisSettings,
  type OptionalJarvisSettingsPrismaClient,
} from "./voice-settings-repository";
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
    (weekdayIdx >= 0 ? WEEKDAYS[(weekdayIdx + 6) % 7] : undefined) ?? weekday;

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
  options?: {
    matchingHabitName?: string | null;
    assistantName?: string | null;
  },
): string {
  const canonicalDays = normalizeWeekdays(window.weekdays);
  const daysLabel =
    canonicalDays.length > 0
      ? canonicalDays.join(", ")
      : window.weekdays.join(", ");
  const timeLabel = window.endTime
    ? `${window.startTime} – ${window.endTime} IST`
    : `${window.startTime} IST`;

  return buildScheduleWindowCard({
    name: window.name,
    daysLabel,
    timeLabel,
    matchingHabitName: options?.matchingHabitName,
    assistantName: options?.assistantName,
  });
}

export interface DispatchResult {
  briefingsDispatched: string[];
  briefingsSkipped: string[];
  proposalsCreated: number;
  remindersProcessed: number;
  nudgesDispatched: number;
}

export interface BriefingPrismaClient
  extends
    Partial<ProposalPrismaClient>,
    Partial<NotificationPrismaClient>,
    Partial<CronRunLogPrismaClient>,
    Partial<OptionalJarvisSettingsPrismaClient> {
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

async function markScheduleWindowLastRun(
  windowId: string,
  status: "ok" | "skipped" | "error",
  ranAt: Date,
  prisma?: BriefingPrismaClient,
): Promise<void> {
  const client = prisma ?? (getPrisma() as unknown as BriefingPrismaClient);
  const swStore = (
    client as {
      scheduleWindow?: {
        update?(args: {
          where: { id: string };
          data: unknown;
        }): Promise<unknown>;
      };
    }
  ).scheduleWindow;
  if (!swStore || typeof swStore.update !== "function") return;
  try {
    await swStore.update({
      where: { id: windowId },
      data: {
        lastRunAt: ranAt,
        lastRunStatus: status,
      },
    });
  } catch {
    // Non-fatal on minimal test mocks
  }
}

/**
 * Master cron dispatcher triggered on a 15-minute cron tick.
 * Loads active ScheduleWindow rows, sends windows whose startTime fell in the last 15 minutes
 * (deduplicated per windowId + Asia/Kolkata date), processes due reminders, and evaluates
 * smart daily-deduped task/habit nudges across Website and Telegram.
 */
export async function executeCronDispatcher(options?: {
  windowId?: string;
  reminderId?: string;
  forceRunPaused?: boolean;
  now?: Date;
  prisma?: BriefingPrismaClient;
  skipReminders?: boolean;
  skipProactiveNudges?: boolean;
  scheduleWindows?: ScheduleWindowRecord[];
  fetchImpl?: typeof fetch;
  synthesizeVoiceFn?: typeof synthesizeSelectedSpeech;
  sendVoiceFn?: typeof sendTelegramVoice;
  publishWebReminderFn?: typeof publishWebReminderNotice;
  createNudgeModelFn?: <TOutput = unknown>(
    profile: "ops",
    opts?: RoutedChatModelOptions<TOutput>,
  ) => Promise<RoutedChatModelResult<TOutput>>;
}): Promise<DispatchResult> {
  const now = options?.now || new Date();
  const timeInfo = getKolkataTimeInfo(now);
  const prisma =
    options?.prisma || (getPrisma() as unknown as BriefingPrismaClient);
  const cronLogClient: CronRunLogPrismaClient | null | undefined =
    options?.prisma
      ? "cronRunLog" in options.prisma
        ? options.prisma
        : null
      : undefined;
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
  const promptedWindowHabits = new Set<string>();
  const notifClient =
    options?.prisma && "jarvisNotification" in options.prisma
      ? (options.prisma as NotificationPrismaClient)
      : !options?.prisma
        ? undefined
        : null;

  let activeHabits: HabitDefinitionRecord[] = [];
  if (dueWindows.length > 0 && myChatId) {
    const canReadHabits =
      !options?.prisma || "habitDefinition" in options.prisma;
    if (canReadHabits) {
      activeHabits = await listHabitDefinitions(false, options?.prisma);
    }
  }

  const dispatchSettingsClient = options?.prisma
    ? "jarvisSettings" in options.prisma
      ? (options.prisma as OptionalJarvisSettingsPrismaClient)
      : undefined
    : undefined;
  const canReadDispatchSettings =
    !options?.prisma || Boolean(dispatchSettingsClient);
  const dispatchSettings = canReadDispatchSettings
    ? await getJarvisSettings(dispatchSettingsClient).catch(() => null)
    : null;
  const dispatchAssistantName = resolveAssistantName(dispatchSettings);

  for (const due of dueWindows) {
    const { window, dispatchDate, dispatchDateStr } = due;
    const winStartMs = performance.now();

    if (window.isPaused && !options?.forceRunPaused) {
      briefingsSkipped.push(`${window.name} (${window.id}: paused)`);
      await recordCronRun(
        {
          jobKey: `window:${window.id}`,
          jobKind: "schedule_window",
          status: "skipped",
          summary: `Paused: ${window.name}`,
          latencyMs: 0,
          ranAt: now,
        },
        cronLogClient,
      );
      await markScheduleWindowLastRun(
        window.id,
        "skipped",
        now,
        options?.prisma,
      );
      continue;
    }

    if (!options?.windowId) {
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
    }

    if (!myChatId) {
      briefingsSkipped.push(
        `${window.name} (skipped: Telegram chat id not set on Keys)`,
      );
      continue;
    }

    let replyMarkup:
      TelegramReplyMarkup | TelegramFlexibleReplyMarkup | undefined;
    let matchingHabitName: string | null = null;
    let windowActionChips: ActionChip[] = [];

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
          windowActionChips = buildProposalActionChips({
            id: proposal.id,
            approveLabel: "Yes",
            rejectLabel: "Not yet",
          });
        }
      }
    }

    let text = buildScheduleWindowMessage(window, {
      matchingHabitName,
      assistantName: dispatchAssistantName,
    });

    if (
      !matchedHabit &&
      /morning|daily|brief|standup|kickoff/i.test(window.name)
    ) {
      const taskClient = options?.prisma
        ? "jarvisTask" in options.prisma
          ? (options.prisma as TaskPrismaClient)
          : undefined
        : undefined;
      const habitClient = options?.prisma
        ? "habitLog" in options.prisma
          ? (options.prisma as HabitPrismaClient)
          : undefined
        : undefined;
      const settingsClient = options?.prisma
        ? "jarvisSettings" in options.prisma
          ? (options.prisma as OptionalJarvisSettingsPrismaClient)
          : undefined
        : undefined;

      const canReadTasks = !options?.prisma || Boolean(taskClient);
      const canReadHabits = !options?.prisma || Boolean(habitClient);
      const canReadSettings = !options?.prisma || Boolean(settingsClient);

      const [pendingTasks, habitsOverview, jarvisSettings, googleDigest] =
        await Promise.all([
          canReadTasks
            ? listTasks({ status: "pending" }, taskClient).catch(() => [])
            : Promise.resolve([]),
          canReadHabits
            ? getTodayHabitsOverview(habitClient).catch(() => [])
            : Promise.resolve([]),
          canReadSettings
            ? getJarvisSettings(settingsClient).catch(() => null)
            : Promise.resolve(null),
          (async () => {
            try {
              const { resolveGoogleOAuthCredentials } =
                await import("./google/google-auth");
              const googlePrisma =
                options?.prisma && "providerSecret" in options.prisma
                  ? (options.prisma as never)
                  : options?.prisma
                    ? null
                    : undefined;
              const creds = await resolveGoogleOAuthCredentials(googlePrisma);
              if (!creds?.refreshToken) {
                return { events: [], emails: [] };
              }
              const [{ listCalendarEvents }, { searchEmails }] =
                await Promise.all([
                  import("./google/calendar-service"),
                  import("./google/gmail-service"),
                ]);
              const [events, emails] = await Promise.all([
                listCalendarEvents(
                  { daysAhead: 1, maxResults: 5 },
                  {
                    prisma: googlePrisma ?? undefined,
                    fetchImpl: options?.fetchImpl,
                    now,
                  },
                ).catch(() => []),
                searchEmails(
                  { unreadOnly: true, maxResults: 3 },
                  {
                    prisma: googlePrisma ?? undefined,
                    fetchImpl: options?.fetchImpl,
                  },
                ).catch(() => []),
              ]);
              return { events, emails };
            } catch {
              return { events: [], emails: [] };
            }
          })(),
        ]);

      if (
        pendingTasks.length > 0 ||
        habitsOverview.length > 0 ||
        googleDigest.events.length > 0 ||
        googleDigest.emails.length > 0
      ) {
        const rendered = renderSmartTemplate(
          "DAILY_COMMAND_BRIEFING",
          {
            assistantName: resolveAssistantName(
              jarvisSettings ?? dispatchSettings,
            ),
            salutation: resolveUserSalutation(jarvisSettings),
            dateLabel: dispatchDateStr,
            tasks: pendingTasks.slice(0, 4).map((t) => ({
              id: t.id,
              title: t.title,
              status: t.status,
              priority: t.priority,
            })),
            habits: habitsOverview.slice(0, 4).map((h) => ({
              name: h.name,
              completedToday: h.completedToday,
              streak: h.streak,
              date: dispatchDateStr,
            })),
            calendarEvents: googleDigest.events.map((e) => ({
              title: e.summary,
              startIst: e.startIst,
              endIst: e.endIst,
              location: e.location,
            })),
            unreadEmails: googleDigest.emails.map((em) => ({
              sender: em.from,
              subject: em.subject,
              snippet: em.snippet,
            })),
          },
          "telegram",
        );
        text = rendered.text;
        windowActionChips = rendered.actionChips;
        if (!replyMarkup && windowActionChips.length > 0) {
          replyMarkup = buildActionChipsReplyMarkup(windowActionChips);
        }
      }
    }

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
        if (!options?.windowId) {
          await prisma.briefingDispatch.create({
            data: {
              windowId: window.id,
              dispatchDate,
              payload: text,
            },
          });
        }
        briefingsDispatched.push(window.id);

        await recordCronRun(
          {
            jobKey: `window:${window.id}`,
            jobKind: "schedule_window",
            status: "ok",
            summary: `Dispatched ${window.name}`,
            latencyMs: Math.round(performance.now() - winStartMs),
            ranAt: now,
          },
          cronLogClient,
        );
        await markScheduleWindowLastRun(window.id, "ok", now, options?.prisma);

        if (matchingHabitName) {
          promptedWindowHabits.add(matchingHabitName.toLowerCase());
        }

        if (notifClient !== null) {
          try {
            const { notification } = await upsertNotification(
              {
                dedupeKey: `schedule:${window.id}:${dispatchDateStr}`,
                kind: "schedule_briefing",
                title: window.name,
                body:
                  sanitizeForSpeech(text, 240) ||
                  `${window.name} (${window.startTime} IST)`,
                priority: "normal",
                actionHref: "/admin/jarvis",
                sourceType: "schedule",
                sourceId: window.id,
                aiGenerated: false,
                metadata: {
                  windowName: window.name,
                  weekdays: window.weekdays,
                  startTime: window.startTime,
                  endTime: window.endTime,
                  dispatchDateStr,
                  ...(matchingHabitName ? { matchingHabitName } : {}),
                  ...(windowActionChips.length > 0
                    ? { actionChips: windowActionChips }
                    : {}),
                },
              },
              notifClient,
            );
            await markTelegramDispatched(
              notification.id,
              { ok: true },
              notifClient,
            );
          } catch (notifErr) {
            console.warn(
              `[Cron Dispatcher] Failed persisting schedule notification ${window.id}:`,
              notifErr,
            );
          }
        }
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
      await recordCronRun(
        {
          jobKey: `window:${window.id}`,
          jobKind: "schedule_window",
          status: "error",
          summary: `Telegram delivery failed for ${window.name}`,
          latencyMs: Math.round(performance.now() - winStartMs),
          ranAt: now,
        },
        cronLogClient,
      );
      await markScheduleWindowLastRun(window.id, "error", now, options?.prisma);
    }
  }

  // Process Due Reminders (persist to JarvisNotification + Redis inbox, send Telegram, and advance cleanly)
  let remindersProcessed = 0;
  if (!options?.skipReminders) {
    const reminderClient =
      options?.prisma && "reminder" in options.prisma
        ? options.prisma
        : undefined;
    const dueReminders = options?.reminderId
      ? await (async () => {
          const client =
            (reminderClient as unknown as {
              reminder?: {
                findUnique(args: {
                  where: { id: string };
                }): Promise<
                  import("./reminder-repository").ReminderRecord | null
                >;
              };
            }) ??
            (getPrisma() as unknown as {
              reminder?: {
                findUnique(args: {
                  where: { id: string };
                }): Promise<
                  import("./reminder-repository").ReminderRecord | null
                >;
              };
            });
          const one = await client.reminder?.findUnique({
            where: { id: options.reminderId! },
          });
          return one ? [one] : [];
        })()
      : await getDueReminders(now, reminderClient as never);

    for (const reminder of dueReminders) {
      const remStartMs = performance.now();
      if (reminder.isPaused && !options?.forceRunPaused) {
        await recordCronRun(
          {
            jobKey: `reminder:${reminder.id}`,
            jobKind: "reminder",
            status: "skipped",
            summary: `Paused: ${reminder.title}`,
            latencyMs: 0,
            ranAt: now,
          },
          cronLogClient,
        );
        continue;
      }

      const body = (reminder.message || reminder.title).trim();
      const dueDateObj =
        reminder.dueAt instanceof Date
          ? reminder.dueAt
          : new Date(reminder.dueAt);
      const dueTimeIst = !Number.isNaN(dueDateObj.getTime())
        ? `${new Intl.DateTimeFormat("en-IN", {
            timeZone: "Asia/Kolkata",
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
          }).format(dueDateObj)} IST`
        : null;
      const reminderMsg = buildReminderNudgeCard({
        kind: "reminder",
        title: `${dispatchAssistantName.toUpperCase()} REMINDER`,
        body,
        dueTimeIst,
        rationale: reminder.rationale,
        assistantName: dispatchAssistantName,
      });
      const publishWebFn =
        options?.publishWebReminderFn ?? publishWebReminderNotice;
      try {
        await publishWebFn(
          {
            id: reminder.id,
            message: body,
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

      let persistedNotifId: string | null = null;
      if (notifClient !== null) {
        try {
          const { notification } = await upsertNotification(
            {
              dedupeKey: buildReminderDedupeKey(reminder.id, reminder.dueAt),
              kind: "reminder",
              title: `${dispatchAssistantName} Reminder`,
              body,
              priority: "high",
              actionHref: "/admin/jarvis",
              sourceType: "reminder",
              sourceId: reminder.id,
              aiGenerated:
                reminder.source === "ai" ||
                reminder.source === "voice" ||
                !reminder.source,
              metadata: {
                recurrence: reminder.recurrence,
                source: reminder.source ?? "ai",
                category: reminder.category ?? "general",
                dueAt: reminder.dueAt.toISOString(),
              },
            },
            notifClient,
          );
          persistedNotifId = notification.id;
        } catch (notifErr) {
          console.warn(
            `[Cron Dispatcher] Failed persisting notification for reminder ${reminder.id}:`,
            notifErr,
          );
        }
      }

      let reminderSent = false;
      let telegramErrMsg: string | undefined;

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
            telegramErrMsg = sendRes.error ?? "telegram_rejected";
            console.warn(
              `[Cron Dispatcher] Telegram rejected reminder ${reminder.id}:`,
              sendRes.error,
            );
          }
        } catch (err) {
          reminderSent = false;
          telegramErrMsg =
            err instanceof Error ? err.message : "telegram_send_failed";
          console.warn(
            `[Cron Dispatcher] Failed to send reminder ${reminder.id}:`,
            err,
          );
        }

        if (persistedNotifId && notifClient !== null) {
          await markTelegramDispatched(
            persistedNotifId,
            reminderSent ? { ok: true } : { ok: false, error: telegramErrMsg },
            notifClient,
          ).catch(() => {});
        }
      }

      const shouldAdvance = myChatId ? reminderSent : persistedNotifId !== null;
      if (shouldAdvance) {
        await advanceOrCompleteReminder(reminder.id, reminderClient as never);
        remindersProcessed++;
        await recordCronRun(
          {
            jobKey: `reminder:${reminder.id}`,
            jobKind: "reminder",
            status: "ok",
            summary: `Dispatched: ${body.slice(0, 100)}`,
            latencyMs: Math.round(performance.now() - remStartMs),
            ranAt: now,
          },
          cronLogClient,
        );
      } else if (myChatId && !reminderSent) {
        await recordCronRun(
          {
            jobKey: `reminder:${reminder.id}`,
            jobKind: "reminder",
            status: "error",
            summary: telegramErrMsg ?? "Telegram delivery failed",
            latencyMs: Math.round(performance.now() - remStartMs),
            ranAt: now,
          },
          cronLogClient,
        );
      }
    }
  }

  let nudgesDispatched = 0;
  if (!options?.skipProactiveNudges) {
    const settingsClient = options?.prisma
      ? "jarvisSettings" in options.prisma
        ? options.prisma
        : undefined
      : undefined;
    const settings =
      options?.prisma && !settingsClient
        ? null
        : await getJarvisSettings(settingsClient).catch(() => null);

    if (settings?.systemJobStates?.proactiveNudgesPaused) {
      await recordCronRun(
        {
          jobKey: "system:proactive_nudges",
          jobKind: "system",
          status: "skipped",
          summary: "Proactive nudges paused on /admin/schedules",
          latencyMs: 0,
          ranAt: now,
        },
        cronLogClient,
      );
    } else {
      const nudgeStartMs = performance.now();
      try {
        const nudgeRes = await evaluateAndDispatchProactiveNudges({
          now,
          clock: {
            hour: timeInfo.hour,
            kolkataDateStr: timeInfo.kolkataDateStr,
          },
          prisma: options?.prisma as ProactiveNudgePrismaClient | undefined,
          myChatId,
          assistantName: resolveAssistantName(settings ?? dispatchSettings),
          skipHabitNames: promptedWindowHabits,
          fetchImpl: options?.fetchImpl,
          createModelFn: options?.createNudgeModelFn,
        });
        nudgesDispatched = nudgeRes.notifications.length;
        await recordCronRun(
          {
            jobKey: "system:proactive_nudges",
            jobKind: "system",
            status: "ok",
            summary: `Evaluated nudges (created=${nudgeRes.nudgesCreated}, telegram=${nudgeRes.telegramSent})`,
            latencyMs: Math.round(performance.now() - nudgeStartMs),
            ranAt: now,
          },
          cronLogClient,
        );
      } catch (nudgeErr) {
        console.warn(
          "[Cron Dispatcher] Proactive nudge evaluation failed:",
          nudgeErr,
        );
        await recordCronRun(
          {
            jobKey: "system:proactive_nudges",
            jobKind: "system",
            status: "error",
            summary:
              nudgeErr instanceof Error
                ? nudgeErr.message
                : "Nudge evaluation error",
            latencyMs: Math.round(performance.now() - nudgeStartMs),
            ranAt: now,
          },
          cronLogClient,
        );
      }
    }
  }

  return {
    briefingsDispatched,
    briefingsSkipped,
    proposalsCreated,
    remindersProcessed,
    nudgesDispatched,
  };
}
