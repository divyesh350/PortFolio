/**
 * @file reminder-repository.ts
 * @description Data access layer for JARVIS time-based reminders.
 *              Supports one-time, daily, and weekly recurring alerts
 *              evaluated and dispatched by Vercel Cron.
 *
 * @responsibilities
 * - Create new reminders with triggerAt timestamps and recurrence rules.
 * - Retrieve active reminders due on or before current timestamp.
 * - Advance recurring reminders (daily +24h, weekly +7d) or mark single-run reminders completed.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 *
 * @usedBy
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";

export type ReminderRecurrence = "once" | "daily" | "weekly";

export interface CreateReminderInput {
  message: string;
  triggerAt: string | Date;
  recurrence?: ReminderRecurrence;
}

export interface ReminderRecord {
  id: string;
  title: string;
  message: string | null;
  dueAt: Date;
  recurrence: string;
  isCompleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReminderPrismaClient {
  reminder: {
    create(args: { data: unknown }): Promise<ReminderRecord>;
    findMany(args?: unknown): Promise<ReminderRecord[]>;
    findUnique(args: { where: { id: string } }): Promise<ReminderRecord | null>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<ReminderRecord>;
  };
}

/**
 * Parses user or ISO input date string into a validated Date object.
 */
export function parseTriggerDate(input: string | Date): Date {
  if (input instanceof Date) {
    if (isNaN(input.getTime())) {
      throw new Error("Invalid Date object provided for reminder triggerAt.");
    }
    return input;
  }

  const trimmed = input.trim();
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) {
    throw new Error(
      `Invalid triggerAt format: "${input}". Please provide a valid ISO 8601 or date-time string.`,
    );
  }
  return parsed;
}

/**
 * Creates a new reminder entry.
 */
export async function createReminder(
  input: CreateReminderInput,
  client?: ReminderPrismaClient,
): Promise<ReminderRecord> {
  const cleanMessage = input.message.trim();
  if (!cleanMessage) {
    throw new Error("Reminder message cannot be empty.");
  }

  const dueAt = parseTriggerDate(input.triggerAt);
  const recurrence: ReminderRecurrence = input.recurrence ?? "once";
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);

  const reminder = await prisma.reminder.create({
    data: {
      title: cleanMessage,
      message: cleanMessage,
      dueAt,
      recurrence,
      isCompleted: false,
      bullmqJobId: null,
    },
  });

  return reminder;
}

/**
 * Retrieves uncompleted reminders due on or before asOf timestamp.
 */
export async function getDueReminders(
  asOf = new Date(),
  client?: ReminderPrismaClient,
): Promise<ReminderRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);

  return prisma.reminder.findMany({
    where: {
      isCompleted: false,
      dueAt: { lte: asOf },
    },
    orderBy: { dueAt: "asc" },
  });
}

/**
 * Advances a recurring reminder or marks a one-shot reminder completed.
 */
export async function advanceOrCompleteReminder(
  id: string,
  client?: ReminderPrismaClient,
): Promise<ReminderRecord> {
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);

  const reminder = await prisma.reminder.findUnique({
    where: { id },
  });

  if (!reminder) {
    throw new Error(`Reminder with id "${id}" not found.`);
  }

  if (reminder.recurrence === "daily") {
    const nextDue = new Date(reminder.dueAt.getTime() + 24 * 60 * 60 * 1000);
    return prisma.reminder.update({
      where: { id },
      data: {
        dueAt: nextDue,
        updatedAt: new Date(),
      },
    });
  }

  if (reminder.recurrence === "weekly") {
    const nextDue = new Date(
      reminder.dueAt.getTime() + 7 * 24 * 60 * 60 * 1000,
    );
    return prisma.reminder.update({
      where: { id },
      data: {
        dueAt: nextDue,
        updatedAt: new Date(),
      },
    });
  }

  return prisma.reminder.update({
    where: { id },
    data: {
      isCompleted: true,
      updatedAt: new Date(),
    },
  });
}

/**
 * Lists all reminders filtered by completion status.
 */
export async function listReminders(
  status: "all" | "pending" | "completed" = "all",
  client?: ReminderPrismaClient,
): Promise<ReminderRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);

  return prisma.reminder.findMany({
    where:
      status === "all" ? undefined : { isCompleted: status === "completed" },
    orderBy: { dueAt: "asc" },
  });
}
