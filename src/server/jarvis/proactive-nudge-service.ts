/**
 * @file proactive-nudge-service.ts
 * @description Evaluates smart Asia/Kolkata (IST) daily-deduped AI nudges for
 *              due/overdue `JarvisTask` items and unlogged `HabitDefinition` items,
 *              persisting into `JarvisNotification` and dispatching to Telegram.
 *
 * @responsibilities
 * - Identify pending tasks that are overdue, due within 2 hours, or due today after 10:00 IST.
 * - Identify active habits unlogged today during evening wrap-up (>= 20:00 IST) or matching schedule slots.
 * - Deduplicate per day via `dedupeKey` BEFORE invoking any LLM (zero tokens on idle ticks).
 * - Craft concise contextual copy via `createRoutedChatModel("ops", { agentName: "CronNudgeAgent", maxTokens: 180 })`
 *   with deterministic template fallback when keys are absent or models fail.
 * - Persist website alerts in `JarvisNotification` and deliver to Telegram with habit inline buttons.
 *
 * @dependencies
 * - zod: Structured nudge output schema
 * - src/server/jarvis/habit-repository.ts: getTodayHabitsOverview
 * - src/server/jarvis/notification-repository.ts: deduplicated persistence & Telegram status updates
 * - src/server/jarvis/proposal-repository.ts: createProposal (habit check-in buttons)
 * - src/server/jarvis/router/model-factory.ts: createRoutedChatModel
 * - src/server/jarvis/task-repository.ts: listTasks, formatTaskDueDateIst
 * - src/server/jarvis/telegram-service.ts: sendTelegramMessage
 * - src/server/jarvis/telegram-webhook.ts: buildProposalReplyMarkup
 *
 * @usedBy
 * - src/server/jarvis/briefing-dispatcher.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { resolveAssistantName } from "@/lib/assistant-name";
import { getJarvisSettings } from "./voice-settings-repository";
import {
  buildHabitActionChips,
  buildProposalActionChips,
  buildTaskActionChips,
  formatNotificationFields,
  mergeActionChips,
  type ActionChip,
} from "./formatters/outbound-formatter";
import {
  buildActionChipsReplyMarkup,
  buildReminderNudgeCard,
} from "./formatters/telegram-templates";
import {
  getTodayHabitsOverview,
  type HabitItemStatus,
  type HabitPrismaClient,
} from "./habit-repository";
import {
  findNotificationByDedupeKey,
  type JarvisNotificationRecord,
  markTelegramDispatched,
  type NotificationPrismaClient,
  upsertNotification,
} from "./notification-repository";
import {
  createProposal,
  type ProposalPrismaClient,
} from "./proposal-repository";
import {
  createRoutedChatModel,
  type RoutedChatModelOptions,
  type RoutedChatModelResult,
} from "./router/model-factory";
import {
  formatTaskDueDateIst,
  listTasks,
  type TaskPrismaClient,
  type TaskRecord,
} from "./task-repository";
import {
  sendTelegramMessage,
  type TelegramFlexibleReplyMarkup,
  type TelegramReplyMarkup,
} from "./telegram-service";
import { buildProposalReplyMarkup } from "./telegram-webhook";

export interface NudgeKolkataClock {
  hour: number;
  kolkataDateStr: string;
}

export interface EligibleNudgeCandidate {
  dedupeKey: string;
  kind: "task_due" | "habit_nudge" | "drift";
  priority: "normal" | "high" | "urgent";
  actionHref: string;
  sourceType: "task" | "habit" | "goal" | "project";
  sourceId: string;
  task?: TaskRecord;
  habit?: HabitItemStatus;
  isOverdue?: boolean;
  dueLabel?: string;
  driftTitle?: string;
  driftDays?: number;
}

export interface ProactiveNudgeResult {
  nudgesCreated: number;
  telegramSent: number;
  usedAi: boolean;
  notifications: JarvisNotificationRecord[];
}

export interface ProactiveNudgePrismaClient
  extends
    Partial<NotificationPrismaClient>,
    Partial<TaskPrismaClient>,
    Partial<HabitPrismaClient>,
    Partial<ProposalPrismaClient> {}

const aiNudgeResponseSchema = z.object({
  nudges: z
    .array(
      z.object({
        key: z.string().min(1),
        title: z.string().min(2).max(80),
        body: z.string().min(4).max(260),
      }),
    )
    .min(1),
});

function getKolkataDateStr(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function formatDueClockIst(date: Date): string {
  return `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)} IST`;
}

/**
 * Determines whether a pending task with a `dueDate` warrants a proactive nudge now.
 */
export function isTaskEligibleForDueNudge(
  task: TaskRecord,
  now: Date,
  clock: NudgeKolkataClock,
): boolean {
  if (task.status !== "pending" || !task.dueDate) {
    return false;
  }

  const due =
    task.dueDate instanceof Date ? task.dueDate : new Date(task.dueDate);
  const dueMs = due.getTime();
  if (Number.isNaN(dueMs)) return false;

  const nowMs = now.getTime();
  if (dueMs <= nowMs) {
    return true;
  }

  const twoHoursMs = 2 * 60 * 60 * 1000;
  if (dueMs <= nowMs + twoHoursMs) {
    return true;
  }

  const dueDateIst = getKolkataDateStr(due);
  if (dueDateIst === clock.kolkataDateStr && clock.hour >= 10) {
    return true;
  }

  return false;
}

/**
 * Determines whether an unlogged active habit warrants a proactive nudge now.
 */
export function isHabitEligibleForNudge(
  habit: HabitItemStatus,
  clock: NudgeKolkataClock,
  matchingWindowHabitNames: ReadonlySet<string> = new Set(),
): boolean {
  if (habit.completedToday) return false;
  if (clock.hour >= 20) return true;
  return matchingWindowHabitNames.has(habit.name.toLowerCase());
}

function buildDeterministicNudgeCopy(
  candidate: EligibleNudgeCandidate,
  assistantName?: string | null,
): {
  title: string;
  body: string;
} {
  if (candidate.kind === "drift" && candidate.driftTitle) {
    const days = candidate.driftDays ?? 7;
    return {
      title: `Stalled: ${candidate.driftTitle}`,
      body: `No activity on "${candidate.driftTitle}" for ${days} days. Book a 45-minute focus block or mark it paused in Life OS.`,
    };
  }

  if (candidate.kind === "task_due" && candidate.task) {
    const task = candidate.task;
    const dueLabel =
      candidate.dueLabel ?? formatTaskDueDateIst(task.dueDate) ?? "today";
    if (candidate.isOverdue) {
      return {
        title: `Overdue: ${task.title}`,
        body: `"${task.title}" (${task.priority} priority) was due ${dueLabel}. Complete or reschedule it when ready.`,
      };
    }
    return {
      title: `Due Today: ${task.title}`,
      body: `"${task.title}" (${task.priority} priority) is due ${dueLabel}.`,
    };
  }

  if (candidate.kind === "habit_nudge" && candidate.habit) {
    const habit = candidate.habit;
    const streakNote =
      habit.streak > 0 ? ` (${habit.streak}-day streak active)` : "";
    return {
      title: `Habit Check-In: ${habit.name}`,
      body: `${habit.name} is still unlogged today${streakNote}. Log it before midnight IST.`,
    };
  }

  const resolvedAssistantName = resolveAssistantName(assistantName);
  return {
    title: `${resolvedAssistantName} Nudge`,
    body: "Review your active goals and tasks in Command Center.",
  };
}

function extractAiNudgeItems(
  raw: unknown,
): Array<{ key: string; title: string; body: string }> | null {
  if (!raw || typeof raw !== "object") return null;

  if ("nudges" in raw) {
    const parsed = aiNudgeResponseSchema.safeParse(raw);
    if (parsed.success) return parsed.data.nudges;
  }

  const content = (raw as { content?: unknown }).content;
  if (typeof content === "string" && content.trim()) {
    try {
      const cleaned = content
        .trim()
        .replace(/^```json\s*/i, "")
        .replace(/```$/i, "")
        .trim();
      const parsedJson = JSON.parse(cleaned) as unknown;
      const parsed = aiNudgeResponseSchema.safeParse(parsedJson);
      if (parsed.success) return parsed.data.nudges;
    } catch {
      return null;
    }
  }

  return null;
}

async function synthesizeNudgeCopyMap(
  candidates: EligibleNudgeCandidate[],
  clock: NudgeKolkataClock,
  options?: {
    assistantName?: string | null;
    createModelFn?: <TOutput = unknown>(
      profile: "ops",
      opts?: RoutedChatModelOptions<TOutput>,
    ) => Promise<RoutedChatModelResult<TOutput>>;
  },
): Promise<{
  copyByKey: Map<string, { title: string; body: string }>;
  usedAi: boolean;
}> {
  const resolvedAssistantName = resolveAssistantName(options?.assistantName);
  const copyByKey = new Map<string, { title: string; body: string }>();
  for (const c of candidates) {
    copyByKey.set(
      c.dedupeKey,
      buildDeterministicNudgeCopy(c, resolvedAssistantName),
    );
  }

  const aiCandidates = candidates.filter((c) => c.kind !== "drift");

  if (aiCandidates.length === 0) {
    return { copyByKey, usedAi: false };
  }

  try {
    const createModel = options?.createModelFn ?? createRoutedChatModel;
    const { model } = await createModel("ops", {
      agentName: "CronNudgeAgent",
      maxTokens: 180,
      structuredSchema: aiNudgeResponseSchema,
      temperature: 0.2,
    });

    const summaryLines = aiCandidates
      .map((c) => {
        if (c.kind === "task_due" && c.task) {
          return `- key="${c.dedupeKey}" | type=task_due | title="${c.task.title}" | priority=${c.task.priority} | overdue=${Boolean(c.isOverdue)} | due="${c.dueLabel ?? "today"}"`;
        }
        return `- key="${c.dedupeKey}" | type=habit_nudge | habit="${c.habit?.name}" | streak=${c.habit?.streak ?? 0}d | targetDays=${c.habit?.targetDays ?? 7}/wk`;
      })
      .join("\n");

    const response = await model.invoke([
      new SystemMessage(
        `You are ${resolvedAssistantName} writing concise operational nudges for Divyesh (IST date ${clock.kolkataDateStr}).
For each item key below, return a crisp title (<= 60 chars) and 1-sentence alert body (<= 180 chars) referencing exact priority, deadline, or habit streak. No markdown or emojis.`,
      ),
      new HumanMessage(`Items needing nudges:\n${summaryLines}`),
    ]);

    const aiItems = extractAiNudgeItems(response);
    if (!aiItems || aiItems.length === 0) {
      return { copyByKey, usedAi: false };
    }

    let appliedAny = false;
    for (const item of aiItems) {
      if (copyByKey.has(item.key)) {
        copyByKey.set(item.key, {
          title: item.title.trim(),
          body: item.body.trim(),
        });
        appliedAny = true;
      }
    }

    return { copyByKey, usedAi: appliedAny };
  } catch {
    return { copyByKey, usedAi: false };
  }
}

/**
 * Evaluates due tasks and unlogged evening habits, crafts AI/template nudges only when
 * unseen items exist, persists into `JarvisNotification`, and dispatches to Telegram.
 */
export async function evaluateAndDispatchProactiveNudges(options: {
  now: Date;
  clock: NudgeKolkataClock;
  prisma?: ProactiveNudgePrismaClient;
  myChatId?: string | null;
  assistantName?: string | null;
  matchingWindowHabitNames?: ReadonlySet<string>;
  skipHabitNames?: ReadonlySet<string>;
  fetchImpl?: typeof fetch;
  createModelFn?: <TOutput = unknown>(
    profile: "ops",
    opts?: RoutedChatModelOptions<TOutput>,
  ) => Promise<RoutedChatModelResult<TOutput>>;
  sendTelegramFn?: typeof sendTelegramMessage;
}): Promise<ProactiveNudgeResult> {
  const { now, clock, prisma } = options;

  let resolvedAssistantName = options.assistantName ?? null;
  if (!resolvedAssistantName) {
    const settingsClient =
      prisma && "jarvisSettings" in prisma ? (prisma as never) : undefined;
    if (!prisma || settingsClient) {
      const settings = await getJarvisSettings(settingsClient).catch(
        () => null,
      );
      resolvedAssistantName = settings?.assistantName ?? null;
    }
  }
  const activeAssistantName = resolveAssistantName(resolvedAssistantName);

  const canReadNotifs = !prisma || "jarvisNotification" in prisma;
  if (!canReadNotifs) {
    return {
      nudgesCreated: 0,
      telegramSent: 0,
      usedAi: false,
      notifications: [],
    };
  }

  const notifClient = prisma as NotificationPrismaClient | undefined;
  const canReadTasks = !prisma || "jarvisTask" in prisma;
  const canReadHabits =
    !prisma || ("habitDefinition" in prisma && "habitLog" in prisma);

  const [pendingTasks, habitsOverview] = await Promise.all([
    canReadTasks
      ? listTasks(
          { status: "pending", take: 30 },
          prisma as TaskPrismaClient | undefined,
        ).catch(() => [] as TaskRecord[])
      : Promise.resolve([] as TaskRecord[]),
    canReadHabits
      ? getTodayHabitsOverview(prisma as HabitPrismaClient | undefined).catch(
          () => [] as HabitItemStatus[],
        )
      : Promise.resolve([] as HabitItemStatus[]),
  ]);

  const rawCandidates: EligibleNudgeCandidate[] = [];

  for (const task of pendingTasks) {
    if (!isTaskEligibleForDueNudge(task, now, clock)) continue;
    const due =
      task.dueDate instanceof Date ? task.dueDate : new Date(task.dueDate!);
    const isOverdue = due.getTime() < now.getTime();
    rawCandidates.push({
      dedupeKey: `task_due:${task.id}:${clock.kolkataDateStr}`,
      kind: "task_due",
      priority:
        task.priority === "urgent"
          ? "urgent"
          : isOverdue || task.priority === "high"
            ? "high"
            : "normal",
      actionHref: "/admin/jarvis",
      sourceType: "task",
      sourceId: task.id,
      task,
      isOverdue,
      dueLabel: formatDueClockIst(due),
    });
  }

  for (const habit of habitsOverview) {
    if (options.skipHabitNames?.has(habit.name.toLowerCase())) {
      continue;
    }
    if (
      !isHabitEligibleForNudge(habit, clock, options.matchingWindowHabitNames)
    ) {
      continue;
    }
    rawCandidates.push({
      dedupeKey: `habit_nudge:${habit.name}:${clock.kolkataDateStr}`,
      kind: "habit_nudge",
      priority: habit.streak >= 3 ? "high" : "normal",
      actionHref: "/admin/habits",
      sourceType: "habit",
      sourceId: habit.name,
      habit,
    });
  }

  try {
    const { collectDriftCandidates } = await import("./life-os/drift-radar");
    const driftRows = await collectDriftCandidates(now, prisma as never);
    for (const drift of driftRows.slice(0, 4)) {
      rawCandidates.push({
        dedupeKey: drift.dedupeKey,
        kind: "drift",
        priority: drift.driftDays >= 14 ? "high" : "normal",
        actionHref: drift.actionHref,
        sourceType: drift.entityType,
        sourceId: drift.title,
        driftTitle: drift.title,
        driftDays: drift.driftDays,
      });
    }
  } catch {
    // Life OS tables optional during early deploy
  }

  if (rawCandidates.length === 0) {
    return {
      nudgesCreated: 0,
      telegramSent: 0,
      usedAi: false,
      notifications: [],
    };
  }

  const unseenCandidates: EligibleNudgeCandidate[] = [];
  for (const candidate of rawCandidates) {
    const existing = await findNotificationByDedupeKey(
      candidate.dedupeKey,
      notifClient,
    ).catch(() => null);
    if (!existing) {
      unseenCandidates.push(candidate);
    }
  }

  if (unseenCandidates.length === 0) {
    return {
      nudgesCreated: 0,
      telegramSent: 0,
      usedAi: false,
      notifications: [],
    };
  }

  const batch = unseenCandidates.slice(0, 6);
  const { copyByKey, usedAi } = await synthesizeNudgeCopyMap(batch, clock, {
    assistantName: activeAssistantName,
    createModelFn: options.createModelFn,
  });

  const proposalClient =
    !prisma || "jarvisProposal" in prisma
      ? (prisma as ProposalPrismaClient | undefined)
      : undefined;
  const sendFn = options.sendTelegramFn ?? sendTelegramMessage;

  let nudgesCreated = 0;
  let telegramSent = 0;
  const notifications: JarvisNotificationRecord[] = [];

  for (const candidate of batch) {
    const rawCopy =
      copyByKey.get(candidate.dedupeKey) ??
      buildDeterministicNudgeCopy(candidate, activeAssistantName);
    const copy = formatNotificationFields(rawCopy.title, rawCopy.body);

    let replyMarkup:
      TelegramReplyMarkup | TelegramFlexibleReplyMarkup | undefined;
    let proposalId: string | undefined;
    let actionChips: ActionChip[] = [];

    if (candidate.kind === "habit_nudge" && candidate.habit) {
      if (proposalClient) {
        try {
          const { proposal } = await createProposal(
            {
              source: "schedule",
              kind: "log_habit",
              summary: `Log habit: ${candidate.habit.name} (${clock.kolkataDateStr})`,
              payload: {
                habitName: candidate.habit.name,
                completed: true,
                date: clock.kolkataDateStr,
              },
              now,
            },
            proposalClient,
          );
          proposalId = proposal.id;
          replyMarkup = buildProposalReplyMarkup(proposal.id, {
            approve: "Yes",
            skip: "Not yet",
          });
          actionChips = mergeActionChips([
            buildProposalActionChips({
              id: proposal.id,
              approveLabel: "Yes",
              rejectLabel: "Not yet",
            }),
            buildHabitActionChips(
              {
                name: candidate.habit.name,
                date: clock.kolkataDateStr,
                completedToday: false,
              },
              "pair",
            ),
          ]);
        } catch {
          actionChips = buildHabitActionChips(
            {
              name: candidate.habit.name,
              date: clock.kolkataDateStr,
              completedToday: false,
            },
            "pair",
          );
          replyMarkup = buildActionChipsReplyMarkup(actionChips);
        }
      } else {
        actionChips = buildHabitActionChips(
          {
            name: candidate.habit.name,
            date: clock.kolkataDateStr,
            completedToday: false,
          },
          "pair",
        );
        replyMarkup = buildActionChipsReplyMarkup(actionChips);
      }
    } else if (candidate.kind === "task_due" && candidate.task) {
      actionChips = buildTaskActionChips(
        { id: candidate.task.id, title: candidate.task.title },
        "pair",
      );
      replyMarkup = buildActionChipsReplyMarkup(actionChips);
    }

    const { notification, created } = await upsertNotification(
      {
        dedupeKey: candidate.dedupeKey,
        kind: candidate.kind,
        title: copy.title,
        body: copy.body,
        priority: candidate.priority,
        actionHref: candidate.actionHref,
        sourceType: candidate.sourceType,
        sourceId: candidate.sourceId,
        aiGenerated: usedAi,
        metadata: {
          kolkataDateStr: clock.kolkataDateStr,
          ...(proposalId ? { proposalId } : {}),
          ...(actionChips.length > 0 ? { actionChips } : {}),
          ...(candidate.task
            ? {
                taskTitle: candidate.task.title,
                taskPriority: candidate.task.priority,
                dueDate: candidate.task.dueDate
                  ? new Date(candidate.task.dueDate).toISOString()
                  : null,
              }
            : {}),
          ...(candidate.habit
            ? {
                habitName: candidate.habit.name,
                streak: candidate.habit.streak,
              }
            : {}),
        },
      },
      notifClient,
    );

    if (created) {
      nudgesCreated++;
    }
    notifications.push(notification);

    if (options.myChatId && created) {
      const telegramText = buildReminderNudgeCard({
        kind: candidate.kind,
        title: copy.title,
        body: copy.body,
        dueTimeIst: candidate.dueLabel ?? null,
        assistantName: activeAssistantName,
      });
      try {
        const res = await sendFn(
          options.myChatId,
          telegramText,
          prisma as never,
          {
            replyMarkup,
            fetchImpl: options.fetchImpl,
          },
        );
        if (res.ok) {
          telegramSent++;
          await markTelegramDispatched(
            notification.id,
            { ok: true },
            notifClient,
          );
        } else {
          await markTelegramDispatched(
            notification.id,
            { ok: false, error: res.error },
            notifClient,
          );
        }
      } catch (err) {
        await markTelegramDispatched(
          notification.id,
          {
            ok: false,
            error: err instanceof Error ? err.message : "send_failed",
          },
          notifClient,
        ).catch(() => {});
      }
    }
  }

  return {
    nudgesCreated,
    telegramSent,
    usedAi,
    notifications,
  };
}
