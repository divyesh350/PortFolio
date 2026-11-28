/**
 * @file notification-repository.ts
 * @description Data access layer for persistent JARVIS website + Telegram notifications
 *              stored in `JarvisNotification`. Provides `dedupeKey`-idempotent upserts,
 *              unread counter queries, read/dismiss mutations, Telegram dispatch tracking,
 *              and due `Reminder` synchronization for active admin tabs.
 *
 * @responsibilities
 * - Upsert deduplicated notifications keyed on `dedupeKey` without resetting read/dismiss state.
 * - List active website alerts and compute unread badge counts.
 * - Mark individual or all website alerts as read or dismissed.
 * - Track Telegram delivery timestamps and error summaries per notification.
 * - Synchronize due DB `Reminder` rows into `JarvisNotification` without advancing recurrence.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/reminder-repository.ts: getDueReminders, ReminderPrismaClient
 * - src/server/jarvis/web-reminder-inbox.ts: publishWebReminderNotice
 *
 * @usedBy
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/jarvis/proactive-nudge-service.ts
 * - src/server/actions/notification.actions.ts
 * - src/app/api/admin/notifications/route.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { getPrisma } from "@/server/db/prisma";
import { formatNotificationFields } from "./formatters/outbound-formatter";
import {
  getDueReminders,
  type ReminderPrismaClient,
} from "./reminder-repository";
import { publishWebReminderNotice } from "./web-reminder-inbox";

export type JarvisNotificationKind =
  "reminder" | "task_due" | "habit_nudge" | "schedule_briefing" | "ai_digest";

export type JarvisNotificationPriority = "normal" | "high" | "urgent";

export interface JarvisNotificationRecord {
  id: string;
  dedupeKey: string;
  kind: string;
  title: string;
  body: string;
  priority: string;
  actionHref: string | null;
  sourceType: string | null;
  sourceId: string | null;
  aiGenerated: boolean;
  webReadAt: Date | null;
  webDismissedAt: Date | null;
  telegramSentAt: Date | null;
  telegramError: string | null;
  metadata: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertNotificationInput {
  dedupeKey: string;
  kind: JarvisNotificationKind | string;
  title: string;
  body: string;
  priority?: JarvisNotificationPriority | string;
  actionHref?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  aiGenerated?: boolean;
  metadata?: Record<string, unknown> | null;
}

export interface NotificationPrismaClient {
  jarvisNotification: {
    findUnique(args: {
      where: { id: string } | { dedupeKey: string };
    }): Promise<JarvisNotificationRecord | null>;
    findMany(args?: unknown): Promise<JarvisNotificationRecord[]>;
    create(args: { data: unknown }): Promise<JarvisNotificationRecord>;
    update(args: {
      where: { id: string };
      data: unknown;
    }): Promise<JarvisNotificationRecord>;
    updateMany(args: {
      where: unknown;
      data: unknown;
    }): Promise<{ count: number }>;
    count?(args?: { where?: unknown }): Promise<number>;
  };
}

/**
 * Inserts a `JarvisNotification` keyed by `dedupeKey`, preserving existing
 * read/dismiss/Telegram state if already created.
 */
export async function upsertNotification(
  input: UpsertNotificationInput,
  client?: NotificationPrismaClient,
): Promise<{ notification: JarvisNotificationRecord; created: boolean }> {
  const dedupeKey = input.dedupeKey.trim();
  const sanitized = formatNotificationFields(input.title, input.body);
  const title = sanitized.title;
  const body = sanitized.body;
  if (!dedupeKey || !title || !body) {
    throw new Error(
      "Notification requires non-empty dedupeKey, title, and body.",
    );
  }

  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);

  const existing = await prisma.jarvisNotification.findUnique({
    where: { dedupeKey },
  });
  if (existing) {
    return { notification: existing, created: false };
  }

  try {
    const created = await prisma.jarvisNotification.create({
      data: {
        dedupeKey,
        kind: input.kind,
        title,
        body,
        priority: input.priority ?? "normal",
        actionHref: input.actionHref ?? null,
        sourceType: input.sourceType ?? null,
        sourceId: input.sourceId ?? null,
        aiGenerated: Boolean(input.aiGenerated),
        metadata: input.metadata ?? undefined,
      },
    });
    return { notification: created, created: true };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "P2002") {
      const raced = await prisma.jarvisNotification.findUnique({
        where: { dedupeKey },
      });
      if (raced) {
        return { notification: raced, created: false };
      }
    }
    throw err;
  }
}

/**
 * Checks whether a notification with the given `dedupeKey` already exists.
 */
export async function findNotificationByDedupeKey(
  dedupeKey: string,
  client?: NotificationPrismaClient,
): Promise<JarvisNotificationRecord | null> {
  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);
  return prisma.jarvisNotification.findUnique({
    where: { dedupeKey: dedupeKey.trim() },
  });
}

/**
 * Lists active website notifications (excluding dismissed unless requested).
 */
export async function listWebNotifications(
  options?: {
    limit?: number;
    unreadOnly?: boolean;
    includeDismissed?: boolean;
  },
  client?: NotificationPrismaClient,
): Promise<JarvisNotificationRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);
  return prisma.jarvisNotification.findMany({
    where: {
      ...(options?.includeDismissed ? {} : { webDismissedAt: null }),
      ...(options?.unreadOnly ? { webReadAt: null } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: options?.limit ?? 40,
  });
}

/**
 * Returns total unread, non-dismissed website notification count.
 */
export async function getUnreadWebNotificationCount(
  client?: NotificationPrismaClient,
): Promise<number> {
  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);
  const where = { webDismissedAt: null, webReadAt: null };
  if (typeof prisma.jarvisNotification.count === "function") {
    return prisma.jarvisNotification.count({ where });
  }
  const rows = await prisma.jarvisNotification.findMany({ where });
  return rows.filter((r) => !r.webDismissedAt && !r.webReadAt).length;
}

/**
 * Marks a single notification as read on the website.
 */
export async function markWebNotificationRead(
  id: string,
  client?: NotificationPrismaClient,
): Promise<JarvisNotificationRecord | null> {
  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);
  const existing = await prisma.jarvisNotification.findUnique({
    where: { id },
  });
  if (!existing) return null;
  if (existing.webReadAt) return existing;

  const now = new Date();
  return prisma.jarvisNotification.update({
    where: { id },
    data: {
      webReadAt: now,
      updatedAt: now,
    },
  });
}

/**
 * Marks all active website notifications as read.
 */
export async function markAllWebNotificationsRead(
  client?: NotificationPrismaClient,
): Promise<number> {
  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);
  const now = new Date();
  const res = await prisma.jarvisNotification.updateMany({
    where: {
      webDismissedAt: null,
      webReadAt: null,
    },
    data: {
      webReadAt: now,
      updatedAt: now,
    },
  });
  return res.count;
}

/**
 * Dismisses a notification from the website alert feed and marks it read.
 */
export async function dismissWebNotification(
  id: string,
  client?: NotificationPrismaClient,
): Promise<JarvisNotificationRecord | null> {
  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);
  const existing = await prisma.jarvisNotification.findUnique({
    where: { id },
  });
  if (!existing) return null;

  const now = new Date();
  return prisma.jarvisNotification.update({
    where: { id },
    data: {
      webDismissedAt: now,
      webReadAt: existing.webReadAt ?? now,
      updatedAt: now,
    },
  });
}

/**
 * Records Telegram dispatch success timestamp or truncated error message on a notification.
 */
export async function markTelegramDispatched(
  id: string,
  result: { ok: boolean; error?: string },
  client?: NotificationPrismaClient,
): Promise<JarvisNotificationRecord> {
  const prisma = client ?? (getPrisma() as unknown as NotificationPrismaClient);
  const now = new Date();
  return prisma.jarvisNotification.update({
    where: { id },
    data: result.ok
      ? {
          telegramSentAt: now,
          telegramError: null,
          updatedAt: now,
        }
      : {
          telegramError: (result.error ?? "send_failed").slice(0, 300),
          updatedAt: now,
        },
  });
}

/**
 * Formats the canonical `dedupeKey` for a due reminder instance.
 */
export function buildReminderDedupeKey(id: string, dueAt: Date): string {
  return `reminder:${id}:${dueAt.toISOString()}`;
}

/**
 * Publishes any due uncompleted DB `Reminder` rows into `JarvisNotification`
 * (and the 6h Redis web inbox) without advancing recurrence or marking completed.
 */
export async function syncDueRemindersToNotifications(options?: {
  now?: Date;
  prisma?: Partial<NotificationPrismaClient & ReminderPrismaClient>;
}): Promise<JarvisNotificationRecord[]> {
  const now = options?.now ?? new Date();
  const reminderClient =
    options?.prisma && "reminder" in options.prisma
      ? (options.prisma as ReminderPrismaClient)
      : options?.prisma
        ? undefined
        : undefined;
  const notifClient =
    options?.prisma && "jarvisNotification" in options.prisma
      ? (options.prisma as NotificationPrismaClient)
      : undefined;

  if (options?.prisma && (!reminderClient || !notifClient)) {
    return [];
  }

  const dueReminders = await getDueReminders(now, reminderClient);
  const synced: JarvisNotificationRecord[] = [];

  for (const reminder of dueReminders) {
    const body = (reminder.message || reminder.title).trim();
    const { notification } = await upsertNotification(
      {
        dedupeKey: buildReminderDedupeKey(reminder.id, reminder.dueAt),
        kind: "reminder",
        title: "JARVIS Reminder",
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
          ...(reminder.relatedTaskId
            ? { relatedTaskId: reminder.relatedTaskId }
            : {}),
          ...(reminder.relatedHabitName
            ? { relatedHabitName: reminder.relatedHabitName }
            : {}),
        },
      },
      notifClient,
    );
    synced.push(notification);

    await publishWebReminderNotice(
      {
        id: reminder.id,
        message: notification.body,
        dueAt: reminder.dueAt,
        recurrence: reminder.recurrence,
      },
      { now },
    ).catch(() => {});
  }

  return synced;
}
