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
export type ReminderSource = "ai" | "voice" | "telegram" | "admin";
export type ReminderCategory = "general" | "task" | "habit" | "finance";

export interface CreateReminderInput {
  title?: string;
  message: string;
  triggerAt: string | Date;
  recurrence?: ReminderRecurrence;
  source?: ReminderSource | string;
  category?: ReminderCategory | string;
  rationale?: string | null;
  isPaused?: boolean;
  relatedTaskId?: string | null;
  relatedHabitName?: string | null;
}

export interface ReminderRecord {
  id: string;
  title: string;
  message: string | null;
  dueAt: Date;
  recurrence: string;
  isCompleted: boolean;
  isPaused?: boolean;
  rationale?: string | null;
  source?: string;
  category?: string;
  relatedTaskId?: string | null;
  relatedHabitName?: string | null;
  lastDispatchedAt?: Date | null;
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
    delete?(args: { where: { id: string } }): Promise<ReminderRecord>;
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
  const source = input.source?.trim() || "ai";
  const category = input.category?.trim() || "general";
  const relatedTaskId = input.relatedTaskId?.trim() || null;
  const relatedHabitName = input.relatedHabitName?.trim() || null;
  const cleanTitle = input.title?.trim() || cleanMessage;
  const cleanRationale = input.rationale?.trim() || null;
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);

  const reminder = await prisma.reminder.create({
    data: {
      title: cleanTitle,
      message: cleanMessage,
      dueAt,
      recurrence,
      isCompleted: false,
      ...(input.isPaused !== undefined ? { isPaused: input.isPaused } : {}),
      ...(cleanRationale ? { rationale: cleanRationale } : {}),
      bullmqJobId: null,
      source,
      category,
      relatedTaskId,
      relatedHabitName,
      lastDispatchedAt: null,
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

  const dispatchedAt = new Date();

  if (reminder.recurrence === "daily") {
    const nextDue = new Date(reminder.dueAt.getTime() + 24 * 60 * 60 * 1000);
    return prisma.reminder.update({
      where: { id },
      data: {
        dueAt: nextDue,
        lastDispatchedAt: dispatchedAt,
        updatedAt: dispatchedAt,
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
        lastDispatchedAt: dispatchedAt,
        updatedAt: dispatchedAt,
      },
    });
  }

  return prisma.reminder.update({
    where: { id },
    data: {
      isCompleted: true,
      lastDispatchedAt: dispatchedAt,
      updatedAt: dispatchedAt,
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
    orderBy: status === "completed" ? { updatedAt: "desc" } : { dueAt: "asc" },
  });
}

/**
 * Lists upcoming pending reminders sorted chronologically by dueAt.
 */
export async function listUpcomingReminders(
  limit = 20,
  client?: ReminderPrismaClient,
): Promise<ReminderRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);
  return prisma.reminder.findMany({
    where: { isCompleted: false },
    orderBy: { dueAt: "asc" },
    take: limit,
  });
}

/**
 * Marks a reminder completed by ID without advancing recurrence.
 */
export async function completeReminder(
  id: string,
  client?: ReminderPrismaClient,
): Promise<ReminderRecord> {
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);
  return prisma.reminder.update({
    where: { id },
    data: {
      isCompleted: true,
      updatedAt: new Date(),
    },
  });
}

/**
 * Cancels/completes a pending reminder by exact ID or case-insensitive title/message query.
 */
export async function cancelOrCompleteReminder(
  idOrQuery: string,
  client?: ReminderPrismaClient,
): Promise<{ cancelled: boolean; reminder?: ReminderRecord; message: string }> {
  const clean = idOrQuery.trim();
  if (!clean) {
    return {
      cancelled: false,
      message: "Provide a reminder ID or search phrase to cancel.",
    };
  }

  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);
  const byId = await prisma.reminder.findUnique({ where: { id: clean } });
  let target = byId && !byId.isCompleted ? byId : null;

  if (!target) {
    const pending = await prisma.reminder.findMany({
      where: { isCompleted: false },
      orderBy: { dueAt: "asc" },
    });
    const lower = clean.toLowerCase();
    target =
      pending.find((r) => {
        const text = `${r.message ?? ""} ${r.title}`.toLowerCase();
        return text.includes(lower);
      }) ?? null;
  }

  if (!target) {
    return {
      cancelled: false,
      message: `No pending reminder found matching "${clean}".`,
    };
  }

  const updated = await prisma.reminder.update({
    where: { id: target.id },
    data: {
      isCompleted: true,
      updatedAt: new Date(),
    },
  });

  return {
    cancelled: true,
    reminder: updated,
    message: `Cancelled reminder: "${updated.message || updated.title}"`,
  };
}

/**
 * Deletes a reminder by ID (or marks completed when mock store lacks delete).
 */
export async function deleteReminder(
  id: string,
  client?: ReminderPrismaClient,
): Promise<{ deleted: boolean; id: string }> {
  const prisma = client ?? (getPrisma() as unknown as ReminderPrismaClient);
  if (typeof prisma.reminder.delete === "function") {
    await prisma.reminder.delete({ where: { id } });
    return { deleted: true, id };
  }
  await prisma.reminder.update({
    where: { id },
    data: { isCompleted: true, updatedAt: new Date() },
  });
  return { deleted: true, id };
}
