/**
 * @file notification.actions.ts
 * @description Admin-authenticated Server Actions for the global JARVIS Notification Center
 *              (alerts feed, read/dismiss mutations, manual reminder management, and quick task/habit completion).
 *
 * @responsibilities
 * - Enforce admin authentication via requireAdminSession() on every action.
 * - Validate all user inputs with Zod schemas from notification.validators.ts.
 * - Sync due reminders into JarvisNotification and return fresh unread counts, alerts, and reminders.
 * - Synchronize dismissals with the short-lived web reminder inbox so banners stay consistent.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/notification-repository.ts
 * - src/server/jarvis/reminder-repository.ts
 * - src/server/jarvis/task-repository.ts
 * - src/server/jarvis/habit-repository.ts
 * - src/server/jarvis/web-reminder-inbox.ts
 * - src/server/validators/notification.validators.ts
 *
 * @usedBy
 * - src/components/admin/notifications/notification-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use server";

import { requireAdminSession } from "@/server/auth/session";
import { logHabitEntry } from "@/server/jarvis/habit-repository";
import {
  dismissWebNotification,
  getUnreadWebNotificationCount,
  listWebNotifications,
  markAllWebNotificationsRead,
  markWebNotificationRead,
  syncDueRemindersToNotifications,
} from "@/server/jarvis/notification-repository";
import {
  completeReminder,
  createReminder,
  deleteReminder,
  listReminders,
} from "@/server/jarvis/reminder-repository";
import { completeTask } from "@/server/jarvis/task-repository";
import { dismissWebReminderNotice } from "@/server/jarvis/web-reminder-inbox";
import {
  completeTaskFromNotificationSchema,
  createManualReminderSchema,
  logHabitFromNotificationSchema,
  notificationIdSchema,
  reminderIdSchema,
} from "@/server/validators/notification.validators";

async function loadCenterSnapshot() {
  const [unreadCount, notifications, upcomingReminders, completedReminders] =
    await Promise.all([
      getUnreadWebNotificationCount(),
      listWebNotifications({ limit: 40 }),
      listReminders("pending"),
      listReminders("completed"),
    ]);

  return {
    unreadCount,
    notifications,
    upcomingReminders,
    completedReminders: completedReminders.slice(0, 25),
  };
}

export async function getNotificationsCenterDataAction() {
  await requireAdminSession();

  try {
    await syncDueRemindersToNotifications().catch(() => []);
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load notifications.",
    };
  }
}

export async function markNotificationReadAction(input: unknown) {
  await requireAdminSession();

  const parsed = notificationIdSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid notification ID.",
    };
  }

  try {
    await markWebNotificationRead(parsed.data.id);
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to mark notification read.",
    };
  }
}

export async function markAllNotificationsReadAction() {
  await requireAdminSession();

  try {
    await markAllWebNotificationsRead();
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to mark notifications read.",
    };
  }
}

export async function dismissNotificationAction(input: unknown) {
  await requireAdminSession();

  const parsed = notificationIdSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid notification ID.",
    };
  }

  try {
    const dismissed = await dismissWebNotification(parsed.data.id);
    if (dismissed?.sourceType === "reminder" && dismissed.sourceId) {
      await dismissWebReminderNotice(dismissed.sourceId).catch(() => {});
    }
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to dismiss notification.",
    };
  }
}

export async function createReminderFromUiAction(input: unknown) {
  await requireAdminSession();

  const parsed = createManualReminderSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid reminder payload.",
    };
  }

  try {
    await createReminder({
      message: parsed.data.message,
      triggerAt: parsed.data.triggerAt,
      recurrence: parsed.data.recurrence,
      category: parsed.data.category,
      source: "admin",
    });
    await syncDueRemindersToNotifications().catch(() => []);
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error ? error.message : "Failed to create reminder.",
    };
  }
}

export async function completeReminderFromUiAction(input: unknown) {
  await requireAdminSession();

  const parsed = reminderIdSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid reminder ID.",
    };
  }

  try {
    await completeReminder(parsed.data.id);
    await dismissWebReminderNotice(parsed.data.id).catch(() => {});
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error ? error.message : "Failed to complete reminder.",
    };
  }
}

export async function deleteReminderFromUiAction(input: unknown) {
  await requireAdminSession();

  const parsed = reminderIdSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid reminder ID.",
    };
  }

  try {
    await deleteReminder(parsed.data.id);
    await dismissWebReminderNotice(parsed.data.id).catch(() => {});
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error ? error.message : "Failed to delete reminder.",
    };
  }
}

export async function completeTaskFromNotificationAction(input: unknown) {
  await requireAdminSession();

  const parsed = completeTaskFromNotificationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid task action payload.",
    };
  }

  try {
    await completeTask(parsed.data.taskId);
    await dismissWebNotification(parsed.data.notificationId);
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error ? error.message : "Failed to complete task.",
    };
  }
}

export async function logHabitFromNotificationAction(input: unknown) {
  await requireAdminSession();

  const parsed = logHabitFromNotificationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid habit action payload.",
    };
  }

  try {
    await logHabitEntry({
      habitName: parsed.data.habitName,
      completed: true,
    });
    await dismissWebNotification(parsed.data.notificationId);
    const snapshot = await loadCenterSnapshot();
    return { success: true as const, ...snapshot };
  } catch (error) {
    return {
      success: false as const,
      error: error instanceof Error ? error.message : "Failed to log habit.",
    };
  }
}
